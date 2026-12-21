//! Codex CLI (`codex exec --json`) provider helpers and NDJSON parser.

use goldcage_protocol::{
    MAX_TOOL_INPUT_BYTES, MAX_TOOL_NAME_LEN, MAX_TOOL_OUTPUT_BYTES, valid_effort, valid_model_id,
    valid_tool_name,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};

const CLI_PATH_ENV: &str = "/config/.local/bin:/config/.opencode/bin:/usr/local/bin:/usr/bin:/bin";
const DEFAULT_TOOL_LIMIT: usize = 64;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct CliUsage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_read_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
}

impl CliUsage {
    pub fn is_empty(&self) -> bool {
        self.duration_ms.is_none()
            && self.input_tokens.is_none()
            && self.output_tokens.is_none()
            && self.cache_read_tokens.is_none()
            && self.cost_usd.is_none()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CliToolEvent {
    pub id: String,
    pub name: String,
    pub status: String,
    pub input: String,
    pub output: String,
}

#[derive(Clone, Debug, PartialEq)]
pub enum CodexEvent {
    SessionId(String),
    Delta(String),
    Thinking(String),
    Tool(CliToolEvent),
    Done {
        final_text: Option<String>,
        usage: Option<CliUsage>,
    },
    Error(String),
}

pub(crate) fn valid_cli_sid(s: &str) -> bool {
    let mut b = s.bytes();
    let Some(first) = b.next() else {
        return false;
    };
    first.is_ascii_alphanumeric()
        && s.len() <= 128
        && b.all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

pub(crate) fn deterministic_hex_id(namespace: &str, raw_id: &str) -> String {
    // Two independent 64-bit FNV-1a passes mixed with SplitMix64 -> 32 lowercase hex chars.
    let mut h1: u64 = 0xcbf2_9ce4_8422_2325;
    let mut h2: u64 = 0x9e37_79b9_7f4a_7c15 ^ 0xcbf2_9ce4_8422_2325;
    for b in namespace
        .bytes()
        .chain(std::iter::once(0))
        .chain(raw_id.bytes())
    {
        h1 ^= u64::from(b);
        h1 = h1.wrapping_mul(0x0000_0100_0000_01b3);
        h2 ^= u64::from(b).wrapping_add(0x9e);
        h2 = h2.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h1 = splitmix64(h1);
    h2 = splitmix64(h2 ^ h1.rotate_left(17));
    format!("{h1:016x}{h2:016x}")
}

fn splitmix64(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

pub(crate) fn truncate_utf8(text: &str, max_bytes: usize) -> String {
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

pub(crate) fn sanitize_tool_name(raw: &str, fallback: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(MAX_TOOL_NAME_LEN));
    for ch in raw.chars() {
        if out.len() >= MAX_TOOL_NAME_LEN {
            break;
        }
        if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '.' | ':' | '/' | '-') {
            out.push(ch);
        } else if ch.is_whitespace() {
            out.push('_');
        }
    }
    if valid_tool_name(&out) {
        out
    } else {
        fallback.to_string()
    }
}

pub(crate) fn apply_common_env(cmd: &mut Command, workdir: &Path, home: &Path) {
    cmd.env_clear()
        .env("HOME", home)
        .env("USER", "abc")
        .env("LOGNAME", "abc")
        .env("PATH", CLI_PATH_ENV)
        .env("LANG", "C.UTF-8")
        .env("LC_ALL", "C.UTF-8")
        .env("TERM", "dumb")
        .current_dir(workdir);
    if let Ok(tz) = std::env::var("TZ")
        && !tz.is_empty()
        && tz.len() <= 64
        && tz
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'+' | b'-' | b'/'))
    {
        cmd.env("TZ", tz);
    }
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct CodexRunOptions<'a> {
    pub cli_session_id: Option<&'a str>,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    pub mode: Option<&'a str>,
    pub agent: Option<&'a str>,
    pub with_tools: bool,
    pub prompt_hint: Option<&'a str>,
}

pub(crate) fn sandbox_for_mode(mode: Option<&str>, with_tools: bool) -> &'static str {
    if !with_tools || matches!(mode, Some("read-only") | Some("plan")) {
        "read-only"
    } else if matches!(mode, Some("full-access") | Some("auto")) {
        "danger-full-access"
    } else {
        "workspace-write"
    }
}

pub(crate) fn parse_review_hint(prompt_hint: Option<&str>) -> Option<&str> {
    let trimmed = prompt_hint?.trim();
    if trimmed == "/review" {
        Some("")
    } else if let Some(rest) = trimmed.strip_prefix("/review ") {
        Some(rest.trim())
    } else {
        None
    }
}

pub fn build_command(
    cli_path: &Path,
    workdir: &Path,
    home: &Path,
    cli_session_id: Option<&str>,
    model: Option<&str>,
    with_tools: bool,
) -> Command {
    build_command_with_options(
        cli_path,
        workdir,
        home,
        CodexRunOptions {
            cli_session_id,
            model,
            with_tools,
            ..Default::default()
        },
    )
}

pub fn build_command_with_options(
    cli_path: &Path,
    workdir: &Path,
    home: &Path,
    opts: CodexRunOptions<'_>,
) -> Command {
    let mut cmd = Command::new(cli_path);
    apply_common_env(&mut cmd, workdir, home);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut read_prompt_from_stdin = true;
    if let Some(sid) = opts.cli_session_id.filter(|s| valid_cli_sid(s)) {
        cmd.args(["exec", "resume", sid, "--json", "--skip-git-repo-check"]);
    } else if let Some(extra) = parse_review_hint(opts.prompt_hint) {
        cmd.args(["exec", "review", "--json", "--skip-git-repo-check"]);
        if extra.is_empty() {
            cmd.arg("--uncommitted");
            read_prompt_from_stdin = false;
        }
    } else {
        let sandbox = sandbox_for_mode(opts.mode, opts.with_tools);
        cmd.args([
            "exec",
            "--json",
            "--skip-git-repo-check",
            "--sandbox",
            sandbox,
        ]);
    }
    if let Some(e) = opts.effort.filter(|e| valid_effort(e)) {
        cmd.args(["-c", &format!("model_reasoning_effort=\"{e}\"")]);
    }
    if let Some(m) = opts.model.filter(|m| valid_model_id(m)) {
        cmd.args(["--model", m]);
    }
    if read_prompt_from_stdin {
        cmd.arg("-");
    }
    cmd
}

fn value_to_text(val: &Value) -> String {
    match val {
        Value::String(s) => s.clone(),
        Value::Array(arr) => {
            let mut parts = Vec::new();
            for item in arr {
                match item {
                    Value::String(s) if !s.is_empty() => parts.push(s.as_str()),
                    Value::Object(obj) => {
                        if let Some(t) = obj.get("text").and_then(Value::as_str)
                            && !t.is_empty()
                        {
                            parts.push(t);
                        }
                    }
                    _ => {}
                }
            }
            parts.join("\n")
        }
        Value::Object(obj) => {
            if let Some(t) = obj.get("text").and_then(Value::as_str) {
                t.to_string()
            } else if let Some(c) = obj.get("content") {
                value_to_text(c)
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

fn extract_item_text(item: &Value) -> String {
    if let Some(s) = item.get("text").and_then(Value::as_str) {
        return s.to_string();
    }
    if let Some(content) = item.get("content") {
        let t = value_to_text(content);
        if !t.is_empty() {
            return t;
        }
    }
    String::new()
}

fn extract_reasoning_text(item: &Value) -> String {
    if let Some(s) = item.get("text").and_then(Value::as_str)
        && !s.is_empty()
    {
        return s.to_string();
    }
    if let Some(summary) = item.get("summary") {
        let t = value_to_text(summary);
        if !t.is_empty() {
            return t;
        }
    }
    if let Some(content) = item.get("content") {
        return value_to_text(content);
    }
    String::new()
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

fn map_codex_status(phase: &str, item: &Value, has_error: bool) -> &'static str {
    let raw = item.get("status").and_then(Value::as_str);
    let exit_code = item.get("exit_code").and_then(Value::as_i64);
    if has_error || matches!(raw, Some("failed" | "error" | "declined" | "cancelled")) {
        return "failed";
    }
    if phase == "item.started" || matches!(raw, Some("in_progress" | "running" | "pending")) {
        return "running";
    }
    if matches!(raw, Some("completed" | "success")) || phase == "item.completed" {
        if let Some(code) = exit_code {
            return if code == 0 { "success" } else { "failed" };
        }
        return "success";
    }
    "running"
}

fn extract_error_message(obj: &Value, fallback: &str) -> String {
    if let Some(msg) = obj
        .get("error")
        .and_then(|e| {
            e.get("message")
                .and_then(Value::as_str)
                .or_else(|| e.as_str())
        })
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

fn extract_codex_usage(obj: &Value) -> Option<CliUsage> {
    let u = obj.get("usage");
    let input_tokens = u
        .and_then(|v| v.get("input_tokens"))
        .and_then(Value::as_u64);
    let output_tokens = u
        .and_then(|v| v.get("output_tokens"))
        .and_then(Value::as_u64);
    let cache_read_tokens = u
        .and_then(|v| {
            v.get("cached_input_tokens")
                .or_else(|| v.get("cache_read_input_tokens"))
                .or_else(|| v.get("cache_read_tokens"))
        })
        .and_then(Value::as_u64);
    let duration_ms = obj
        .get("duration_ms")
        .or_else(|| u.and_then(|v| v.get("duration_ms")))
        .and_then(Value::as_u64);
    let cost_usd = obj
        .get("total_cost_usd")
        .or_else(|| obj.get("cost_usd"))
        .or_else(|| u.and_then(|v| v.get("cost_usd")))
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

#[derive(Default)]
pub struct CodexParser {
    session_id: Option<String>,
    text: String,
    thinking: String,
    usage: Option<CliUsage>,
    tools: Vec<CliToolEvent>,
    tool_index: HashMap<String, usize>,
    msg_snapshots: HashMap<String, String>,
    reasoning_snapshots: HashMap<String, String>,
    synthetic_seq: u64,
    finished: bool,
    errored: bool,
}

impl CodexParser {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn parse_line(&mut self, line: &str) -> Vec<CodexEvent> {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }
        let Ok(obj) = serde_json::from_str::<Value>(trimmed) else {
            return Vec::new();
        };
        let Some(kind) = obj.get("type").and_then(Value::as_str) else {
            return Vec::new();
        };

        let mut out = Vec::new();
        match kind {
            "thread.started" => {
                if let Some(sid) = obj.get("thread_id").and_then(Value::as_str)
                    && valid_cli_sid(sid)
                {
                    self.session_id = Some(sid.to_string());
                    out.push(CodexEvent::SessionId(sid.to_string()));
                }
            }
            "item.started" | "item.updated" | "item.completed" => {
                if let Some(item) = obj.get("item") {
                    self.handle_item(kind, item, &mut out);
                }
            }
            "turn.completed" => {
                let usage = extract_codex_usage(&obj);
                if let Some(ref u) = usage {
                    self.usage = Some(u.clone());
                }
                self.finished = true;
                let final_text = (!self.text.is_empty()).then(|| self.text.clone());
                out.push(CodexEvent::Done { final_text, usage });
            }
            "turn.failed" => {
                self.finished = true;
                self.errored = true;
                let msg = extract_error_message(&obj, "Codex turn failed");
                out.push(CodexEvent::Error(msg));
            }
            "error" => {
                self.errored = true;
                let msg = extract_error_message(&obj, "Codex error");
                out.push(CodexEvent::Error(msg));
            }
            _ => {}
        }
        out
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

    #[allow(dead_code)]
    pub fn is_finished(&self) -> bool {
        self.finished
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

    fn diff_snapshot(
        snapshots: &mut HashMap<String, String>,
        key: &str,
        latest: &str,
    ) -> Option<String> {
        if latest.is_empty() {
            return None;
        }
        let prev = snapshots.get(key).map(String::as_str).unwrap_or("");
        if latest == prev {
            return None;
        }
        let delta = if let Some(rest) = latest.strip_prefix(prev) {
            rest.to_string()
        } else {
            latest.to_string()
        };
        snapshots.insert(key.to_string(), latest.to_string());
        (!delta.is_empty()).then_some(delta)
    }

    fn handle_item(&mut self, phase: &str, item: &Value, out: &mut Vec<CodexEvent>) {
        let item_type = item.get("type").and_then(Value::as_str).unwrap_or("");
        let raw_id = item
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                if item_type == "agent_message" {
                    "__agent_message".to_string()
                } else if item_type == "reasoning" {
                    "__reasoning".to_string()
                } else {
                    self.next_synthetic_id(item_type)
                }
            });

        match item_type {
            "agent_message" => {
                let latest = extract_item_text(item);
                if let Some(delta) = Self::diff_snapshot(&mut self.msg_snapshots, &raw_id, &latest)
                {
                    self.text.push_str(&delta);
                    out.push(CodexEvent::Delta(delta));
                }
            }
            "reasoning" => {
                let latest = extract_reasoning_text(item);
                if let Some(delta) =
                    Self::diff_snapshot(&mut self.reasoning_snapshots, &raw_id, &latest)
                {
                    self.thinking.push_str(&delta);
                    out.push(CodexEvent::Thinking(delta));
                }
            }
            "command_execution" => {
                let id = deterministic_hex_id("codex", &raw_id);
                let cmd = item.get("command").and_then(Value::as_str).unwrap_or("");
                let input = if cmd.is_empty() {
                    "{}".to_string()
                } else {
                    truncate_utf8(&json!({"command": cmd}).to_string(), MAX_TOOL_INPUT_BYTES)
                };
                let raw_output = item
                    .get("aggregated_output")
                    .or_else(|| item.get("output"))
                    .map(value_to_text)
                    .unwrap_or_default();
                let output = truncate_utf8(&raw_output, MAX_TOOL_OUTPUT_BYTES);
                let status = map_codex_status(phase, item, false).to_string();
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
            "file_change" => {
                let id = deterministic_hex_id("codex", &raw_id);
                let (raw_input, raw_output) = format_file_changes(item.get("changes"));
                let input = truncate_utf8(&raw_input, MAX_TOOL_INPUT_BYTES);
                let output = truncate_utf8(&raw_output, MAX_TOOL_OUTPUT_BYTES);
                let status = map_codex_status(phase, item, false).to_string();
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
            "mcp_tool_call" => {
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
                let status = map_codex_status(phase, item, has_error).to_string();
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
            "web_search" => {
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
                let status = map_codex_status(phase, item, false).to_string();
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
}

#[cfg(test)]
mod tests {
    use super::*;
    use goldcage_protocol::path::is_hex_id;

    #[test]
    fn builds_new_and_resume_commands() {
        let cmd = build_command(
            Path::new("/usr/local/bin/codex"),
            Path::new("/workspace/code"),
            Path::new("/config"),
            None,
            Some("o4-mini"),
            true,
        );
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            args,
            vec![
                "exec",
                "--json",
                "--skip-git-repo-check",
                "--sandbox",
                "workspace-write",
                "--model",
                "o4-mini",
                "-",
            ]
        );

        let ro = build_command(
            Path::new("/usr/local/bin/codex"),
            Path::new("/workspace/code"),
            Path::new("/config"),
            None,
            None,
            false,
        );
        let ro_args: Vec<String> = ro
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert!(ro_args.contains(&"read-only".to_string()));
        assert!(!ro_args.contains(&"--model".to_string()));

        let res = build_command(
            Path::new("/usr/local/bin/codex"),
            Path::new("/workspace/code"),
            Path::new("/config"),
            Some("thread_abc-123"),
            Some("gpt-5-codex"),
            true,
        );
        let res_args: Vec<String> = res
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            res_args,
            vec![
                "exec",
                "resume",
                "thread_abc-123",
                "--json",
                "--skip-git-repo-check",
                "--model",
                "gpt-5-codex",
                "-",
            ]
        );
    }

    #[test]
    fn parses_full_codex_turn() {
        let mut p = CodexParser::new();

        let ev = p.parse_line(r#"{"type":"thread.started","thread_id":"thr_01abc"}"#);
        assert_eq!(ev, vec![CodexEvent::SessionId("thr_01abc".to_string())]);
        assert_eq!(p.session_id(), Some("thr_01abc"));

        let ev = p.parse_line(
            r#"{"type":"item.completed","item":{"id":"rs_1","type":"reasoning","summary":["Inspecting Cargo.toml"]}}"#,
        );
        assert_eq!(
            ev,
            vec![CodexEvent::Thinking("Inspecting Cargo.toml".to_string())]
        );

        let started = p.parse_line(
            r#"{"type":"item.started","item":{"id":"cmd_1","type":"command_execution","command":"ls -la","status":"in_progress"}}"#,
        );
        assert_eq!(started.len(), 1);
        let cmd_id = match &started[0] {
            CodexEvent::Tool(t) => {
                assert!(is_hex_id(&t.id));
                assert_eq!(t.name, "Bash");
                assert_eq!(t.status, "running");
                assert_eq!(t.input, r#"{"command":"ls -la"}"#);
                t.id.clone()
            }
            other => panic!("unexpected event: {other:?}"),
        };

        let done_cmd = p.parse_line(
            r#"{"type":"item.completed","item":{"id":"cmd_1","type":"command_execution","command":"ls -la","aggregated_output":"Cargo.toml\n","exit_code":0,"status":"completed"}}"#,
        );
        match &done_cmd[0] {
            CodexEvent::Tool(t) => {
                assert_eq!(t.id, cmd_id);
                assert_eq!(t.status, "success");
                assert_eq!(t.output, "Cargo.toml\n");
            }
            other => panic!("unexpected event: {other:?}"),
        }

        let fail_cmd = p.parse_line(
            r#"{"type":"item.completed","item":{"id":"cmd_2","type":"command_execution","command":"false","aggregated_output":"err","exit_code":1,"status":"completed"}}"#,
        );
        match &fail_cmd[0] {
            CodexEvent::Tool(t) => {
                assert_eq!(t.name, "Bash");
                assert_eq!(t.status, "failed");
            }
            other => panic!("unexpected event: {other:?}"),
        }

        let fc = p.parse_line(
            r#"{"type":"item.completed","item":{"id":"fc_1","type":"file_change","status":"completed","changes":[{"path":"src/main.rs","kind":"update"},{"path":"src/new.rs","kind":"add"}]}}"#,
        );
        match &fc[0] {
            CodexEvent::Tool(t) => {
                assert!(is_hex_id(&t.id));
                assert_eq!(t.name, "Edit");
                assert_eq!(t.status, "success");
                assert!(t.output.contains("update src/main.rs"));
                assert!(t.output.contains("add src/new.rs"));
            }
            other => panic!("unexpected event: {other:?}"),
        }

        // Updated then completed should not duplicate message text.
        let m1 = p.parse_line(
            r#"{"type":"item.updated","item":{"id":"msg_1","type":"agent_message","text":"Hello"}}"#,
        );
        assert_eq!(m1, vec![CodexEvent::Delta("Hello".to_string())]);
        let m2 = p.parse_line(
            r#"{"type":"item.updated","item":{"id":"msg_1","type":"agent_message","text":"Hello world"}}"#,
        );
        assert_eq!(m2, vec![CodexEvent::Delta(" world".to_string())]);
        let m3 = p.parse_line(
            r#"{"type":"item.completed","item":{"id":"msg_1","type":"agent_message","text":"Hello world"}}"#,
        );
        assert!(m3.is_empty());

        let done = p.parse_line(
            r#"{"type":"turn.completed","usage":{"input_tokens":120,"cached_input_tokens":40,"output_tokens":35}}"#,
        );
        assert_eq!(
            done,
            vec![CodexEvent::Done {
                final_text: Some("Hello world".to_string()),
                usage: Some(CliUsage {
                    duration_ms: None,
                    input_tokens: Some(120),
                    output_tokens: Some(35),
                    cache_read_tokens: Some(40),
                    cost_usd: None,
                }),
            }]
        );
        assert!(p.is_finished());
        assert_eq!(p.accumulated_text(), "Hello world");
        assert_eq!(p.accumulated_thinking(), "Inspecting Cargo.toml");
        assert_eq!(p.tools().len(), 3);
        assert!(p.finish_on_eof().is_empty());
    }

    #[test]
    fn parses_turn_failed_and_error() {
        let mut p = CodexParser::new();
        let ev = p.parse_line(
            r#"{"type":"turn.failed","error":{"message":"Unauthorized: please sign in"}}"#,
        );
        assert_eq!(
            ev,
            vec![CodexEvent::Error(
                "Unauthorized: please sign in".to_string()
            )]
        );
        assert!(p.is_finished());
        assert!(p.finish_on_eof().is_empty());

        let mut p2 = CodexParser::new();
        let ev2 = p2.parse_line(r#"{"type":"error","message":"Rate limit exceeded"}"#);
        assert_eq!(
            ev2,
            vec![CodexEvent::Error("Rate limit exceeded".to_string())]
        );
        assert!(p2.finish_on_eof().is_empty());
    }

    #[test]
    fn parses_mcp_and_web_search_and_eof_fallback() {
        let mut p = CodexParser::new();
        let mcp = p.parse_line(
            r#"{"type":"item.completed","item":{"id":"m1","type":"mcp_tool_call","server":"fs","tool":"read file","arguments":{"path":"a.rs"},"result":"fn main() {}","status":"completed"}}"#,
        );
        match &mcp[0] {
            CodexEvent::Tool(t) => {
                assert!(is_hex_id(&t.id));
                assert!(valid_tool_name(&t.name));
                assert_eq!(t.name, "mcp.fs/read_file");
                assert_eq!(t.status, "success");
            }
            other => panic!("unexpected event: {other:?}"),
        }

        let ws = p.parse_line(
            r#"{"type":"item.completed","item":{"id":"w1","type":"web_search","query":"rust serde","status":"completed"}}"#,
        );
        match &ws[0] {
            CodexEvent::Tool(t) => {
                assert_eq!(t.name, "web_search");
                assert_eq!(t.status, "success");
            }
            other => panic!("unexpected event: {other:?}"),
        }

        let _ = p.parse_line(
            r#"{"type":"item.completed","item":{"id":"msg_9","type":"agent_message","text":"partial"}}"#,
        );
        let eof = p.finish_on_eof();
        assert_eq!(
            eof,
            vec![CodexEvent::Done {
                final_text: Some("partial".to_string()),
                usage: None,
            }]
        );
    }

    #[test]
    fn builds_command_with_effort_sandbox_modes_and_review() {
        let full = build_command_with_options(
            Path::new("/usr/local/bin/codex"),
            Path::new("/workspace/code"),
            Path::new("/config"),
            CodexRunOptions {
                model: Some("gpt-5-codex"),
                effort: Some("xhigh"),
                mode: Some("full-access"),
                with_tools: true,
                ..Default::default()
            },
        );
        let full_args: Vec<String> = full
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            full_args,
            vec![
                "exec",
                "--json",
                "--skip-git-repo-check",
                "--sandbox",
                "danger-full-access",
                "-c",
                "model_reasoning_effort=\"xhigh\"",
                "--model",
                "gpt-5-codex",
                "-",
            ]
        );

        let plan = build_command_with_options(
            Path::new("/usr/local/bin/codex"),
            Path::new("/workspace/code"),
            Path::new("/config"),
            CodexRunOptions {
                mode: Some("plan"),
                with_tools: true,
                effort: Some("bad effort!"),
                ..Default::default()
            },
        );
        let plan_args: Vec<String> = plan
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            plan_args,
            vec![
                "exec",
                "--json",
                "--skip-git-repo-check",
                "--sandbox",
                "read-only",
                "-",
            ]
        );

        let review_uncommitted = build_command_with_options(
            Path::new("/usr/local/bin/codex"),
            Path::new("/workspace/code"),
            Path::new("/config"),
            CodexRunOptions {
                prompt_hint: Some("/review"),
                with_tools: true,
                ..Default::default()
            },
        );
        let rev_args: Vec<String> = review_uncommitted
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            rev_args,
            vec![
                "exec",
                "review",
                "--json",
                "--skip-git-repo-check",
                "--uncommitted",
            ]
        );

        let review_custom = build_command_with_options(
            Path::new("/usr/local/bin/codex"),
            Path::new("/workspace/code"),
            Path::new("/config"),
            CodexRunOptions {
                prompt_hint: Some("/review check security issues"),
                effort: Some("medium"),
                with_tools: true,
                ..Default::default()
            },
        );
        let rev_custom_args: Vec<String> = review_custom
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            rev_custom_args,
            vec![
                "exec",
                "review",
                "--json",
                "--skip-git-repo-check",
                "-c",
                "model_reasoning_effort=\"medium\"",
                "-",
            ]
        );

        // Resume ignores /review routing and omits --sandbox.
        let resume = build_command_with_options(
            Path::new("/usr/local/bin/codex"),
            Path::new("/workspace/code"),
            Path::new("/config"),
            CodexRunOptions {
                cli_session_id: Some("thr_res1"),
                effort: Some("low"),
                mode: Some("auto"),
                with_tools: true,
                prompt_hint: Some("/review"),
                ..Default::default()
            },
        );
        let res_args: Vec<String> = resume
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            res_args,
            vec![
                "exec",
                "resume",
                "thr_res1",
                "--json",
                "--skip-git-repo-check",
                "-c",
                "model_reasoning_effort=\"low\"",
                "-",
            ]
        );
    }
}
