//! Stage 3 Codex `app-server --stdio` JSON-RPC 2.0 bridge with clean fallback.

use super::codex::{
    CliToolEvent, CliUsage, CodexEvent, CodexRunOptions, apply_common_env, deterministic_hex_id,
    sandbox_for_mode, sanitize_tool_name, truncate_utf8, valid_cli_sid,
};
use goldcage_protocol::{
    MAX_TOOL_INPUT_BYTES, MAX_TOOL_OUTPUT_BYTES, valid_effort, valid_model_id,
};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::io::AsRawFd;
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

const PROBE_TIMEOUT: Duration = Duration::from_millis(2500);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_HANDSHAKE_LINE_BYTES: usize = 512 * 1024;
const DEFAULT_TOOL_LIMIT: usize = 64;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CodexAppServerModel {
    pub id: String,
    pub label: String,
    pub efforts: Vec<String>,
    pub default_effort: Option<String>,
    pub is_default: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CodexAppServerEntry {
    pub id: String,
    pub label: String,
    pub description: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CodexAppServerCatalog {
    pub models: Vec<CodexAppServerModel>,
    pub skills: Vec<CodexAppServerEntry>,
    pub mcp_servers: Vec<CodexAppServerEntry>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum AppServerAction {
    Events(Vec<CodexEvent>),
    NeedApprovalReply {
        tool_id: String,
        events: Vec<CodexEvent>,
    },
    Ignore,
}

fn kill_child_group(child: &mut Child) {
    let pid = child.id() as i32;
    if pid > 0 {
        unsafe {
            libc::kill(-pid, libc::SIGKILL);
        }
    }
    let _ = child.wait();
}

fn write_jsonrpc_line(stdin: &mut ChildStdin, payload: &Value) -> Result<(), String> {
    let mut line = serde_json::to_vec(payload)
        .map_err(|e| format!("failed to serialize JSON-RPC message: {e}"))?;
    line.push(b'\n');
    stdin
        .write_all(&line)
        .map_err(|e| format!("failed to write JSON-RPC line: {e}"))?;
    stdin
        .flush()
        .map_err(|e| format!("failed to flush JSON-RPC stdin: {e}"))
}

fn read_line_with_deadline(stdout: &mut ChildStdout, deadline: Instant) -> Result<String, String> {
    let fd = stdout.as_raw_fd();
    let mut buf = Vec::with_capacity(256);
    let mut byte = [0u8; 1];
    loop {
        let now = Instant::now();
        if now >= deadline {
            return Err("codex app-server handshake timed out".to_string());
        }
        let rem_ms = deadline
            .duration_since(now)
            .as_millis()
            .clamp(1, i32::MAX as u128) as i32;
        let mut pfd = libc::pollfd {
            fd,
            events: libc::POLLIN,
            revents: 0,
        };
        let rc = unsafe { libc::poll(&mut pfd, 1, rem_ms) };
        if rc < 0 {
            let err = std::io::Error::last_os_error();
            if err.kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            return Err(format!("poll failed: {err}"));
        }
        if rc == 0 {
            return Err("codex app-server handshake timed out".to_string());
        }
        let n = stdout
            .read(&mut byte)
            .map_err(|e| format!("codex app-server stdout read failed: {e}"))?;
        if n == 0 {
            return Err("codex app-server closed stdout unexpectedly".to_string());
        }
        if byte[0] == b'\n' {
            break;
        }
        if buf.len() >= MAX_HANDSHAKE_LINE_BYTES {
            return Err("codex app-server handshake line exceeded limit".to_string());
        }
        buf.push(byte[0]);
    }
    String::from_utf8(buf).map_err(|_| "codex app-server sent non-UTF-8 line".to_string())
}

fn non_empty_str(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn parse_models_result(result: &Value) -> Vec<CodexAppServerModel> {
    let mut out = Vec::new();
    let arr_val = result
        .get("data")
        .or_else(|| result.get("models"))
        .unwrap_or(result);
    let Some(arr) = arr_val.as_array() else {
        return out;
    };
    for item in arr {
        let id = non_empty_str(item.get("model")).or_else(|| non_empty_str(item.get("id")));
        let Some(id) = id else {
            continue;
        };
        if !valid_model_id(&id) {
            continue;
        }
        let label = non_empty_str(item.get("displayName"))
            .or_else(|| non_empty_str(item.get("name")))
            .unwrap_or_else(|| id.clone());
        let mut efforts = Vec::new();
        if let Some(ev) = item
            .get("supportedReasoningEfforts")
            .or_else(|| item.get("efforts"))
            .and_then(Value::as_array)
        {
            for e in ev {
                let raw = e
                    .as_str()
                    .or_else(|| e.get("reasoningEffort").and_then(Value::as_str))
                    .or_else(|| e.get("id").and_then(Value::as_str));
                if let Some(s) = raw
                    && valid_effort(s)
                {
                    efforts.push(s.to_string());
                }
            }
        }
        let default_effort = non_empty_str(item.get("defaultReasoningEffort"))
            .filter(|e| valid_effort(e));
        let is_default = item
            .get("isDefault")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        out.push(CodexAppServerModel {
            id,
            label,
            efforts,
            default_effort,
            is_default,
        });
    }
    out
}

fn parse_entries_result(result: &Value, keys: &[&str]) -> Vec<CodexAppServerEntry> {
    let mut out = Vec::new();
    let mut arr_val = result;
    for k in keys {
        if let Some(v) = result.get(*k) {
            arr_val = v;
            break;
        }
    }
    let Some(arr) = arr_val.as_array() else {
        return out;
    };
    for item in arr {
        // Codex skills/list may nest under `{ skills: [...] }` per cwd entry.
        if let Some(nested) = item.get("skills").and_then(Value::as_array) {
            for s in nested {
                if let Some(id) = non_empty_str(s.get("name")).or_else(|| non_empty_str(s.get("id")))
                {
                    let label = non_empty_str(s.get("displayName")).unwrap_or_else(|| id.clone());
                    let description = non_empty_str(s.get("description"));
                    out.push(CodexAppServerEntry {
                        id,
                        label,
                        description,
                    });
                }
            }
            continue;
        }
        let Some(id) = non_empty_str(item.get("name")).or_else(|| non_empty_str(item.get("id")))
        else {
            continue;
        };
        let label = non_empty_str(item.get("displayName"))
            .or_else(|| non_empty_str(item.get("title")))
            .unwrap_or_else(|| id.clone());
        let description = non_empty_str(item.get("description"));
        out.push(CodexAppServerEntry {
            id,
            label,
            description,
        });
    }
    out
}

fn id_matches(val: &Value, target: u64) -> bool {
    val.get("id").and_then(Value::as_u64) == Some(target)
}

pub fn probe_codex_app_server_catalog(
    cli_path: &Path,
    workdir: &Path,
    home: &Path,
) -> Option<CodexAppServerCatalog> {
    let mut cmd = Command::new(cli_path);
    apply_common_env(&mut cmd, workdir, home);
    cmd.args(["app-server", "--stdio"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let mut child = cmd.spawn().ok()?;
    let mut stdin = child.stdin.take()?;
    let stdout = child.stdout.take()?;

    let (tx, rx) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            match line {
                Ok(l) => {
                    if tx.send(l).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });

    let deadline = Instant::now() + PROBE_TIMEOUT;
    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "clientInfo": {
                "name": "farhaven",
                "title": "FarHaven",
                "version": "0.1.0",
            }
        }
    });
    if write_jsonrpc_line(&mut stdin, &init_req).is_err() {
        kill_child_group(&mut child);
        return None;
    }

    let init_ok = loop {
        let now = Instant::now();
        if now >= deadline {
            break false;
        }
        let Ok(line) = rx.recv_timeout(deadline.duration_since(now)) else {
            break false;
        };
        let Ok(obj) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if id_matches(&obj, 1) {
            break obj.get("error").is_none() && obj.get("result").is_some();
        }
    };
    if !init_ok {
        kill_child_group(&mut child);
        return None;
    }

    let _ = write_jsonrpc_line(
        &mut stdin,
        &json!({"jsonrpc": "2.0", "method": "initialized", "params": {}}),
    );
    let _ = write_jsonrpc_line(
        &mut stdin,
        &json!({"jsonrpc": "2.0", "id": 2, "method": "model/list", "params": {}}),
    );
    let _ = write_jsonrpc_line(
        &mut stdin,
        &json!({"jsonrpc": "2.0", "id": 3, "method": "skills/list", "params": {}}),
    );
    let _ = write_jsonrpc_line(
        &mut stdin,
        &json!({"jsonrpc": "2.0", "id": 4, "method": "mcpServer/list", "params": {}}),
    );

    let mut catalog = CodexAppServerCatalog::default();
    let mut got_models = false;
    let mut got_skills = false;
    let mut got_mcp = false;
    let mut any_ok = false;

    while !(got_models && got_skills && got_mcp) {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        let Ok(line) = rx.recv_timeout(deadline.duration_since(now)) else {
            break;
        };
        let Ok(obj) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if id_matches(&obj, 2) {
            got_models = true;
            if let Some(res) = obj.get("result") {
                any_ok = true;
                catalog.models = parse_models_result(res);
            }
        } else if id_matches(&obj, 3) {
            got_skills = true;
            if let Some(res) = obj.get("result") {
                any_ok = true;
                catalog.skills = parse_entries_result(res, &["data", "skills"]);
            }
        } else if id_matches(&obj, 4) {
            got_mcp = true;
            if let Some(res) = obj.get("result") {
                any_ok = true;
                catalog.mcp_servers =
                    parse_entries_result(res, &["data", "mcpServers", "servers"]);
            }
        }
    }

    drop(stdin);
    kill_child_group(&mut child);
    any_ok.then_some(catalog)
}

fn value_to_text(val: &Value) -> String {
    match val {
        Value::String(s) => s.clone(),
        Value::Array(arr) => arr
            .iter()
            .filter_map(|item| match item {
                Value::String(s) if !s.is_empty() => Some(s.as_str()),
                Value::Object(obj) => obj.get("text").and_then(Value::as_str),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Object(obj) => {
            if let Some(t) = obj.get("text").and_then(Value::as_str) {
                t.to_string()
            } else if let Some(m) = obj.get("message").and_then(Value::as_str) {
                m.to_string()
            } else {
                serde_json::to_string(val).unwrap_or_default()
            }
        }
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn format_file_changes(changes: Option<&Value>) -> (String, String) {
    let mut lines = Vec::new();
    let mut paths = Vec::new();
    if let Some(Value::Array(arr)) = changes {
        for entry in arr {
            match entry {
                Value::String(path) if !path.is_empty() => {
                    paths.push(path.clone());
                    lines.push(format!("change {path}"));
                }
                Value::Object(obj) => {
                    let path = obj.get("path").and_then(Value::as_str).unwrap_or("");
                    if path.is_empty() {
                        continue;
                    }
                    let kind = obj.get("kind").and_then(Value::as_str).unwrap_or("update");
                    paths.push(path.to_string());
                    lines.push(format!("{kind} {path}"));
                }
                _ => {}
            }
        }
    }
    let summary = lines.join("\n");
    let input = if paths.is_empty() {
        "{}".to_string()
    } else {
        json!({"files": paths}).to_string()
    };
    (input, summary)
}

fn extract_usage(params: &Value) -> Option<CliUsage> {
    let turn = params.get("turn");
    let u = turn
        .and_then(|t| t.get("usage"))
        .or_else(|| params.get("usage"))
        .or_else(|| params.get("tokenUsage").and_then(|t| t.get("total")))
        .or_else(|| params.get("tokenUsage"));
    let input_tokens = u
        .and_then(|v| v.get("inputTokens").or_else(|| v.get("input_tokens")))
        .and_then(Value::as_u64);
    let output_tokens = u
        .and_then(|v| v.get("outputTokens").or_else(|| v.get("output_tokens")))
        .and_then(Value::as_u64);
    let cache_read_tokens = u
        .and_then(|v| {
            v.get("cachedInputTokens")
                .or_else(|| v.get("cached_input_tokens"))
                .or_else(|| v.get("cacheReadTokens"))
                .or_else(|| v.get("cache_read_tokens"))
        })
        .and_then(Value::as_u64);
    let duration_ms = turn
        .and_then(|t| t.get("durationMs").or_else(|| t.get("duration_ms")))
        .or_else(|| params.get("durationMs").or_else(|| params.get("duration_ms")))
        .and_then(Value::as_u64);
    let cost_usd = turn
        .and_then(|t| t.get("costUsd").or_else(|| t.get("cost_usd")))
        .or_else(|| params.get("costUsd").or_else(|| params.get("cost_usd")))
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v >= 0.0);
    let usage = CliUsage {
        duration_ms,
        input_tokens,
        output_tokens,
        cache_read_tokens,
        cost_usd,
    };
    (!usage.is_empty()).then_some(usage)
}

fn extract_rpc_error(obj: &Value, fallback: &str) -> String {
    if let Some(msg) = obj
        .get("error")
        .and_then(|e| e.get("message").and_then(Value::as_str).or_else(|| e.as_str()))
        .filter(|s| !s.trim().is_empty())
    {
        return msg.to_string();
    }
    if let Some(msg) = obj
        .get("message")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
    {
        return msg.to_string();
    }
    fallback.to_string()
}

fn map_item_status(method: &str, item: &Value, has_error: bool) -> &'static str {
    let raw = item.get("status").and_then(Value::as_str);
    let exit_code = item
        .get("exitCode")
        .or_else(|| item.get("exit_code"))
        .and_then(Value::as_i64);
    if has_error || matches!(raw, Some("failed" | "error" | "declined" | "cancelled")) {
        return "failed";
    }
    if method == "item/started" || matches!(raw, Some("inProgress" | "in_progress" | "running" | "pending")) {
        return "running";
    }
    if matches!(raw, Some("completed" | "success")) || method == "item/completed" {
        if let Some(code) = exit_code {
            return if code == 0 { "success" } else { "failed" };
        }
        return "success";
    }
    "running"
}

pub struct CodexAppServerParser {
    init_req_id: Option<u64>,
    thread_req_id: Option<u64>,
    turn_req_id: Option<u64>,
    session_id: Option<String>,
    turn_id: Option<String>,
    text: String,
    thinking: String,
    usage: Option<CliUsage>,
    tools: Vec<CliToolEvent>,
    tool_index: HashMap<String, usize>,
    pending_approvals: HashMap<String, Value>,
    synthetic_seq: u64,
    finished: bool,
    errored: bool,
}

impl Default for CodexAppServerParser {
    fn default() -> Self {
        Self::new()
    }
}

impl CodexAppServerParser {
    pub fn new() -> Self {
        Self {
            init_req_id: None,
            thread_req_id: None,
            turn_req_id: None,
            session_id: None,
            turn_id: None,
            text: String::new(),
            thinking: String::new(),
            usage: None,
            tools: Vec::new(),
            tool_index: HashMap::new(),
            pending_approvals: HashMap::new(),
            synthetic_seq: 0,
            finished: false,
            errored: false,
        }
    }

    pub fn set_request_ids(&mut self, init_id: Option<u64>, thread_id: Option<u64>, turn_id: Option<u64>) {
        self.init_req_id = init_id;
        self.thread_req_id = thread_id;
        self.turn_req_id = turn_id;
    }

    pub fn parse_action(&mut self, line: &str) -> AppServerAction {
        let before_pending = self.pending_approvals.len();
        let events = self.parse_line(line);
        if events.is_empty() {
            return AppServerAction::Ignore;
        }
        if self.pending_approvals.len() > before_pending
            && let Some(CodexEvent::Tool(t)) = events.iter().find(|e| matches!(e, CodexEvent::Tool(t) if t.status == "pending"))
        {
            return AppServerAction::NeedApprovalReply {
                tool_id: t.id.clone(),
                events,
            };
        }
        AppServerAction::Events(events)
    }

    pub fn parse_line(&mut self, line: &str) -> Vec<CodexEvent> {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }
        let Ok(obj) = serde_json::from_str::<Value>(trimmed) else {
            return Vec::new();
        };
        if !obj.is_object() {
            return Vec::new();
        }

        let mut out = Vec::new();
        if let Some(method) = obj.get("method").and_then(Value::as_str) {
            let params = obj.get("params").unwrap_or(&Value::Null);
            let req_id = obj.get("id").cloned();
            self.handle_method(method, req_id, params, &mut out);
        } else if let Some(id) = obj.get("id").and_then(Value::as_u64) {
            self.handle_response(id, &obj, &mut out);
        }
        out
    }

    fn handle_response(&mut self, id: u64, obj: &Value, out: &mut Vec<CodexEvent>) {
        let is_init = self.init_req_id == Some(id);
        let is_thread = self.thread_req_id == Some(id);
        let is_turn = self.turn_req_id == Some(id);
        if !(is_init || is_thread || is_turn) {
            return;
        }
        if obj.get("error").is_some() {
            self.errored = true;
            self.finished = true;
            let msg = extract_rpc_error(obj, "codex app-server request failed");
            out.push(CodexEvent::Error(msg));
            return;
        }
        let Some(result) = obj.get("result") else {
            return;
        };
        if is_thread {
            let sid = result
                .get("thread")
                .and_then(|t| t.get("id"))
                .or_else(|| result.get("threadId"))
                .or_else(|| result.get("id"))
                .and_then(Value::as_str);
            if let Some(sid) = sid
                && valid_cli_sid(sid)
            {
                self.session_id = Some(sid.to_string());
                out.push(CodexEvent::SessionId(sid.to_string()));
            }
        } else if is_turn {
            let tid = result
                .get("turn")
                .and_then(|t| t.get("id"))
                .or_else(|| result.get("turnId"))
                .or_else(|| result.get("id"))
                .and_then(Value::as_str);
            if let Some(tid) = tid
                && !tid.is_empty()
            {
                self.turn_id = Some(tid.to_string());
            }
        }
    }

    fn handle_method(
        &mut self,
        method: &str,
        req_id: Option<Value>,
        params: &Value,
        out: &mut Vec<CodexEvent>,
    ) {
        match method {
            "item/agentMessage/delta" => {
                if let Some(delta) = params
                    .get("delta")
                    .or_else(|| params.get("text"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    self.text.push_str(delta);
                    out.push(CodexEvent::Delta(delta.to_string()));
                }
            }
            "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
                if let Some(delta) = params
                    .get("delta")
                    .or_else(|| params.get("text"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    self.thinking.push_str(delta);
                    out.push(CodexEvent::Thinking(delta.to_string()));
                }
            }
            "item/started" | "item/completed" => {
                if let Some(item) = params.get("item") {
                    self.handle_item(method, item, out);
                }
            }
            "item/commandExecution/requestApproval" => {
                if let Some(id_val) = req_id {
                    self.handle_approval_request(id_val, params, "Bash", out);
                }
            }
            "item/fileChange/requestApproval" => {
                if let Some(id_val) = req_id {
                    self.handle_approval_request(id_val, params, "Edit", out);
                }
            }
            "turn/completed" => {
                let status = params
                    .get("turn")
                    .and_then(|t| t.get("status"))
                    .or_else(|| params.get("status"))
                    .and_then(Value::as_str)
                    .unwrap_or("completed");
                if status == "failed" || status == "error" {
                    self.finished = true;
                    self.errored = true;
                    let err_obj = params.get("turn").unwrap_or(params);
                    let msg = extract_rpc_error(err_obj, "Codex turn failed");
                    out.push(CodexEvent::Error(msg));
                } else {
                    let usage = extract_usage(params);
                    if let Some(ref u) = usage {
                        self.usage = Some(u.clone());
                    }
                    self.finished = true;
                    let final_text = (!self.text.is_empty()).then(|| self.text.clone());
                    out.push(CodexEvent::Done { final_text, usage });
                }
            }
            "error" => {
                self.errored = true;
                let msg = extract_rpc_error(params, "Codex app-server error");
                out.push(CodexEvent::Error(msg));
            }
            _ => {}
        }
    }

    fn next_synthetic_id(&mut self, prefix: &str) -> String {
        self.synthetic_seq += 1;
        format!("{prefix}_{}", self.synthetic_seq)
    }

    fn record_tool(&mut self, ev: CliToolEvent, out: &mut Vec<CodexEvent>) {
        if let Some(&idx) = self.tool_index.get(&ev.id) {
            self.tools[idx] = ev.clone();
        } else if self.tools.len() < DEFAULT_TOOL_LIMIT {
            self.tool_index.insert(ev.id.clone(), self.tools.len());
            self.tools.push(ev.clone());
        }
        out.push(CodexEvent::Tool(ev));
    }

    fn handle_approval_request(
        &mut self,
        req_id: Value,
        params: &Value,
        tool_name: &str,
        out: &mut Vec<CodexEvent>,
    ) {
        let raw_id = params
            .get("itemId")
            .or_else(|| params.get("callId"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| self.next_synthetic_id("approval"));
        let id = deterministic_hex_id("codex", &raw_id);
        let input = if tool_name == "Bash" {
            let cmd = params.get("command").and_then(Value::as_str).unwrap_or("");
            if cmd.is_empty() {
                params
                    .get("reason")
                    .map(|r| json!({"reason": r}).to_string())
                    .unwrap_or_else(|| "{}".to_string())
            } else {
                truncate_utf8(&json!({"command": cmd}).to_string(), MAX_TOOL_INPUT_BYTES)
            }
        } else {
            let (raw_in, _) = format_file_changes(params.get("changes"));
            if raw_in != "{}" {
                truncate_utf8(&raw_in, MAX_TOOL_INPUT_BYTES)
            } else {
                truncate_utf8(&serde_json::to_string(params).unwrap_or_else(|_| "{}".to_string()), MAX_TOOL_INPUT_BYTES)
            }
        };
        let output = params
            .get("reason")
            .and_then(Value::as_str)
            .map(|r| truncate_utf8(r, MAX_TOOL_OUTPUT_BYTES))
            .unwrap_or_default();
        self.pending_approvals.insert(id.clone(), req_id);
        self.record_tool(
            CliToolEvent {
                id,
                name: tool_name.to_string(),
                status: "pending".to_string(),
                input,
                output,
            },
            out,
        );
    }

    fn handle_item(&mut self, method: &str, item: &Value, out: &mut Vec<CodexEvent>) {
        let item_type = item.get("type").and_then(Value::as_str).unwrap_or("");
        let raw_id = item
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| self.next_synthetic_id(item_type));

        match item_type {
            "commandExecution" | "command_execution" => {
                let id = deterministic_hex_id("codex", &raw_id);
                let cmd = item.get("command").and_then(Value::as_str).unwrap_or("");
                let input = if cmd.is_empty() {
                    "{}".to_string()
                } else {
                    truncate_utf8(&json!({"command": cmd}).to_string(), MAX_TOOL_INPUT_BYTES)
                };
                let raw_output = item
                    .get("aggregatedOutput")
                    .or_else(|| item.get("aggregated_output"))
                    .or_else(|| item.get("output"))
                    .map(value_to_text)
                    .unwrap_or_default();
                let output = truncate_utf8(&raw_output, MAX_TOOL_OUTPUT_BYTES);
                let status = map_item_status(method, item, false).to_string();
                self.record_tool(
                    CliToolEvent {
                        id,
                        name: "Bash".to_string(),
                        status,
                        input,
                        output,
                    },
                    out,
                );
            }
            "fileChange" | "file_change" => {
                let id = deterministic_hex_id("codex", &raw_id);
                let (raw_input, raw_output) = format_file_changes(item.get("changes"));
                let input = truncate_utf8(&raw_input, MAX_TOOL_INPUT_BYTES);
                let output = truncate_utf8(&raw_output, MAX_TOOL_OUTPUT_BYTES);
                let status = map_item_status(method, item, false).to_string();
                self.record_tool(
                    CliToolEvent {
                        id,
                        name: "Edit".to_string(),
                        status,
                        input,
                        output,
                    },
                    out,
                );
            }
            "mcpToolCall" | "mcp_tool_call" => {
                let id = deterministic_hex_id("codex", &raw_id);
                let server = item.get("server").and_then(Value::as_str).unwrap_or("");
                let tool = item
                    .get("tool")
                    .or_else(|| item.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("tool");
                let raw_name = if server.is_empty() {
                    format!("mcp.{tool}")
                } else {
                    format!("mcp.{server}/{tool}")
                };
                let name = sanitize_tool_name(&raw_name, "mcp_tool");
                let raw_input = item
                    .get("arguments")
                    .or_else(|| item.get("input"))
                    .map(|v| serde_json::to_string(v).unwrap_or_default())
                    .unwrap_or_else(|| "{}".to_string());
                let input = truncate_utf8(&raw_input, MAX_TOOL_INPUT_BYTES);
                let err_val = item.get("error").filter(|v| !v.is_null());
                let has_error = err_val.is_some();
                let raw_output = err_val
                    .or_else(|| item.get("result"))
                    .or_else(|| item.get("output"))
                    .map(value_to_text)
                    .unwrap_or_default();
                let output = truncate_utf8(&raw_output, MAX_TOOL_OUTPUT_BYTES);
                let status = map_item_status(method, item, has_error).to_string();
                self.record_tool(
                    CliToolEvent {
                        id,
                        name,
                        status,
                        input,
                        output,
                    },
                    out,
                );
            }
            "webSearch" | "web_search" => {
                let id = deterministic_hex_id("codex", &raw_id);
                let query = item.get("query").and_then(Value::as_str).unwrap_or("");
                let input = if query.is_empty() {
                    "{}".to_string()
                } else {
                    truncate_utf8(&json!({"query": query}).to_string(), MAX_TOOL_INPUT_BYTES)
                };
                let raw_output = item
                    .get("result")
                    .or_else(|| item.get("output"))
                    .map(value_to_text)
                    .unwrap_or_default();
                let output = truncate_utf8(&raw_output, MAX_TOOL_OUTPUT_BYTES);
                let status = map_item_status(method, item, false).to_string();
                self.record_tool(
                    CliToolEvent {
                        id,
                        name: "web_search".to_string(),
                        status,
                        input,
                        output,
                    },
                    out,
                );
            }
            _ => {}
        }
    }

    pub fn take_approval_response(&mut self, tool_id: &str, allow: bool) -> Option<String> {
        let req_id = self.pending_approvals.remove(tool_id)?;
        let decision = if allow { "accept" } else { "decline" };
        let resp = json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "decision": decision,
            },
        });
        serde_json::to_string(&resp).ok()
    }

    pub fn finish_on_eof(&mut self) -> Vec<CodexEvent> {
        if self.finished || self.errored {
            return Vec::new();
        }
        if !self.text.is_empty() || !self.thinking.is_empty() || !self.tools.is_empty() {
            self.finished = true;
            let final_text = (!self.text.is_empty()).then(|| self.text.clone());
            return vec![CodexEvent::Done {
                final_text,
                usage: self.usage.clone(),
            }];
        }
        Vec::new()
    }

    pub fn accumulated_text(&self) -> &str {
        &self.text
    }

    pub fn accumulated_thinking(&self) -> &str {
        &self.thinking
    }

    pub fn tools(&self) -> &[CliToolEvent] {
        &self.tools
    }

    pub fn usage(&self) -> Option<&CliUsage> {
        self.usage.as_ref()
    }

    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }

    pub fn turn_id(&self) -> Option<&str> {
        self.turn_id.as_deref()
    }

    pub fn is_finished(&self) -> bool {
        self.finished
    }
}

fn approval_policy_for_mode(mode: Option<&str>, with_tools: bool) -> &'static str {
    if !with_tools || matches!(mode, Some("read-only") | Some("plan")) {
        "untrusted"
    } else if matches!(mode, Some("full-access") | Some("auto")) {
        "never"
    } else {
        "on-request"
    }
}

pub struct CodexAppServerTurn {
    stdin: Option<ChildStdin>,
    parser: CodexAppServerParser,
    next_id: u64,
    early_events: Vec<CodexEvent>,
}

impl CodexAppServerTurn {
    pub fn start(
        cli_path: &Path,
        workdir: &Path,
        home: &Path,
        prompt: &str,
        opts: CodexRunOptions<'_>,
    ) -> Result<
        (
            Child,
            CodexAppServerTurn,
            std::process::ChildStdout,
            std::process::ChildStderr,
        ),
        String,
    > {
        let mut cmd = Command::new(cli_path);
        apply_common_env(&mut cmd, workdir, home);
        cmd.args(["app-server", "--stdio"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to spawn codex app-server: {e}"))?;
        let (Some(mut stdin), Some(mut stdout), Some(stderr)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            kill_child_group(&mut child);
            return Err("codex app-server stdio pipes missing".to_string());
        };

        let mut parser = CodexAppServerParser::new();
        parser.set_request_ids(Some(1), Some(2), Some(3));
        let deadline = Instant::now() + HANDSHAKE_TIMEOUT;

        let init_req = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "clientInfo": {
                    "name": "farhaven",
                    "title": "FarHaven",
                    "version": "0.1.0",
                }
            }
        });
        if let Err(err) = write_jsonrpc_line(&mut stdin, &init_req) {
            kill_child_group(&mut child);
            return Err(err);
        }

        // Wait for initialize response.
        loop {
            let line = match read_line_with_deadline(&mut stdout, deadline) {
                Ok(l) => l,
                Err(err) => {
                    kill_child_group(&mut child);
                    return Err(err);
                }
            };
            let Ok(obj) = serde_json::from_str::<Value>(&line) else {
                kill_child_group(&mut child);
                return Err("codex app-server sent invalid JSON during handshake".to_string());
            };
            if id_matches(&obj, 1) {
                if obj.get("error").is_some() || obj.get("result").is_none() {
                    kill_child_group(&mut child);
                    return Err(extract_rpc_error(&obj, "codex app-server initialize rejected"));
                }
                break;
            }
        }

        if let Err(err) = write_jsonrpc_line(
            &mut stdin,
            &json!({"jsonrpc": "2.0", "method": "initialized", "params": {}}),
        ) {
            kill_child_group(&mut child);
            return Err(err);
        }

        let sandbox = sandbox_for_mode(opts.mode, opts.with_tools);
        let approval_policy = approval_policy_for_mode(opts.mode, opts.with_tools);
        let mut thread_params = json!({
            "cwd": workdir.to_string_lossy(),
            "sandbox": sandbox,
            "approvalPolicy": approval_policy,
        });
        if let Some(m) = opts.model.filter(|m| valid_model_id(m)) {
            thread_params["model"] = Value::String(m.to_string());
        }
        let thread_method = if let Some(sid) = opts.cli_session_id.filter(|s| valid_cli_sid(s)) {
            thread_params["threadId"] = Value::String(sid.to_string());
            "thread/resume"
        } else {
            "thread/start"
        };
        let thread_req = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": thread_method,
            "params": thread_params,
        });
        if let Err(err) = write_jsonrpc_line(&mut stdin, &thread_req) {
            kill_child_group(&mut child);
            return Err(err);
        }

        let mut early_events = Vec::new();
        let thread_deadline = Instant::now() + HANDSHAKE_TIMEOUT;
        loop {
            let line = match read_line_with_deadline(&mut stdout, thread_deadline) {
                Ok(l) => l,
                Err(err) => {
                    kill_child_group(&mut child);
                    return Err(err);
                }
            };
            let evs = parser.parse_line(&line);
            if evs.iter().any(|e| matches!(e, CodexEvent::Error(_))) && parser.session_id().is_none()
            {
                let msg = evs
                    .into_iter()
                    .find_map(|e| match e {
                        CodexEvent::Error(m) => Some(m),
                        _ => None,
                    })
                    .unwrap_or_else(|| "codex thread start failed".to_string());
                kill_child_group(&mut child);
                return Err(msg);
            }
            early_events.extend(evs);
            if parser.session_id().is_some() {
                break;
            }
        }

        let thread_id = parser
            .session_id()
            .ok_or_else(|| "codex app-server did not return threadId".to_string())?
            .to_string();
        let mut turn_params = json!({
            "threadId": thread_id,
            "input": [{ "type": "text", "text": prompt }],
        });
        if let Some(m) = opts.model.filter(|m| valid_model_id(m)) {
            turn_params["model"] = Value::String(m.to_string());
        }
        if let Some(e) = opts.effort.filter(|e| valid_effort(e)) {
            turn_params["effort"] = Value::String(e.to_string());
        }
        let turn_req = json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "turn/start",
            "params": turn_params,
        });
        if let Err(err) = write_jsonrpc_line(&mut stdin, &turn_req) {
            kill_child_group(&mut child);
            return Err(err);
        }

        let turn = CodexAppServerTurn {
            stdin: Some(stdin),
            parser,
            next_id: 4,
            early_events,
        };
        Ok((child, turn, stdout, stderr))
    }

    pub fn take_early_events(&mut self) -> Vec<CodexEvent> {
        std::mem::take(&mut self.early_events)
    }

    pub fn handle_line(&mut self, line: &str) -> Vec<CodexEvent> {
        self.parser.parse_line(line)
    }

    pub fn finish_on_eof(&mut self) -> Vec<CodexEvent> {
        self.parser.finish_on_eof()
    }

    pub fn decide(&mut self, tool_id: &str, allow: bool) -> bool {
        let Some(reply) = self.parser.take_approval_response(tool_id, allow) else {
            return false;
        };
        let Some(stdin) = self.stdin.as_mut() else {
            return false;
        };
        let line = format!("{reply}\n");
        stdin.write_all(line.as_bytes()).is_ok() && stdin.flush().is_ok()
    }

    pub fn cancel(&mut self) {
        if let (Some(stdin), Some(thread_id), Some(turn_id)) = (
            self.stdin.as_mut(),
            self.parser.session_id().map(str::to_string),
            self.parser.turn_id().map(str::to_string),
        ) {
            let id = self.next_id;
            self.next_id += 1;
            let _ = write_jsonrpc_line(
                stdin,
                &json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "method": "turn/interrupt",
                    "params": {
                        "threadId": thread_id,
                        "turnId": turn_id,
                    },
                }),
            );
        }
        self.stdin.take();
    }

    pub fn accumulated_text(&self) -> &str {
        self.parser.accumulated_text()
    }

    pub fn accumulated_thinking(&self) -> &str {
        self.parser.accumulated_thinking()
    }

    pub fn tools(&self) -> &[CliToolEvent] {
        self.parser.tools()
    }

    pub fn usage(&self) -> Option<&CliUsage> {
        self.parser.usage()
    }

    pub fn session_id(&self) -> Option<&str> {
        self.parser.session_id()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use goldcage_protocol::path::is_hex_id;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn parses_deltas_reasoning_tools_approvals_and_turn_completion() {
        let mut p = CodexAppServerParser::new();
        p.set_request_ids(Some(1), Some(2), Some(3));

        let sid_ev = p.parse_line(
            r#"{"jsonrpc":"2.0","id":2,"result":{"thread":{"id":"thr_app1"}}}"#,
        );
        assert_eq!(sid_ev, vec![CodexEvent::SessionId("thr_app1".to_string())]);
        assert_eq!(p.session_id(), Some("thr_app1"));

        assert!(
            p.parse_line(r#"{"jsonrpc":"2.0","id":3,"result":{"turn":{"id":"turn_42"}}}"#)
                .is_empty()
        );
        assert_eq!(p.turn_id(), Some("turn_42"));

        let th = p.parse_line(
            r#"{"jsonrpc":"2.0","method":"item/reasoning/summaryTextDelta","params":{"delta":"thinking..."}}"#,
        );
        assert_eq!(th, vec![CodexEvent::Thinking("thinking...".to_string())]);

        let d1 = p.parse_line(
            r#"{"jsonrpc":"2.0","method":"item/agentMessage/delta","params":{"delta":"Hello "}}"#,
        );
        let d2 = p.parse_line(
            r#"{"jsonrpc":"2.0","method":"item/agentMessage/delta","params":{"delta":"Codex"}}"#,
        );
        assert_eq!(d1, vec![CodexEvent::Delta("Hello ".to_string())]);
        assert_eq!(d2, vec![CodexEvent::Delta("Codex".to_string())]);

        let approval_action = p.parse_action(
            r#"{"jsonrpc":"2.0","id":99,"method":"item/commandExecution/requestApproval","params":{"itemId":"cmd_a1","command":"cargo test","reason":"run tests"}}"#,
        );
        let tool_id = match approval_action {
            AppServerAction::NeedApprovalReply { tool_id, events } => {
                assert!(is_hex_id(&tool_id));
                match &events[0] {
                    CodexEvent::Tool(t) => {
                        assert_eq!(t.name, "Bash");
                        assert_eq!(t.status, "pending");
                    }
                    other => panic!("unexpected event: {other:?}"),
                }
                tool_id
            }
            other => panic!("expected approval action, got {other:?}"),
        };

        let accept_raw = p.take_approval_response(&tool_id, true).expect("approval reply");
        let accept: Value = serde_json::from_str(&accept_raw).unwrap();
        assert_eq!(accept["jsonrpc"], "2.0");
        assert_eq!(accept["id"], 99);
        assert_eq!(accept["result"]["decision"], "accept");
        assert!(p.take_approval_response(&tool_id, false).is_none());

        let fc_ev = p.parse_line(
            r#"{"jsonrpc":"2.0","method":"item/completed","params":{"item":{"id":"fc_1","type":"fileChange","status":"completed","changes":[{"path":"src/lib.rs","kind":"update"}]}}}"#,
        );
        match &fc_ev[0] {
            CodexEvent::Tool(t) => {
                assert_eq!(t.name, "Edit");
                assert_eq!(t.status, "success");
            }
            other => panic!("unexpected event: {other:?}"),
        }

        let done = p.parse_line(
            r#"{"jsonrpc":"2.0","method":"turn/completed","params":{"turn":{"status":"completed","usage":{"inputTokens":200,"cachedInputTokens":50,"outputTokens":40}}}}"#,
        );
        assert_eq!(
            done,
            vec![CodexEvent::Done {
                final_text: Some("Hello Codex".to_string()),
                usage: Some(CliUsage {
                    duration_ms: None,
                    input_tokens: Some(200),
                    output_tokens: Some(40),
                    cache_read_tokens: Some(50),
                    cost_usd: None,
                }),
            }]
        );
        assert!(p.is_finished());
    }

    #[test]
    fn encodes_decline_and_handles_failed_turn_and_error() {
        let mut p = CodexAppServerParser::new();
        p.set_request_ids(Some(1), Some(2), Some(3));
        let evs = p.parse_line(
            r#"{"jsonrpc":"2.0","id":"req-7","method":"item/fileChange/requestApproval","params":{"itemId":"fc_9","changes":[{"path":"a.rs","kind":"delete"}]}}"#,
        );
        let tid = match &evs[0] {
            CodexEvent::Tool(t) => t.id.clone(),
            other => panic!("unexpected: {other:?}"),
        };
        let raw = p.take_approval_response(&tid, false).unwrap();
        let val: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(val["id"], "req-7");
        assert_eq!(val["result"]["decision"], "decline");

        let fail = p.parse_line(
            r#"{"jsonrpc":"2.0","method":"turn/completed","params":{"turn":{"status":"failed","error":{"message":"sandbox denied"}}}}"#,
        );
        assert_eq!(fail, vec![CodexEvent::Error("sandbox denied".to_string())]);
        assert!(p.is_finished());
    }

    #[test]
    fn start_falls_back_cleanly_on_bad_handshake() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("fake_codex");
        std::fs::write(&script, "#!/bin/sh\necho 'not valid json'\nexit 0\n").unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let res = CodexAppServerTurn::start(
            &script,
            dir.path(),
            dir.path(),
            "hello",
            CodexRunOptions {
                with_tools: true,
                ..Default::default()
            },
        );
        assert!(res.is_err());

        let err_script = dir.path().join("fake_codex_err");
        std::fs::write(
            &err_script,
            "#!/bin/sh\nread line\necho '{\"jsonrpc\":\"2.0\",\"id\":1,\"error\":{\"code\":-32601,\"message\":\"unsupported\"}}'\n",
        )
        .unwrap();
        std::fs::set_permissions(&err_script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let res2 = CodexAppServerTurn::start(
            &err_script,
            dir.path(),
            dir.path(),
            "hello",
            CodexRunOptions::default(),
        );
        assert!(res2.is_err());
    }
}
