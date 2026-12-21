//! Antigravity CLI (`agy -p ... --output-format stream-json`) provider helpers and NDJSON parser.

pub use super::codex::{CliToolEvent, CliUsage};

use super::codex::{
    apply_common_env, deterministic_hex_id, sanitize_tool_name, truncate_utf8, valid_cli_sid,
};
use goldcage_protocol::{MAX_TOOL_INPUT_BYTES, MAX_TOOL_OUTPUT_BYTES, valid_model_id};
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;
use std::process::{Command, Stdio};

const DEFAULT_TOOL_LIMIT: usize = 64;

#[derive(Clone, Debug, PartialEq)]
pub enum AntigravityEvent {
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

pub fn build_command(
    cli_path: &Path,
    workdir: &Path,
    home: &Path,
    prompt: &str,
    cli_session_id: Option<&str>,
    model: Option<&str>,
) -> Command {
    let mut cmd = Command::new(cli_path);
    apply_common_env(&mut cmd, workdir, home);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    cmd.args(["-p", prompt, "--output-format", "stream-json"]);
    if let Some(sid) = cli_session_id.filter(|s| valid_cli_sid(s)) {
        cmd.args(["--conversation", sid]);
    }
    if let Some(m) = model.filter(|m| valid_model_id(m)) {
        cmd.args(["--model", m]);
    }
    cmd
}

fn normalize_tool_name(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "read_file" | "read" | "view_file" => "Read".to_string(),
        "edit_file" | "edit" | "replace_file_content" | "multi_replace_file_content" => {
            "Edit".to_string()
        }
        "write_file" | "write" | "create_file" => "Write".to_string(),
        "run_command" | "bash" | "shell" | "execute_command" => "Bash".to_string(),
        "glob" | "find_by_name" | "list_dir" => "Glob".to_string(),
        "grep" | "grep_search" | "search" => "Grep".to_string(),
        _ => sanitize_tool_name(raw, "tool"),
    }
}

fn value_to_string(val: &Value) -> String {
    match val {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => serde_json::to_string(other).unwrap_or_default(),
    }
}

fn extract_str_field<'a>(
    primary: &'a Value,
    nested: Option<&'a Value>,
    keys: &[&str],
) -> Option<&'a str> {
    for k in keys {
        if let Some(s) = primary.get(*k).and_then(Value::as_str) {
            return Some(s);
        }
        if let Some(n) = nested
            && let Some(s) = n.get(*k).and_then(Value::as_str)
        {
            return Some(s);
        }
    }
    None
}

fn extract_value_field<'a>(
    primary: &'a Value,
    nested: Option<&'a Value>,
    keys: &[&str],
) -> Option<&'a Value> {
    for k in keys {
        if let Some(v) = primary.get(*k)
            && !v.is_null()
        {
            return Some(v);
        }
        if let Some(n) = nested
            && let Some(v) = n.get(*k)
            && !v.is_null()
        {
            return Some(v);
        }
    }
    None
}

fn extract_usage(obj: &Value) -> (Option<CliUsage>, Option<u64>) {
    let u = obj.get("usage");
    let input_tokens = u
        .and_then(|v| v.get("input_tokens"))
        .and_then(Value::as_u64);
    let output_tokens = u
        .and_then(|v| v.get("output_tokens"))
        .and_then(Value::as_u64);
    let cache_read_tokens = u
        .and_then(|v| {
            v.get("cache_read_tokens")
                .or_else(|| v.get("cache_read_input_tokens"))
                .or_else(|| v.get("cached_input_tokens"))
        })
        .and_then(Value::as_u64);
    let thinking_tokens = u
        .and_then(|v| v.get("thinking_tokens"))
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
    ((!usage.is_empty()).then_some(usage), thinking_tokens)
}

fn is_error_status(status: Option<&str>) -> bool {
    let Some(s) = status else {
        return false;
    };
    let lower = s.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "error" | "failed" | "failure" | "cancelled" | "canceled"
    ) || lower.contains("err")
        || lower.contains("fail")
}

#[derive(Default)]
pub struct AntigravityParser {
    session_id: Option<String>,
    text: String,
    thinking: String,
    usage: Option<CliUsage>,
    thinking_tokens: Option<u64>,
    tools: Vec<CliToolEvent>,
    tool_index: HashMap<String, usize>,
    synthetic_seq: u64,
    finished: bool,
    errored: bool,
}

impl AntigravityParser {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn parse_line(&mut self, line: &str) -> Vec<AntigravityEvent> {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }
        let Ok(obj) = serde_json::from_str::<Value>(trimmed) else {
            return Vec::new();
        };
        let has_event_key = obj.get("event").is_some();
        let Some(kind) = obj
            .get("event")
            .or_else(|| obj.get("type"))
            .and_then(Value::as_str)
        else {
            return Vec::new();
        };

        let mut out = Vec::new();
        match kind {
            "init" => {
                if let Some(sid) = obj
                    .get("session_id")
                    .or_else(|| obj.get("conversation_id"))
                    .and_then(Value::as_str)
                    && valid_cli_sid(sid)
                {
                    self.session_id = Some(sid.to_string());
                    out.push(AntigravityEvent::SessionId(sid.to_string()));
                }
            }
            "step_update" => {
                self.handle_step_update(&obj, has_event_key, &mut out);
            }
            "result" => {
                self.handle_result(&obj, &mut out);
            }
            "error" => {
                self.errored = true;
                let msg = extract_value_field(&obj, None, &["error", "message"])
                    .map(|v| {
                        v.get("message")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                            .unwrap_or_else(|| value_to_string(v))
                    })
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "Antigravity error".to_string());
                out.push(AntigravityEvent::Error(msg));
            }
            _ => {}
        }
        out
    }

    pub fn finish_on_eof(&mut self) -> Vec<AntigravityEvent> {
        if self.finished || self.errored {
            return Vec::new();
        }
        if !self.text.is_empty() || !self.thinking.is_empty() || !self.tools.is_empty() {
            self.finished = true;
            let final_text = (!self.text.is_empty()).then(|| self.text.clone());
            return vec![AntigravityEvent::Done {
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

    #[allow(dead_code)]
    pub fn thinking_tokens(&self) -> Option<u64> {
        self.thinking_tokens
    }

    #[allow(dead_code)]
    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }

    #[allow(dead_code)]
    pub fn is_finished(&self) -> bool {
        self.finished
    }

    fn record_tool(&mut self, ev: CliToolEvent, out: &mut Vec<AntigravityEvent>) {
        if let Some(&idx) = self.tool_index.get(&ev.id) {
            self.tools[idx] = ev.clone();
        } else if self.tools.len() < DEFAULT_TOOL_LIMIT {
            self.tool_index.insert(ev.id.clone(), self.tools.len());
            self.tools.push(ev.clone());
        }
        out.push(AntigravityEvent::Tool(ev));
    }

    fn handle_step_update(
        &mut self,
        obj: &Value,
        has_event_key: bool,
        out: &mut Vec<AntigravityEvent>,
    ) {
        let nested = obj.get("step");
        let inner_kind = if has_event_key {
            obj.get("type").or_else(|| obj.get("kind"))
        } else {
            obj.get("kind").or_else(|| obj.get("step_type"))
        }
        .or_else(|| nested.and_then(|s| s.get("type").or_else(|| s.get("kind"))))
        .and_then(Value::as_str)
        .unwrap_or("");

        match inner_kind {
            "text" => {
                if let Some(chunk) = extract_str_field(obj, nested, &["content", "text", "data"])
                    && !chunk.is_empty()
                {
                    self.text.push_str(chunk);
                    out.push(AntigravityEvent::Delta(chunk.to_string()));
                }
            }
            "thought" | "thinking" => {
                if let Some(chunk) = extract_str_field(obj, nested, &["content", "text", "data"])
                    && !chunk.is_empty()
                {
                    self.thinking.push_str(chunk);
                    out.push(AntigravityEvent::Thinking(chunk.to_string()));
                }
            }
            "tool_call" => {
                let raw_id =
                    extract_str_field(obj, nested, &["id", "call_id", "tool_call_id", "step_id"])
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(|| {
                            self.synthetic_seq += 1;
                            format!("agy_call_{}", self.synthetic_seq)
                        });
                let id = deterministic_hex_id("antigravity", &raw_id);
                let raw_name = extract_str_field(obj, nested, &["name", "tool_name", "tool"])
                    .unwrap_or("tool");
                let name = normalize_tool_name(raw_name);
                let raw_input = extract_value_field(
                    obj,
                    nested,
                    &["input", "arguments", "args", "parameters", "data"],
                )
                .map(value_to_string)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "{}".to_string());
                let input = truncate_utf8(&raw_input, MAX_TOOL_INPUT_BYTES);
                self.record_tool(
                    CliToolEvent {
                        id,
                        name,
                        status: "running".to_string(),
                        input,
                        output: String::new(),
                    },
                    out,
                );
            }
            "tool_result" => {
                let raw_id =
                    extract_str_field(obj, nested, &["id", "call_id", "tool_call_id", "step_id"])
                        .filter(|s| !s.is_empty());
                let id = if let Some(rid) = raw_id {
                    deterministic_hex_id("antigravity", rid)
                } else if let Some(last_running) =
                    self.tools.iter().rev().find(|t| t.status == "running")
                {
                    last_running.id.clone()
                } else {
                    self.synthetic_seq += 1;
                    deterministic_hex_id("antigravity", &format!("agy_res_{}", self.synthetic_seq))
                };
                let existing = self.tool_index.get(&id).map(|&idx| self.tools[idx].clone());
                let name = extract_str_field(obj, nested, &["name", "tool_name", "tool"])
                    .map(normalize_tool_name)
                    .or_else(|| existing.as_ref().map(|t| t.name.clone()))
                    .unwrap_or_else(|| "tool".to_string());
                let input = existing
                    .as_ref()
                    .map(|t| t.input.clone())
                    .unwrap_or_else(|| "{}".to_string());
                let explicit_err = extract_value_field(obj, nested, &["is_error"])
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let err_val = extract_value_field(obj, nested, &["error"]);
                let status_str = extract_str_field(obj, nested, &["status"]);
                let failed = explicit_err || err_val.is_some() || is_error_status(status_str);
                let status = if failed { "failed" } else { "success" }.to_string();
                let raw_output = err_val
                    .or_else(|| {
                        extract_value_field(
                            obj,
                            nested,
                            &["output", "result", "content", "text", "data"],
                        )
                    })
                    .map(value_to_string)
                    .unwrap_or_default();
                let output = truncate_utf8(&raw_output, MAX_TOOL_OUTPUT_BYTES);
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
            _ => {}
        }
    }

    fn handle_result(&mut self, obj: &Value, out: &mut Vec<AntigravityEvent>) {
        let (usage, thinking_tokens) = extract_usage(obj);
        if let Some(ref u) = usage {
            self.usage = Some(u.clone());
        }
        if thinking_tokens.is_some() {
            self.thinking_tokens = thinking_tokens;
        }
        let status = obj.get("status").and_then(Value::as_str);
        self.finished = true;

        if is_error_status(status) {
            self.errored = true;
            let msg = extract_value_field(obj, None, &["error", "message", "response", "text"])
                .map(|v| {
                    v.get("message")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                        .unwrap_or_else(|| value_to_string(v))
                })
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "Antigravity run failed".to_string());
            out.push(AntigravityEvent::Error(msg));
            return;
        }

        let fallback = extract_value_field(obj, None, &["response", "text", "structured_output"])
            .map(value_to_string)
            .filter(|s| !s.is_empty());
        let final_text = if !self.text.is_empty() {
            Some(self.text.clone())
        } else if let Some(fb) = fallback {
            self.text = fb.clone();
            Some(fb)
        } else {
            None
        };
        out.push(AntigravityEvent::Done { final_text, usage });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use goldcage_protocol::path::is_hex_id;

    #[test]
    fn builds_command_with_optional_conversation_and_model() {
        let cmd = build_command(
            Path::new("/usr/local/bin/agy"),
            Path::new("/workspace/code"),
            Path::new("/config"),
            "Explain this repo",
            Some("conv-123"),
            Some("gemini-2.5-pro"),
        );
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            args,
            vec![
                "-p",
                "Explain this repo",
                "--output-format",
                "stream-json",
                "--conversation",
                "conv-123",
                "--model",
                "gemini-2.5-pro",
            ]
        );

        let bare = build_command(
            Path::new("/usr/local/bin/agy"),
            Path::new("/workspace/code"),
            Path::new("/config"),
            "hi",
            None,
            None,
        );
        let bare_args: Vec<String> = bare
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            bare_args,
            vec!["-p", "hi", "--output-format", "stream-json"]
        );
    }

    #[test]
    fn parses_event_key_stream() {
        let mut p = AntigravityParser::new();

        let ev = p.parse_line(r#"{"event":"init","session_id":"sess_abc-1"}"#);
        assert_eq!(
            ev,
            vec![AntigravityEvent::SessionId("sess_abc-1".to_string())]
        );

        let th =
            p.parse_line(r#"{"event":"step_update","type":"thought","content":"Checking files"}"#);
        assert_eq!(
            th,
            vec![AntigravityEvent::Thinking("Checking files".to_string())]
        );

        let tc = p.parse_line(
            r#"{"event":"step_update","type":"tool_call","id":"call_1","name":"read_file","input":{"path":"Cargo.toml"}}"#,
        );
        let call_id = match &tc[0] {
            AntigravityEvent::Tool(t) => {
                assert!(is_hex_id(&t.id));
                assert_eq!(t.name, "Read");
                assert_eq!(t.status, "running");
                assert_eq!(t.input, r#"{"path":"Cargo.toml"}"#);
                t.id.clone()
            }
            other => panic!("unexpected event: {other:?}"),
        };

        let tr = p.parse_line(
            r#"{"event":"step_update","type":"tool_result","id":"call_1","output":"[package]\nname = \"demo\""}"#,
        );
        match &tr[0] {
            AntigravityEvent::Tool(t) => {
                assert_eq!(t.id, call_id);
                assert_eq!(t.name, "Read");
                assert_eq!(t.status, "success");
                assert!(t.output.contains("[package]"));
            }
            other => panic!("unexpected event: {other:?}"),
        }

        let tx = p.parse_line(r#"{"event":"step_update","type":"text","data":"Done!"}"#);
        assert_eq!(tx, vec![AntigravityEvent::Delta("Done!".to_string())]);

        let res = p.parse_line(
            r#"{"event":"result","status":"SUCCESS","usage":{"input_tokens":50,"output_tokens":20,"cache_read_tokens":10,"thinking_tokens":15}}"#,
        );
        assert_eq!(
            res,
            vec![AntigravityEvent::Done {
                final_text: Some("Done!".to_string()),
                usage: Some(CliUsage {
                    duration_ms: None,
                    input_tokens: Some(50),
                    output_tokens: Some(20),
                    cache_read_tokens: Some(10),
                    cost_usd: None,
                }),
            }]
        );
        assert_eq!(p.thinking_tokens(), Some(15));
        assert!(p.is_finished());
        assert!(p.finish_on_eof().is_empty());
    }

    #[test]
    fn parses_type_key_stream_with_fallback_and_error() {
        let mut p = AntigravityParser::new();
        let tc = p.parse_line(
            r#"{"type":"step_update","kind":"tool_call","call_id":"c9","tool_name":"run_command","args":{"command":"cargo test"}}"#,
        );
        match &tc[0] {
            AntigravityEvent::Tool(t) => {
                assert_eq!(t.name, "Bash");
                assert_eq!(t.status, "running");
            }
            other => panic!("unexpected event: {other:?}"),
        }
        let tr = p.parse_line(
            r#"{"type":"step_update","kind":"tool_result","call_id":"c9","status":"FAILED","output":"exit 1"}"#,
        );
        match &tr[0] {
            AntigravityEvent::Tool(t) => {
                assert_eq!(t.status, "failed");
                assert_eq!(t.output, "exit 1");
            }
            other => panic!("unexpected event: {other:?}"),
        }
        let res = p.parse_line(r#"{"type":"result","response":"fallback text"}"#);
        assert_eq!(
            res,
            vec![AntigravityEvent::Done {
                final_text: Some("fallback text".to_string()),
                usage: None,
            }]
        );

        let mut p_err = AntigravityParser::new();
        let err = p_err.parse_line(r#"{"type":"result","status":"ERROR","error":"auth expired"}"#);
        assert_eq!(
            err,
            vec![AntigravityEvent::Error("auth expired".to_string())]
        );
        assert!(p_err.finish_on_eof().is_empty());
    }

    #[test]
    fn handles_eof_fallback_without_result() {
        let mut p = AntigravityParser::new();
        let _ = p.parse_line(r#"{"event":"step_update","type":"text","text":"partial"}"#);
        assert_eq!(
            p.finish_on_eof(),
            vec![AntigravityEvent::Done {
                final_text: Some("partial".to_string()),
                usage: None,
            }]
        );
    }
}
