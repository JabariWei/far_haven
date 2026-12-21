//! Claude Code CLI adapter preserving interactive tool approvals and stream-json behavior.

use super::provider::{
    HistoryTool, TurnOutput, UsageStats, base_env_command, classify_error_message, clip_append,
    emit_chunked_text, valid_cli_sid,
};
use super::tools;
use goldcage_protocol::{TOOL_NAMES, valid_model_id};
use serde_json::{Value, json};
use std::path::Path;
use std::process::Command;

pub(crate) const ANSWER_MAX_BYTES: usize = 1024 * 1024;
pub(crate) const THINKING_MAX_BYTES: usize = 256 * 1024;
pub(crate) const ERR_CLI: &str = "调用 Claude Code 失败，请检查登录状态和网络。";

const CLAUDE_PATH_ENV: &str = "/config/.local/bin:/usr/local/bin:/usr/bin:/bin";
const SYSTEM_PROMPT: &str = r#"Reply in the user's language using concise Markdown with language-tagged fenced code blocks, unified diffs, Mermaid diagrams (`mermaid` fences), and LaTeX math (`$...$` / `$$...$$`) where helpful.
When presenting structured read-only summaries, comparisons, metrics, trends, flows, tables, or charts, emit a fenced `openui-lang` block starting with `root = Stack([...])` on the first line using only double-quoted strings and the components Stack, Row, Card, Tabs, Tab, Text, Badge, Callout, KeyValue, Stat, Progress, Steps, Table, BarChart, LineChart, Heatmap, Waterfall, Gantt, Details, and Series. Never emit interactive actions."#;

pub(crate) fn classify_error(raw: &str, fallback: &str) -> String {
    classify_error_message(raw, "Claude Code", fallback)
}

pub(crate) fn build_command(
    cli_path: &Path,
    workdir: &Path,
    home: &Path,
    with_tools: bool,
    session_id: Option<&str>,
    model: Option<&str>,
) -> Command {
    let mut cmd = base_env_command(cli_path, workdir, home, CLAUDE_PATH_ENV);
    cmd.args([
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
    ]);
    if with_tools {
        let settings = json!({
            "permissions": {"ask": TOOL_NAMES},
            "disableAllHooks": true
        })
        .to_string();
        cmd.args([
            "--input-format",
            "stream-json",
            "--permission-prompt-tool",
            "stdio",
            "--permission-mode",
            "manual",
            "--tools",
            "Read,Glob,Grep,Write,Edit,Bash",
            "--restricted",
            "--strict-mcp-config",
            "--disable-slash-commands",
            "--settings",
            &settings,
            "--append-system-prompt",
            SYSTEM_PROMPT,
        ]);
    } else {
        cmd.args([
            "--permission-mode",
            "dontAsk",
            "--tools",
            "",
            "--strict-mcp-config",
            "--setting-sources",
            "user",
            "--disable-slash-commands",
            "--append-system-prompt",
            SYSTEM_PROMPT,
        ]);
    }
    if let Some(m) = model
        && valid_model_id(m)
    {
        cmd.args(["--model", m]);
    }
    if let Some(sid) = session_id
        && valid_cli_sid(sid)
    {
        cmd.args(["--resume", sid]);
    }
    cmd
}

pub(crate) fn extract_usage(obj: &Value) -> Option<UsageStats> {
    let duration_ms = obj.get("duration_ms").and_then(Value::as_u64);
    let usage_obj = obj.get("usage");
    let input_tokens = usage_obj
        .and_then(|u| u.get("input_tokens"))
        .and_then(Value::as_u64);
    let output_tokens = usage_obj
        .and_then(|u| u.get("output_tokens"))
        .and_then(Value::as_u64);
    let cache_read_tokens = usage_obj
        .and_then(|u| u.get("cache_read_input_tokens"))
        .and_then(Value::as_u64);
    let cost_usd = obj
        .get("total_cost_usd")
        .or_else(|| obj.get("cost_usd"))
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v >= 0.0);
    let stats = UsageStats {
        duration_ms,
        input_tokens,
        output_tokens,
        cache_read_tokens,
        cost_usd,
    };
    (!stats.is_empty()).then_some(stats)
}

pub(crate) enum LineAction {
    Continue,
    Abort,
    Result(Value),
}

pub(crate) struct ClaudeState {
    pub(crate) tools: Option<tools::Tools>,
    streamed: String,
    assistant_texts: Vec<String>,
    answer_bytes: usize,
    thinking_streamed: String,
    thinking_bytes: usize,
    assistant_thinkings: Vec<String>,
    init_sid: Option<String>,
    last_sid: Option<String>,
}

impl ClaudeState {
    pub(crate) fn new(tools: Option<tools::Tools>) -> Self {
        Self {
            tools,
            streamed: String::new(),
            assistant_texts: Vec::new(),
            answer_bytes: 0,
            thinking_streamed: String::new(),
            thinking_bytes: 0,
            assistant_thinkings: Vec::new(),
            init_sid: None,
            last_sid: None,
        }
    }

    pub(crate) fn handle_line(&mut self, line: &str, emit: &dyn Fn(&Value)) -> LineAction {
        let Ok(obj) = serde_json::from_str::<Value>(line) else {
            return LineAction::Continue;
        };
        if let Some(ref mut tb) = self.tools
            && tb.handle(&obj).is_err()
        {
            return LineAction::Abort;
        }
        if let Some(sid) = obj.get("session_id").and_then(Value::as_str)
            && valid_cli_sid(sid)
        {
            self.last_sid = Some(sid.to_string());
            if obj.get("type").and_then(Value::as_str) == Some("system")
                && obj.get("subtype").and_then(Value::as_str) == Some("init")
            {
                self.init_sid = Some(sid.to_string());
            }
        }
        match obj.get("type").and_then(Value::as_str) {
            Some("stream_event") => {
                let ev = obj.get("event");
                if ev.and_then(|e| e.get("type")).and_then(Value::as_str)
                    == Some("content_block_delta")
                {
                    let delta_obj = ev.and_then(|e| e.get("delta"));
                    let delta_type = delta_obj.and_then(|d| d.get("type")).and_then(Value::as_str);
                    if delta_type == Some("text_delta")
                        && let Some(delta) =
                            delta_obj.and_then(|d| d.get("text")).and_then(Value::as_str)
                        && let Some(clipped) = clip_append(
                            &mut self.streamed,
                            &mut self.answer_bytes,
                            ANSWER_MAX_BYTES,
                            delta,
                        )
                    {
                        emit_chunked_text(emit, "delta", &clipped);
                    } else if delta_type == Some("thinking_delta")
                        && let Some(thinking) =
                            delta_obj.and_then(|d| d.get("thinking")).and_then(Value::as_str)
                        && let Some(clipped) = clip_append(
                            &mut self.thinking_streamed,
                            &mut self.thinking_bytes,
                            THINKING_MAX_BYTES,
                            thinking,
                        )
                    {
                        emit_chunked_text(emit, "thinking", &clipped);
                    }
                }
            }
            Some("assistant") => {
                if let Some(content) = obj
                    .get("message")
                    .and_then(|m| m.get("content"))
                    .and_then(Value::as_array)
                {
                    for block in content {
                        match block.get("type").and_then(Value::as_str) {
                            Some("text") => {
                                if let Some(t) = block.get("text").and_then(Value::as_str) {
                                    self.assistant_texts.push(t.to_string());
                                }
                            }
                            Some("thinking") => {
                                if let Some(t) = block.get("thinking").and_then(Value::as_str)
                                    && !t.is_empty()
                                {
                                    self.assistant_thinkings.push(t.to_string());
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
            Some("result") => return LineAction::Result(obj),
            _ => {}
        }
        LineAction::Continue
    }

    pub(crate) fn close_tools(&mut self) {
        if let Some(ref mut tb) = self.tools {
            tb.close();
        }
    }

    pub(crate) fn decide(&mut self, id: &str, allow: bool) {
        if let Some(ref mut tb) = self.tools {
            tb.decide(id, allow);
        }
    }

    pub(crate) fn tick(&mut self) {
        if let Some(ref mut tb) = self.tools {
            tb.tick();
        }
    }

    pub(crate) fn finish_result(
        mut self,
        obj: Value,
        stderr_tail: &str,
        prev_sid: Option<&str>,
        emit: &dyn Fn(&Value),
    ) -> Result<TurnOutput, String> {
        let is_error = obj.get("is_error").and_then(Value::as_bool).unwrap_or(false)
            || !matches!(
                obj.get("subtype").and_then(Value::as_str),
                None | Some("success")
            );
        let summary_tools: Vec<HistoryTool> = self
            .tools
            .as_ref()
            .map(|tb| {
                tb.detailed_summary()
                    .into_iter()
                    .map(|r| HistoryTool {
                        name: r.name,
                        status: r.status,
                        input: r.input,
                        output: r.output,
                    })
                    .collect()
            })
            .unwrap_or_default();
        self.close_tools();
        if is_error {
            let mut msg_buf = obj
                .get("result")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if let Some(errs) = obj.get("errors").and_then(Value::as_array) {
                for e in errs {
                    if let Some(s) = e.as_str() {
                        msg_buf.push('\n');
                        msg_buf.push_str(s);
                    }
                }
            }
            msg_buf.push('\n');
            msg_buf.push_str(stderr_tail);
            return Err(classify_error(&msg_buf, ERR_CLI));
        }
        let full = if !self.assistant_texts.is_empty() {
            self.assistant_texts
                .iter()
                .filter(|s| !s.is_empty())
                .map(String::as_str)
                .collect::<Vec<_>>()
                .join("\n\n")
        } else {
            obj.get("result")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        };
        let final_text = if full.is_empty() {
            self.streamed
        } else {
            if full.starts_with(&self.streamed) && full.len() > self.streamed.len() {
                let extra = &full[self.streamed.len()..];
                emit_chunked_text(emit, "delta", extra);
            } else if self.streamed.is_empty() {
                emit_chunked_text(emit, "delta", &full);
            }
            full
        };
        let full_thinking = if !self.assistant_thinkings.is_empty() {
            self.assistant_thinkings
                .iter()
                .filter(|s| !s.is_empty())
                .map(String::as_str)
                .collect::<Vec<_>>()
                .join("\n\n")
        } else {
            self.thinking_streamed.clone()
        };
        if self.thinking_streamed.is_empty() && !full_thinking.is_empty() {
            emit_chunked_text(emit, "thinking", &full_thinking);
        }
        let usage = extract_usage(&obj);
        let session_id = obj
            .get("session_id")
            .and_then(Value::as_str)
            .filter(|s| valid_cli_sid(s))
            .map(str::to_string)
            .or(self.init_sid)
            .or(self.last_sid)
            .or_else(|| prev_sid.map(str::to_string));

        Ok(TurnOutput {
            text: final_text,
            thinking: full_thinking,
            tools: summary_tools,
            usage,
            session_id,
            error: None,
        })
    }
}
