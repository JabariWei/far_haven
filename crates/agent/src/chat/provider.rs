//! Multi-CLI provider registry, capability metadata, binary discovery, and shared helpers.

use goldcage_protocol::{
    MAX_AGENT_EVENT_BYTES, MAX_TOOL_INPUT_BYTES, MAX_TOOL_NAME_LEN, MAX_TOOL_OUTPUT_BYTES,
    valid_tool_name,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::Read;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const PROBE_VERSION_MAX_BYTES: usize = 128;
const MAX_DELTA_CHUNK_BYTES: usize = 30 * 1024;
const STD_SEARCH_DIRS: [&str; 4] = [
    "/config/.local/bin",
    "/config/.opencode/bin",
    "/usr/local/bin",
    "/usr/bin",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum ProviderKind {
    Claude,
    Codex,
    Antigravity,
    Opencode,
}

impl ProviderKind {
    pub(crate) const ALL: [ProviderKind; 4] = [
        Self::Claude,
        Self::Codex,
        Self::Antigravity,
        Self::Opencode,
    ];

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Antigravity => "antigravity",
            Self::Opencode => "opencode",
        }
    }

    pub(crate) fn from_str(s: &str) -> Option<Self> {
        match s {
            "claude" => Some(Self::Claude),
            "codex" => Some(Self::Codex),
            "antigravity" => Some(Self::Antigravity),
            "opencode" => Some(Self::Opencode),
            _ => None,
        }
    }

    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex CLI",
            Self::Antigravity => "Antigravity",
            Self::Opencode => "OpenCode",
        }
    }

    pub(crate) fn binary_name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Antigravity => "agy",
            Self::Opencode => "opencode",
        }
    }

    pub(crate) fn capabilities(self) -> ProviderCapabilities {
        match self {
            Self::Claude => ProviderCapabilities {
                tools: true,
                approval: true,
                thinking: true,
                resume: true,
                effort: true,
                modes: true,
                agents: true,
                plugins: true,
                mcp: true,
                commands: true,
                skills: true,
            },
            Self::Codex | Self::Antigravity | Self::Opencode => ProviderCapabilities {
                tools: true,
                approval: false,
                thinking: true,
                resume: true,
                effort: true,
                modes: true,
                agents: true,
                plugins: true,
                mcp: true,
                commands: true,
                skills: true,
            },
        }
    }

    pub(crate) fn default_transport(self) -> &'static str {
        "cli"
    }
}

pub(crate) fn path_env_for(kind: ProviderKind) -> &'static str {
    match kind {
        ProviderKind::Claude => "/config/.local/bin:/usr/local/bin:/usr/bin:/bin",
        ProviderKind::Opencode => {
            "/config/.opencode/bin:/config/.local/bin:/usr/local/bin:/usr/bin:/bin"
        }
        ProviderKind::Codex | ProviderKind::Antigravity => {
            "/config/.local/bin:/config/.opencode/bin:/usr/local/bin:/usr/bin:/bin"
        }
    }
}

fn default_cli_transport() -> String {
    "cli".to_string()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct ProviderCapabilities {
    pub(crate) tools: bool,
    pub(crate) approval: bool,
    pub(crate) thinking: bool,
    pub(crate) resume: bool,
    #[serde(default)]
    pub(crate) effort: bool,
    #[serde(default)]
    pub(crate) modes: bool,
    #[serde(default)]
    pub(crate) agents: bool,
    #[serde(default)]
    pub(crate) plugins: bool,
    #[serde(default)]
    pub(crate) mcp: bool,
    #[serde(default)]
    pub(crate) commands: bool,
    #[serde(default)]
    pub(crate) skills: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct ProviderStatus {
    pub(crate) id: String,
    pub(crate) label: String,
    pub(crate) available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) version: Option<String>,
    #[serde(default = "default_cli_transport")]
    pub(crate) transport: String,
    pub(crate) capabilities: ProviderCapabilities,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct HistoryTool {
    pub(crate) name: String,
    pub(crate) status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) input: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) output: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(crate) struct UsageStats {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) input_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) output_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) cache_read_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) cost_usd: Option<f64>,
}

impl UsageStats {
    pub(crate) fn is_empty(&self) -> bool {
        self.duration_ms.is_none()
            && self.input_tokens.is_none()
            && self.output_tokens.is_none()
            && self.cache_read_tokens.is_none()
            && self.cost_usd.is_none()
    }
}

#[derive(Clone, Debug, Default)]
pub(crate) struct TurnOutput {
    pub(crate) text: String,
    pub(crate) thinking: String,
    pub(crate) tools: Vec<HistoryTool>,
    pub(crate) usage: Option<UsageStats>,
    pub(crate) session_id: Option<String>,
    pub(crate) error: Option<String>,
}

pub(crate) fn normalize_tool_name(raw: &str) -> String {
    let trimmed = raw.trim();
    let lower = trimmed.to_ascii_lowercase();
    let mapped = match lower.as_str() {
        "read" | "read_file" => Some("Read"),
        "bash" | "command_execution" | "run_command" | "shell" => Some("Bash"),
        "edit" | "edit_file" | "file_change" => Some("Edit"),
        "write" | "write_file" => Some("Write"),
        "glob" => Some("Glob"),
        "grep" => Some("Grep"),
        _ => None,
    };
    if let Some(canonical) = mapped {
        return canonical.to_string();
    }
    let sanitized: String = trimmed
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '/' | '-'))
        .take(MAX_TOOL_NAME_LEN)
        .collect();
    if valid_tool_name(&sanitized) {
        sanitized
    } else {
        "Tool".to_string()
    }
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

pub(crate) fn truncate_text(text: &str, max_bytes: usize, suffix: &str) -> String {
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

pub(crate) fn clip_append(
    buf: &mut String,
    total_bytes: &mut usize,
    max_bytes: usize,
    chunk: &str,
) -> Option<String> {
    if chunk.is_empty() {
        return None;
    }
    let rem = max_bytes.saturating_sub(*total_bytes);
    if rem == 0 {
        return None;
    }
    let clipped = if chunk.len() > rem {
        let mut end = rem;
        while end > 0 && !chunk.is_char_boundary(end) {
            end -= 1;
        }
        &chunk[..end]
    } else {
        chunk
    };
    if clipped.is_empty() {
        return None;
    }
    *total_bytes += clipped.len();
    buf.push_str(clipped);
    Some(clipped.to_string())
}

pub(crate) fn emit_chunked_text(emit: &dyn Fn(&Value), kind: &str, text: &str) {
    let mut rest = text;
    while !rest.is_empty() {
        let mut end = rest.len().min(MAX_DELTA_CHUNK_BYTES);
        while end > 0 && !rest.is_char_boundary(end) {
            end -= 1;
        }
        if end == 0 {
            end = rest.chars().next().map(|c| c.len_utf8()).unwrap_or(0);
        }
        let chunk = &rest[..end];
        emit(&json!({"type": kind, "text": chunk}));
        rest = &rest[end..];
    }
}

pub(crate) fn emit_tool_frame(
    emit: &dyn Fn(&Value),
    id: &str,
    name: &str,
    status: &str,
    input: &str,
    output: &str,
) {
    let inp = truncate_text(input, MAX_TOOL_INPUT_BYTES, "…（已截断）");
    let mut out = truncate_text(output, MAX_TOOL_OUTPUT_BYTES, "…（已截断）");
    let mut frame = json!({
        "type": "tool",
        "id": id,
        "name": name,
        "status": status,
        "input": inp,
        "output": out,
    });
    while serde_json::to_vec(&frame)
        .map(|b| b.len())
        .unwrap_or(usize::MAX)
        > MAX_AGENT_EVENT_BYTES
        && !out.is_empty()
    {
        let next_len = out.len() / 2;
        out = truncate_text(&out, next_len, "…（已截断）");
        frame["output"] = Value::String(out.clone());
    }
    emit(&frame);
}

/// Derives a deterministic 32-char lowercase hex identifier suitable for protocol tool IDs.
pub(crate) fn deterministic_hex_id(seed: &str) -> String {
    fn fnv1a_64(bytes: &[u8], init: u64) -> u64 {
        let mut h = init;
        for &b in bytes {
            h ^= u64::from(b);
            h = h.wrapping_mul(0x1000_0000_01b3);
        }
        h
    }
    let hi = fnv1a_64(seed.as_bytes(), 0xcbf2_9ce4_8422_2325);
    let lo = fnv1a_64(seed.as_bytes(), 0x8422_2325_cbf2_9ce4);
    format!("{hi:016x}{lo:016x}")
}

pub(crate) fn sanitize_usage(stats: &UsageStats) -> Option<Value> {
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

pub(crate) fn classify_error_message(raw: &str, provider_label: &str, fallback: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("401")
        || lower.contains("unauthorized")
        || lower.contains("not logged in")
        || lower.contains("invalid api key")
        || lower.contains("authentication")
    {
        format!("{provider_label} 未登录或认证已失效，请在桌面终端重新登录后重试。")
    } else if lower.contains("429") || lower.contains("529") || lower.contains("rate limit") {
        "请求过于频繁或服务繁忙，请稍后重试。".to_string()
    } else if lower.contains("session") && lower.contains("not found") {
        "原有会话上下文已失效，请清空当前会话后重试。".to_string()
    } else if lower.contains("proxy")
        || lower.contains("certificate")
        || lower.contains("network")
        || lower.contains("connection refused")
        || lower.contains("timed out")
    {
        "网络连接失败，请检查代理网关状态。".to_string()
    } else {
        fallback.to_string()
    }
}

pub(crate) fn base_env_command(
    cli_path: &Path,
    workdir: &Path,
    home: &Path,
    path_env: &str,
) -> Command {
    let mut cmd = Command::new(cli_path);
    cmd.env_clear()
        .env("HOME", home)
        .env("USER", "abc")
        .env("LOGNAME", "abc")
        .env("PATH", path_env)
        .env("LANG", "C.UTF-8")
        .env("LC_ALL", "C.UTF-8")
        .env("TERM", "dumb")
        .current_dir(workdir)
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
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    cmd
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    meta.is_file() && (meta.permissions().mode() & 0o111 != 0)
}

pub(crate) fn resolve_cli(cfg_root: Option<&Path>, bin_name: &str) -> Option<PathBuf> {
    if let Some(root) = cfg_root {
        let candidate = root.join(bin_name);
        return is_executable_file(&candidate).then_some(candidate);
    }
    for dir in STD_SEARCH_DIRS {
        let candidate = Path::new(dir).join(bin_name);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            if dir.as_os_str().is_empty() {
                continue;
            }
            let candidate = dir.join(bin_name);
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

fn first_line_trimmed(bytes: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(bytes);
    let line = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())?;
    if line.len() <= PROBE_VERSION_MAX_BYTES {
        return Some(line.to_string());
    }
    let mut end = PROBE_VERSION_MAX_BYTES;
    while end > 0 && !line.is_char_boundary(end) {
        end -= 1;
    }
    (end > 0).then(|| line[..end].to_string())
}

fn probe_version(cli_path: &Path) -> (bool, Option<String>) {
    let mut cmd = Command::new(cli_path);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let Ok(mut child) = cmd.spawn() else {
        return (false, None);
    };
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let out_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(r) = stdout {
            let _ = r.take(4096).read_to_end(&mut buf);
        }
        buf
    });
    let err_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(r) = stderr {
            let _ = r.take(4096).read_to_end(&mut buf);
        }
        buf
    });

    let deadline = Instant::now() + PROBE_TIMEOUT;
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
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(_) => break None,
        }
    };
    let out_bytes = out_handle.join().unwrap_or_default();
    let err_bytes = err_handle.join().unwrap_or_default();
    let version = first_line_trimmed(&out_bytes).or_else(|| first_line_trimmed(&err_bytes));
    let Some(st) = status else {
        return (false, None);
    };
    let available = st.success() || version.is_some();
    (available, version)
}

pub(crate) fn probe_providers(cfg_root: Option<&Path>) -> Vec<ProviderStatus> {
    ProviderKind::ALL
        .into_iter()
        .map(|kind| {
            let (available, version) = match resolve_cli(cfg_root, kind.binary_name()) {
                Some(path) => probe_version(&path),
                None => (false, None),
            };
            ProviderStatus {
                id: kind.as_str().to_string(),
                label: kind.label().to_string(),
                available,
                version,
                transport: kind.default_transport().to_string(),
                capabilities: kind.capabilities(),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_known_and_custom_tool_names() {
        assert_eq!(normalize_tool_name("read"), "Read");
        assert_eq!(normalize_tool_name("read_file"), "Read");
        assert_eq!(normalize_tool_name("BASH"), "Bash");
        assert_eq!(normalize_tool_name("command_execution"), "Bash");
        assert_eq!(normalize_tool_name("run_command"), "Bash");
        assert_eq!(normalize_tool_name("shell"), "Bash");
        assert_eq!(normalize_tool_name("edit"), "Edit");
        assert_eq!(normalize_tool_name("edit_file"), "Edit");
        assert_eq!(normalize_tool_name("file_change"), "Edit");
        assert_eq!(normalize_tool_name("write"), "Write");
        assert_eq!(normalize_tool_name("write_file"), "Write");
        assert_eq!(normalize_tool_name("glob"), "Glob");
        assert_eq!(normalize_tool_name("grep"), "Grep");
        assert_eq!(normalize_tool_name("mcp.fs/list dir!"), "mcp.fs/listdir");
        assert_eq!(normalize_tool_name("!!!"), "Tool");
        assert_eq!(normalize_tool_name(&"a".repeat(100)).len(), 64);
    }

    #[test]
    fn resolve_cli_stays_isolated_under_cfg_root() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("opencode");
        std::fs::write(&bin, "#!/bin/sh\necho opencode 1.2.3\n").unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();

        assert_eq!(resolve_cli(Some(dir.path()), "opencode"), Some(bin));
        assert_eq!(resolve_cli(Some(dir.path()), "codex"), None);

        let statuses = probe_providers(Some(dir.path()));
        assert_eq!(statuses.len(), 4);
        let oc = statuses.iter().find(|s| s.id == "opencode").unwrap();
        assert!(oc.available);
        assert_eq!(oc.version.as_deref(), Some("opencode 1.2.3"));
        assert!(oc.capabilities.tools);
        assert!(!oc.capabilities.approval);
        assert!(oc.capabilities.effort);
        assert!(oc.capabilities.modes);
        assert!(oc.capabilities.agents);
        assert!(oc.capabilities.plugins);
        assert!(oc.capabilities.mcp);
        assert!(oc.capabilities.commands);
        assert!(oc.capabilities.skills);
        assert_eq!(oc.transport, "cli");
        let cl = statuses.iter().find(|s| s.id == "claude").unwrap();
        assert!(!cl.available);
        assert!(cl.capabilities.approval);
        assert_eq!(cl.transport, "cli");
        assert!(path_env_for(ProviderKind::Opencode).contains(".opencode/bin"));
        assert!(path_env_for(ProviderKind::Claude).contains(".local/bin"));
    }

    #[test]
    fn deterministic_hex_id_is_32_hex() {
        let id1 = deterministic_hex_id("call_123");
        let id2 = deterministic_hex_id("call_123");
        let id3 = deterministic_hex_id("call_456");
        assert_eq!(id1, id2);
        assert_ne!(id1, id3);
        assert_eq!(id1.len(), 32);
        assert!(id1.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()));
    }
}
