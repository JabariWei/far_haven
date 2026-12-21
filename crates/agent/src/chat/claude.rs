//! Claude Code CLI adapter preserving interactive tool approvals and stream-json behavior.

use super::provider::{
    HistoryTool, TurnOutput, UsageStats, base_env_command, classify_error_message, clip_append,
    emit_chunked_text, valid_cli_sid,
};
use super::tools;
use goldcage_protocol::{TOOL_NAMES, valid_agent_id, valid_effort, valid_model_id};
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

const MAX_INIT_ITEMS: usize = 128;
const MAX_INIT_STR_BYTES: usize = 128;

#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct ClaudeRunOptions<'a> {
    pub with_tools: bool,
    pub session_id: Option<&'a str>,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    pub mode: Option<&'a str>,
    pub agent: Option<&'a str>,
    pub native_extensions: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct ClaudeInitMeta {
    pub model: Option<String>,
    pub slash_commands: Vec<String>,
    pub skills: Vec<String>,
    pub mcp_servers: Vec<(String, String)>, // (name, status)
    pub plugins: Vec<String>,
}

impl ClaudeInitMeta {
    fn is_empty(&self) -> bool {
        self.model.is_none()
            && self.slash_commands.is_empty()
            && self.skills.is_empty()
            && self.mcp_servers.is_empty()
            && self.plugins.is_empty()
    }
}

fn clip_init_str(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut end = trimmed.len().min(MAX_INIT_STR_BYTES);
    while end > 0 && !trimmed.is_char_boundary(end) {
        end -= 1;
    }
    let clipped = trimmed[..end].trim();
    (!clipped.is_empty()).then(|| clipped.to_string())
}

fn extract_name_list(arr: Option<&Vec<Value>>, fallback_key: Option<&str>) -> Vec<String> {
    let Some(items) = arr else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items {
        if out.len() >= MAX_INIT_ITEMS {
            break;
        }
        let raw = item.as_str().or_else(|| {
            item.get("name")
                .and_then(Value::as_str)
                .or_else(|| fallback_key.and_then(|k| item.get(k).and_then(Value::as_str)))
        });
        if let Some(s) = raw.and_then(clip_init_str) {
            out.push(s);
        }
    }
    out
}

fn extract_init_meta(obj: &Value) -> Option<ClaudeInitMeta> {
    let model = obj
        .get("model")
        .and_then(Value::as_str)
        .and_then(clip_init_str);
    let slash_commands =
        extract_name_list(obj.get("slash_commands").and_then(Value::as_array), None);
    let skills = extract_name_list(obj.get("skills").and_then(Value::as_array), None);
    let plugins = extract_name_list(obj.get("plugins").and_then(Value::as_array), Some("id"));
    let mut mcp_servers = Vec::new();
    if let Some(items) = obj.get("mcp_servers").and_then(Value::as_array) {
        for item in items {
            if mcp_servers.len() >= MAX_INIT_ITEMS {
                break;
            }
            if let Some(name) = item.as_str().and_then(clip_init_str) {
                mcp_servers.push((name, String::new()));
            } else if let Some(name) = item
                .get("name")
                .and_then(Value::as_str)
                .and_then(clip_init_str)
            {
                let status = item
                    .get("status")
                    .and_then(Value::as_str)
                    .and_then(clip_init_str)
                    .unwrap_or_default();
                mcp_servers.push((name, status));
            }
        }
    }
    let meta = ClaudeInitMeta {
        model,
        slash_commands,
        skills,
        mcp_servers,
        plugins,
    };
    (!meta.is_empty()).then_some(meta)
}

#[allow(dead_code)]
pub(crate) fn build_command_with_options(
    cli_path: &Path,
    workdir: &Path,
    home: &Path,
    opts: ClaudeRunOptions<'_>,
) -> Command {
    let mut cmd = base_env_command(cli_path, workdir, home, CLAUDE_PATH_ENV);
    cmd.args([
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
    ]);
    if opts.with_tools {
        let perm_mode = match opts.mode {
            Some("plan") | Some("read-only") => "plan",
            Some("accept-edits") => "acceptEdits",
            Some("auto") | Some("full-access") => "bypassPermissions",
            _ => "manual",
        };
        cmd.args([
            "--input-format",
            "stream-json",
            "--permission-prompt-tool",
            "stdio",
            "--permission-mode",
            perm_mode,
            "--tools",
            "Read,Glob,Grep,Write,Edit,Bash",
        ]);
        if opts.native_extensions {
            if perm_mode == "manual" {
                let settings = json!({
                    "permissions": {"ask": TOOL_NAMES}
                })
                .to_string();
                cmd.args(["--settings", &settings]);
            }
        } else {
            let settings = json!({
                "permissions": {"ask": TOOL_NAMES},
                "disableAllHooks": true
            })
            .to_string();
            cmd.args([
                "--restricted",
                "--strict-mcp-config",
                "--disable-slash-commands",
                "--settings",
                &settings,
            ]);
        }
        cmd.args(["--append-system-prompt", SYSTEM_PROMPT]);
    } else {
        cmd.args(["--permission-mode", "dontAsk", "--tools", ""]);
        if !opts.native_extensions {
            cmd.args([
                "--strict-mcp-config",
                "--setting-sources",
                "user",
                "--disable-slash-commands",
            ]);
        }
        cmd.args(["--append-system-prompt", SYSTEM_PROMPT]);
    }
    if let Some(m) = opts.model
        && valid_model_id(m)
    {
        cmd.args(["--model", m]);
    }
    if let Some(e) = opts.effort
        && valid_effort(e)
    {
        cmd.args(["--effort", e]);
    }
    if let Some(a) = opts.agent
        && valid_agent_id(a)
    {
        cmd.args(["--agent", a]);
    }
    if let Some(sid) = opts.session_id
        && valid_cli_sid(sid)
    {
        cmd.args(["--resume", sid]);
    }
    cmd
}

pub(crate) fn build_command(
    cli_path: &Path,
    workdir: &Path,
    home: &Path,
    with_tools: bool,
    session_id: Option<&str>,
    model: Option<&str>,
) -> Command {
    build_command_with_options(
        cli_path,
        workdir,
        home,
        ClaudeRunOptions {
            with_tools,
            session_id,
            model,
            effort: None,
            mode: None,
            agent: None,
            native_extensions: false,
        },
    )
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
    pending_init_meta: Option<ClaudeInitMeta>,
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
            pending_init_meta: None,
        }
    }

    #[allow(dead_code)]
    pub(crate) fn take_init_metadata(&mut self) -> Option<ClaudeInitMeta> {
        self.pending_init_meta.take()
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
        let is_init = obj.get("type").and_then(Value::as_str) == Some("system")
            && obj.get("subtype").and_then(Value::as_str) == Some("init");
        if is_init && let Some(meta) = extract_init_meta(&obj) {
            self.pending_init_meta = Some(meta);
        }
        if let Some(sid) = obj.get("session_id").and_then(Value::as_str)
            && valid_cli_sid(sid)
        {
            self.last_sid = Some(sid.to_string());
            if is_init {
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
                    let delta_type = delta_obj
                        .and_then(|d| d.get("type"))
                        .and_then(Value::as_str);
                    if delta_type == Some("text_delta")
                        && let Some(delta) = delta_obj
                            .and_then(|d| d.get("text"))
                            .and_then(Value::as_str)
                        && let Some(clipped) = clip_append(
                            &mut self.streamed,
                            &mut self.answer_bytes,
                            ANSWER_MAX_BYTES,
                            delta,
                        )
                    {
                        emit_chunked_text(emit, "delta", &clipped);
                    } else if delta_type == Some("thinking_delta")
                        && let Some(thinking) = delta_obj
                            .and_then(|d| d.get("thinking"))
                            .and_then(Value::as_str)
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
        let is_error = obj
            .get("is_error")
            .and_then(Value::as_bool)
            .unwrap_or(false)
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

#[cfg(test)]
mod tests {
    use super::*;

    fn cmd_args(cmd: &Command) -> Vec<String> {
        cmd.get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect()
    }

    fn flag_value<'a>(args: &'a [String], flag: &str) -> Option<&'a str> {
        args.windows(2)
            .find(|w| w[0] == flag)
            .map(|w| w[1].as_str())
    }

    #[test]
    fn build_command_wrapper_keeps_restricted_defaults() {
        let cmd = build_command(
            Path::new("/usr/bin/claude"),
            Path::new("/workspace"),
            Path::new("/config"),
            true,
            Some("sess-abc-123"),
            Some("claude-sonnet-4"),
        );
        let args = cmd_args(&cmd);
        assert!(args.iter().any(|a| a == "--restricted"));
        assert!(args.iter().any(|a| a == "--strict-mcp-config"));
        assert!(args.iter().any(|a| a == "--disable-slash-commands"));
        assert_eq!(flag_value(&args, "--permission-mode"), Some("manual"));
        assert_eq!(flag_value(&args, "--model"), Some("claude-sonnet-4"));
        assert_eq!(flag_value(&args, "--resume"), Some("sess-abc-123"));
        let settings: Value =
            serde_json::from_str(flag_value(&args, "--settings").unwrap()).unwrap();
        assert_eq!(settings.get("disableAllHooks"), Some(&json!(true)));
        assert_eq!(
            settings.pointer("/permissions/ask"),
            Some(&json!(TOOL_NAMES))
        );
    }

    #[test]
    fn build_command_with_options_native_extensions_manual_mode() {
        let cmd = build_command_with_options(
            Path::new("/usr/bin/claude"),
            Path::new("/workspace"),
            Path::new("/config"),
            ClaudeRunOptions {
                with_tools: true,
                session_id: None,
                model: Some("claude-opus-4#fast"),
                effort: Some("high"),
                mode: Some("default"),
                agent: Some("reviewer/code:1"),
                native_extensions: true,
            },
        );
        let args = cmd_args(&cmd);
        assert!(!args.iter().any(|a| a == "--restricted"));
        assert!(!args.iter().any(|a| a == "--strict-mcp-config"));
        assert!(!args.iter().any(|a| a == "--disable-slash-commands"));
        assert_eq!(flag_value(&args, "--permission-mode"), Some("manual"));
        assert_eq!(flag_value(&args, "--model"), Some("claude-opus-4#fast"));
        assert_eq!(flag_value(&args, "--effort"), Some("high"));
        assert_eq!(flag_value(&args, "--agent"), Some("reviewer/code:1"));
        let settings: Value =
            serde_json::from_str(flag_value(&args, "--settings").unwrap()).unwrap();
        assert!(settings.get("disableAllHooks").is_none());
        assert_eq!(
            settings.pointer("/permissions/ask"),
            Some(&json!(TOOL_NAMES))
        );
    }

    #[test]
    fn build_command_with_options_mode_mappings() {
        let cases = [
            (Some("plan"), "plan"),
            (Some("read-only"), "plan"),
            (Some("accept-edits"), "acceptEdits"),
            (Some("auto"), "bypassPermissions"),
            (Some("full-access"), "bypassPermissions"),
        ];
        for (input_mode, expected_perm) in cases {
            let cmd = build_command_with_options(
                Path::new("/usr/bin/claude"),
                Path::new("/workspace"),
                Path::new("/config"),
                ClaudeRunOptions {
                    with_tools: true,
                    mode: input_mode,
                    native_extensions: true,
                    ..Default::default()
                },
            );
            let args = cmd_args(&cmd);
            assert_eq!(
                flag_value(&args, "--permission-mode"),
                Some(expected_perm),
                "mode={input_mode:?}"
            );
            assert!(
                flag_value(&args, "--settings").is_none(),
                "non-manual native_extensions mode={input_mode:?} should omit --settings"
            );
        }
    }

    #[test]
    fn build_command_with_options_no_tools_restricted_vs_native() {
        let restricted = build_command_with_options(
            Path::new("/usr/bin/claude"),
            Path::new("/workspace"),
            Path::new("/config"),
            ClaudeRunOptions {
                with_tools: false,
                native_extensions: false,
                ..Default::default()
            },
        );
        let r_args = cmd_args(&restricted);
        assert_eq!(flag_value(&r_args, "--permission-mode"), Some("dontAsk"));
        assert_eq!(flag_value(&r_args, "--tools"), Some(""));
        assert!(r_args.iter().any(|a| a == "--strict-mcp-config"));
        assert_eq!(flag_value(&r_args, "--setting-sources"), Some("user"));
        assert!(r_args.iter().any(|a| a == "--disable-slash-commands"));

        let native = build_command_with_options(
            Path::new("/usr/bin/claude"),
            Path::new("/workspace"),
            Path::new("/config"),
            ClaudeRunOptions {
                with_tools: false,
                native_extensions: true,
                ..Default::default()
            },
        );
        let n_args = cmd_args(&native);
        assert_eq!(flag_value(&n_args, "--permission-mode"), Some("dontAsk"));
        assert_eq!(flag_value(&n_args, "--tools"), Some(""));
        assert!(!n_args.iter().any(|a| a == "--strict-mcp-config"));
        assert!(!n_args.iter().any(|a| a == "--setting-sources"));
        assert!(!n_args.iter().any(|a| a == "--disable-slash-commands"));
    }

    #[test]
    fn build_command_with_options_rejects_invalid_effort_agent_model_sid() {
        let cmd = build_command_with_options(
            Path::new("/usr/bin/claude"),
            Path::new("/workspace"),
            Path::new("/config"),
            ClaudeRunOptions {
                with_tools: true,
                session_id: Some("bad session id!"),
                model: Some("bad model"),
                effort: Some("super high!"),
                mode: None,
                agent: Some("-flag-injection"),
                native_extensions: true,
            },
        );
        let args = cmd_args(&cmd);
        assert!(flag_value(&args, "--resume").is_none());
        assert!(flag_value(&args, "--model").is_none());
        assert!(flag_value(&args, "--effort").is_none());
        assert!(flag_value(&args, "--agent").is_none());
    }

    #[test]
    fn claude_state_extracts_and_takes_init_metadata() {
        let mut state = ClaudeState::new(None);
        let line = json!({
            "type": "system",
            "subtype": "init",
            "session_id": "sess-init-1",
            "model": "claude-sonnet-4",
            "slash_commands": ["help", "compact", "  "],
            "skills": ["code-review", {"name": "rust-refactor"}, {"other": "skip"}],
            "mcp_servers": [
                {"name": "github", "status": "connected"},
                {"name": "postgres"},
                "local-fs"
            ],
            "plugins": [{"name": "devtools"}, {"id": "lint-pack"}, "extra-plug"]
        })
        .to_string();
        let noop = |_: &Value| {};
        assert!(matches!(
            state.handle_line(&line, &noop),
            LineAction::Continue
        ));

        let meta = state.take_init_metadata().expect("init meta expected");
        assert_eq!(meta.model.as_deref(), Some("claude-sonnet-4"));
        assert_eq!(meta.slash_commands, vec!["help", "compact"]);
        assert_eq!(meta.skills, vec!["code-review", "rust-refactor"]);
        assert_eq!(
            meta.mcp_servers,
            vec![
                ("github".to_string(), "connected".to_string()),
                ("postgres".to_string(), String::new()),
                ("local-fs".to_string(), String::new()),
            ]
        );
        assert_eq!(meta.plugins, vec!["devtools", "lint-pack", "extra-plug"]);
        assert!(state.take_init_metadata().is_none());
    }

    #[test]
    fn claude_state_init_without_sid_and_caps_lengths() {
        let mut state = ClaudeState::new(None);
        let long_cmd = "a".repeat(200);
        let many: Vec<String> = (0..150).map(|i| format!("cmd-{i}")).collect();
        let line = json!({
            "type": "system",
            "subtype": "init",
            "slash_commands": many,
            "skills": [long_cmd]
        })
        .to_string();
        let noop = |_: &Value| {};
        let _ = state.handle_line(&line, &noop);
        let meta = state
            .take_init_metadata()
            .expect("meta captured without sid");
        assert_eq!(meta.slash_commands.len(), MAX_INIT_ITEMS);
        assert_eq!(meta.skills.len(), 1);
        assert_eq!(meta.skills[0].len(), MAX_INIT_STR_BYTES);

        let empty_init = json!({"type": "system", "subtype": "init"}).to_string();
        let _ = state.handle_line(&empty_init, &noop);
        assert!(state.take_init_metadata().is_none());
    }
}
