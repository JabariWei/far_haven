//! Two-tier automatic AI session naming for all four CLI providers:
//! - Tier 1: Read native AI-generated titles from the CLI's own session store / list command (0 extra tokens).
//! - Tier 2: Ask the active CLI in ephemeral/non-persistent mode to summarize a short title (<= 28 chars).
//! - Fallback: Derive a concise local title from the first user prompt if both tiers return nothing.

use super::catalog::run_probe_cmd;
use super::provider::{ProviderKind, base_env_command, path_env_for, resolve_cli, valid_cli_sid};
use goldcage_protocol::path::clean_title;
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

const NATIVE_PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const AI_GEN_TIMEOUT: Duration = Duration::from_secs(12);
const MAX_TITLE_CHARS: usize = 28;
const MAX_FALLBACK_CHARS: usize = 20;
const MAX_JSONL_TAIL_BYTES: usize = 64 * 1024;
const MAX_INDEX_TAIL_BYTES: usize = 256 * 1024;
const MAX_AI_STDOUT_BYTES: usize = 64 * 1024;
const MAX_DIR_SCAN: usize = 64;

#[derive(Clone, Debug)]
pub(crate) struct TitleRequest {
    pub(crate) provider: ProviderKind,
    pub(crate) cli_sid: Option<String>,
    pub(crate) user_text: String,
    pub(crate) assistant_text: String,
    pub(crate) allow_ai_call: bool,
    pub(crate) wait_for_native_async: bool,
}

/// Returns true if `title` is a default placeholder that may be replaced by auto-naming.
/// User-renamed titles return false and are never overwritten.
pub(crate) fn is_default_title(title: &str) -> bool {
    let t = title.trim();
    if t.is_empty() {
        return true;
    }
    let lower = t.to_ascii_lowercase();
    if matches!(
        t,
        "默认对话" | "新对话" | "新建对话" | "未命名" | "未命名会话"
    ) || matches!(
        lower.as_str(),
        "new chat" | "new session" | "untitled" | "untitled session" | "default" | "default chat"
    ) {
        return true;
    }
    if let Some(rest) = t.strip_prefix("会话") {
        let num = rest.trim();
        if !num.is_empty() && num.bytes().all(|b| b.is_ascii_digit()) {
            return true;
        }
    }
    if let Some(rest) = lower.strip_prefix("session") {
        let num = rest.trim();
        if !num.is_empty() && num.bytes().all(|b| b.is_ascii_digit()) {
            return true;
        }
    }
    false
}

/// Returns true when a CLI-reported title is just an un-summarized placeholder.
pub(crate) fn is_generic_cli_title(title: &str) -> bool {
    let t = title.trim();
    if t.is_empty() {
        return true;
    }
    let lower = t.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "untitled" | "untitled session" | "new session" | "new chat" | "default" | "conversation"
    ) || lower.starts_with("new session -")
        || lower.starts_with("new session ")
        || lower.starts_with("child session")
}

fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for c in chars.by_ref() {
                    if c.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(ch);
    }
    out
}

fn collapse_whitespace(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_ws = false;
    for ch in s.chars() {
        if ch.is_control() {
            if !prev_ws && !out.is_empty() {
                out.push(' ');
                prev_ws = true;
            }
            continue;
        }
        if ch.is_whitespace() {
            if !prev_ws && !out.is_empty() {
                out.push(' ');
                prev_ws = true;
            }
        } else {
            out.push(ch);
            prev_ws = false;
        }
    }
    out.trim().to_string()
}

fn truncate_chars(s: &str, max_chars: usize, ellipsis: bool) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let keep = if ellipsis {
        max_chars.saturating_sub(1)
    } else {
        max_chars
    };
    let mut out: String = s.chars().take(keep).collect();
    if ellipsis {
        out.push('…');
    }
    out
}

/// Cleans an AI- or CLI-generated title candidate into a safe, concise single line.
pub(crate) fn sanitize_ai_title(raw: &str) -> Option<String> {
    let cleaned = strip_ansi(raw);
    let first_line = cleaned
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with("```"))?;
    let mut s = first_line
        .trim_start_matches('#')
        .trim_start_matches("- ")
        .trim_start_matches("* ")
        .trim();

    for prefix in ["标题：", "标题:", "Title:", "title:", "TITLE:"] {
        if let Some(rest) = s.strip_prefix(prefix) {
            s = rest.trim();
            break;
        }
    }

    s = s
        .trim_matches(|c: char| matches!(c, '"' | '\'' | '“' | '”' | '‘' | '’' | '`' | '*'))
        .trim();
    s = s
        .trim_end_matches(|c: char| matches!(c, '。' | '.' | '!' | '！' | '；' | ';'))
        .trim();

    let collapsed = collapse_whitespace(s);
    if collapsed.is_empty() || is_generic_cli_title(&collapsed) {
        return None;
    }
    let capped = truncate_chars(&collapsed, MAX_TITLE_CHARS, false);
    clean_title(&capped)
}

/// Derives a clean local fallback title from the first user prompt.
pub(crate) fn fallback_title_from_prompt(user_text: &str) -> Option<String> {
    let mut s = user_text.trim();
    if s.starts_with('/') {
        let mut parts = s.splitn(2, char::is_whitespace);
        let _cmd = parts.next();
        if let Some(rest) = parts.next()
            && !rest.trim().is_empty()
        {
            s = rest.trim();
        }
    }
    let first_line = s.lines().map(str::trim).find(|l| !l.is_empty())?;
    let collapsed = collapse_whitespace(first_line);
    if collapsed.is_empty() {
        return None;
    }
    let capped = truncate_chars(&collapsed, MAX_FALLBACK_CHARS, true);
    clean_title(&capped)
}

fn read_file_tail_safe(path: &Path, max_bytes: usize) -> Option<String> {
    let meta = fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return None;
    }
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
        .ok()?;
    let len = file.metadata().ok()?.len();
    let read_len = len.min(max_bytes as u64);
    if len > read_len {
        file.seek(SeekFrom::Start(len - read_len)).ok()?;
    }
    let mut buf = Vec::with_capacity(read_len as usize);
    file.take(read_len).read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn parse_opencode_session_list(raw: &str, cli_sid: &str) -> Option<String> {
    let cleaned = strip_ansi(raw);
    for line in cleaned.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut cols = trimmed.split('\t');
        let id = cols.next()?.trim();
        if id != cli_sid {
            continue;
        }
        let title_raw = cols.next()?.trim();
        if let Some(t) = sanitize_ai_title(title_raw) {
            return Some(t);
        }
    }
    None
}

fn parse_agy_conversations_list(raw: &str, cli_sid: &str) -> Option<String> {
    let cleaned = strip_ansi(raw);
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return None;
    }
    if (trimmed.starts_with('[') || trimmed.starts_with('{'))
        && let Ok(val) = serde_json::from_str::<Value>(trimmed)
    {
        let arr = val
            .as_array()
            .or_else(|| val.get("conversations").and_then(Value::as_array))
            .or_else(|| val.get("items").and_then(Value::as_array));
        if let Some(items) = arr {
            for item in items {
                let id = item
                    .get("id")
                    .or_else(|| item.get("conversation_id"))
                    .or_else(|| item.get("session_id"))
                    .and_then(Value::as_str);
                if id != Some(cli_sid) {
                    continue;
                }
                if let Some(title_raw) = item
                    .get("title")
                    .or_else(|| item.get("name"))
                    .or_else(|| item.get("summary"))
                    .and_then(Value::as_str)
                    && let Some(t) = sanitize_ai_title(title_raw)
                {
                    return Some(t);
                }
            }
        }
        return None;
    }
    for line in cleaned.lines() {
        let line_t = line.trim();
        if !line_t.contains(cli_sid) {
            continue;
        }
        if let Some((_, rest)) = line_t.split_once('\t') {
            let candidate = rest.split('\t').next().unwrap_or(rest);
            if let Some(t) = sanitize_ai_title(candidate) {
                return Some(t);
            }
        } else if let Some(after) = line_t.strip_prefix(cli_sid)
            && let Some(t) = sanitize_ai_title(after.trim_start_matches([' ', '-', ':', '|']))
        {
            return Some(t);
        }
    }
    None
}

fn parse_claude_jsonl_title(tail: &str) -> Option<String> {
    let mut custom_title: Option<String> = None;
    let mut summary_title: Option<String> = None;
    for line in tail.lines() {
        let t = line.trim();
        if !t.starts_with('{') {
            continue;
        }
        let Ok(obj) = serde_json::from_str::<Value>(t) else {
            continue;
        };
        match obj.get("type").and_then(Value::as_str) {
            Some("custom-title") => {
                if let Some(raw) = obj
                    .get("customTitle")
                    .or_else(|| obj.get("title"))
                    .and_then(Value::as_str)
                    && let Some(clean) = sanitize_ai_title(raw)
                {
                    custom_title = Some(clean);
                }
            }
            Some("summary") => {
                if let Some(raw) = obj.get("summary").and_then(Value::as_str)
                    && let Some(clean) = sanitize_ai_title(raw)
                {
                    summary_title = Some(clean);
                }
            }
            _ => {}
        }
    }
    custom_title.or(summary_title)
}

fn probe_claude_native_title(home: &Path, cli_sid: &str) -> Option<String> {
    let projects_dir = home.join(".claude/projects");
    let meta = fs::symlink_metadata(&projects_dir).ok()?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return None;
    }
    let filename = format!("{cli_sid}.jsonl");
    let entries = fs::read_dir(&projects_dir).ok()?;
    for entry in entries.flatten().take(MAX_DIR_SCAN) {
        let dir_path = entry.path();
        let Ok(dmeta) = fs::symlink_metadata(&dir_path) else {
            continue;
        };
        if dmeta.file_type().is_symlink() || !dmeta.is_dir() {
            continue;
        }
        let target = dir_path.join(&filename);
        if let Some(tail) = read_file_tail_safe(&target, MAX_JSONL_TAIL_BYTES)
            && let Some(title) = parse_claude_jsonl_title(&tail)
        {
            return Some(title);
        }
    }
    None
}

fn parse_codex_index_title(tail: &str, cli_sid: &str) -> Option<String> {
    let mut found: Option<String> = None;
    for line in tail.lines() {
        let t = line.trim();
        if !t.starts_with('{') {
            continue;
        }
        let Ok(obj) = serde_json::from_str::<Value>(t) else {
            continue;
        };
        let id = obj
            .get("id")
            .or_else(|| obj.get("session_id"))
            .or_else(|| obj.get("thread_id"))
            .and_then(Value::as_str);
        if id != Some(cli_sid) {
            continue;
        }
        if let Some(raw) = obj
            .get("thread_name")
            .or_else(|| obj.get("title"))
            .or_else(|| obj.get("name"))
            .and_then(Value::as_str)
            && let Some(clean) = sanitize_ai_title(raw)
        {
            found = Some(clean);
        }
    }
    found
}

fn probe_codex_native_title(home: &Path, cli_sid: &str) -> Option<String> {
    let index_path = home.join(".codex/session_index.jsonl");
    let tail = read_file_tail_safe(&index_path, MAX_INDEX_TAIL_BYTES)?;
    parse_codex_index_title(&tail, cli_sid)
}

/// Tier 1: Read native AI-generated session title from CLI store/list (0 extra tokens).
pub(crate) fn probe_native_cli_title(
    cfg_root: Option<&Path>,
    home: &Path,
    workdir: &Path,
    provider: ProviderKind,
    cli_sid: &str,
) -> Option<String> {
    if !valid_cli_sid(cli_sid) {
        return None;
    }
    match provider {
        ProviderKind::Opencode => {
            let bin = resolve_cli(cfg_root, provider.binary_name())?;
            let out = run_probe_cmd(
                &bin,
                workdir,
                home,
                path_env_for(provider),
                &["session", "list"],
                NATIVE_PROBE_TIMEOUT,
            )?;
            parse_opencode_session_list(&out, cli_sid)
        }
        ProviderKind::Antigravity => {
            let bin = resolve_cli(cfg_root, provider.binary_name())?;
            let out = run_probe_cmd(
                &bin,
                workdir,
                home,
                path_env_for(provider),
                &["conversations", "list"],
                NATIVE_PROBE_TIMEOUT,
            )?;
            parse_agy_conversations_list(&out, cli_sid)
        }
        ProviderKind::Claude => probe_claude_native_title(home, cli_sid),
        ProviderKind::Codex => probe_codex_native_title(home, cli_sid),
    }
}

fn build_title_prompt(user_text: &str, assistant_text: &str) -> String {
    let u = truncate_chars(&collapse_whitespace(user_text), 300, false);
    let a = truncate_chars(&collapse_whitespace(assistant_text), 300, false);
    format!(
        "请为下面的对话生成一个简短标题（使用对话所用语言，中文 4-12 字或英文 2-5 个词）。只输出标题本身，不要引号、句号或任何解释。\n\n用户：{u}\n助手：{a}"
    )
}

fn run_ai_cmd(
    cli_path: &Path,
    workdir: &Path,
    home: &Path,
    path_env: &str,
    args: &[&str],
    stdin_payload: Option<&str>,
    timeout: Duration,
) -> Option<String> {
    let mut cmd = base_env_command(cli_path, workdir, home, path_env);
    cmd.args(args);
    if stdin_payload.is_some() {
        cmd.stdin(Stdio::piped());
    } else {
        cmd.stdin(Stdio::null());
    }
    let mut child = cmd.spawn().ok()?;
    if let Some(payload) = stdin_payload
        && let Some(mut stdin) = child.stdin.take()
    {
        let _ = stdin.write_all(payload.as_bytes());
        let _ = stdin.flush();
    }
    let stdout = child.stdout.take();
    let _stderr = child.stderr.take();
    let out_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(r) = stdout {
            let _ = r.take(MAX_AI_STDOUT_BYTES as u64).read_to_end(&mut buf);
        }
        buf
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let pid = child.id() as i32;
                    unsafe {
                        libc::kill(-pid, libc::SIGKILL);
                    }
                    let _ = child.wait();
                    break None;
                }
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(_) => break None,
        }
    };
    let out_bytes = out_handle.join().unwrap_or_default();
    let st = status?;
    if !st.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out_bytes).into_owned())
}

fn extract_opencode_json_text(raw: &str) -> Option<String> {
    let mut buf = String::new();
    for line in raw.lines() {
        let t = line.trim();
        if !t.starts_with('{') {
            continue;
        }
        let Ok(obj) = serde_json::from_str::<Value>(t) else {
            continue;
        };
        if obj.get("type").and_then(Value::as_str) == Some("text")
            && let Some(text) = obj
                .get("part")
                .and_then(|p| p.get("text"))
                .and_then(Value::as_str)
        {
            buf.push_str(text);
        }
    }
    if buf.is_empty() {
        None
    } else {
        Some(buf)
    }
}

/// Tier 2: Ask the CLI in non-persistent/ephemeral mode to generate a concise title.
pub(crate) fn generate_ai_title_via_cli(
    cfg_root: Option<&Path>,
    home: &Path,
    workdir: &Path,
    provider: ProviderKind,
    user_text: &str,
    assistant_text: &str,
) -> Option<String> {
    let bin = resolve_cli(cfg_root, provider.binary_name())?;
    let path_env = path_env_for(provider);
    let prompt = build_title_prompt(user_text, assistant_text);

    let raw_out = match provider {
        ProviderKind::Opencode => {
            let out = run_ai_cmd(
                &bin,
                workdir,
                home,
                path_env,
                &["run", "--archived", "--format", "json", &prompt],
                None,
                AI_GEN_TIMEOUT,
            )?;
            extract_opencode_json_text(&out).unwrap_or(out)
        }
        ProviderKind::Claude => run_ai_cmd(
            &bin,
            workdir,
            home,
            path_env,
            &[
                "-p",
                "--output-format",
                "text",
                "--permission-mode",
                "dontAsk",
                "--tools",
                "",
                "--no-session-persistence",
                "--disable-slash-commands",
                "--strict-mcp-config",
                &prompt,
            ],
            None,
            AI_GEN_TIMEOUT,
        )?,
        ProviderKind::Codex => run_ai_cmd(
            &bin,
            workdir,
            home,
            path_env,
            &["exec", "--ephemeral", "--sandbox", "read-only", "--skip-git-repo-check", "-"],
            Some(&prompt),
            AI_GEN_TIMEOUT,
        )?,
        ProviderKind::Antigravity => run_ai_cmd(
            &bin,
            workdir,
            home,
            path_env,
            &[
                "-p",
                &prompt,
                "--output-format",
                "text",
                "--mode",
                "plan",
                "--disable-slash-commands",
            ],
            None,
            AI_GEN_TIMEOUT,
        )?,
    };
    sanitize_ai_title(&raw_out)
}

/// Unified entry: Tier 1 native CLI title -> optional Tier 2 CLI AI generation -> local fallback.
pub(crate) fn resolve_session_title(
    cfg_root: Option<&Path>,
    home: &Path,
    workdir: &Path,
    req: &TitleRequest,
) -> Option<String> {
    if let Some(ref sid) = req.cli_sid
        && let Some(native) = probe_native_cli_title(cfg_root, home, workdir, req.provider, sid)
    {
        return Some(native);
    }

    if req.allow_ai_call {
        if req.wait_for_native_async
            && matches!(req.provider, ProviderKind::Opencode | ProviderKind::Antigravity)
            && let Some(ref sid) = req.cli_sid
        {
            std::thread::sleep(Duration::from_millis(1200));
            if let Some(native) = probe_native_cli_title(cfg_root, home, workdir, req.provider, sid)
            {
                return Some(native);
            }
        }
        if let Some(ai) = generate_ai_title_via_cli(
            cfg_root,
            home,
            workdir,
            req.provider,
            &req.user_text,
            &req.assistant_text,
        ) {
            return Some(ai);
        }
    }

    if req.wait_for_native_async || req.allow_ai_call {
        return fallback_title_from_prompt(&req.user_text);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn recognizes_default_and_custom_titles() {
        assert!(is_default_title("默认对话"));
        assert!(is_default_title("会话 2"));
        assert!(is_default_title("会话 12"));
        assert!(is_default_title("Session 2"));
        assert!(is_default_title("New Chat"));
        assert!(is_default_title("Untitled session"));
        assert!(!is_default_title("多线程 Python 示例"));
        assert!(!is_default_title("Greeting"));
        assert!(!is_default_title("修复登录报错"));
    }

    #[test]
    fn sanitizes_ai_titles_and_fallbacks() {
        assert_eq!(
            sanitize_ai_title("  **\"修复 OpenCode 模型列表。\"** \n解释..."),
            Some("修复 OpenCode 模型列表".to_string())
        );
        assert_eq!(
            sanitize_ai_title("标题：多线程示例"),
            Some("多线程示例".to_string())
        );
        assert_eq!(sanitize_ai_title("Untitled session"), None);
        assert_eq!(sanitize_ai_title("New session - 2026-12-21"), None);
        assert_eq!(
            fallback_title_from_prompt("/review 帮我检查这个模块的并发锁"),
            Some("帮我检查这个模块的并发锁".to_string())
        );
    }

    #[test]
    fn parses_opencode_session_list_tsv() {
        let raw = "\
ses_aaa111\tGreeting\t12/21/2026, 12:02:57 AM
ses_bbb222\t问候\t12/20/2026, 10:52:42 PM
ses_ccc333\tUntitled session\t12/20/2026, 10:33:46 PM
";
        assert_eq!(
            parse_opencode_session_list(raw, "ses_aaa111"),
            Some("Greeting".to_string())
        );
        assert_eq!(
            parse_opencode_session_list(raw, "ses_bbb222"),
            Some("问候".to_string())
        );
        assert_eq!(parse_opencode_session_list(raw, "ses_ccc333"), None);
        assert_eq!(parse_opencode_session_list(raw, "ses_missing"), None);
    }

    #[test]
    fn parses_claude_jsonl_and_codex_index() {
        let claude_tail = r#"{"type":"user","message":"hi"}
{"type":"summary","summary":"Rust 异步架构排查"}
{"type":"custom-title","customTitle":"优化聊天流渲染"}
"#;
        assert_eq!(
            parse_claude_jsonl_title(claude_tail),
            Some("优化聊天流渲染".to_string())
        );
        let summary_only = r#"{"type":"summary","summary":"Rust 异步架构排查"}"#;
        assert_eq!(
            parse_claude_jsonl_title(summary_only),
            Some("Rust 异步架构排查".to_string())
        );

        let codex_tail = r#"{"id":"thr_1","thread_name":"修复并发死锁"}"#;
        assert_eq!(
            parse_codex_index_title(codex_tail, "thr_1"),
            Some("修复并发死锁".to_string())
        );
    }

    #[test]
    fn probes_fake_opencode_session_list_and_claude_jsonl() {
        let root = tempfile::tempdir().unwrap();
        let bin = root.path().join("bin");
        let home = root.path().join("home");
        let work = root.path().join("work");
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir_all(home.join(".claude/projects/demo")).unwrap();
        fs::create_dir_all(&work).unwrap();

        let oc = bin.join("opencode");
        fs::write(
            &oc,
            "#!/bin/sh\nif [ \"$1\" = \"session\" ] && [ \"$2\" = \"list\" ]; then\n  printf 'ses_abc\\t1+1 算术问题\\t12/20/2026\\n'\n  exit 0\nfi\nexit 1\n",
        )
        .unwrap();
        fs::set_permissions(&oc, fs::Permissions::from_mode(0o755)).unwrap();

        let t1 = probe_native_cli_title(
            Some(&bin),
            &home,
            &work,
            ProviderKind::Opencode,
            "ses_abc",
        );
        assert_eq!(t1.as_deref(), Some("1+1 算术问题"));

        fs::write(
            home.join(".claude/projects/demo/cl_123.jsonl"),
            "{\"type\":\"summary\",\"summary\":\"数据库索引优化\"}\n",
        )
        .unwrap();
        let t2 = probe_native_cli_title(
            Some(&bin),
            &home,
            &work,
            ProviderKind::Claude,
            "cl_123",
        );
        assert_eq!(t2.as_deref(), Some("数据库索引优化"));
    }
}
