//! OpenCode CLI adapter (`opencode run --format json`).

use super::claude::{ANSWER_MAX_BYTES, THINKING_MAX_BYTES};
use super::provider::{
    HistoryTool, TurnOutput, UsageStats, base_env_command, clip_append, deterministic_hex_id,
    emit_chunked_text, emit_tool_frame, normalize_tool_name, truncate_text, valid_cli_sid,
};
use goldcage_protocol::{
    MAX_HISTORY_TOOL_INPUT_BYTES, MAX_HISTORY_TOOL_OUTPUT_BYTES, MAX_HISTORY_TOOLS, valid_agent_id,
    valid_effort, valid_model_id,
};
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;
use std::process::{Command, Stdio};

const OPENCODE_PATH_ENV: &str = "/config/.opencode/bin:/config/.local/bin:/usr/local/bin:/usr/bin:/bin";

#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct OpencodeRunOptions<'a> {
    pub prompt: &'a str,
    pub cli_session_id: Option<&'a str>,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    pub mode: Option<&'a str>,
    pub agent: Option<&'a str>,
    pub with_tools: bool,
}

pub(crate) fn build_command(
    cli_path: &Path,
    workdir: &Path,
    home: &Path,
    prompt: &str,
    cli_session_id: Option<&str>,
    model: Option<&str>,
) -> Command {
    build_command_with_options(
        cli_path,
        workdir,
        home,
        OpencodeRunOptions {
            prompt,
            cli_session_id,
            model,
            with_tools: true,
            ..Default::default()
        },
    )
}

pub(crate) fn build_command_with_options(
    cli_path: &Path,
    workdir: &Path,
    home: &Path,
    opts: OpencodeRunOptions<'_>,
) -> Command {
    let mut cmd = base_env_command(cli_path, workdir, home, OPENCODE_PATH_ENV);
    cmd.stdin(Stdio::null());
    cmd.args(["run", "--format", "json", "--thinking"]);
    if let Some(sid) = opts.cli_session_id
        && valid_cli_sid(sid)
    {
        cmd.args(["--session", sid]);
    }
    if let Some(m) = opts.model
        && valid_model_id(m)
    {
        if let Some(e) = opts.effort
            && valid_effort(e)
            && !m.contains('#')
        {
            let composed = format!("{m}#{e}");
            if valid_model_id(&composed) {
                cmd.args(["--model", &composed]);
            } else {
                cmd.args(["--model", m]);
            }
        } else {
            cmd.args(["--model", m]);
        }
    }
    if let Some(a) = opts.agent
        && valid_agent_id(a)
    {
        cmd.args(["--agent", a]);
    } else if !opts.with_tools || matches!(opts.mode, Some("plan") | Some("read-only")) {
        cmd.args(["--agent", "plan"]);
    } else if opts.mode == Some("build") {
        cmd.args(["--agent", "build"]);
    }
    if opts.with_tools && matches!(opts.mode, Some("auto") | Some("full-access")) {
        cmd.arg("--auto");
    }
    cmd.arg(opts.prompt);
    cmd
}

struct ToolAccum {
    name: String,
    status: &'static str,
    input: String,
    output: String,
}

pub(crate) struct OpencodeParser {
    session_id: Option<String>,
    text_streamed: String,
    text_bytes: usize,
    text_parts: HashMap<String, String>,
    thinking_streamed: String,
    thinking_bytes: usize,
    thinking_parts: HashMap<String, String>,
    tools: HashMap<String, ToolAccum>,
    tool_order: Vec<String>,
    tool_seq: u64,
    input_tokens: u64,
    output_tokens: u64,
    cache_read_tokens: u64,
    has_tokens: bool,
    cost_usd: f64,
    has_cost: bool,
    error: Option<String>,
}

fn map_tool_status(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "completed" | "success" | "succeeded" | "done" => "success",
        "error" | "failed" => "failed",
        "denied" => "denied",
        "pending" => "pending",
        _ => "running",
    }
}

fn value_to_compact_string(val: Option<&Value>) -> String {
    match val {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(other) => serde_json::to_string(other).unwrap_or_default(),
    }
}

fn extract_error_message(obj: &Value) -> String {
    if let Some(err) = obj.get("error") {
        if let Some(s) = err.as_str() {
            return s.to_string();
        }
        if let Some(s) = err
            .get("data")
            .and_then(|d| d.get("message"))
            .and_then(Value::as_str)
        {
            return s.to_string();
        }
        if let Some(s) = err.get("message").and_then(Value::as_str) {
            return s.to_string();
        }
        if let Some(s) = err.get("name").and_then(Value::as_str) {
            return s.to_string();
        }
    }
    obj.get("message")
        .and_then(Value::as_str)
        .unwrap_or("opencode error")
        .to_string()
}

impl OpencodeParser {
    pub(crate) fn new() -> Self {
        Self {
            session_id: None,
            text_streamed: String::new(),
            text_bytes: 0,
            text_parts: HashMap::new(),
            thinking_streamed: String::new(),
            thinking_bytes: 0,
            thinking_parts: HashMap::new(),
            tools: HashMap::new(),
            tool_order: Vec::new(),
            tool_seq: 0,
            input_tokens: 0,
            output_tokens: 0,
            cache_read_tokens: 0,
            has_tokens: false,
            cost_usd: 0.0,
            has_cost: false,
            error: None,
        }
    }

    pub(crate) fn handle_line(&mut self, line: &str, emit: &dyn Fn(&Value)) {
        let Ok(obj) = serde_json::from_str::<Value>(line) else {
            return;
        };
        if !obj.is_object() {
            return;
        }
        if let Some(sid) = obj.get("sessionID").and_then(Value::as_str)
            && valid_cli_sid(sid)
        {
            self.session_id = Some(sid.to_string());
        }
        match obj.get("type").and_then(Value::as_str) {
            Some("text") => self.on_text(&obj, emit),
            Some("reasoning") => self.on_reasoning(&obj, emit),
            Some("tool_use") => self.on_tool_use(&obj, emit),
            Some("step_finish") => self.on_step_finish(&obj),
            Some("error") => {
                let msg = extract_error_message(&obj);
                if !msg.is_empty() {
                    self.error = Some(msg);
                }
            }
            _ => {}
        }
    }

    fn on_text(&mut self, obj: &Value, emit: &dyn Fn(&Value)) {
        let Some(part) = obj.get("part") else {
            return;
        };
        let Some(raw) = part.get("text").and_then(Value::as_str) else {
            return;
        };
        if raw.is_empty() {
            return;
        }
        let delta = if let Some(pid) = part.get("id").and_then(Value::as_str) {
            if let Some(prev) = self.text_parts.get(pid) {
                if raw == prev {
                    return;
                }
                let slice = if raw.starts_with(prev.as_str()) {
                    raw[prev.len()..].to_string()
                } else {
                    raw.to_string()
                };
                self.text_parts.insert(pid.to_string(), raw.to_string());
                slice
            } else {
                self.text_parts.insert(pid.to_string(), raw.to_string());
                raw.to_string()
            }
        } else if !self.text_streamed.is_empty() && raw.starts_with(&self.text_streamed) {
            if raw.len() == self.text_streamed.len() {
                return;
            }
            raw[self.text_streamed.len()..].to_string()
        } else {
            raw.to_string()
        };
        if let Some(clipped) = clip_append(
            &mut self.text_streamed,
            &mut self.text_bytes,
            ANSWER_MAX_BYTES,
            &delta,
        ) {
            emit_chunked_text(emit, "delta", &clipped);
        }
    }

    fn on_reasoning(&mut self, obj: &Value, emit: &dyn Fn(&Value)) {
        let Some(part) = obj.get("part") else {
            return;
        };
        let Some(raw) = part.get("text").and_then(Value::as_str) else {
            return;
        };
        if raw.is_empty() {
            return;
        }
        let delta = if let Some(pid) = part.get("id").and_then(Value::as_str) {
            if let Some(prev) = self.thinking_parts.get(pid) {
                if raw == prev {
                    return;
                }
                let slice = if raw.starts_with(prev.as_str()) {
                    raw[prev.len()..].to_string()
                } else {
                    raw.to_string()
                };
                self.thinking_parts.insert(pid.to_string(), raw.to_string());
                slice
            } else {
                self.thinking_parts.insert(pid.to_string(), raw.to_string());
                raw.to_string()
            }
        } else if !self.thinking_streamed.is_empty() && raw.starts_with(&self.thinking_streamed) {
            if raw.len() == self.thinking_streamed.len() {
                return;
            }
            raw[self.thinking_streamed.len()..].to_string()
        } else {
            raw.to_string()
        };
        if let Some(clipped) = clip_append(
            &mut self.thinking_streamed,
            &mut self.thinking_bytes,
            THINKING_MAX_BYTES,
            &delta,
        ) {
            emit_chunked_text(emit, "thinking", &clipped);
        }
    }

    fn on_tool_use(&mut self, obj: &Value, emit: &dyn Fn(&Value)) {
        let Some(part) = obj.get("part") else {
            return;
        };
        let call_key = part
            .get("callID")
            .or_else(|| part.get("id"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                self.tool_seq += 1;
                format!("opencode-tool-{}", self.tool_seq)
            });
        let id = deterministic_hex_id(&call_key);
        let raw_name = part
            .get("tool")
            .or_else(|| part.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("Tool");
        let name = normalize_tool_name(raw_name);
        let state = part.get("state");
        let status = state
            .and_then(|s| s.get("status"))
            .and_then(Value::as_str)
            .map(map_tool_status)
            .unwrap_or("running");
        let input = value_to_compact_string(state.and_then(|s| s.get("input")));
        let output = {
            let out = value_to_compact_string(state.and_then(|s| s.get("output")));
            if !out.is_empty() {
                out
            } else {
                value_to_compact_string(state.and_then(|s| s.get("error")))
            }
        };

        let entry = self.tools.entry(id.clone()).or_insert_with(|| {
            self.tool_order.push(id.clone());
            ToolAccum {
                name: name.clone(),
                status,
                input: String::new(),
                output: String::new(),
            }
        });
        entry.name = name.clone();
        entry.status = status;
        if !input.is_empty() {
            entry.input = input.clone();
        }
        if !output.is_empty() {
            entry.output = output.clone();
        }
        let emit_inp = if !input.is_empty() {
            input.as_str()
        } else {
            entry.input.as_str()
        };
        let emit_out = if !output.is_empty() {
            output.as_str()
        } else {
            entry.output.as_str()
        };
        emit_tool_frame(emit, &id, &name, status, emit_inp, emit_out);
    }

    fn on_step_finish(&mut self, obj: &Value) {
        let Some(part) = obj.get("part") else {
            return;
        };
        if let Some(tokens) = part.get("tokens") {
            if let Some(v) = tokens.get("input").and_then(Value::as_u64) {
                self.input_tokens = self.input_tokens.saturating_add(v);
                self.has_tokens = true;
            }
            if let Some(v) = tokens.get("output").and_then(Value::as_u64) {
                self.output_tokens = self.output_tokens.saturating_add(v);
                self.has_tokens = true;
            }
            if let Some(v) = tokens
                .get("cache")
                .and_then(|c| c.get("read"))
                .and_then(Value::as_u64)
            {
                self.cache_read_tokens = self.cache_read_tokens.saturating_add(v);
                self.has_tokens = true;
            }
        }
        if let Some(cost) = part.get("cost").and_then(Value::as_f64)
            && cost.is_finite()
            && cost >= 0.0
        {
            self.cost_usd += cost;
            self.has_cost = true;
        }
    }

    pub(crate) fn finish_on_eof(self, _emit: &dyn Fn(&Value)) -> TurnOutput {
        let mut tools = Vec::new();
        for id in &self.tool_order {
            if let Some(rec) = self.tools.get(id)
                && matches!(rec.status, "success" | "failed" | "denied")
            {
                let input = (!rec.input.is_empty()).then(|| {
                    truncate_text(&rec.input, MAX_HISTORY_TOOL_INPUT_BYTES, "…（已截断）")
                });
                let output = (!rec.output.is_empty()).then(|| {
                    truncate_text(&rec.output, MAX_HISTORY_TOOL_OUTPUT_BYTES, "…（已截断）")
                });
                tools.push(HistoryTool {
                    name: rec.name.clone(),
                    status: rec.status.to_string(),
                    input,
                    output,
                });
                if tools.len() >= MAX_HISTORY_TOOLS {
                    break;
                }
            }
        }
        let usage = if self.has_tokens || self.has_cost {
            let stats = UsageStats {
                duration_ms: None,
                input_tokens: self.has_tokens.then_some(self.input_tokens),
                output_tokens: self.has_tokens.then_some(self.output_tokens),
                cache_read_tokens: (self.has_tokens && self.cache_read_tokens > 0)
                    .then_some(self.cache_read_tokens),
                cost_usd: self.has_cost.then_some(self.cost_usd),
            };
            (!stats.is_empty()).then_some(stats)
        } else {
            None
        };
        TurnOutput {
            text: self.text_streamed,
            thinking: self.thinking_streamed,
            tools,
            usage,
            session_id: self.session_id,
            error: self.error,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn parses_opencode_ndjson_stream() {
        let events = RefCell::new(Vec::<Value>::new());
        let emit = |v: &Value| events.borrow_mut().push(v.clone());
        let mut parser = OpencodeParser::new();

        let lines = [
            r#"{"type":"step_start","sessionID":"ses_abc123","part":{"type":"step-start"}}"#,
            r#"{"type":"reasoning","sessionID":"ses_abc123","part":{"id":"r1","text":"thinking step 1"}}"#,
            r#"{"type":"reasoning","sessionID":"ses_abc123","part":{"id":"r1","text":"thinking step 1, step 2"}}"#,
            r#"{"type":"tool_use","sessionID":"ses_abc123","part":{"callID":"call_1","tool":"read_file","state":{"status":"running","input":{"path":"a.rs"}}}}"#,
            r#"{"type":"tool_use","sessionID":"ses_abc123","part":{"callID":"call_1","tool":"read_file","state":{"status":"completed","input":{"path":"a.rs"},"output":"fn main() {}"}}}"#,
            r#"{"type":"tool_use","sessionID":"ses_abc123","part":{"callID":"call_2","tool":"bash","state":{"status":"error","input":{"command":"false"},"output":"exit 1"}}}"#,
            r#"{"type":"text","sessionID":"ses_abc123","part":{"id":"t1","text":"Hello"}}"#,
            r#"{"type":"text","sessionID":"ses_abc123","part":{"id":"t1","text":"Hello"}}"#,
            r#"{"type":"text","sessionID":"ses_abc123","part":{"id":"t1","text":"Hello, world!"}}"#,
            r#"{"type":"step_finish","sessionID":"ses_abc123","part":{"cost":0.005,"tokens":{"input":100,"output":40,"cache":{"read":25}}}}"#,
            r#"{"type":"step_finish","sessionID":"ses_abc123","part":{"cost":0.003,"tokens":{"input":50,"output":10,"cache":{"read":5}}}}"#,
        ];
        for line in lines {
            parser.handle_line(line, &emit);
        }
        let out = parser.finish_on_eof(&emit);

        assert_eq!(out.session_id.as_deref(), Some("ses_abc123"));
        assert_eq!(out.thinking, "thinking step 1, step 2");
        assert_eq!(out.text, "Hello, world!");
        assert!(out.error.is_none());
        assert_eq!(out.tools.len(), 2);
        assert_eq!(out.tools[0].name, "Read");
        assert_eq!(out.tools[0].status, "success");
        assert_eq!(out.tools[0].output.as_deref(), Some("fn main() {}"));
        assert_eq!(out.tools[1].name, "Bash");
        assert_eq!(out.tools[1].status, "failed");
        assert_eq!(out.tools[1].output.as_deref(), Some("exit 1"));

        let usage = out.usage.expect("expected usage");
        assert_eq!(usage.input_tokens, Some(150));
        assert_eq!(usage.output_tokens, Some(50));
        assert_eq!(usage.cache_read_tokens, Some(30));
        assert!((usage.cost_usd.unwrap() - 0.008).abs() < 1e-9);

        let evs = events.borrow();
        let deltas: String = evs
            .iter()
            .filter(|e| e["type"] == "delta")
            .filter_map(|e| e["text"].as_str())
            .collect();
        assert_eq!(deltas, "Hello, world!");
        let thinkings: String = evs
            .iter()
            .filter(|e| e["type"] == "thinking")
            .filter_map(|e| e["text"].as_str())
            .collect();
        assert_eq!(thinkings, "thinking step 1, step 2");
    }

    #[test]
    fn captures_error_event() {
        let events = RefCell::new(Vec::<Value>::new());
        let emit = |v: &Value| events.borrow_mut().push(v.clone());
        let mut parser = OpencodeParser::new();

        parser.handle_line(
            r#"{"type":"error","sessionID":"ses_err1","error":{"name":"AuthError","data":{"message":"401 unauthorized"}}}"#,
            &emit,
        );
        let out = parser.finish_on_eof(&emit);
        assert_eq!(out.session_id.as_deref(), Some("ses_err1"));
        assert_eq!(out.error.as_deref(), Some("401 unauthorized"));
    }

    #[test]
    fn builds_command_with_optional_flags() {
        let cmd = build_command(
            Path::new("/usr/local/bin/opencode"),
            Path::new("/workspace"),
            Path::new("/config"),
            "fix the bug",
            Some("ses_123"),
            Some("anthropic/claude-sonnet-4"),
        );
        let args: Vec<_> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().to_string())
            .collect();
        assert_eq!(
            args,
            vec![
                "run",
                "--format",
                "json",
                "--thinking",
                "--session",
                "ses_123",
                "--model",
                "anthropic/claude-sonnet-4",
                "fix the bug",
            ]
        );
    }

    #[test]
    fn builds_command_with_effort_variant_agent_and_mode() {
        let cmd = build_command_with_options(
            Path::new("/usr/local/bin/opencode"),
            Path::new("/workspace"),
            Path::new("/config"),
            OpencodeRunOptions {
                prompt: "plan refactor",
                cli_session_id: Some("ses_opt1"),
                model: Some("openai/gpt-5"),
                effort: Some("high"),
                mode: Some("plan"),
                agent: None,
                with_tools: true,
            },
        );
        let args: Vec<_> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().to_string())
            .collect();
        assert_eq!(
            args,
            vec![
                "run",
                "--format",
                "json",
                "--thinking",
                "--session",
                "ses_opt1",
                "--model",
                "openai/gpt-5#high",
                "--agent",
                "plan",
                "plan refactor",
            ]
        );

        let cmd_existing_variant = build_command_with_options(
            Path::new("/usr/local/bin/opencode"),
            Path::new("/workspace"),
            Path::new("/config"),
            OpencodeRunOptions {
                prompt: "auto fix",
                model: Some("openai/gpt-5#low"),
                effort: Some("high"),
                mode: Some("auto"),
                with_tools: true,
                ..Default::default()
            },
        );
        let args2: Vec<_> = cmd_existing_variant
            .get_args()
            .map(|a| a.to_string_lossy().to_string())
            .collect();
        assert_eq!(
            args2,
            vec![
                "run",
                "--format",
                "json",
                "--thinking",
                "--model",
                "openai/gpt-5#low",
                "--auto",
                "auto fix",
            ]
        );

        let cmd_explicit_agent = build_command_with_options(
            Path::new("/usr/local/bin/opencode"),
            Path::new("/workspace"),
            Path::new("/config"),
            OpencodeRunOptions {
                prompt: "review",
                mode: Some("plan"),
                agent: Some("custom/reviewer"),
                with_tools: false,
                ..Default::default()
            },
        );
        let args3: Vec<_> = cmd_explicit_agent
            .get_args()
            .map(|a| a.to_string_lossy().to_string())
            .collect();
        assert_eq!(
            args3,
            vec![
                "run",
                "--format",
                "json",
                "--thinking",
                "--agent",
                "custom/reviewer",
                "review",
            ]
        );

        let cmd_build = build_command_with_options(
            Path::new("/usr/local/bin/opencode"),
            Path::new("/workspace"),
            Path::new("/config"),
            OpencodeRunOptions {
                prompt: "build it",
                mode: Some("build"),
                with_tools: true,
                ..Default::default()
            },
        );
        let args4: Vec<_> = cmd_build
            .get_args()
            .map(|a| a.to_string_lossy().to_string())
            .collect();
        assert_eq!(
            args4,
            vec![
                "run",
                "--format",
                "json",
                "--thinking",
                "--agent",
                "build",
                "build it",
            ]
        );
    }

    #[test]
    fn rejects_invalid_options_and_forces_plan_without_tools() {
        let cmd = build_command_with_options(
            Path::new("/usr/local/bin/opencode"),
            Path::new("/workspace"),
            Path::new("/config"),
            OpencodeRunOptions {
                prompt: "hello",
                model: Some("bad model!"),
                effort: Some("bad effort"),
                agent: Some("-flag"),
                mode: Some("full-access"),
                with_tools: false,
                ..Default::default()
            },
        );
        let args: Vec<_> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().to_string())
            .collect();
        assert_eq!(
            args,
            vec![
                "run",
                "--format",
                "json",
                "--thinking",
                "--agent",
                "plan",
                "hello",
            ]
        );
    }
}
