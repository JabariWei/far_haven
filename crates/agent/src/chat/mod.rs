//! Multi-CLI chat & session manager agent (Claude Code, Codex, Antigravity, OpenCode).

mod antigravity;
mod claude;
mod codex;
mod opencode;
pub(crate) mod provider;
mod tools;

use crate::fs_safe;
use goldcage_protocol::{
    CHAT_MAX_BYTES, MAX_HISTORY_THINKING_BYTES, MAX_HISTORY_TOOL_INPUT_BYTES,
    MAX_HISTORY_TOOL_OUTPUT_BYTES, MAX_HISTORY_TOOLS, MAX_SESSIONS,
    chat::{ChatCommand, validate_command},
    path::{clean_title, is_session_id},
    valid_model_id, valid_provider_id, valid_tool_name,
};
use provider::{
    HistoryTool, ProviderKind, TurnOutput, UsageStats, classify_error_message, probe_providers,
    resolve_cli, sanitize_usage, truncate_text, valid_cli_sid,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::ffi::CString;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::io::{AsRawFd, FromRawFd, OwnedFd};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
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

const ERR_CANCEL: &str = "已停止生成。";
const ERR_TIMEOUT: &str = "回答超时，已停止生成。";
const ERR_EMPTY: &str = "没有收到有效回答，请稍后重试。";
const ERR_EXIT: &str = "对话进程意外退出，请重试。";
const ERR_CLI: &str = claude::ERR_CLI;
const ERR_STATE: &str = "无法读取或保存会话状态。";
const MG_GENERATING: &str = "正在生成回答，暂时不能切换或修改会话。";
const MG_MAIN: &str = "不能删除主会话。";
const MG_BUSY: &str = "该会话正在其他窗口使用中。";
const MG_LIMIT: &str = "最多保存 24 个会话。";

#[derive(Clone)]
struct Config {
    root: Option<PathBuf>,
    state_dir: PathBuf,
    home: PathBuf,
    workdir: PathBuf,
    timeout: Duration,
}

fn config_from_env() -> Config {
    let root = std::env::var_os("FARHAVEN_CHAT_ROOT")
        .or_else(|| std::env::var_os("STILLBAY_CHAT_ROOT"))
        .map(PathBuf::from);
    let (state_dir, home) = if let Some(ref r) = root {
        (r.join("state"), r.join("home"))
    } else {
        let farhaven_state = PathBuf::from("/config/.local/state/farhaven");
        let legacy_state = PathBuf::from("/config/.local/state/stillbay");
        let state = if !farhaven_state.exists() && legacy_state.is_dir() && !legacy_state.is_symlink()
        {
            legacy_state
        } else {
            farhaven_state
        };
        (state, PathBuf::from("/config"))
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
        root,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct SessionIndex {
    sessions: Vec<SessionEntry>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    cli_session_ids: HashMap<String, String>,
    history: Vec<HistoryItem>,
}

impl Default for ChatState {
    fn default() -> Self {
        Self {
            rev: 0,
            session_id: None,
            provider: None,
            model: None,
            cli_session_ids: HashMap::new(),
            history: Vec::new(),
        }
    }
}

impl ChatState {
    fn cli_session_id(&self, provider: ProviderKind) -> Option<String> {
        if let Some(sid) = self.cli_session_ids.get(provider.as_str())
            && valid_cli_sid(sid)
        {
            return Some(sid.clone());
        }
        if provider == ProviderKind::Claude
            && let Some(ref sid) = self.session_id
            && valid_cli_sid(sid)
        {
            return Some(sid.clone());
        }
        None
    }

    fn set_cli_session_id(&mut self, provider: ProviderKind, sid: Option<String>) {
        let valid = sid.filter(|s| valid_cli_sid(s));
        if let Some(ref s) = valid {
            self.cli_session_ids
                .insert(provider.as_str().to_string(), s.clone());
        } else {
            self.cli_session_ids.remove(provider.as_str());
        }
        if provider == ProviderKind::Claude {
            self.session_id = valid;
        }
    }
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
}

enum Event {
    StdinLine(String),
    StdinEof,
    CliLine(u64, String),
    CliEof(u64),
}

enum TurnParser {
    Claude(claude::ClaudeState),
    Opencode(opencode::OpencodeParser),
    Codex {
        parser: codex::CodexParser,
        last_error: Option<String>,
        done_seen: bool,
    },
    Antigravity {
        parser: antigravity::AntigravityParser,
        last_error: Option<String>,
        done_seen: bool,
    },
}

fn convert_cli_usage(u: &codex::CliUsage) -> UsageStats {
    UsageStats {
        duration_ms: u.duration_ms,
        input_tokens: u.input_tokens,
        output_tokens: u.output_tokens,
        cache_read_tokens: u.cache_read_tokens,
        cost_usd: u.cost_usd,
    }
}

fn emit_cli_tool(tool: &codex::CliToolEvent, emit: &dyn Fn(&Value)) {
    let status = match tool.status.as_str() {
        "pending" | "running" | "success" | "failed" | "denied" => tool.status.as_str(),
        _ => "running",
    };
    provider::emit_tool_frame(emit, &tool.id, &tool.name, status, &tool.input, &tool.output);
}

fn collect_cli_history_tools(tools: &[codex::CliToolEvent]) -> Vec<HistoryTool> {
    tools
        .iter()
        .filter_map(|t| {
            let status = match t.status.as_str() {
                "success" | "failed" | "denied" => t.status.as_str(),
                _ => "failed",
            };
            Some(HistoryTool {
                name: provider::normalize_tool_name(&t.name),
                status: status.to_string(),
                input: if t.input.is_empty() {
                    None
                } else {
                    Some(truncate_text(&t.input, MAX_HISTORY_TOOL_INPUT_BYTES, "..."))
                },
                output: if t.output.is_empty() {
                    None
                } else {
                    Some(truncate_text(&t.output, MAX_HISTORY_TOOL_OUTPUT_BYTES, "..."))
                },
            })
        })
        .take(MAX_HISTORY_TOOLS)
        .collect()
}

impl TurnParser {
    fn close_tools(&mut self) {
        if let Self::Claude(st) = self {
            st.close_tools();
        }
    }

    fn decide(&mut self, id: &str, allow: bool) {
        if let Self::Claude(st) = self {
            st.decide(id, allow);
        }
    }

    fn tick(&mut self) {
        if let Self::Claude(st) = self {
            st.tick();
        }
    }
}

struct Turn {
    id: u64,
    provider: ProviderKind,
    model: Option<String>,
    proc: Child,
    lock_fd: OwnedFd,
    user_text: String,
    with_tools: bool,
    parser: TurnParser,
    deadline: Instant,
    stderr_tail: Arc<Mutex<Vec<u8>>>,
    finished: bool,
}

fn wait_or_kill_child_group(child: &mut Child, natural_wait: Option<Duration>) -> Option<bool> {
    let pid = child.id() as i32;
    if let Some(wait) = natural_wait {
        let deadline = Instant::now() + wait;
        while Instant::now() < deadline {
            if let Ok(Some(st)) = child.try_wait() {
                return Some(st.success());
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    unsafe {
        libc::kill(-pid, libc::SIGTERM);
    }
    let term_dl = Instant::now() + Duration::from_millis(400);
    while Instant::now() < term_dl {
        if let Ok(Some(st)) = child.try_wait() {
            return Some(st.success());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    unsafe {
        libc::kill(-pid, libc::SIGKILL);
    }
    child.wait().ok().map(|st| st.success())
}

fn kill_child_group(child: &mut Child, natural_wait: Option<Duration>) {
    let _ = wait_or_kill_child_group(child, natural_wait);
}

fn spawn_stderr_reader(stderr: std::process::ChildStderr) -> Arc<Mutex<Vec<u8>>> {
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
    stderr_tail
}

fn spawn_stdout_reader(stdout: std::process::ChildStdout, tid: u64, tx: mpsc::Sender<Event>) {
    std::thread::spawn(move || {
        let mut r = BufReader::new(stdout);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match r
                .by_ref()
                .take((CLI_MAX_LINE + 1) as u64)
                .read_until(b'\n', &mut buf)
            {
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
                            && tx.send(Event::CliLine(tid, trimmed.to_string())).is_err()
                        {
                            break;
                        }
                    }
                }
            }
        }
        let _ = tx.send(Event::CliEof(tid));
    });
}

fn stderr_lossy(tail: &Arc<Mutex<Vec<u8>>>) -> String {
    let buf = tail.lock().unwrap();
    String::from_utf8_lossy(&buf).into_owned()
}

struct Agent {
    cfg: Config,
    dir_fd: OwnedFd,
    out: Arc<Output>,
    session: String,
    rev: u64,
    provider: ProviderKind,
    model: Option<String>,
    cli_session_ids: HashMap<String, String>,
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
            provider: ProviderKind::Claude,
            model: None,
            cli_session_ids: HashMap::new(),
            turn_seq: 0,
            turn: None,
        })
    }

    fn read_index_locked(&self) -> SessionIndex {
        let fallback = SessionIndex {
            sessions: vec![SessionEntry {
                id: "main".to_string(),
                title: DEFAULT_TITLE.to_string(),
                provider: None,
                model: None,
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
            if item.provider.as_deref().is_some_and(|p| !valid_provider_id(p)) {
                item.provider = None;
            }
            if item.model.as_deref().is_some_and(|m| !valid_model_id(m)) {
                item.model = None;
            }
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
                    provider: None,
                    model: None,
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
        if st.provider.as_deref().is_some_and(|p| !valid_provider_id(p)) {
            st.provider = None;
        }
        if st.model.as_deref().is_some_and(|m| !valid_model_id(m)) {
            st.model = None;
        }
        st.cli_session_ids
            .retain(|k, v| valid_provider_id(k) && valid_cli_sid(v));
        if let Some(ref legacy) = st.session_id {
            st.cli_session_ids
                .entry("claude".to_string())
                .or_insert_with(|| legacy.clone());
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

    fn read_index_entry(&self, sid: &str) -> Option<SessionEntry> {
        let _ = fs_safe::flock_exclusive_blocking(self.dir_fd.as_raw_fd());
        let idx = self.read_index_locked();
        fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
        idx.sessions.into_iter().find(|e| e.id == sid)
    }

    fn update_index_provider_model(
        &self,
        sid: &str,
        provider: ProviderKind,
        model: Option<&str>,
    ) {
        let _ = fs_safe::flock_exclusive_blocking(self.dir_fd.as_raw_fd());
        let mut idx = self.read_index_locked();
        if let Some(entry) = idx.sessions.iter_mut().find(|e| e.id == sid) {
            let next_p = Some(provider.as_str().to_string());
            let next_m = model.map(str::to_string);
            if entry.provider != next_p || entry.model != next_m {
                entry.provider = next_p;
                entry.model = next_m;
                let _ = self.write_index_locked(&idx);
            }
        }
        fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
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

    fn emit_ready(&self, busy: bool) {
        let mut frame = json!({
            "type": "ready",
            "busy": busy,
            "provider": self.provider.as_str(),
        });
        if let Some(ref m) = self.model
            && valid_model_id(m)
        {
            frame["model"] = json!(m);
        }
        self.out.send(&frame);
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
                        valid_tool_name(&t.name)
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
            .map(|e| {
                let mut obj = json!({"id": e.id, "title": e.title});
                if let Some(ref p) = e.provider
                    && valid_provider_id(p)
                {
                    obj["provider"] = json!(p);
                }
                if let Some(ref m) = e.model
                    && valid_model_id(m)
                {
                    obj["model"] = json!(m);
                }
                obj
            })
            .collect();
        self.out.send(&json!({
            "type": "sessions",
            "active": self.session,
            "items": items,
        }));
    }

    fn resolve_session_provider_model(
        st: &ChatState,
        entry: Option<&SessionEntry>,
    ) -> (ProviderKind, Option<String>) {
        let p = st
            .provider
            .as_deref()
            .and_then(ProviderKind::from_str)
            .or_else(|| entry.and_then(|e| e.provider.as_deref()).and_then(ProviderKind::from_str))
            .unwrap_or(ProviderKind::Claude);
        let m = st
            .model
            .clone()
            .or_else(|| entry.and_then(|e| e.model.clone()));
        (p, m)
    }

    fn sync_from_state(&mut self, st: &ChatState, entry: Option<&SessionEntry>) {
        self.rev = st.rev;
        let (p, m) = Self::resolve_session_provider_model(st, entry);
        self.provider = p;
        self.model = m;
        self.cli_session_ids = st.cli_session_ids.clone();
    }

    fn switch_to(&mut self, sid: &str, idx: Option<&SessionIndex>) {
        self.session = sid.to_string();
        let st = self.read_state(sid);
        let fresh_idx = if idx.is_none() {
            let _ = fs_safe::flock_exclusive_blocking(self.dir_fd.as_raw_fd());
            let loaded = self.read_index_locked();
            fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
            Some(loaded)
        } else {
            None
        };
        let active_idx = idx.or(fresh_idx.as_ref()).unwrap();
        let entry = active_idx.sessions.iter().find(|e| e.id == sid);
        self.sync_from_state(&st, entry);
        let busy = self.session_busy(sid);
        self.out.send(&json!({"type": "selected", "id": self.session}));
        self.emit_history(&st);
        self.emit_ready(busy);
        self.emit_sessions(active_idx);
    }

    fn cmd_providers(&self) {
        let items = probe_providers(self.cfg.root.as_deref());
        self.out.send(&json!({
            "type": "providers",
            "items": items,
        }));
    }

    fn persist_provider_change(
        &mut self,
        fresh: &mut ChatState,
        eff_provider: ProviderKind,
        eff_model: &Option<String>,
    ) {
        let p_str = eff_provider.as_str().to_string();
        let changed =
            fresh.provider.as_deref() != Some(p_str.as_str()) || fresh.model != *eff_model;
        if changed {
            fresh.provider = Some(p_str);
            fresh.model = eff_model.clone();
            let _ = self.write_state(&self.session, fresh);
        }
        self.update_index_provider_model(&self.session, eff_provider, eff_model.as_deref());
        self.provider = eff_provider;
        self.model = eff_model.clone();
    }

    fn cmd_send(
        &mut self,
        text: String,
        with_tools: bool,
        auto_read: bool,
        provider_override: Option<String>,
        model_override: Option<String>,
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
        let mut fresh = self.read_state(&self.session);
        if fresh.rev != self.rev {
            drop(lock_fd);
            self.out.send(&json!({"type": "busy"}));
            return;
        }
        let entry = self.read_index_entry(&self.session);
        let (base_provider, base_model) = Self::resolve_session_provider_model(&fresh, entry.as_ref());

        let eff_provider = match provider_override.as_deref() {
            Some(p) => match ProviderKind::from_str(p) {
                Some(kind) => kind,
                None => {
                    drop(lock_fd);
                    self.out.send(&json!({"type": "error", "message": "引擎标识无效。"}));
                    return;
                }
            },
            None => base_provider,
        };
        let eff_model = if model_override.is_some() {
            model_override
        } else if eff_provider == base_provider {
            base_model
        } else {
            None
        };

        match eff_provider {
            ProviderKind::Claude => {
                let Some(cli_path) = resolve_cli(self.cfg.root.as_deref(), eff_provider.binary_name())
                else {
                    drop(lock_fd);
                    self.out.send(&json!({"type": "error", "message": ERR_CLI}));
                    return;
                };
                self.persist_provider_change(&mut fresh, eff_provider, &eff_model);
                self.cli_session_ids = fresh.cli_session_ids.clone();
                let cli_sid = fresh.cli_session_id(ProviderKind::Claude);
                self.spawn_claude_turn(
                    cli_path,
                    lock_fd,
                    text,
                    with_tools,
                    auto_read,
                    cli_sid,
                    eff_model,
                    tx,
                );
            }
            ProviderKind::Opencode => {
                let Some(cli_path) = resolve_cli(self.cfg.root.as_deref(), eff_provider.binary_name())
                else {
                    drop(lock_fd);
                    let msg = format!(
                        "未找到 {} 可执行文件，请先安装并确认已加入 PATH。",
                        eff_provider.label()
                    );
                    self.out.send(&json!({"type": "error", "message": msg}));
                    return;
                };
                self.persist_provider_change(&mut fresh, eff_provider, &eff_model);
                self.cli_session_ids = fresh.cli_session_ids.clone();
                let cli_sid = fresh.cli_session_id(ProviderKind::Opencode);
                self.spawn_opencode_turn(cli_path, lock_fd, text, cli_sid, eff_model, tx);
            }
            ProviderKind::Codex => {
                let Some(cli_path) = resolve_cli(self.cfg.root.as_deref(), eff_provider.binary_name())
                else {
                    drop(lock_fd);
                    let msg = format!(
                        "未找到 {} 可执行文件，请先安装并确认已加入 PATH。",
                        eff_provider.label()
                    );
                    self.out.send(&json!({"type": "error", "message": msg}));
                    return;
                };
                self.persist_provider_change(&mut fresh, eff_provider, &eff_model);
                self.cli_session_ids = fresh.cli_session_ids.clone();
                let cli_sid = fresh.cli_session_id(ProviderKind::Codex);
                self.spawn_codex_turn(cli_path, lock_fd, text, with_tools, cli_sid, eff_model, tx);
            }
            ProviderKind::Antigravity => {
                let Some(cli_path) = resolve_cli(self.cfg.root.as_deref(), eff_provider.binary_name())
                else {
                    drop(lock_fd);
                    let msg = format!(
                        "未找到 {} 可执行文件，请先安装并确认已加入 PATH。",
                        eff_provider.label()
                    );
                    self.out.send(&json!({"type": "error", "message": msg}));
                    return;
                };
                self.persist_provider_change(&mut fresh, eff_provider, &eff_model);
                self.cli_session_ids = fresh.cli_session_ids.clone();
                let cli_sid = fresh.cli_session_id(ProviderKind::Antigravity);
                self.spawn_antigravity_turn(cli_path, lock_fd, text, cli_sid, eff_model, tx);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn_claude_turn(
        &mut self,
        cli_path: PathBuf,
        lock_fd: OwnedFd,
        text: String,
        with_tools: bool,
        auto_read: bool,
        cli_sid: Option<String>,
        model: Option<String>,
        tx: &mpsc::Sender<Event>,
    ) {
        let mut cmd = claude::build_command(
            &cli_path,
            &self.cfg.workdir,
            &self.cfg.home,
            with_tools,
            cli_sid.as_deref(),
            model.as_deref(),
        );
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
        let stderr_tail = spawn_stderr_reader(stderr);
        spawn_stdout_reader(stdout, tid, tx.clone());
        self.out.send(&json!({"type": "user", "text": text}));
        self.turn = Some(Turn {
            id: tid,
            provider: ProviderKind::Claude,
            model,
            proc: child,
            lock_fd,
            user_text: text,
            with_tools,
            parser: TurnParser::Claude(claude::ClaudeState::new(tools_bridge)),
            deadline: Instant::now() + self.cfg.timeout,
            stderr_tail,
            finished: false,
        });
    }

    fn spawn_opencode_turn(
        &mut self,
        cli_path: PathBuf,
        lock_fd: OwnedFd,
        text: String,
        cli_sid: Option<String>,
        model: Option<String>,
        tx: &mpsc::Sender<Event>,
    ) {
        let mut cmd = opencode::build_command(
            &cli_path,
            &self.cfg.workdir,
            &self.cfg.home,
            &text,
            cli_sid.as_deref(),
            model.as_deref(),
        );
        cmd.stdin(Stdio::null());
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(_) => {
                drop(lock_fd);
                let msg = format!("调用 {} 失败，请检查登录状态和网络。", ProviderKind::Opencode.label());
                self.out.send(&json!({"type": "error", "message": msg}));
                return;
            }
        };
        let Some(stdout) = child.stdout.take() else {
            kill_child_group(&mut child, None);
            drop(lock_fd);
            let msg = format!("调用 {} 失败，请检查登录状态和网络。", ProviderKind::Opencode.label());
            self.out.send(&json!({"type": "error", "message": msg}));
            return;
        };
        let Some(stderr) = child.stderr.take() else {
            kill_child_group(&mut child, None);
            drop(lock_fd);
            let msg = format!("调用 {} 失败，请检查登录状态和网络。", ProviderKind::Opencode.label());
            self.out.send(&json!({"type": "error", "message": msg}));
            return;
        };

        self.turn_seq += 1;
        let tid = self.turn_seq;
        let stderr_tail = spawn_stderr_reader(stderr);
        spawn_stdout_reader(stdout, tid, tx.clone());
        self.out.send(&json!({"type": "user", "text": text}));
        self.turn = Some(Turn {
            id: tid,
            provider: ProviderKind::Opencode,
            model,
            proc: child,
            lock_fd,
            user_text: text,
            with_tools: false,
            parser: TurnParser::Opencode(opencode::OpencodeParser::new()),
            deadline: Instant::now() + self.cfg.timeout,
            stderr_tail,
            finished: false,
        });
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn_codex_turn(
        &mut self,
        cli_path: PathBuf,
        lock_fd: OwnedFd,
        text: String,
        with_tools: bool,
        cli_sid: Option<String>,
        model: Option<String>,
        tx: &mpsc::Sender<Event>,
    ) {
        let mut cmd = codex::build_command(
            &cli_path,
            &self.cfg.workdir,
            &self.cfg.home,
            cli_sid.as_deref(),
            model.as_deref(),
            with_tools,
        );
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(_) => {
                drop(lock_fd);
                let msg = format!("调用 {} 失败，请检查登录状态和网络。", ProviderKind::Codex.label());
                self.out.send(&json!({"type": "error", "message": msg}));
                return;
            }
        };
        let Some(mut stdin) = child.stdin.take() else {
            kill_child_group(&mut child, None);
            drop(lock_fd);
            let msg = format!("调用 {} 失败，请检查登录状态和网络。", ProviderKind::Codex.label());
            self.out.send(&json!({"type": "error", "message": msg}));
            return;
        };
        let Some(stdout) = child.stdout.take() else {
            kill_child_group(&mut child, None);
            drop(lock_fd);
            let msg = format!("调用 {} 失败，请检查登录状态和网络。", ProviderKind::Codex.label());
            self.out.send(&json!({"type": "error", "message": msg}));
            return;
        };
        let Some(stderr) = child.stderr.take() else {
            kill_child_group(&mut child, None);
            drop(lock_fd);
            let msg = format!("调用 {} 失败，请检查登录状态和网络。", ProviderKind::Codex.label());
            self.out.send(&json!({"type": "error", "message": msg}));
            return;
        };
        let _ = stdin.write_all(text.as_bytes());
        let _ = stdin.flush();
        drop(stdin);

        self.turn_seq += 1;
        let tid = self.turn_seq;
        let stderr_tail = spawn_stderr_reader(stderr);
        spawn_stdout_reader(stdout, tid, tx.clone());
        self.out.send(&json!({"type": "user", "text": text}));
        self.turn = Some(Turn {
            id: tid,
            provider: ProviderKind::Codex,
            model,
            proc: child,
            lock_fd,
            user_text: text,
            with_tools,
            parser: TurnParser::Codex {
                parser: codex::CodexParser::new(),
                last_error: None,
                done_seen: false,
            },
            deadline: Instant::now() + self.cfg.timeout,
            stderr_tail,
            finished: false,
        });
    }

    fn spawn_antigravity_turn(
        &mut self,
        cli_path: PathBuf,
        lock_fd: OwnedFd,
        text: String,
        cli_sid: Option<String>,
        model: Option<String>,
        tx: &mpsc::Sender<Event>,
    ) {
        let mut cmd = antigravity::build_command(
            &cli_path,
            &self.cfg.workdir,
            &self.cfg.home,
            &text,
            cli_sid.as_deref(),
            model.as_deref(),
        );
        cmd.stdin(Stdio::null());
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(_) => {
                drop(lock_fd);
                let msg = format!(
                    "调用 {} 失败，请检查登录状态和网络。",
                    ProviderKind::Antigravity.label()
                );
                self.out.send(&json!({"type": "error", "message": msg}));
                return;
            }
        };
        let Some(stdout) = child.stdout.take() else {
            kill_child_group(&mut child, None);
            drop(lock_fd);
            let msg = format!(
                "调用 {} 失败，请检查登录状态和网络。",
                ProviderKind::Antigravity.label()
            );
            self.out.send(&json!({"type": "error", "message": msg}));
            return;
        };
        let Some(stderr) = child.stderr.take() else {
            kill_child_group(&mut child, None);
            drop(lock_fd);
            let msg = format!(
                "调用 {} 失败，请检查登录状态和网络。",
                ProviderKind::Antigravity.label()
            );
            self.out.send(&json!({"type": "error", "message": msg}));
            return;
        };

        self.turn_seq += 1;
        let tid = self.turn_seq;
        let stderr_tail = spawn_stderr_reader(stderr);
        spawn_stdout_reader(stdout, tid, tx.clone());
        self.out.send(&json!({"type": "user", "text": text}));
        self.turn = Some(Turn {
            id: tid,
            provider: ProviderKind::Antigravity,
            model,
            proc: child,
            lock_fd,
            user_text: text,
            with_tools: false,
            parser: TurnParser::Antigravity {
                parser: antigravity::AntigravityParser::new(),
                last_error: None,
                done_seen: false,
            },
            deadline: Instant::now() + self.cfg.timeout,
            stderr_tail,
            finished: false,
        });
    }

    fn abort_turn(&mut self, msg: &'static str) {
        if let Some(mut turn) = self.turn.take() {
            turn.finished = true;
            turn.parser.close_tools();
            kill_child_group(&mut turn.proc, None);
            drop(turn.lock_fd);
            self.out.send(&json!({"type": "error", "message": msg}));
        }
    }

    fn on_cli_line(&mut self, tid: u64, line: String) {
        let out_ref = Arc::clone(&self.out);
        let emit = |val: &Value| {
            out_ref.send(val);
        };
        let claude_result = {
            let Some(turn) = self.turn.as_mut() else {
                return;
            };
            if turn.id != tid || turn.finished {
                return;
            }
            match &mut turn.parser {
                TurnParser::Claude(st) => match st.handle_line(&line, &emit) {
                    claude::LineAction::Continue => None,
                    claude::LineAction::Abort => {
                        self.abort_turn(ERR_CLI);
                        return;
                    }
                    claude::LineAction::Result(obj) => Some(obj),
                },
                TurnParser::Opencode(parser) => {
                    parser.handle_line(&line, &emit);
                    None
                }
                TurnParser::Codex {
                    parser,
                    last_error,
                    done_seen,
                } => {
                    for ev in parser.parse_line(&line) {
                        match ev {
                            codex::CodexEvent::SessionId(_) => {}
                            codex::CodexEvent::Delta(t) => provider::emit_chunked_text(&emit, "delta", &t),
                            codex::CodexEvent::Thinking(t) => {
                                provider::emit_chunked_text(&emit, "thinking", &t)
                            }
                            codex::CodexEvent::Tool(tool) => emit_cli_tool(&tool, &emit),
                            codex::CodexEvent::Done { .. } => {
                                *done_seen = true;
                            }
                            codex::CodexEvent::Error(e) => {
                                *last_error = Some(e);
                            }
                        }
                    }
                    None
                }
                TurnParser::Antigravity {
                    parser,
                    last_error,
                    done_seen,
                } => {
                    for ev in parser.parse_line(&line) {
                        match ev {
                            antigravity::AntigravityEvent::SessionId(_) => {}
                            antigravity::AntigravityEvent::Delta(t) => {
                                provider::emit_chunked_text(&emit, "delta", &t)
                            }
                            antigravity::AntigravityEvent::Thinking(t) => {
                                provider::emit_chunked_text(&emit, "thinking", &t)
                            }
                            antigravity::AntigravityEvent::Tool(tool) => emit_cli_tool(&tool, &emit),
                            antigravity::AntigravityEvent::Done { .. } => {
                                *done_seen = true;
                            }
                            antigravity::AntigravityEvent::Error(e) => {
                                *last_error = Some(e);
                            }
                        }
                    }
                    None
                }
            }
        };
        if let Some(obj) = claude_result {
            self.finish_claude_result(obj);
        }
    }

    fn persist_turn_output(
        &mut self,
        provider: ProviderKind,
        model: Option<String>,
        user_text: &str,
        output: TurnOutput,
        proc: &mut Child,
        lock_fd: OwnedFd,
    ) {
        if output.text.is_empty() && output.tools.is_empty() && output.thinking.is_empty() {
            kill_child_group(proc, Some(Duration::from_millis(500)));
            drop(lock_fd);
            self.out.send(&json!({"type": "error", "message": ERR_EMPTY}));
            return;
        }
        let mut st = self.read_state(&self.session);
        st.rev += 1;
        st.provider = Some(provider.as_str().to_string());
        st.model = model.clone();
        let next_sid = output
            .session_id
            .filter(|s| valid_cli_sid(s))
            .or_else(|| st.cli_session_id(provider));
        st.set_cli_session_id(provider, next_sid);
        st.history.push(HistoryItem {
            role: "user".to_string(),
            text: truncate_text(user_text, HISTORY_LINE_LIMIT, "…（已截断）"),
            tools: None,
            thinking: None,
            usage: None,
        });
        st.history.push(HistoryItem {
            role: "assistant".to_string(),
            text: truncate_text(&output.text, HISTORY_LINE_LIMIT, "…（已截断）"),
            tools: (!output.tools.is_empty()).then_some(output.tools),
            thinking: (!output.thinking.is_empty())
                .then(|| truncate_text(&output.thinking, HISTORY_THINKING_LIMIT, "…（已截断）")),
            usage: output.usage.clone(),
        });
        st.history = trim_history(st.history);
        let save_ok = self.write_state(&self.session, &st).is_ok();
        if save_ok {
            self.rev = st.rev;
            self.provider = provider;
            self.model = model;
            self.cli_session_ids = st.cli_session_ids;
        }
        kill_child_group(proc, Some(Duration::from_secs(1)));
        drop(lock_fd);
        if save_ok {
            if let Some(ref u) = output.usage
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

    fn finish_claude_result(&mut self, obj: Value) {
        let Some(mut turn) = self.turn.take() else {
            return;
        };
        turn.finished = true;
        let stderr = stderr_lossy(&turn.stderr_tail);
        let prev_sid = self.cli_session_ids.get("claude").map(String::as_str);
        let out_ref = Arc::clone(&self.out);
        let emit = |val: &Value| {
            out_ref.send(val);
        };
        let TurnParser::Claude(claude_state) = turn.parser else {
            drop(turn.lock_fd);
            return;
        };
        match claude_state.finish_result(obj, &stderr, prev_sid, &emit) {
            Ok(output) => {
                self.persist_turn_output(
                    turn.provider,
                    turn.model,
                    &turn.user_text,
                    output,
                    &mut turn.proc,
                    turn.lock_fd,
                );
            }
            Err(msg) => {
                kill_child_group(&mut turn.proc, Some(Duration::from_millis(500)));
                drop(turn.lock_fd);
                self.out.send(&json!({"type": "error", "message": msg}));
            }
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
        let out_ref = Arc::clone(&self.out);
        let emit = |val: &Value| {
            out_ref.send(val);
        };
        match turn.parser {
            TurnParser::Claude(mut st) => {
                st.close_tools();
                kill_child_group(&mut turn.proc, Some(Duration::from_millis(500)));
                let stderr = stderr_lossy(&turn.stderr_tail);
                let msg = claude::classify_error(&stderr, ERR_EXIT);
                drop(turn.lock_fd);
                self.out.send(&json!({"type": "error", "message": msg}));
            }
            TurnParser::Opencode(parser) => {
                let output = parser.finish_on_eof(&emit);
                let exit_ok = wait_or_kill_child_group(&mut turn.proc, Some(Duration::from_millis(500)));
                let stderr = stderr_lossy(&turn.stderr_tail);
                if let Some(err_msg) = output.error {
                    let combined = format!("{err_msg}\n{stderr}");
                    let fallback = format!(
                        "调用 {} 失败，请检查登录状态和网络。",
                        turn.provider.label()
                    );
                    let msg = classify_error_message(&combined, turn.provider.label(), &fallback);
                    drop(turn.lock_fd);
                    self.out.send(&json!({"type": "error", "message": msg}));
                    return;
                }
                if output.text.is_empty() && output.tools.is_empty() && output.thinking.is_empty() {
                    let msg = if exit_ok == Some(true) && stderr.trim().is_empty() {
                        ERR_EMPTY.to_string()
                    } else {
                        classify_error_message(&stderr, turn.provider.label(), ERR_EXIT)
                    };
                    drop(turn.lock_fd);
                    self.out.send(&json!({"type": "error", "message": msg}));
                    return;
                }
                self.persist_turn_output(
                    turn.provider,
                    turn.model,
                    &turn.user_text,
                    output,
                    &mut turn.proc,
                    turn.lock_fd,
                );
            }
            TurnParser::Codex {
                mut parser,
                mut last_error,
                done_seen,
            } => {
                if !done_seen {
                    for ev in parser.finish_on_eof() {
                        match ev {
                            codex::CodexEvent::Delta(t) => provider::emit_chunked_text(&emit, "delta", &t),
                            codex::CodexEvent::Thinking(t) => {
                                provider::emit_chunked_text(&emit, "thinking", &t)
                            }
                            codex::CodexEvent::Tool(tool) => emit_cli_tool(&tool, &emit),
                            codex::CodexEvent::Error(e) => {
                                last_error = Some(e);
                            }
                            codex::CodexEvent::SessionId(_) | codex::CodexEvent::Done { .. } => {}
                        }
                    }
                }
                let exit_ok = wait_or_kill_child_group(&mut turn.proc, Some(Duration::from_millis(500)));
                let stderr = stderr_lossy(&turn.stderr_tail);
                let output = TurnOutput {
                    text: parser.accumulated_text().to_string(),
                    thinking: parser.accumulated_thinking().to_string(),
                    tools: collect_cli_history_tools(parser.tools()),
                    usage: parser
                        .usage()
                        .map(convert_cli_usage)
                        .filter(|u| !u.is_empty()),
                    session_id: parser
                        .session_id()
                        .filter(|s| valid_cli_sid(s))
                        .map(str::to_string),
                    error: last_error,
                };
                if let Some(err_msg) = output.error {
                    let combined = format!("{err_msg}\n{stderr}");
                    let fallback = format!(
                        "调用 {} 失败，请检查登录状态和网络。",
                        turn.provider.label()
                    );
                    let msg = classify_error_message(&combined, turn.provider.label(), &fallback);
                    drop(turn.lock_fd);
                    self.out.send(&json!({"type": "error", "message": msg}));
                    return;
                }
                if output.text.is_empty() && output.tools.is_empty() && output.thinking.is_empty() {
                    let msg = if exit_ok == Some(true) && stderr.trim().is_empty() {
                        ERR_EMPTY.to_string()
                    } else {
                        classify_error_message(&stderr, turn.provider.label(), ERR_EXIT)
                    };
                    drop(turn.lock_fd);
                    self.out.send(&json!({"type": "error", "message": msg}));
                    return;
                }
                self.persist_turn_output(
                    turn.provider,
                    turn.model,
                    &turn.user_text,
                    output,
                    &mut turn.proc,
                    turn.lock_fd,
                );
            }
            TurnParser::Antigravity {
                mut parser,
                mut last_error,
                done_seen,
            } => {
                if !done_seen {
                    for ev in parser.finish_on_eof() {
                        match ev {
                            antigravity::AntigravityEvent::Delta(t) => {
                                provider::emit_chunked_text(&emit, "delta", &t)
                            }
                            antigravity::AntigravityEvent::Thinking(t) => {
                                provider::emit_chunked_text(&emit, "thinking", &t)
                            }
                            antigravity::AntigravityEvent::Tool(tool) => emit_cli_tool(&tool, &emit),
                            antigravity::AntigravityEvent::Error(e) => {
                                last_error = Some(e);
                            }
                            antigravity::AntigravityEvent::SessionId(_)
                            | antigravity::AntigravityEvent::Done { .. } => {}
                        }
                    }
                }
                let exit_ok = wait_or_kill_child_group(&mut turn.proc, Some(Duration::from_millis(500)));
                let stderr = stderr_lossy(&turn.stderr_tail);
                let output = TurnOutput {
                    text: parser.accumulated_text().to_string(),
                    thinking: parser.accumulated_thinking().to_string(),
                    tools: collect_cli_history_tools(parser.tools()),
                    usage: parser
                        .usage()
                        .map(convert_cli_usage)
                        .filter(|u| !u.is_empty()),
                    session_id: parser
                        .session_id()
                        .filter(|s| valid_cli_sid(s))
                        .map(str::to_string),
                    error: last_error,
                };
                if let Some(err_msg) = output.error {
                    let combined = format!("{err_msg}\n{stderr}");
                    let fallback = format!(
                        "调用 {} 失败，请检查登录状态和网络。",
                        turn.provider.label()
                    );
                    let msg = classify_error_message(&combined, turn.provider.label(), &fallback);
                    drop(turn.lock_fd);
                    self.out.send(&json!({"type": "error", "message": msg}));
                    return;
                }
                if output.text.is_empty() && output.tools.is_empty() && output.thinking.is_empty() {
                    let msg = if exit_ok == Some(true) && stderr.trim().is_empty() {
                        ERR_EMPTY.to_string()
                    } else {
                        classify_error_message(&stderr, turn.provider.label(), ERR_EXIT)
                    };
                    drop(turn.lock_fd);
                    self.out.send(&json!({"type": "error", "message": msg}));
                    return;
                }
                self.persist_turn_output(
                    turn.provider,
                    turn.model,
                    &turn.user_text,
                    output,
                    &mut turn.proc,
                    turn.lock_fd,
                );
            }
        }
    }

    fn cmd_manage(&mut self, cmd: ChatCommand) {
        if self.turn.is_some() {
            self.out
                .send(&json!({"type": "management_error", "message": MG_GENERATING}));
            return;
        }
        match cmd {
            ChatCommand::Create {
                title,
                provider,
                model,
            } => {
                let _ = fs_safe::flock_exclusive_blocking(self.dir_fd.as_raw_fd());
                let mut idx = self.read_index_locked();
                if idx.sessions.len() >= MAX_SESSIONS {
                    fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
                    self.out
                        .send(&json!({"type": "management_error", "message": MG_LIMIT}));
                    return;
                }
                let id = fs_safe::random_hex16();
                let valid_p = provider.filter(|p| valid_provider_id(p));
                let valid_m = model.filter(|m| valid_model_id(m));
                idx.sessions.push(SessionEntry {
                    id: id.clone(),
                    title,
                    provider: valid_p.clone(),
                    model: valid_m.clone(),
                });
                let saved = self.write_index_locked(&idx).is_ok();
                if saved && (valid_p.is_some() || valid_m.is_some()) {
                    let init_state = ChatState {
                        rev: 0,
                        session_id: None,
                        provider: valid_p,
                        model: valid_m,
                        cli_session_ids: HashMap::new(),
                        history: Vec::new(),
                    };
                    let _ = self.write_state(&id, &init_state);
                }
                fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
                if !saved {
                    self.out
                        .send(&json!({"type": "management_error", "message": ERR_STATE}));
                    return;
                }
                self.switch_to(&id, Some(&idx));
            }
            ChatCommand::Select { id } => {
                let _ = fs_safe::flock_exclusive_blocking(self.dir_fd.as_raw_fd());
                let idx = self.read_index_locked();
                fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
                if id != "main" && !idx.sessions.iter().any(|s| s.id == id) {
                    self.out
                        .send(&json!({"type": "management_error", "message": "会话不存在。"}));
                    return;
                }
                self.switch_to(&id, Some(&idx));
            }
            ChatCommand::Rename { id, title } => {
                let _ = fs_safe::flock_exclusive_blocking(self.dir_fd.as_raw_fd());
                let mut idx = self.read_index_locked();
                let Some(entry) = idx.sessions.iter_mut().find(|s| s.id == id) else {
                    fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
                    self.out
                        .send(&json!({"type": "management_error", "message": "会话不存在。"}));
                    return;
                };
                entry.title = title;
                let saved = self.write_index_locked(&idx).is_ok();
                fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
                if saved {
                    self.emit_sessions(&idx);
                } else {
                    self.out
                        .send(&json!({"type": "management_error", "message": ERR_STATE}));
                }
            }
            ChatCommand::Delete { id } => {
                if id == "main" {
                    self.out
                        .send(&json!({"type": "management_error", "message": MG_MAIN}));
                    return;
                }
                let _ = fs_safe::flock_exclusive_blocking(self.dir_fd.as_raw_fd());
                let mut idx = self.read_index_locked();
                if !idx.sessions.iter().any(|s| s.id == id) {
                    fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
                    self.out
                        .send(&json!({"type": "management_error", "message": "会话不存在。"}));
                    return;
                }
                if self.session_busy(&id) {
                    fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
                    self.out
                        .send(&json!({"type": "management_error", "message": MG_BUSY}));
                    return;
                }
                idx.sessions.retain(|s| s.id != id);
                let saved = self.write_index_locked(&idx).is_ok();
                if saved {
                    let _ =
                        fs_safe::unlink_at(self.dir_fd.as_raw_fd(), &state_filename(&id), false);
                    let _ =
                        fs_safe::unlink_at(self.dir_fd.as_raw_fd(), &lock_filename(&id), false);
                }
                fs_safe::flock_unlock(self.dir_fd.as_raw_fd());
                if !saved {
                    self.out
                        .send(&json!({"type": "management_error", "message": ERR_STATE}));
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
            provider: fresh.provider,
            model: fresh.model,
            cli_session_ids: HashMap::new(),
            history: Vec::new(),
        };
        let ok = self.write_state(&self.session, &next).is_ok();
        drop(lock_fd);
        if ok {
            self.rev = next.rev;
            self.cli_session_ids.clear();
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
                provider,
                model,
            } => {
                if text.len() <= CHAT_MAX_BYTES {
                    let use_tools = tools.unwrap_or(false);
                    self.cmd_send(
                        text,
                        use_tools,
                        use_tools && auto_read.unwrap_or(false),
                        provider,
                        model,
                        tx,
                    );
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
                if let Some(ref mut turn) = self.turn {
                    turn.parser.decide(&id, allow);
                }
            }
            ChatCommand::Providers => self.cmd_providers(),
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
        let entry = self.read_index_entry(&self.session);
        self.sync_from_state(&st, entry.as_ref());
        self.emit_history(&st);
        let busy = self.session_busy(&self.session);
        self.emit_ready(busy);

        let (tx, rx) = mpsc::channel::<Event>();
        let tx_in = tx.clone();
        std::thread::spawn(move || {
            let stdin = io::stdin();
            let mut r = BufReader::new(stdin.lock());
            let mut buf = Vec::new();
            loop {
                buf.clear();
                match r
                    .by_ref()
                    .take((MAX_STDIN_LINE + 1) as u64)
                    .read_until(b'\n', &mut buf)
                {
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
                turn.parser.tick();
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
