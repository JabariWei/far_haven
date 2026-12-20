//! Tool approval bridge for Claude Code CLI `stream-json` control protocol.

use crate::fs_safe;
use goldcage_protocol::{
    MAX_AGENT_EVENT_BYTES, MAX_HISTORY_TOOL_INPUT_BYTES, MAX_HISTORY_TOOL_OUTPUT_BYTES,
    MAX_TOOL_INPUT_BYTES, MAX_TOOL_OUTPUT_BYTES, TOOL_NAMES, is_read_only_tool,
    path::is_hex_id,
};
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::io::Write;
use std::process::ChildStdin;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

const MAX_PER_TURN: usize = 32;
const MAX_PENDING: usize = 8;
const MAX_CACHE: usize = 32;
const APPROVAL_TIMEOUT: Duration = Duration::from_secs(120);
const WRITE_QUEUE_MAX: usize = 64;

const MSG_TIMEOUT: &str = "审批超时（120 秒），已自动拒绝。";
const MSG_USER_DENY: &str = "用户已拒绝本次操作。";
const MSG_CANCEL: &str = "审批已取消。";
const MSG_DUP: &str = "重复的审批请求，已拒绝。";
const MSG_TURN_ENDED: &str = "本轮对话已结束，未完成的审批已拒绝。";
const MSG_HALTED: &str = "检测到未授权的工具成功结果，已中止本轮对话。";
const MSG_BASH_BG: &str = "不允许在审批工具中后台运行 Bash 命令。";
const MSG_BASH_SANDBOX: &str = "不允许绕过或关闭 Bash 沙箱限制。";

struct PipeQueue {
    items: VecDeque<String>,
    closed: bool,
}

struct PipeWriter {
    state: Arc<(Mutex<PipeQueue>, Condvar)>,
    handle: Option<std::thread::JoinHandle<()>>,
}

impl PipeWriter {
    fn new(mut stdin: ChildStdin) -> Self {
        let state = Arc::new((
            Mutex::new(PipeQueue {
                items: VecDeque::new(),
                closed: false,
            }),
            Condvar::new(),
        ));
        let st = Arc::clone(&state);
        let handle = std::thread::spawn(move || {
            loop {
                let msg = {
                    let (lock, cv) = &*st;
                    let mut q = lock.lock().unwrap();
                    while q.items.is_empty() && !q.closed {
                        q = cv.wait(q).unwrap();
                    }
                    match q.items.pop_front() {
                        Some(m) => m,
                        None => break,
                    }
                };
                if stdin.write_all(msg.as_bytes()).is_err() || stdin.flush().is_err() {
                    let (lock, cv) = &*st;
                    let mut q = lock.lock().unwrap();
                    q.closed = true;
                    q.items.clear();
                    cv.notify_all();
                    break;
                }
            }
            drop(stdin);
        });
        Self {
            state,
            handle: Some(handle),
        }
    }

    fn send_json(&self, value: &Value) -> bool {
        let Ok(mut line) = serde_json::to_string(value) else {
            return false;
        };
        line.push('\n');
        let (lock, cv) = &*self.state;
        let mut q = lock.lock().unwrap();
        if q.closed || q.items.len() >= WRITE_QUEUE_MAX {
            return false;
        }
        q.items.push_back(line);
        cv.notify_one();
        true
    }

    fn close(&mut self, drain_timeout: Duration) {
        {
            let (lock, cv) = &*self.state;
            let mut q = lock.lock().unwrap();
            q.closed = true;
            cv.notify_all();
        }
        if let Some(h) = self.handle.take() {
            let start = Instant::now();
            while !h.is_finished() && start.elapsed() < drain_timeout {
                std::thread::sleep(Duration::from_millis(10));
            }
            if h.is_finished() {
                let _ = h.join();
            }
        }
    }
}

impl Drop for PipeWriter {
    fn drop(&mut self) {
        self.close(Duration::from_millis(100));
    }
}

#[derive(Clone)]
pub struct HistoryToolRecord {
    pub name: String,
    pub status: String,
    pub input: Option<String>,
    pub output: Option<String>,
}

struct ToolRecord {
    token: String,
    request_id: String,
    tool_use_id: String,
    name: String,
    input_json: String,
    output: String,
    status: &'static str,
    allowed: bool,
    created_at: Instant,
}

#[derive(Clone)]
struct ObservedTool {
    name: String,
    input_json: String,
}

pub struct Tools {
    writer: PipeWriter,
    emit: Arc<dyn Fn(&Value) + Send + Sync>,
    auto_read: bool,
    active: bool,
    halted: bool,
    cards_emitted: usize,
    by_token: HashMap<String, ToolRecord>,
    by_request_id: HashMap<String, String>,
    by_tool_use_id: HashMap<String, String>,
    observed: HashMap<String, ObservedTool>,
    orphan_errors: HashMap<String, String>,
    order: Vec<String>,
}

fn truncate_utf8(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_string();
    }
    let suffix = "…（已截断）";
    let cap = max_bytes.saturating_sub(suffix.len());
    let mut end = cap;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{suffix}", &text[..end])
}

fn valid_id_token(s: &str, max_len: usize) -> bool {
    !s.is_empty() && s.len() <= max_len && s.bytes().all(|b| matches!(b, 0x21..=0x7e))
}

fn bash_denial(input: &serde_json::Map<String, Value>) -> Option<&'static str> {
    for (k, v) in input {
        let truthy = match v {
            Value::Bool(b) => *b,
            Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0),
            Value::String(s) => !s.is_empty(),
            Value::Null => false,
            _ => true,
        };
        if !truthy {
            continue;
        }
        let norm: String = k
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .map(|c| c.to_ascii_lowercase())
            .collect();
        if norm.contains("background") {
            return Some(MSG_BASH_BG);
        }
        if norm.contains("sandbox")
            && (norm.contains("disable")
                || norm.contains("skip")
                || norm.contains("bypass")
                || norm.contains("off")
                || norm.contains("danger"))
        {
            return Some(MSG_BASH_SANDBOX);
        }
        if matches!(
            norm.as_str(),
            "dangerouslydisable" | "bypasspermissions" | "skippermissions"
        ) {
            return Some(MSG_BASH_SANDBOX);
        }
    }
    None
}

fn tool_input_denial(name: &str, input: &serde_json::Map<String, Value>) -> Option<&'static str> {
    let non_empty_str = |key: &str| {
        input
            .get(key)
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty())
    };
    let is_str = |key: &str| input.get(key).is_some_and(Value::is_string);
    match name {
        "Read" => (!non_empty_str("file_path")).then_some("缺少有效的 file_path 参数。"),
        "Write" => {
            if !non_empty_str("file_path") {
                Some("缺少有效的 file_path 参数。")
            } else if !is_str("content") {
                Some("缺少有效的 content 参数。")
            } else {
                None
            }
        }
        "Edit" => {
            if !non_empty_str("file_path") {
                Some("缺少有效的 file_path 参数。")
            } else if !is_str("old_string") || !is_str("new_string") {
                Some("缺少有效的 old_string 或 new_string 参数。")
            } else {
                None
            }
        }
        "Glob" | "Grep" => (!non_empty_str("pattern")).then_some("缺少有效的 pattern 参数。"),
        "Bash" => {
            if !non_empty_str("command") {
                Some("缺少有效的 command 参数。")
            } else {
                bash_denial(input)
            }
        }
        _ => Some("不支持该工具。"),
    }
}

fn extract_result_text(block: &Value) -> String {
    match block.get("content") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(arr)) => {
            let mut parts = Vec::new();
            for item in arr {
                if item.get("type").and_then(Value::as_str) == Some("text")
                    && let Some(t) = item.get("text").and_then(Value::as_str)
                {
                    parts.push(t);
                }
            }
            parts.join("\n")
        }
        _ => String::new(),
    }
}

impl Tools {
    pub fn new(stdin: ChildStdin, auto_read: bool, emit: Arc<dyn Fn(&Value) + Send + Sync>) -> Self {
        Self {
            writer: PipeWriter::new(stdin),
            emit,
            auto_read,
            active: false,
            halted: false,
            cards_emitted: 0,
            by_token: HashMap::new(),
            by_request_id: HashMap::new(),
            by_tool_use_id: HashMap::new(),
            observed: HashMap::new(),
            orphan_errors: HashMap::new(),
            order: Vec::new(),
        }
    }

    pub fn start(&mut self, text: &str) -> bool {
        self.revoke_pending(MSG_TURN_ENDED);
        self.active = true;
        self.halted = false;
        self.cards_emitted = 0;
        self.by_token.clear();
        self.by_request_id.clear();
        self.by_tool_use_id.clear();
        self.observed.clear();
        self.orphan_errors.clear();
        self.order.clear();
        let frame = json!({
            "type": "user",
            "message": {"role": "user", "content": text}
        });
        self.writer.send_json(&frame)
    }

    pub fn handle(&mut self, obj: &Value) -> Result<(), &'static str> {
        if self.halted {
            return Err("protocol_error");
        }
        match obj.get("type").and_then(Value::as_str) {
            Some("control_request") => self.on_control_request(obj),
            Some("control_cancel_request") => self.on_cancel(obj),
            Some("assistant") => self.on_assistant(obj),
            Some("user") => self.on_user(obj)?,
            Some("result") => {
                self.active = false;
                self.revoke_pending(MSG_TURN_ENDED);
                self.writer.close(Duration::from_millis(200));
            }
            _ => {}
        }
        Ok(())
    }

    pub fn decide(&mut self, id: &str, allow: bool) -> bool {
        if !self.active || self.halted || !is_hex_id(id) {
            return false;
        }
        let Some(rec) = self.by_token.get_mut(id) else {
            return false;
        };
        if rec.status != "pending" {
            return false;
        }
        if rec.created_at.elapsed() >= APPROVAL_TIMEOUT {
            let rid = rec.request_id.clone();
            self.send_deny(&rid, MSG_TIMEOUT);
            self.finish_token(id, "denied", MSG_TIMEOUT);
            return false;
        }
        let rid = rec.request_id.clone();
        let tuid = rec.tool_use_id.clone();
        let name = rec.name.clone();
        let input_json = rec.input_json.clone();
        if allow {
            let Ok(parsed_input) = serde_json::from_str::<Value>(&input_json) else {
                self.send_deny(&rid, "参数格式异常，已拒绝。");
                self.finish_token(id, "denied", "参数格式异常，已拒绝。");
                return false;
            };
            let frame = json!({
                "type": "control_response",
                "response": {
                    "subtype": "success",
                    "request_id": rid,
                    "response": {
                        "behavior": "allow",
                        "updatedInput": parsed_input,
                        "toolUseID": tuid
                    }
                }
            });
            if !self.writer.send_json(&frame) {
                self.finish_token(id, "failed", "向工具发送审批结果失败。");
                return false;
            }
            if let Some(r) = self.by_token.get_mut(id) {
                r.allowed = true;
                r.status = "running";
            }
            self.emit_tool(id, &name, "running", &input_json, "");
        } else {
            self.send_deny(&rid, MSG_USER_DENY);
            self.finish_token(id, "denied", MSG_USER_DENY);
        }
        true
    }

    pub fn tick(&mut self) {
        if !self.active || self.halted {
            return;
        }
        let expired: Vec<(String, String)> = self
            .by_token
            .values()
            .filter(|r| r.status == "pending" && r.created_at.elapsed() >= APPROVAL_TIMEOUT)
            .map(|r| (r.token.clone(), r.request_id.clone()))
            .collect();
        for (tok, rid) in expired {
            self.send_deny(&rid, MSG_TIMEOUT);
            self.finish_token(&tok, "denied", MSG_TIMEOUT);
        }
    }

    pub fn detailed_summary(&self) -> Vec<HistoryToolRecord> {
        let mut out = Vec::new();
        for tok in &self.order {
            if let Some(rec) = self.by_token.get(tok)
                && matches!(rec.status, "success" | "failed" | "denied")
            {
                let input = if rec.input_json.is_empty() {
                    None
                } else {
                    Some(truncate_utf8(&rec.input_json, MAX_HISTORY_TOOL_INPUT_BYTES))
                };
                let output = if rec.output.is_empty() {
                    None
                } else {
                    Some(truncate_utf8(&rec.output, MAX_HISTORY_TOOL_OUTPUT_BYTES))
                };
                out.push(HistoryToolRecord {
                    name: rec.name.clone(),
                    status: rec.status.to_string(),
                    input,
                    output,
                });
                if out.len() >= MAX_PER_TURN {
                    break;
                }
            }
        }
        out
    }

    pub fn close(&mut self) {
        self.active = false;
        self.revoke_pending(MSG_CANCEL);
        self.writer.close(Duration::from_millis(150));
    }

    fn send_deny(&self, request_id: &str, message: &str) {
        let frame = json!({
            "type": "control_response",
            "response": {
                "subtype": "success",
                "request_id": request_id,
                "response": {
                    "behavior": "deny",
                    "message": message,
                    "interrupt": false
                }
            }
        });
        let _ = self.writer.send_json(&frame);
    }

    fn revoke_pending(&mut self, msg: &str) {
        let pending: Vec<(String, String)> = self
            .by_token
            .values()
            .filter(|r| r.status == "pending")
            .map(|r| (r.token.clone(), r.request_id.clone()))
            .collect();
        for (tok, rid) in pending {
            self.send_deny(&rid, msg);
            self.finish_token(&tok, "denied", msg);
        }
    }

    fn emit_tool(&self, id: &str, name: &str, status: &str, input: &str, output: &str) {
        let inp = truncate_utf8(input, MAX_TOOL_INPUT_BYTES);
        let mut out = truncate_utf8(output, MAX_TOOL_OUTPUT_BYTES);
        let mut frame = json!({
            "type": "tool",
            "id": id,
            "name": name,
            "status": status,
            "input": inp,
            "output": out,
        });
        while serde_json::to_vec(&frame).map(|b| b.len()).unwrap_or(usize::MAX)
            > MAX_AGENT_EVENT_BYTES
            && !out.is_empty()
        {
            let next_len = out.len() / 2;
            out = truncate_utf8(&out, next_len);
            frame["output"] = Value::String(out.clone());
        }
        (self.emit)(&frame);
    }

    fn finish_token(&mut self, token: &str, status: &'static str, output: &str) {
        let (name, input_json) = if let Some(rec) = self.by_token.get_mut(token) {
            rec.status = status;
            rec.output = truncate_utf8(output, MAX_HISTORY_TOOL_OUTPUT_BYTES);
            (rec.name.clone(), rec.input_json.clone())
        } else {
            return;
        };
        self.emit_tool(token, &name, status, &input_json, output);
    }

    fn on_control_request(&mut self, obj: &Value) {
        let Some(rid) = obj.get("request_id").and_then(Value::as_str) else {
            return;
        };
        if !valid_id_token(rid, 256) {
            return;
        }
        let Some(req) = obj.get("request") else {
            return;
        };
        if req.get("subtype").and_then(Value::as_str) != Some("can_use_tool") {
            return;
        }
        if !self.active {
            self.send_deny(rid, MSG_TURN_ENDED);
            return;
        }
        if let Some(existing_tok) = self.by_request_id.get(rid).cloned() {
            self.send_deny(rid, MSG_DUP);
            if self.by_token.get(&existing_tok).is_some_and(|r| r.status == "pending") {
                self.finish_token(&existing_tok, "denied", MSG_DUP);
            }
            return;
        }
        let tool_name = req.get("tool_name").and_then(Value::as_str).unwrap_or("");
        if !TOOL_NAMES.contains(&tool_name) {
            self.send_deny(rid, "不支持该工具。");
            return;
        }
        let tool_use_id = req.get("toolUseID").and_then(Value::as_str).unwrap_or("");
        if !valid_id_token(tool_use_id, 128) {
            self.send_deny(rid, "工具标识无效。");
            return;
        }
        let Some(input_obj) = req.get("input").and_then(Value::as_object) else {
            self.send_deny(rid, "工具参数格式无效。");
            return;
        };
        let input_json = serde_json::to_string(input_obj).unwrap_or_default();
        if input_json.len() > MAX_TOOL_INPUT_BYTES {
            self.send_deny(rid, "工具参数超过 12 KiB 上限，已拒绝。");
            return;
        }
        if self.cards_emitted >= MAX_PER_TURN {
            self.send_deny(rid, "本轮工具审批次数已达上限。");
            return;
        }
        let tok = fs_safe::random_hex16();
        let denial = if let Some(msg) = tool_input_denial(tool_name, input_obj) {
            Some(msg)
        } else {
            let pending_count = self.by_token.values().filter(|r| r.status == "pending").count();
            (pending_count >= MAX_PENDING).then_some("待审批请求过多，已拒绝。")
        };

        self.cards_emitted += 1;
        self.order.push(tok.clone());
        self.by_request_id.insert(rid.to_string(), tok.clone());
        self.by_tool_use_id
            .insert(tool_use_id.to_string(), tok.clone());

        if let Some(msg) = denial {
            self.by_token.insert(
                tok.clone(),
                ToolRecord {
                    token: tok.clone(),
                    request_id: rid.to_string(),
                    tool_use_id: tool_use_id.to_string(),
                    name: tool_name.to_string(),
                    input_json: input_json.clone(),
                    output: String::new(),
                    status: "denied",
                    allowed: false,
                    created_at: Instant::now(),
                },
            );
            self.send_deny(rid, msg);
            self.emit_tool(&tok, tool_name, "denied", &input_json, msg);
            return;
        }

        if self.auto_read && is_read_only_tool(tool_name) {
            let frame = json!({
                "type": "control_response",
                "response": {
                    "subtype": "success",
                    "request_id": rid,
                    "response": {
                        "behavior": "allow",
                        "updatedInput": Value::Object(input_obj.clone()),
                        "toolUseID": tool_use_id
                    }
                }
            });
            self.by_token.insert(
                tok.clone(),
                ToolRecord {
                    token: tok.clone(),
                    request_id: rid.to_string(),
                    tool_use_id: tool_use_id.to_string(),
                    name: tool_name.to_string(),
                    input_json: input_json.clone(),
                    output: String::new(),
                    status: "running",
                    allowed: true,
                    created_at: Instant::now(),
                },
            );
            if !self.writer.send_json(&frame) {
                self.finish_token(&tok, "failed", "向工具发送审批结果失败。");
            } else {
                self.emit_tool(&tok, tool_name, "running", &input_json, "");
            }
            return;
        }

        self.by_token.insert(
            tok.clone(),
            ToolRecord {
                token: tok.clone(),
                request_id: rid.to_string(),
                tool_use_id: tool_use_id.to_string(),
                name: tool_name.to_string(),
                input_json: input_json.clone(),
                output: String::new(),
                status: "pending",
                allowed: false,
                created_at: Instant::now(),
            },
        );
        self.emit_tool(&tok, tool_name, "pending", &input_json, "");
    }

    fn on_cancel(&mut self, obj: &Value) {
        let Some(rid) = obj.get("request_id").and_then(Value::as_str) else {
            return;
        };
        if let Some(tok) = self.by_request_id.get(rid).cloned()
            && self.by_token.get(&tok).is_some_and(|r| r.status == "pending")
        {
            self.finish_token(&tok, "denied", MSG_CANCEL);
        }
    }

    fn on_assistant(&mut self, obj: &Value) {
        let Some(content) = obj
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(Value::as_array)
        else {
            return;
        };
        for block in content {
            if block.get("type").and_then(Value::as_str) != Some("tool_use") {
                continue;
            }
            let Some(id) = block.get("id").and_then(Value::as_str) else {
                continue;
            };
            let Some(name) = block.get("name").and_then(Value::as_str) else {
                continue;
            };
            if !TOOL_NAMES.contains(&name) || self.by_tool_use_id.contains_key(id) {
                continue;
            }
            let input_json = block
                .get("input")
                .and_then(|v| serde_json::to_string(v).ok())
                .unwrap_or_else(|| "{}".to_string());
            if self.observed.len() < MAX_CACHE {
                self.observed.insert(
                    id.to_string(),
                    ObservedTool {
                        name: name.to_string(),
                        input_json: input_json.clone(),
                    },
                );
            }
            if let Some(err_text) = self.orphan_errors.remove(id) {
                self.notice_failed(id, name, &input_json, &err_text);
            }
        }
    }

    fn notice_failed(&mut self, tuid: &str, name: &str, input_json: &str, err_text: &str) {
        if self.cards_emitted >= MAX_PER_TURN || self.by_tool_use_id.contains_key(tuid) {
            return;
        }
        let tok = fs_safe::random_hex16();
        self.cards_emitted += 1;
        self.order.push(tok.clone());
        self.by_tool_use_id.insert(tuid.to_string(), tok.clone());
        self.by_token.insert(
            tok.clone(),
            ToolRecord {
                token: tok.clone(),
                request_id: String::new(),
                tool_use_id: tuid.to_string(),
                name: name.to_string(),
                input_json: input_json.to_string(),
                output: truncate_utf8(err_text, MAX_HISTORY_TOOL_OUTPUT_BYTES),
                status: "failed",
                allowed: false,
                created_at: Instant::now(),
            },
        );
        self.emit_tool(&tok, name, "failed", input_json, err_text);
    }

    fn on_user(&mut self, obj: &Value) -> Result<(), &'static str> {
        let Some(content) = obj
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(Value::as_array)
        else {
            return Ok(());
        };
        for block in content {
            if block.get("type").and_then(Value::as_str) != Some("tool_result") {
                continue;
            }
            let Some(tuid) = block.get("tool_use_id").and_then(Value::as_str) else {
                continue;
            };
            let is_error = block.get("is_error").and_then(Value::as_bool).unwrap_or(false);
            let text = extract_result_text(block);

            if let Some(tok) = self.by_tool_use_id.get(tuid).cloned() {
                let allowed = self.by_token.get(&tok).is_some_and(|r| r.allowed);
                if !is_error && !allowed {
                    self.halted = true;
                    self.revoke_pending(MSG_HALTED);
                    self.writer.close(Duration::from_millis(50));
                    return Err("unapproved_tool_success");
                }
                let next_status = if is_error { "failed" } else { "success" };
                self.finish_token(&tok, next_status, &text);
            } else if !is_error {
                self.halted = true;
                self.revoke_pending(MSG_HALTED);
                self.writer.close(Duration::from_millis(50));
                return Err("unapproved_tool_success");
            } else if let Some(obs) = self.observed.remove(tuid) {
                self.notice_failed(tuid, &obs.name, &obs.input_json, &text);
            } else if self.orphan_errors.len() < MAX_CACHE {
                self.orphan_errors.insert(tuid.to_string(), text);
            }
        }
        Ok(())
    }
}
