//! Claude Code CLI chat & session manager agent (replaces server/chat_agent.py).

mod tools;

use crate::fs_safe;
use goldcage_protocol::{
    CHAT_MAX_BYTES, MAX_HISTORY_THINKING_BYTES, MAX_HISTORY_TOOL_INPUT_BYTES,
    MAX_HISTORY_TOOL_OUTPUT_BYTES, MAX_HISTORY_TOOLS, MAX_SESSIONS, TOOL_NAMES,
    chat::{ChatCommand, validate_command},
    path::{clean_title, is_session_id},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::ffi::CString;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::io::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

const DEFAULT_TIMEOUT: Duration = Duration::from_secs(300);
const DEFAULT_TITLE: &str = "默认对话";
const MAX_LINE_BYTES: usize = 60 * 1024;
const MAX_STDIN_LINE: usize = 256 * 1024;
const CLI_MAX_LINE: usize = 4 * 1024 * 1024;
const STDERR_TAIL_BYTES: usize = 8192;
const HISTORY_LINE_LIMIT: usize = 48 * 1024;
const HISTORY_THINKING_LIMIT: usize = 8 * 1024;
const HISTORY_MAX_MESSAGES: usize = 40;
const HISTORY_MAX_TOTAL_BYTES: usize = 384 * 1024;
const ANSWER_MAX_BYTES: usize = 1024 * 1024;
const THINKING_MAX_BYTES: usize = 256 * 1024;

const ERR_CANCEL: &str = "已停止生成。";
const ERR_TIMEOUT: &str = "回答超时，已停止生成。";
const ERR_EMPTY: &str = "没有收到有效回答，请稍后重试。";
const ERR_EXIT: &str = "对话进程意外退出，请重试。";
const ERR_CLI: &str = "调用 Claude Code 失败，请检查登录状态和网络。";
const ERR_STATE: &str = "无法读取或保存会话状态。";
const MG_GENERATING: &str = "正在生成回答，暂时不能切换或修改会话。";
const MG_MAIN: &str = "不能删除主会话。";
const MG_BUSY: &str = "该会话正在其他窗口使用中。";
const MG_LIMIT: &str = "最多保存 24 个会话。";

const SYSTEM_PROMPT: &str = r#"Reply in the user's language using concise Markdown with language-tagged fenced code blocks and unified diffs where helpful.
When presenting structured read-only summaries, stats, tables, or simple bar charts, you may emit a fenced `openui-lang` block using only double-quoted strings and the components Stack, Card, Text, Badge, Stat, Progress, Table, BarChart, and Series, with `root = Stack(...)` on the first line. Never emit interactive actions."#;

#[derive(Clone)]
struct Config {
    cli: PathBuf,
    state_dir: PathBuf,
    home: PathBuf,
    workdir: PathBuf,
    timeout: Duration,
}

fn config_from_env() -> Config {
    let root = std::env::var_os("FARHAVEN_CHAT_ROOT")
        .or_else(|| std::env::var_os("STILLBAY_CHAT_ROOT"))
        .map(PathBuf::from);
    let (cli, state_dir, home) = if let Some(r) = root {
        (r.join("claude"), r.join("state"), r.join("home"))
    } else {
        let farhaven_state = PathBuf::from("/config/.local/state/farhaven");
        let legacy_state = PathBuf::from("/config/.local/state/stillbay");
        let state = if !farhaven_state.exists() && legacy_state.is_dir() && !legacy_state.is_symlink() {
            legacy_state
        } else {
            farhaven_state
        };
        (
            PathBuf::from("/config/.local/bin/claude"),
            state,
            PathBuf::from("/config"),
        )
    };
    let timeout = std::env::var("FARHAVEN_CHAT_TIMEOUT")
        .or_else(|_| std::env::var("STILLBAY_CHAT_TIMEOUT"))
        .ok()
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| *v > 0.0 && v.is_finite())
        .map(|v| Duration::from_secs_f64(v.clamp(0.05, 3600.0)))
        .unwrap_or(DEFAULT_TIMEOUT);
    let workdir = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/workspace/code"));
    Config {
        cli,
        state_dir,
        home,
        workdir,
        timeout,
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct SessionEntry {
    id: String,
    title: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct SessionIndex {
    sessions: Vec<SessionEntry>,
}

#[derive(Clone, Serialize, Deserialize)]
struct HistoryTool {
    name: String,
    status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    input: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    output: Option<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct UsageStats {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    input_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    output_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cache_read_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cost_usd: Option<f64>,
}

impl UsageStats {
    fn is_empty(&self) -> bool {
        self.duration_ms.is_none()
            && self.input_tokens.is_none()
            && self.output_tokens.is_none()
            && self.cache_read_tokens.is_none()
            && self.cost_usd.is_none()
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct HistoryItem {
    role: String,
    text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tools: Option<Vec<HistoryTool>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    thinking: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    usage: Option<UsageStats>,
}

#[derive(Clone, Serialize, Deserialize)]
struct ChatState {
    rev: u64,
    session_id: Option<String>,
    history: Vec<HistoryItem>,
}

impl Default for ChatState {
    fn default() -> Self {
        Self {
            rev: 0,
            session_id: None,
            history: Vec::new(),
        }
    }
}

fn valid_cli_sid(s: &str) -> bool {
    let mut b = s.bytes();
    let Some(first) = b.next() else {
        return false;
    };
    first.is_ascii_alphanumeric()
        && s.len() <= 128
        && b.all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

fn truncate_text(text: &str, max_bytes: usize, suffix: &str) -> String {
    if text.len() <= max_bytes {
        return text.to_string();
    }
    let cap = max_bytes.saturating_sub(suffix.len());
    let mut end = cap;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{suffix}", &text[..end])
}

fn history_item_bytes(m: &HistoryItem) -> usize {
    let tools_bytes: usize = m.tools.as_ref().map_or(0, |list| {
        list.iter()
            .map(|t| {
                t.name.len()
                    + t.status.len()
                    + t.input.as_deref().map_or(0, str::len)
                    + t.output.as_deref().map_or(0, str::len)
            })
            .sum()
    });
    m.text.len() + m.thinking.as_deref().map_or(0, str::len) + tools_bytes
}

fn trim_history(mut history: Vec<HistoryItem>) -> Vec<HistoryItem> {
    while history.len() > HISTORY_MAX_MESSAGES {
        if history.len() >= 2 {
            history.drain(..2);
        } else {
            history.clear();
        }
    }
    loop {
        let total: usize = history.iter().map(history_item_bytes).sum();
        if total <= HISTORY_MAX_TOTAL_BYTES || history.is_empty() {
            break;
        }
        if history.len() >= 2 {
            history.drain(..2);
        } else {
            history.clear();
        }
    }
    while history.first().is_some_and(|m| m.role != "user") {
        history.remove(0);
    }
    history
}

fn extract_usage(obj: &Value) -> Option<UsageStats> {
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

fn sanitize_usage(stats: &UsageStats) -> Option<Value> {
    let mut map = serde_json::Map::new();
    if let Some(v) = stats.duration_ms {
        map.insert("duration_ms".to_string(), json!(v));
    }
    if let Some(v) = stats.input_tokens {
        map.insert("input_tokens".to_string(), json!(v));
    }
    if let Some(v) = stats.output_tokens {
        map.insert("output_tokens".to_string(), json!(v));
    }
    if let Some(v) = stats.cache_read_tokens {
        map.insert("cache_read_tokens".to_string(), json!(v));
    }
    if let Some(v) = stats.cost_usd
        && v.is_finite()
        && v >= 0.0
    {
        map.insert("cost_usd".to_string(), json!(v));
    }
    (!map.is_empty()).then_some(Value::Object(map))
}

fn classify_error(raw: &str, fallback: &'static str) -> &'static str {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("401")
        || lower.contains("unauthorized")
        || lower.contains("not logged in")
        || lower.contains("invalid api key")
        || lower.contains("authentication")
    {
        "Claude Code 未登录或认证已失效，请在桌面终端重新登录后重试。"
    } else if lower.contains("429") || lower.contains("529") || lower.contains("rate limit") {
        "请求过于频繁或服务繁忙，请稍后重试。"
    } else if lower.contains("session") && lower.contains("not found") {
        "原有会话上下文已失效，请清空当前会话后重试。"
    } else if lower.contains("proxy")
        || lower.contains("certificate")
        || lower.contains("network")
        || lower.contains("connection refused")
        || lower.contains("timed out")
    {
        "网络连接失败，请检查代理网关状态。"
    } else {
        fallback
    }
}

fn state_filename(sid: &str) -> String {
    if sid == "main" {
        "chat.json".to_string()
    } else {
        format!("chat-{sid}.json")
    }
}

fn lock_filename(sid: &str) -> String {
    if sid == "main" {
        "chat.lock".to_string()
    } else {
        format!("chat-{sid}.lock")
    }
}

fn open_state_dir(path: &Path) -> io::Result<OwnedFd> {
    std::fs::create_dir_all(path)?;
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700));
    }
    let fd = fs_safe::open_dir_path(path, false)?;
    let st = fs_safe::fstat_fd(fd.as_raw_fd())?;
    let uid = unsafe { libc::getuid() };
    if !st.is_dir() || st.uid != uid {
        return Err(io::Error::from_raw_os_error(libc::EPERM));
    }
    Ok(fd)
}

fn open_lock_file(dir_fd: i32, name: &str) -> io::Result<OwnedFd> {
    let cs = CString::new(name).map_err(|_| io::Error::from_raw_os_error(libc::EINVAL))?;
    let flags = libc::O_RDWR | libc::O_CREAT | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    let fd = unsafe { libc::openat(dir_fd, cs.as_ptr(), flags, 0o600 as libc::c_uint) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let owned = unsafe { OwnedFd::from_raw_fd(fd) };
    let st = fs_safe::fstat_fd(owned.as_raw_fd())?;
    let uid = unsafe { libc::getuid() };
    if !st.is_reg() || st.uid != uid {
        return Err(io::Error::from_raw_os_error(libc::EPERM));
    }
    Ok(owned)
}

struct Output {
    dead: Arc<Mutex<bool>>,
    write_lock: Mutex<()>,
}

impl Output {
    fn new() -> Self {
        Self {
            dead: Arc::new(Mutex::new(false)),
            write_lock: Mutex::new(()),
        }
    }

    fn is_dead(&self) -> bool {
        *self.dead.lock().unwrap()
    }

    fn send(&self, val: &Value) -> bool {
        let _g = self.write_lock.lock().unwrap();
        if *self.dead.lock().unwrap() {
            return false;
        }
        let Ok(mut bytes) = serde_json::to_vec(val) else {
            return false;
        };
        bytes.push(b'\n');
        let stdout = io::stdout();
        let mut out = stdout.lock();
        if out.write_all(&bytes).is_err() || out.flush().is_err() {
            *self.dead.lock().unwrap() = true;
            return false;
        }
        true
    }

    fn send_chunked_text(&self, kind: &str, text: &str) {
        let mut rest = text;
        while !rest.is_empty() {
            let mut end = rest.len().min(MAX_LINE_BYTES / 2);
            while end > 0 && !rest.is_char_boundary(end) {
                end -= 1;
            }
            if end == 0 {
                end = rest.chars().next().map(|c| c.len_utf8()).unwrap_or(0);
            }
            let chunk = &rest[..end];
            self.send(&json!({"type": kind, "text": chunk}));
            rest = &rest[end..];
        }
    }
}

enum Event {
    StdinLine(String),
    StdinEof,
    CliLine(u64, String),
    CliEof(u64),
}

struct Turn {
    id: u64,
    proc: Child,
    lock_fd: OwnedFd,
    user_text: String,
    with_tools: bool,
    tools: Option<tools::Tools>,
    deadline: Instant,
    streamed: String,
    assistant_texts: Vec<String>,
    answer_bytes: usize,
    thinking_streamed: String,
    thinking_bytes: usize,
    assistant_thinkings: Vec<String>,
    init_sid: Option<String>,
    last_sid: Option<String>,
    stderr_tail: Arc<Mutex<Vec<u8>>>,
    finished: bool,
}

fn kill_child_group(child: &mut Child, natural_wait: Option<Duration>) {
    let pid = child.id() as i32;
    if let Some(wait) = natural_wait {
        let deadline = Instant::now() + wait;
        while Instant::now() < deadline {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    unsafe {
        libc::kill(-pid, libc::SIGTERM);
    }
    let term_dl = Instant::now() + Duration::from_millis(400);
    while Instant::now() < term_dl {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    unsafe {
        libc::kill(-pid, libc::SIGKILL);
    }
    let _ = child.wait();
}

struct Agent {
    cfg: Config,
    dir_fd: OwnedFd,
    out: Arc<Output>,
    session: String,
    rev: u64,
    session_id: Option<String>,
    turn_seq: u64,
    turn: Option<Turn>,
}

impl Agent {
    fn new(cfg: Config) -> io::Result<Self> {
        let dir_fd = open_state_dir(&cfg.state_dir)?;
        Ok(Self {
            cfg,
            dir_fd,
            out: Arc::new(Output::new()),
            session: "main".to_string(),
            rev: 0,
            session_id: None,
            turn_seq: 0,
            turn: None,
        })
    }

    fn read_index_locked(&self) -> SessionIndex {
        let fallback = SessionIndex {
            sessions: vec![SessionEntry {
                id: "main".to_string(),
                title: DEFAULT_TITLE.to_string(),
            }],
        };
        let Ok((fd, _)) = fs_safe::open_regular_at(self.dir_fd.as_raw_fd(), "sessions.json") else {
            return fallback;
        };
        let Ok(bytes) = fs_safe::read_fd_limited(fd.as_raw_fd(), 256 * 1024) else {
            return fallback;
        };
        let Ok(mut idx) = serde_json::from_slice::<SessionIndex>(&bytes) else {
            return fallback;
        };
        let mut seen = HashSet::new();
        let mut cleaned = Vec::new();
        let mut has_main = false;
        for mut item in idx.sessions.drain(..) {
            if !is_session_id(&item.id) || seen.contains(&item.id) {
                continue;
            }
            let Some(t) = clean_title(&item.title) else {
                continue;
            };
            item.title = t;
            if item.id == "main" {
                has_main = true;
            }
            seen.insert(item.id.clone());
            cleaned.push(item);
            if cleaned.len() >= MAX_SESSIONS {
                break;
            }
        }
        if !has_main {
            cleaned.insert(
                0,
                SessionEntry {
                    id: "main".to_string(),
                    title: DEFAULT_TITLE.to_string(),
                },
            );
        } else {
            cleaned.sort_by_key(|e| if e.id == "main" { 0 } else { 1 });
        }
        SessionIndex { sessions: cleaned }
    }

    fn write_index_locked(&self, idx: &SessionIndex) -> io::Result<()> {
        let bytes = serde_json::to_vec(idx)
            .map_err(|_| io::Error::from_raw_os_error(libc::EINVAL))?;
        fs_safe::atomic_replace_at(self.dir_fd.as_raw_fd(), "sessions.json", &bytes, 0o600, None)
    }

    fn read_state(&self, sid: &str) -> ChatState {
        let name = state_filename(sid);
        let Ok((fd, _)) = fs_safe::open_regular_at(self.dir_fd.as_raw_fd(), &name) else {
            return ChatState::default();
        };
        let Ok(bytes) = fs_safe::read_fd_limited(fd.as_raw_fd(), 1024 * 1024) else {
            return ChatState::default();
        };
        let mut st = serde_json::from_slice::<ChatState>(&bytes).unwrap_or_default();
        if st.session_id.as_deref().is_some_and(|s| !valid_cli_sid(s)) {
            st.session_id = None;
        }
        st.history = trim_history(st.history);
        st
    }

    fn write_state(&self, sid: &str, st: &ChatState) -> io::Result<()> {
        let bytes = serde_json::to_vec(st)
            .map_err(|_| io::Error::from_raw_os_error(libc::EINVAL))?;
        fs_safe::atomic_replace_at(
            self.dir_fd.as_raw_fd(),
            &state_filename(sid),
            &bytes,
            0o600,
            None,
        )
    }

    fn session_busy(&self, sid: &str) -> bool {
        let Ok(fd) = open_lock_file(self.dir_fd.as_raw_fd(), &lock_filename(sid)) else {
            return false;
        };
        match fs_safe::try_flock_exclusive(fd.as_raw_fd()) {
            Ok(true) => {
                fs_safe::flock_unlock(fd.as_raw_fd());
                false
            }
            _ => true,
        }
    }

    fn hold_session(&self, sid: &str) -> Result<OwnedFd, &'static str> {
        let _ = fs_safe::flock_exclusive_blocking(self.dir_fd.as_raw_fd());
        let idx = self.read_index_locked();
        let exists = sid == "main" || idx.sessions.iter().any(|s| s.id == sid);
        let res = if !exists {
            Err("missing")
        } else {
            match open_lock_file(self.dir_fd.as_raw_fd(), &lock_filename(sid)) {
                Ok(fd) => match fs_safe::try_flock_exclusive(fd.as_raw_fd()) {
                    Ok(true) => Ok(fd),
                    Ok(false) => Err("busy"),
                    Err(_) => Err("error"),
                },
                Err(_) => Err("error"),
            }
        };
        fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
        res
    }

    fn emit_history(&self, st: &ChatState) {
        let fits = |val: &Value| {
            serde_json::to_vec(val).is_ok_and(|b| b.len() + 1 <= MAX_LINE_BYTES)
        };
        for item in &st.history {
            if item.role == "assistant" {
                let mut text = truncate_text(&item.text, HISTORY_LINE_LIMIT, "…（已截断）");
                let mut thinking = item
                    .thinking
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .map(|s| truncate_text(s, MAX_HISTORY_THINKING_BYTES, "…（已截断）"));
                let usage = item.usage.as_ref().and_then(sanitize_usage);
                let mut tools: Vec<Value> = item
                    .tools
                    .as_deref()
                    .unwrap_or(&[])
                    .iter()
                    .filter(|t| {
                        TOOL_NAMES.contains(&t.name.as_str())
                            && matches!(t.status.as_str(), "success" | "failed" | "denied")
                    })
                    .take(MAX_HISTORY_TOOLS)
                    .map(|t| {
                        let mut obj = json!({"name": t.name, "status": t.status});
                        if let Some(ref inp) = t.input
                            && !inp.is_empty()
                        {
                            obj["input"] = json!(truncate_text(
                                inp,
                                MAX_HISTORY_TOOL_INPUT_BYTES,
                                "…（已截断）"
                            ));
                        }
                        if let Some(ref out) = t.output
                            && !out.is_empty()
                        {
                            obj["output"] = json!(truncate_text(
                                out,
                                MAX_HISTORY_TOOL_OUTPUT_BYTES,
                                "…（已截断）"
                            ));
                        }
                        obj
                    })
                    .collect();

                let build_frame = |text: &str,
                                   thinking: &Option<String>,
                                   tools: &[Value],
                                   usage: &Option<Value>| {
                    let mut frame = json!({
                        "type": "history",
                        "role": "assistant",
                        "text": text,
                    });
                    if let Some(th) = thinking {
                        frame["thinking"] = json!(th);
                    }
                    if !tools.is_empty() {
                        frame["tools"] = Value::Array(tools.to_vec());
                    }
                    if let Some(u) = usage {
                        frame["usage"] = u.clone();
                    }
                    frame
                };

                let mut frame = build_frame(&text, &thinking, &tools, &usage);
                if !fits(&frame) {
                    for t in &mut tools {
                        if let Some(m) = t.as_object_mut() {
                            m.remove("output");
                        }
                    }
                    frame = build_frame(&text, &thinking, &tools, &usage);
                }
                if !fits(&frame) {
                    for t in &mut tools {
                        if let Some(m) = t.as_object_mut() {
                            m.remove("input");
                        }
                    }
                    frame = build_frame(&text, &thinking, &tools, &usage);
                }
                if !fits(&frame) {
                    thinking = None;
                    frame = build_frame(&text, &thinking, &tools, &usage);
                }
                if !fits(&frame) {
                    let cap = MAX_LINE_BYTES.saturating_sub(4096);
                    text = truncate_text(&text, cap, "…（已截断）");
                    frame = build_frame(&text, &thinking, &tools, &usage);
                }
                self.out.send(&frame);
            } else {
                self.out.send(&json!({
                    "type": "history",
                    "role": "user",
                    "text": truncate_text(&item.text, HISTORY_LINE_LIMIT, "…（已截断）"),
                }));
            }
        }
    }

    fn emit_sessions(&self, idx: &SessionIndex) {
        let items: Vec<Value> = idx
            .sessions
            .iter()
            .map(|e| json!({"id": e.id, "title": e.title}))
            .collect();
        self.out.send(&json!({
            "type": "sessions",
            "active": self.session,
            "items": items,
        }));
    }

    fn switch_to(&mut self, sid: &str, idx: Option<&SessionIndex>) {
        self.session = sid.to_string();
        let st = self.read_state(sid);
        self.rev = st.rev;
        self.session_id = st.session_id.clone();
        let busy = self.session_busy(sid);
        self.out.send(&json!({"type": "selected", "id": self.session}));
        self.emit_history(&st);
        self.out.send(&json!({"type": "ready", "busy": busy}));
        if let Some(i) = idx {
            self.emit_sessions(i);
        } else {
            let _ = fs_safe::flock_exclusive_blocking(self.dir_fd.as_raw_fd());
            let fresh = self.read_index_locked();
            fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
            self.emit_sessions(&fresh);
        }
    }

    fn build_cli_cmd(&self, with_tools: bool) -> Command {
        let mut cmd = Command::new(&self.cfg.cli);
        cmd.env_clear()
            .env("HOME", &self.cfg.home)
            .env("USER", "abc")
            .env("LOGNAME", "abc")
            .env(
                "PATH",
                "/config/.local/bin:/usr/local/bin:/usr/bin:/bin",
            )
            .env("LANG", "C.UTF-8")
            .env("LC_ALL", "C.UTF-8")
            .env("TERM", "dumb")
            .current_dir(&self.cfg.workdir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Ok(tz) = std::env::var("TZ")
            && !tz.is_empty()
            && tz.len() <= 64
            && tz
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'+' | b'-' | b'/'))
        {
            cmd.env("TZ", tz);
        }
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
        if let Some(ref sid) = self.session_id
            && valid_cli_sid(sid)
        {
            cmd.args(["--resume", sid]);
        }
        unsafe {
            cmd.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
        cmd
    }

    fn cmd_send(
        &mut self,
        text: String,
        with_tools: bool,
        auto_read: bool,
        tx: &mpsc::Sender<Event>,
    ) {
        if self.turn.is_some() {
            self.out.send(&json!({"type": "busy"}));
            return;
        }
        let lock_fd = match self.hold_session(&self.session) {
            Ok(fd) => fd,
            Err("busy") => {
                self.out.send(&json!({"type": "busy"}));
                return;
            }
            Err(_) => {
                self.out.send(&json!({"type": "error", "message": ERR_STATE}));
                return;
            }
        };
        let fresh = self.read_state(&self.session);
        if fresh.rev != self.rev {
            drop(lock_fd);
            self.out.send(&json!({"type": "busy"}));
            return;
        }
        self.session_id = fresh.session_id;

        let mut cmd = self.build_cli_cmd(with_tools);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(_) => {
                drop(lock_fd);
                self.out.send(&json!({"type": "error", "message": ERR_CLI}));
                return;
            }
        };
        let Some(mut stdin) = child.stdin.take() else {
            kill_child_group(&mut child, None);
            drop(lock_fd);
            self.out.send(&json!({"type": "error", "message": ERR_CLI}));
            return;
        };
        let Some(stdout) = child.stdout.take() else {
            kill_child_group(&mut child, None);
            drop(lock_fd);
            self.out.send(&json!({"type": "error", "message": ERR_CLI}));
            return;
        };
        let Some(stderr) = child.stderr.take() else {
            kill_child_group(&mut child, None);
            drop(lock_fd);
            self.out.send(&json!({"type": "error", "message": ERR_CLI}));
            return;
        };

        let tools_bridge = if with_tools {
            let out_ref = Arc::clone(&self.out);
            let mut bridge = tools::Tools::new(
                stdin,
                auto_read,
                Arc::new(move |val| {
                    out_ref.send(val);
                }),
            );
            if !bridge.start(&text) {
                bridge.close();
                kill_child_group(&mut child, None);
                drop(lock_fd);
                self.out.send(&json!({"type": "error", "message": ERR_CLI}));
                return;
            }
            Some(bridge)
        } else {
            let _ = stdin.write_all(text.as_bytes());
            let _ = stdin.flush();
            drop(stdin);
            None
        };

        self.turn_seq += 1;
        let tid = self.turn_seq;
        let stderr_tail = Arc::new(Mutex::new(Vec::new()));
        let err_buf = Arc::clone(&stderr_tail);
        std::thread::spawn(move || {
            let mut r = stderr;
            let mut chunk = [0u8; 4096];
            loop {
                match r.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let mut tail = err_buf.lock().unwrap();
                        tail.extend_from_slice(&chunk[..n]);
                        if tail.len() > STDERR_TAIL_BYTES {
                            let drop_n = tail.len() - STDERR_TAIL_BYTES;
                            tail.drain(..drop_n);
                        }
                    }
                }
            }
        });

        let tx_out = tx.clone();
        std::thread::spawn(move || {
            let mut r = BufReader::new(stdout);
            let mut buf = Vec::new();
            loop {
                buf.clear();
                match r.by_ref().take((CLI_MAX_LINE + 1) as u64).read_until(b'\n', &mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        if buf.len() > CLI_MAX_LINE {
                            if !buf.ends_with(b"\n") {
                                let mut sink = [0u8; 8192];
                                while let Ok(k) = r.read(&mut sink) {
                                    if k == 0 || sink[..k].contains(&b'\n') {
                                        break;
                                    }
                                }
                            }
                            continue;
                        }
                        if let Ok(line) = String::from_utf8(buf.clone()) {
                            let trimmed = line.trim();
                            if !trimmed.is_empty()
                                && tx_out.send(Event::CliLine(tid, trimmed.to_string())).is_err()
                            {
                                break;
                            }
                        }
                    }
                }
            }
            let _ = tx_out.send(Event::CliEof(tid));
        });

        self.out.send(&json!({"type": "user", "text": text}));
        self.turn = Some(Turn {
            id: tid,
            proc: child,
            lock_fd,
            user_text: text,
            with_tools,
            tools: tools_bridge,
            deadline: Instant::now() + self.cfg.timeout,
            streamed: String::new(),
            assistant_texts: Vec::new(),
            answer_bytes: 0,
            thinking_streamed: String::new(),
            thinking_bytes: 0,
            assistant_thinkings: Vec::new(),
            init_sid: None,
            last_sid: None,
            stderr_tail,
            finished: false,
        });
    }

    fn abort_turn(&mut self, msg: &'static str) {
        if let Some(mut turn) = self.turn.take() {
            turn.finished = true;
            if let Some(ref mut tb) = turn.tools {
                tb.close();
            }
            kill_child_group(&mut turn.proc, None);
            drop(turn.lock_fd);
            self.out.send(&json!({"type": "error", "message": msg}));
        }
    }

    fn on_cli_line(&mut self, tid: u64, line: String) {
        let Some(turn) = self.turn.as_mut() else {
            return;
        };
        if turn.id != tid || turn.finished {
            return;
        }
        let Ok(obj) = serde_json::from_str::<Value>(&line) else {
            return;
        };
        if let Some(ref mut tb) = turn.tools
            && tb.handle(&obj).is_err()
        {
            self.abort_turn(ERR_CLI);
            return;
        }
        let Some(turn) = self.turn.as_mut() else {
            return;
        };
        if let Some(sid) = obj.get("session_id").and_then(Value::as_str)
            && valid_cli_sid(sid)
        {
            turn.last_sid = Some(sid.to_string());
            if obj.get("type").and_then(Value::as_str) == Some("system")
                && obj.get("subtype").and_then(Value::as_str) == Some("init")
            {
                turn.init_sid = Some(sid.to_string());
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
                        && !delta.is_empty()
                    {
                        let rem = ANSWER_MAX_BYTES.saturating_sub(turn.answer_bytes);
                        if rem > 0 {
                            let clipped = if delta.len() > rem {
                                let mut e = rem;
                                while e > 0 && !delta.is_char_boundary(e) {
                                    e -= 1;
                                }
                                &delta[..e]
                            } else {
                                delta
                            };
                            turn.answer_bytes += clipped.len();
                            turn.streamed.push_str(clipped);
                            self.out.send_chunked_text("delta", clipped);
                        }
                    } else if delta_type == Some("thinking_delta")
                        && let Some(thinking) =
                            delta_obj.and_then(|d| d.get("thinking")).and_then(Value::as_str)
                        && !thinking.is_empty()
                    {
                        let rem = THINKING_MAX_BYTES.saturating_sub(turn.thinking_bytes);
                        if rem > 0 {
                            let clipped = if thinking.len() > rem {
                                let mut e = rem;
                                while e > 0 && !thinking.is_char_boundary(e) {
                                    e -= 1;
                                }
                                &thinking[..e]
                            } else {
                                thinking
                            };
                            turn.thinking_bytes += clipped.len();
                            turn.thinking_streamed.push_str(clipped);
                            self.out.send_chunked_text("thinking", clipped);
                        }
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
                                    turn.assistant_texts.push(t.to_string());
                                }
                            }
                            Some("thinking") => {
                                if let Some(t) = block.get("thinking").and_then(Value::as_str)
                                    && !t.is_empty()
                                {
                                    turn.assistant_thinkings.push(t.to_string());
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
            Some("result") => self.finish_result(obj),
            _ => {}
        }
    }

    fn finish_result(&mut self, obj: Value) {
        let Some(mut turn) = self.turn.take() else {
            return;
        };
        turn.finished = true;
        let is_error = obj.get("is_error").and_then(Value::as_bool).unwrap_or(false)
            || !matches!(
                obj.get("subtype").and_then(Value::as_str),
                None | Some("success")
            );
        let summary_tools: Vec<HistoryTool> = turn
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
        if let Some(ref mut tb) = turn.tools {
            tb.close();
        }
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
            let tail = turn.stderr_tail.lock().unwrap();
            msg_buf.push('\n');
            msg_buf.push_str(&String::from_utf8_lossy(&tail));
            drop(tail);
            kill_child_group(&mut turn.proc, Some(Duration::from_millis(500)));
            drop(turn.lock_fd);
            self.out
                .send(&json!({"type": "error", "message": classify_error(&msg_buf, ERR_CLI)}));
            return;
        }
        let full = if !turn.assistant_texts.is_empty() {
            turn.assistant_texts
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
            turn.streamed.clone()
        } else {
            if full.starts_with(&turn.streamed) && full.len() > turn.streamed.len() {
                let extra = &full[turn.streamed.len()..];
                self.out.send_chunked_text("delta", extra);
            } else if turn.streamed.is_empty() {
                self.out.send_chunked_text("delta", &full);
            }
            full
        };
        let full_thinking = if !turn.assistant_thinkings.is_empty() {
            turn.assistant_thinkings
                .iter()
                .filter(|s| !s.is_empty())
                .map(String::as_str)
                .collect::<Vec<_>>()
                .join("\n\n")
        } else {
            turn.thinking_streamed.clone()
        };
        if turn.thinking_streamed.is_empty() && !full_thinking.is_empty() {
            self.out.send_chunked_text("thinking", &full_thinking);
        }
        let usage = extract_usage(&obj);
        if final_text.is_empty() && summary_tools.is_empty() && full_thinking.is_empty() {
            kill_child_group(&mut turn.proc, Some(Duration::from_millis(500)));
            drop(turn.lock_fd);
            self.out.send(&json!({"type": "error", "message": ERR_EMPTY}));
            return;
        }
        let next_sid = obj
            .get("session_id")
            .and_then(Value::as_str)
            .filter(|s| valid_cli_sid(s))
            .map(str::to_string)
            .or(turn.init_sid)
            .or(turn.last_sid)
            .or_else(|| self.session_id.clone());

        let mut st = self.read_state(&self.session);
        st.rev += 1;
        st.session_id = next_sid.clone();
        st.history.push(HistoryItem {
            role: "user".to_string(),
            text: truncate_text(&turn.user_text, HISTORY_LINE_LIMIT, "…（已截断）"),
            tools: None,
            thinking: None,
            usage: None,
        });
        st.history.push(HistoryItem {
            role: "assistant".to_string(),
            text: truncate_text(&final_text, HISTORY_LINE_LIMIT, "…（已截断）"),
            tools: (!summary_tools.is_empty()).then_some(summary_tools),
            thinking: (!full_thinking.is_empty())
                .then(|| truncate_text(&full_thinking, HISTORY_THINKING_LIMIT, "…（已截断）")),
            usage: usage.clone(),
        });
        st.history = trim_history(st.history);
        let save_ok = self.write_state(&self.session, &st).is_ok();
        if save_ok {
            self.rev = st.rev;
            self.session_id = next_sid;
        }
        kill_child_group(&mut turn.proc, Some(Duration::from_secs(1)));
        drop(turn.lock_fd);
        if save_ok {
            if let Some(ref u) = usage
                && let Some(u_val) = sanitize_usage(u)
            {
                self.out.send(&json!({"type": "done", "usage": u_val}));
            } else {
                self.out.send(&json!({"type": "done"}));
            }
        } else {
            self.out.send(&json!({"type": "error", "message": ERR_STATE}));
        }
    }

    fn on_cli_eof(&mut self, tid: u64) {
        let Some(mut turn) = self.turn.take() else {
            return;
        };
        if turn.id != tid || turn.finished {
            self.turn = Some(turn);
            return;
        }
        turn.finished = true;
        if let Some(ref mut tb) = turn.tools {
            tb.close();
        }
        kill_child_group(&mut turn.proc, Some(Duration::from_millis(500)));
        let tail = turn.stderr_tail.lock().unwrap();
        let msg = classify_error(&String::from_utf8_lossy(&tail), ERR_EXIT);
        drop(tail);
        drop(turn.lock_fd);
        self.out.send(&json!({"type": "error", "message": msg}));
    }

    fn cmd_manage(&mut self, cmd: ChatCommand) {
        if self.turn.is_some() {
            self.out.send(&json!({"type": "management_error", "message": MG_GENERATING}));
            return;
        }
        match cmd {
            ChatCommand::Create { title } => {
                let _ = fs_safe::flock_exclusive_blocking(self.dir_fd.as_raw_fd());
                let mut idx = self.read_index_locked();
                if idx.sessions.len() >= MAX_SESSIONS {
                    fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
                    self.out.send(&json!({"type": "management_error", "message": MG_LIMIT}));
                    return;
                }
                let id = fs_safe::random_hex16();
                idx.sessions.push(SessionEntry {
                    id: id.clone(),
                    title,
                });
                let saved = self.write_index_locked(&idx).is_ok();
                fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
                if !saved {
                    self.out.send(&json!({"type": "management_error", "message": ERR_STATE}));
                    return;
                }
                self.switch_to(&id, Some(&idx));
            }
            ChatCommand::Select { id } => {
                let _ = fs_safe::flock_exclusive_blocking(self.dir_fd.as_raw_fd());
                let idx = self.read_index_locked();
                fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
                if id != "main" && !idx.sessions.iter().any(|s| s.id == id) {
                    self.out.send(&json!({"type": "management_error", "message": "会话不存在。"}));
                    return;
                }
                self.switch_to(&id, Some(&idx));
            }
            ChatCommand::Rename { id, title } => {
                let _ = fs_safe::flock_exclusive_blocking(self.dir_fd.as_raw_fd());
                let mut idx = self.read_index_locked();
                let Some(entry) = idx.sessions.iter_mut().find(|s| s.id == id) else {
                    fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
                    self.out.send(&json!({"type": "management_error", "message": "会话不存在。"}));
                    return;
                };
                entry.title = title;
                let saved = self.write_index_locked(&idx).is_ok();
                fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
                if saved {
                    self.emit_sessions(&idx);
                } else {
                    self.out.send(&json!({"type": "management_error", "message": ERR_STATE}));
                }
            }
            ChatCommand::Delete { id } => {
                if id == "main" {
                    self.out.send(&json!({"type": "management_error", "message": MG_MAIN}));
                    return;
                }
                let _ = fs_safe::flock_exclusive_blocking(self.dir_fd.as_raw_fd());
                let mut idx = self.read_index_locked();
                if !idx.sessions.iter().any(|s| s.id == id) {
                    fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
                    self.out.send(&json!({"type": "management_error", "message": "会话不存在。"}));
                    return;
                }
                if self.session_busy(&id) {
                    fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
                    self.out.send(&json!({"type": "management_error", "message": MG_BUSY}));
                    return;
                }
                idx.sessions.retain(|s| s.id != id);
                let saved = self.write_index_locked(&idx).is_ok();
                if saved {
                    let _ = fs_safe::unlink_at(self.dir_fd.as_raw_fd(), &state_filename(&id), false);
                    let _ = fs_safe::unlink_at(self.dir_fd.as_raw_fd(), &lock_filename(&id), false);
                }
                fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
                if !saved {
                    self.out.send(&json!({"type": "management_error", "message": ERR_STATE}));
                    return;
                }
                if self.session == id {
                    self.switch_to("main", Some(&idx));
                } else {
                    self.emit_sessions(&idx);
                }
            }
            _ => {}
        }
    }

    fn cmd_reset(&mut self) {
        if self.turn.is_some() {
            self.abort_turn(ERR_CANCEL);
        }
        let Ok(lock_fd) = self.hold_session(&self.session) else {
            self.out.send(&json!({"type": "busy"}));
            return;
        };
        let fresh = self.read_state(&self.session);
        if fresh.rev != self.rev {
            drop(lock_fd);
            self.out.send(&json!({"type": "busy"}));
            return;
        }
        let next = ChatState {
            rev: fresh.rev + 1,
            session_id: None,
            history: Vec::new(),
        };
        let ok = self.write_state(&self.session, &next).is_ok();
        drop(lock_fd);
        if ok {
            self.rev = next.rev;
            self.session_id = None;
            self.out.send(&json!({"type": "reset"}));
        } else {
            self.out.send(&json!({"type": "error", "message": ERR_STATE}));
        }
    }

    fn cmd_sessions(&mut self) {
        let _ = fs_safe::flock_exclusive_blocking(self.dir_fd.as_raw_fd());
        let idx = self.read_index_locked();
        fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
        let exists = self.session == "main" || idx.sessions.iter().any(|s| s.id == self.session);
        if !exists && self.turn.is_none() {
            self.switch_to("main", Some(&idx));
        } else {
            self.emit_sessions(&idx);
        }
    }

    fn handle_stdin_line(&mut self, line: &str, tx: &mpsc::Sender<Event>) {
        let Ok(cmd) = serde_json::from_str::<ChatCommand>(line) else {
            return;
        };
        let Ok(cmd) = validate_command(cmd) else {
            return;
        };
        match cmd {
            ChatCommand::Send {
                text,
                tools,
                auto_read,
            } => {
                if text.len() <= CHAT_MAX_BYTES {
                    let use_tools = tools.unwrap_or(false);
                    self.cmd_send(text, use_tools, use_tools && auto_read.unwrap_or(false), tx);
                }
            }
            ChatCommand::Cancel => {
                if self.turn.is_some() {
                    self.abort_turn(ERR_CANCEL);
                } else if self.session_busy(&self.session) {
                    self.out.send(&json!({"type": "busy"}));
                } else {
                    self.out.send(&json!({"type": "done"}));
                }
            }
            ChatCommand::Reset => self.cmd_reset(),
            ChatCommand::Decision { id, allow } => {
                if let Some(ref mut turn) = self.turn
                    && let Some(ref mut tb) = turn.tools
                {
                    tb.decide(&id, allow);
                }
            }
            ChatCommand::Sessions => self.cmd_sessions(),
            other => self.cmd_manage(other),
        }
    }

    fn run(mut self) -> i32 {
        unsafe {
            libc::umask(0o077);
            libc::signal(libc::SIGPIPE, libc::SIG_IGN);
        }
        let st = self.read_state(&self.session);
        self.rev = st.rev;
        self.session_id = st.session_id.clone();
        self.emit_history(&st);
        let busy = self.session_busy(&self.session);
        self.out.send(&json!({"type": "ready", "busy": busy}));

        let (tx, rx) = mpsc::channel::<Event>();
        let tx_in = tx.clone();
        std::thread::spawn(move || {
            let stdin = io::stdin();
            let mut r = BufReader::new(stdin.lock());
            let mut buf = Vec::new();
            loop {
                buf.clear();
                match r.by_ref().take((MAX_STDIN_LINE + 1) as u64).read_until(b'\n', &mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        if buf.len() > MAX_STDIN_LINE {
                            continue;
                        }
                        if let Ok(line) = String::from_utf8(buf.clone()) {
                            let trimmed = line.trim();
                            if !trimmed.is_empty()
                                && tx_in.send(Event::StdinLine(trimmed.to_string())).is_err()
                            {
                                break;
                            }
                        }
                    }
                }
            }
            let _ = tx_in.send(Event::StdinEof);
        });

        let mut stdin_open = true;
        loop {
            if let Some(ref mut turn) = self.turn {
                if let Some(ref mut tb) = turn.tools {
                    tb.tick();
                }
                if Instant::now() >= turn.deadline {
                    self.abort_turn(ERR_TIMEOUT);
                }
            }
            if (!stdin_open || self.out.is_dead()) && self.turn.is_none() {
                break;
            }
            match rx.recv_timeout(Duration::from_millis(50)) {
                Ok(Event::StdinLine(line)) => self.handle_stdin_line(&line, &tx),
                Ok(Event::StdinEof) => {
                    stdin_open = false;
                    // Pure-QA turns keep running in background; tool turns must abort on disconnect.
                    if self.turn.as_ref().is_some_and(|t| t.with_tools) {
                        self.abort_turn(ERR_CANCEL);
                        break;
                    }
                }
                Ok(Event::CliLine(tid, line)) => self.on_cli_line(tid, line),
                Ok(Event::CliEof(tid)) => self.on_cli_eof(tid),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        0
    }
}

pub fn run_cli() -> i32 {
    let cfg = config_from_env();
    let agent = match Agent::new(cfg) {
        Ok(a) => a,
        Err(_) => {
            let line = json!({"type": "error", "message": ERR_STATE}).to_string() + "\n";
            let _ = fs_safe::write_all_fd(1, line.as_bytes());
            return 1;
        }
    };
    agent.run()
}
