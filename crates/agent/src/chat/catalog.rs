//! Provider capability catalog discovery (models, efforts, modes, agents,
//! commands, skills, plugins, MCP servers) and safe extension lifecycle actions.

use crate::chat::provider::{ProviderKind, base_env_command, path_env_for, resolve_cli, truncate_text};
use goldcage_protocol::{
    MAX_AGENT_EVENT_BYTES, valid_agent_id, valid_effort, valid_exec_mode, valid_extension_target,
    valid_model_id, valid_transport,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const DEFAULT_PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const OPENCODE_MODELS_PROBE_TIMEOUT: Duration = Duration::from_secs(10);
const EXTENSION_ACTION_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_PROBE_STDOUT_BYTES: usize = 256 * 1024;
const MAX_PROBE_STDERR_BYTES: usize = 16 * 1024;
const MAX_SCAN_FILE_BYTES: usize = 128 * 1024;
const MAX_DIR_ENTRIES: usize = 64;

const MAX_MODELS: usize = 120;
const MAX_EFFORTS: usize = 16;
const MAX_MODES: usize = 16;
const MAX_AGENTS: usize = 32;
const MAX_COMMANDS: usize = 80;
const MAX_SKILLS: usize = 80;
const MAX_PLUGINS: usize = 64;
const MAX_MCP_SERVERS: usize = 64;

const MAX_LABEL_LEN: usize = 128;
const MAX_SHORT_LABEL_LEN: usize = 64;
const MAX_DESC_LEN: usize = 256;
const MAX_ARGS_HINT_LEN: usize = 64;
const MAX_TERMINAL_CMD_LEN: usize = 160;
const MAX_TRIGGER_LEN: usize = 80;
const MAX_EXT_ID_LEN: usize = 128;
const MAX_VERSION_LEN: usize = 64;
const MAX_SOURCE_LEN: usize = 64;
const MAX_TRANSPORT_LEN: usize = 32;
const MAX_TARGET_LEN: usize = 256;
const MAX_MESSAGE_LEN: usize = 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct CatalogModel {
    pub(crate) id: String,
    pub(crate) label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) group: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) efforts: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) supports_thinking: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct CatalogMode {
    pub(crate) id: String,
    pub(crate) label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) description: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct CatalogAgent {
    pub(crate) id: String,
    pub(crate) label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) description: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct CatalogCommand {
    pub(crate) name: String,
    pub(crate) source: String,
    pub(crate) execution: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) args_hint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) terminal_cmd: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct CatalogSkill {
    pub(crate) name: String,
    pub(crate) source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) trigger: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct CatalogPlugin {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) manageable: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct CatalogMcpServer {
    pub(crate) name: String,
    pub(crate) status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) transport: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) manageable: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct ProviderCatalog {
    pub(crate) provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) default_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) transport: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) updated_at: Option<u64>,
    pub(crate) models: Vec<CatalogModel>,
    pub(crate) efforts: Vec<String>,
    pub(crate) modes: Vec<CatalogMode>,
    pub(crate) agents: Vec<CatalogAgent>,
    pub(crate) commands: Vec<CatalogCommand>,
    pub(crate) skills: Vec<CatalogSkill>,
    pub(crate) plugins: Vec<CatalogPlugin>,
    pub(crate) mcp_servers: Vec<CatalogMcpServer>,
}

impl ProviderCatalog {
    pub(crate) fn to_frame(&self) -> Value {
        let mut frame = serde_json::to_value(self).unwrap_or_else(|_| {
            json!({
                "provider": self.provider,
                "models": [],
                "efforts": [],
                "modes": [],
                "agents": [],
                "commands": [],
                "skills": [],
                "plugins": [],
                "mcp_servers": [],
            })
        });
        if let Some(obj) = frame.as_object_mut() {
            obj.insert("type".to_string(), Value::String("catalog".to_string()));
        }
        frame
    }
}

#[derive(Clone, Debug, Default)]
pub(crate) struct LiveInitMetadata {
    pub(crate) model: Option<String>,
    pub(crate) slash_commands: Vec<String>,
    pub(crate) skills: Vec<String>,
    pub(crate) mcp_servers: Vec<CatalogMcpServer>,
    pub(crate) plugins: Vec<CatalogPlugin>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct ExtensionResult {
    pub(crate) provider: String,
    pub(crate) kind: String,
    pub(crate) action: String,
    pub(crate) target: String,
    pub(crate) ok: bool,
    pub(crate) message: String,
}

impl ExtensionResult {
    pub(crate) fn to_frame(&self) -> Value {
        json!({
            "type": "extension_result",
            "provider": self.provider,
            "kind": self.kind,
            "action": self.action,
            "target": self.target,
            "ok": self.ok,
            "message": truncate_utf8(&self.message, MAX_MESSAGE_LEN),
        })
    }
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn truncate_utf8(s: &str, max_bytes: usize) -> String {
    truncate_text(s, max_bytes, "")
}

fn collapse_single_line(s: &str) -> String {
    let mut out = String::with_capacity(s.len().min(MAX_DESC_LEN));
    let mut prev_space = true;
    for ch in s.chars() {
        if ch.is_control() || ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

fn clean_opt_str(s: Option<&str>, max_bytes: usize) -> Option<String> {
    let raw = s?;
    let stripped = strip_ansi(raw);
    let collapsed = collapse_single_line(&stripped);
    if collapsed.is_empty() {
        None
    } else {
        Some(truncate_utf8(&collapsed, max_bytes))
    }
}

fn clean_req_str(s: &str, fallback: &str, max_bytes: usize) -> String {
    clean_opt_str(Some(s), max_bytes).unwrap_or_else(|| truncate_utf8(fallback, max_bytes))
}

fn strip_ansi(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == 0x1b {
            if i + 1 < bytes.len() && bytes[i + 1] == b'[' {
                i += 2;
                while i < bytes.len() && !(0x40..=0x7e).contains(&bytes[i]) {
                    i += 1;
                }
                if i < bytes.len() {
                    i += 1;
                }
                continue;
            } else if i + 1 < bytes.len() && bytes[i + 1] == b']' {
                i += 2;
                while i < bytes.len() {
                    if bytes[i] == 0x07 {
                        i += 1;
                        break;
                    }
                    if bytes[i] == 0x1b && i + 1 < bytes.len() && bytes[i + 1] == b'\\' {
                        i += 2;
                        break;
                    }
                    i += 1;
                }
                continue;
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn run_cmd_capture(
    cli_path: &Path,
    workdir: &Path,
    home: &Path,
    path_env: &str,
    args: &[&str],
    timeout: Duration,
) -> Result<(bool, String, String), String> {
    let mut cmd = base_env_command(cli_path, workdir, home, path_env);
    cmd.args(args).stdin(Stdio::null());
    let mut child = cmd.spawn().map_err(|e| format!("无法启动命令：{e}"))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let out_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(r) = stdout {
            let _ = r
                .take(MAX_PROBE_STDOUT_BYTES as u64)
                .read_to_end(&mut buf);
        }
        buf
    });
    let err_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(r) = stderr {
            let _ = r
                .take(MAX_PROBE_STDERR_BYTES as u64)
                .read_to_end(&mut buf);
        }
        buf
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Ok(st),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let pid = child.id() as i32;
                    unsafe {
                        libc::kill(-pid, libc::SIGKILL);
                    }
                    let _ = child.wait();
                    break Err("命令执行超时".to_string());
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(e) => break Err(format!("等待命令结束失败：{e}")),
        }
    };

    let out_bytes = out_handle.join().unwrap_or_default();
    let err_bytes = err_handle.join().unwrap_or_default();
    let st = status?;
    Ok((
        st.success(),
        String::from_utf8_lossy(&out_bytes).into_owned(),
        String::from_utf8_lossy(&err_bytes).into_owned(),
    ))
}

pub(crate) fn run_probe_cmd(
    cli_path: &Path,
    workdir: &Path,
    home: &Path,
    path_env: &str,
    args: &[&str],
    timeout: Duration,
) -> Option<String> {
    let (ok, stdout, _) = run_cmd_capture(cli_path, workdir, home, path_env, args, timeout).ok()?;
    ok.then_some(stdout)
}

fn read_safe_file(path: &Path, max_bytes: usize) -> Option<String> {
    let meta = fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > max_bytes as u64 {
        return None;
    }
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
        .ok()?;
    let fmeta = file.metadata().ok()?;
    if !fmeta.is_file() || fmeta.len() > max_bytes as u64 {
        return None;
    }
    let mut buf = Vec::with_capacity(fmeta.len().min(max_bytes as u64) as usize);
    file.take((max_bytes + 1) as u64)
        .read_to_end(&mut buf)
        .ok()?;
    if buf.len() > max_bytes {
        return None;
    }
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn read_safe_json(path: &Path) -> Option<Value> {
    let text = read_safe_file(path, MAX_SCAN_FILE_BYTES)?;
    serde_json::from_str(&text).ok()
}

fn safe_read_dir(dir: &Path) -> Vec<fs::DirEntry> {
    let Ok(meta) = fs::symlink_metadata(dir) else {
        return Vec::new();
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Vec::new();
    }
    let Ok(rd) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut entries = Vec::new();
    for entry in rd.flatten() {
        if entries.len() >= MAX_DIR_ENTRIES {
            break;
        }
        let Ok(emeta) = fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if emeta.file_type().is_symlink() {
            continue;
        }
        entries.push(entry);
    }
    entries.sort_by_key(|e| e.file_name());
    entries
}

#[derive(Debug, Default)]
struct Frontmatter {
    name: Option<String>,
    description: Option<String>,
    args_hint: Option<String>,
    trigger: Option<String>,
    body_first_line: Option<String>,
}

fn strip_quotes(val: &str) -> &str {
    let trimmed = val.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        &trimmed[1..trimmed.len() - 1]
    } else {
        trimmed
    }
}

fn parse_frontmatter(content: &str) -> Frontmatter {
    let content = content.strip_prefix('\u{feff}').unwrap_or(content);
    let mut fm = Frontmatter::default();
    let mut lines = content.lines().peekable();
    while lines.peek().is_some_and(|l| l.trim().is_empty()) {
        lines.next();
    }
    let body_start_is_fm = lines.peek().is_some_and(|l| l.trim() == "---");
    if body_start_is_fm {
        lines.next();
        let mut current_block_key: Option<String> = None;
        let mut block_buf = Vec::<String>::new();
        for line in lines.by_ref() {
            if line.trim() == "---" {
                if let Some(k) = current_block_key.take() {
                    assign_fm_key(&mut fm, &k, &block_buf.join(" "));
                    block_buf.clear();
                }
                break;
            }
            if current_block_key.is_some() {
                if line.starts_with(' ') || line.starts_with('\t') {
                    let t = line.trim();
                    if !t.is_empty() {
                        block_buf.push(t.to_string());
                    }
                    continue;
                } else if let Some(k) = current_block_key.take() {
                    assign_fm_key(&mut fm, &k, &block_buf.join(" "));
                    block_buf.clear();
                }
            }
            let Some((raw_k, raw_v)) = line.split_once(':') else {
                continue;
            };
            let key = raw_k.trim().to_ascii_lowercase();
            let val = raw_v.trim();
            if matches!(val, ">" | ">-" | ">+" | "|" | "|-" | "|+") {
                current_block_key = Some(key);
                block_buf.clear();
            } else {
                assign_fm_key(&mut fm, &key, strip_quotes(val));
            }
        }
        if let Some(k) = current_block_key.take() {
            assign_fm_key(&mut fm, &k, &block_buf.join(" "));
        }
    }
    for line in lines {
        let t = line.trim();
        if t.is_empty() || t.starts_with("<!--") || t == "---" {
            continue;
        }
        let cleaned = t.trim_start_matches('#').trim();
        if !cleaned.is_empty() {
            fm.body_first_line = Some(cleaned.to_string());
            break;
        }
    }
    fm
}

fn assign_fm_key(fm: &mut Frontmatter, key: &str, value: &str) {
    let v = clean_opt_str(Some(value), MAX_DESC_LEN);
    match key {
        "name" | "id" => {
            if fm.name.is_none() {
                fm.name = v;
            }
        }
        "description" | "summary" => {
            if fm.description.is_none() {
                fm.description = v;
            }
        }
        "argument-hint" | "argument_hint" | "args-hint" | "args_hint" => {
            if fm.args_hint.is_none() {
                fm.args_hint = v.map(|s| truncate_utf8(&s, MAX_ARGS_HINT_LEN));
            }
        }
        "trigger" => {
            if fm.trigger.is_none() {
                fm.trigger = v.map(|s| truncate_utf8(&s, MAX_TRIGGER_LEN));
            }
        }
        _ => {}
    }
}

fn scan_markdown_commands(dir: &Path, source: &str) -> Vec<CatalogCommand> {
    let mut out = Vec::new();
    for entry in safe_read_dir(dir) {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(content) = read_safe_file(&path, MAX_SCAN_FILE_BYTES) else {
            continue;
        };
        let fm = parse_frontmatter(&content);
        let raw_name = fm.name.as_deref().unwrap_or(stem);
        let name = if raw_name.starts_with('/') {
            truncate_utf8(raw_name, MAX_SHORT_LABEL_LEN)
        } else {
            truncate_utf8(&format!("/{raw_name}"), MAX_SHORT_LABEL_LEN)
        };
        let Some(name) = clean_opt_str(Some(&name), MAX_SHORT_LABEL_LEN) else {
            continue;
        };
        let description = fm.description.or(fm.body_first_line).and_then(|d| {
            clean_opt_str(Some(&d), MAX_DESC_LEN)
        });
        out.push(CatalogCommand {
            name,
            source: source.to_string(),
            execution: "native".to_string(),
            description,
            args_hint: fm.args_hint,
            terminal_cmd: None,
        });
    }
    out
}

fn scan_skills_dir(dir: &Path, source: &str) -> Vec<CatalogSkill> {
    let mut out = Vec::new();
    for entry in safe_read_dir(dir) {
        let sub = entry.path();
        let Ok(meta) = fs::symlink_metadata(&sub) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_dir() {
            continue;
        }
        let skill_file = sub.join("SKILL.md");
        let Some(content) = read_safe_file(&skill_file, MAX_SCAN_FILE_BYTES) else {
            continue;
        };
        let fm = parse_frontmatter(&content);
        let folder_name = sub.file_name().and_then(|s| s.to_str()).unwrap_or("");
        let Some(name) = clean_opt_str(fm.name.as_deref().or(Some(folder_name)), MAX_SHORT_LABEL_LEN)
        else {
            continue;
        };
        let description = fm
            .description
            .or(fm.body_first_line)
            .and_then(|d| clean_opt_str(Some(&d), MAX_DESC_LEN));
        let trigger = fm.trigger.and_then(|t| clean_opt_str(Some(&t), MAX_TRIGGER_LEN));
        out.push(CatalogSkill {
            name,
            source: source.to_string(),
            description,
            trigger,
        });
    }
    out
}

fn scan_markdown_agents(dir: &Path) -> Vec<CatalogAgent> {
    let mut out = Vec::new();
    for entry in safe_read_dir(dir) {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(content) = read_safe_file(&path, MAX_SCAN_FILE_BYTES) else {
            continue;
        };
        let fm = parse_frontmatter(&content);
        let id_candidate = fm.name.as_deref().unwrap_or(stem);
        let id = sanitize_agent_id(id_candidate).or_else(|| sanitize_agent_id(stem));
        let Some(id) = id else {
            continue;
        };
        let label = clean_req_str(fm.name.as_deref().unwrap_or(stem), &id, MAX_SHORT_LABEL_LEN);
        let description = fm
            .description
            .or(fm.body_first_line)
            .and_then(|d| clean_opt_str(Some(&d), MAX_DESC_LEN));
        out.push(CatalogAgent {
            id,
            label,
            description,
        });
    }
    out
}

fn sanitize_agent_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if valid_agent_id(trimmed) {
        return Some(trimmed.to_string());
    }
    let filtered: String = trimmed
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '/' | '-'))
        .skip_while(|c| *c == '-')
        .take(64)
        .collect();
    valid_agent_id(&filtered).then_some(filtered)
}

fn normalize_mcp_status(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("connected") || lower.contains("ready") || lower.contains("running") || lower.contains("ok") || lower.contains("active") || lower.contains("healthy") {
        "connected".to_string()
    } else if lower.contains("disabled") || lower.contains("off") || lower.contains("stopped") || lower.contains("inactive") {
        "disabled".to_string()
    } else if lower.contains("error") || lower.contains("fail") || lower.contains("auth") || lower.contains("disconnected") {
        "error".to_string()
    } else if lower.contains("enabled") || lower.contains("configured") {
        "enabled".to_string()
    } else {
        "unknown".to_string()
    }
}

fn extract_mcp_servers_json(map: &serde_json::Map<String, Value>, manageable: bool) -> Vec<CatalogMcpServer> {
    let mut out = Vec::new();
    for (name, val) in map {
        let Some(clean_name) = clean_opt_str(Some(name), MAX_EXT_ID_LEN) else {
            continue;
        };
        let Some(obj) = val.as_object() else {
            continue;
        };
        let disabled = obj
            .get("disabled")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let enabled = obj
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(!disabled);
        let status = if !enabled {
            "disabled".to_string()
        } else if let Some(st) = obj.get("status").and_then(Value::as_str) {
            normalize_mcp_status(st)
        } else {
            "enabled".to_string()
        };
        let url = obj.get("url").or_else(|| obj.get("serverUrl")).and_then(Value::as_str);
        let cmd_str = match obj.get("command") {
            Some(Value::String(s)) => Some(s.clone()),
            Some(Value::Array(arr)) => {
                let parts: Vec<&str> = arr.iter().filter_map(Value::as_str).collect();
                (!parts.is_empty()).then(|| parts.join(" "))
            }
            _ => None,
        };
        let raw_transport = obj
            .get("transport")
            .or_else(|| obj.get("type"))
            .and_then(Value::as_str);
        let transport = clean_opt_str(raw_transport, MAX_TRANSPORT_LEN).or_else(|| {
            if url.is_some() {
                Some("http".to_string())
            } else if cmd_str.is_some() {
                Some("stdio".to_string())
            } else {
                None
            }
        });
        let target = clean_opt_str(url.or(cmd_str.as_deref()), MAX_TARGET_LEN);
        out.push(CatalogMcpServer {
            name: clean_name,
            status,
            transport,
            target,
            manageable: Some(manageable),
        });
    }
    out
}

#[derive(Debug, Default)]
struct CodexTomlConfig {
    model: Option<String>,
    mcp_servers: Vec<CatalogMcpServer>,
}

fn strip_toml_comment(line: &str) -> &str {
    let bytes = line.as_bytes();
    let mut in_double = false;
    let mut in_single = false;
    let mut escaped = false;
    for (i, &b) in bytes.iter().enumerate() {
        if escaped {
            escaped = false;
            continue;
        }
        if in_double {
            if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_double = false;
            }
        } else if in_single {
            if b == b'\'' {
                in_single = false;
            }
        } else {
            match b {
                b'"' => in_double = true,
                b'\'' => in_single = true,
                b'#' => return &line[..i],
                _ => {}
            }
        }
    }
    line
}

fn parse_toml_string(val: &str) -> Option<String> {
    let t = val.trim();
    if t.starts_with('"') && t.ends_with('"') && t.len() >= 2 {
        let inner = &t[1..t.len() - 1];
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars();
        while let Some(ch) = chars.next() {
            if ch == '\\' {
                match chars.next() {
                    Some('"') => out.push('"'),
                    Some('\\') => out.push('\\'),
                    Some('n') => out.push('\n'),
                    Some('t') => out.push('\t'),
                    Some('r') => out.push('\r'),
                    Some(other) => {
                        out.push('\\');
                        out.push(other);
                    }
                    None => break,
                }
            } else {
                out.push(ch);
            }
        }
        Some(out)
    } else if t.starts_with('\'') && t.ends_with('\'') && t.len() >= 2 {
        Some(t[1..t.len() - 1].to_string())
    } else {
        None
    }
}

fn parse_codex_toml(text: &str) -> CodexTomlConfig {
    let mut cfg = CodexTomlConfig::default();
    let mut current_mcp: Option<String> = None;
    let mut in_root = true;
    let mut mcp_map: HashMap<String, (bool, Option<String>, Option<String>, Option<String>)> =
        HashMap::new();
    let mut mcp_order: Vec<String> = Vec::new();

    for raw_line in text.lines() {
        let line = strip_toml_comment(raw_line).trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            in_root = false;
            current_mcp = None;
            let header = line[1..line.len() - 1].trim();
            if header.starts_with('[') {
                continue;
            }
            if let Some(rest) = header.strip_prefix("mcp_servers.") {
                let rest = rest.trim();
                let name = if rest.starts_with('"') || rest.starts_with('\'') {
                    let quote = rest.as_bytes()[0] as char;
                    let after = &rest[1..];
                    after.find(quote).and_then(|idx| {
                        let trailing = after[idx + 1..].trim();
                        trailing.is_empty().then(|| after[..idx].to_string())
                    })
                } else if !rest.contains('.') {
                    Some(rest.to_string())
                } else {
                    None
                };
                if let Some(n) = name
                    && !n.is_empty()
                {
                    if !mcp_map.contains_key(&n) {
                        mcp_order.push(n.clone());
                        mcp_map.insert(n.clone(), (true, None, None, None));
                    }
                    current_mcp = Some(n);
                }
            }
            continue;
        }

        let Some((raw_k, raw_v)) = line.split_once('=') else {
            continue;
        };
        let key = raw_k.trim();
        let val = raw_v.trim();
        if in_root {
            if key == "model"
                && let Some(m) = parse_toml_string(val)
                && valid_model_id(&m)
            {
                cfg.model = Some(m);
            }
        } else if let Some(ref srv) = current_mcp
            && let Some(entry) = mcp_map.get_mut(srv)
        {
            match key {
                "enabled" => {
                    if val == "true" {
                        entry.0 = true;
                    } else if val == "false" {
                        entry.0 = false;
                    }
                }
                "command" => {
                    if let Some(c) = parse_toml_string(val) {
                        entry.2 = clean_opt_str(Some(&c), MAX_TARGET_LEN);
                    }
                }
                "url" => {
                    if let Some(u) = parse_toml_string(val) {
                        entry.3 = clean_opt_str(Some(&u), MAX_TARGET_LEN);
                    }
                }
                "transport" => {
                    if let Some(t) = parse_toml_string(val) {
                        entry.1 = clean_opt_str(Some(&t), MAX_TRANSPORT_LEN);
                    }
                }
                _ => {}
            }
        }
    }

    for name in mcp_order {
        let Some((enabled, transport, cmd, url)) = mcp_map.remove(&name) else {
            continue;
        };
        let Some(clean_name) = clean_opt_str(Some(&name), MAX_EXT_ID_LEN) else {
            continue;
        };
        let inferred_transport = transport.or_else(|| {
            if url.is_some() {
                Some("http".to_string())
            } else if cmd.is_some() {
                Some("stdio".to_string())
            } else {
                None
            }
        });
        let target = url.or(cmd);
        cfg.mcp_servers.push(CatalogMcpServer {
            name: clean_name,
            status: if enabled { "enabled" } else { "disabled" }.to_string(),
            transport: inferred_transport,
            target,
            manageable: Some(true),
        });
    }
    cfg
}

fn parse_models_output(raw: &str, split_variant: bool) -> Vec<CatalogModel> {
    let cleaned = strip_ansi(raw);
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if (trimmed.starts_with('[') || trimmed.starts_with('{'))
        && let Ok(val) = serde_json::from_str::<Value>(trimmed)
    {
        let arr = val
            .as_array()
            .or_else(|| val.get("models").and_then(Value::as_array))
            .or_else(|| val.get("items").and_then(Value::as_array));
        if let Some(items) = arr {
            let mut out = Vec::new();
            for item in items {
                match item {
                    Value::String(s) => {
                        push_parsed_model(&mut out, s.trim(), None, split_variant);
                    }
                    Value::Object(obj) => {
                        let Some(id) = obj
                            .get("id")
                            .or_else(|| obj.get("model"))
                            .or_else(|| obj.get("name"))
                            .and_then(Value::as_str)
                        else {
                            continue;
                        };
                        let label = obj
                            .get("label")
                            .or_else(|| obj.get("display_name"))
                            .or_else(|| obj.get("displayName"))
                            .and_then(Value::as_str);
                        let group = obj.get("group").or_else(|| obj.get("provider")).and_then(Value::as_str);
                        let efforts: Vec<String> = obj
                            .get("efforts")
                            .and_then(Value::as_array)
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(Value::as_str)
                                    .filter(|e| valid_effort(e))
                                    .map(str::to_string)
                                    .collect()
                            })
                            .unwrap_or_default();
                        let supports_thinking =
                            obj.get("supports_thinking").and_then(Value::as_bool);
                        if valid_model_id(id) {
                            let label_s = clean_req_str(label.unwrap_or(id), id, MAX_LABEL_LEN);
                            let group_s = clean_opt_str(group, MAX_SHORT_LABEL_LEN);
                            out.push(CatalogModel {
                                id: id.to_string(),
                                label: label_s,
                                group: group_s,
                                efforts,
                                supports_thinking,
                            });
                        }
                    }
                    _ => {}
                }
            }
            if !out.is_empty() {
                return out;
            }
        }
    }

    let mut out = Vec::new();
    for line in cleaned.lines() {
        let t = line.trim();
        if t.is_empty()
            || t.starts_with('#')
            || t.starts_with("Available")
            || t.starts_with("Models")
            || t.starts_with("---")
            || t.starts_with("===")
        {
            continue;
        }
        let t = t
            .strip_prefix("* ")
            .or_else(|| t.strip_prefix("- "))
            .or_else(|| t.strip_prefix("• "))
            .unwrap_or(t)
            .trim();
        let mut parts = t.splitn(2, char::is_whitespace);
        let id = parts.next().unwrap_or("").trim().trim_end_matches(':');
        if !valid_model_id(id) {
            continue;
        }
        let rest = parts
            .next()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("(default)"));
        push_parsed_model(&mut out, id, rest, split_variant);
    }
    out
}

fn push_parsed_model(out: &mut Vec<CatalogModel>, id: &str, label_hint: Option<&str>, split_variant: bool) {
    if !valid_model_id(id) {
        return;
    }
    let group = id
        .split_once('/')
        .and_then(|(g, _)| clean_opt_str(Some(g), MAX_SHORT_LABEL_LEN));
    if split_variant
        && let Some((base, variant)) = id.split_once('#')
        && valid_model_id(base)
        && valid_effort(variant)
    {
        if let Some(existing) = out.iter_mut().find(|m| m.id == base) {
            if !existing.efforts.iter().any(|e| e == variant) && existing.efforts.len() < MAX_EFFORTS {
                existing.efforts.push(variant.to_string());
            }
            return;
        }
        let base_label = clean_req_str(label_hint.unwrap_or(base), base, MAX_LABEL_LEN);
        out.push(CatalogModel {
            id: base.to_string(),
            label: base_label,
            group,
            efforts: vec![variant.to_string()],
            supports_thinking: None,
        });
        return;
    }
    let label = clean_req_str(label_hint.unwrap_or(id), id, MAX_LABEL_LEN);
    out.push(CatalogModel {
        id: id.to_string(),
        label,
        group,
        efforts: Vec::new(),
        supports_thinking: None,
    });
}

fn parse_agents_output(raw: &str) -> Vec<CatalogAgent> {
    let cleaned = strip_ansi(raw);
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if (trimmed.starts_with('[') || trimmed.starts_with('{'))
        && let Ok(val) = serde_json::from_str::<Value>(trimmed)
    {
        let arr = val
            .as_array()
            .or_else(|| val.get("agents").and_then(Value::as_array))
            .or_else(|| val.get("items").and_then(Value::as_array));
        if let Some(items) = arr {
            let mut out = Vec::new();
            for item in items {
                match item {
                    Value::String(s) => {
                        if let Some(id) = sanitize_agent_id(s) {
                            out.push(CatalogAgent {
                                label: clean_req_str(s, &id, MAX_SHORT_LABEL_LEN),
                                id,
                                description: None,
                            });
                        }
                    }
                    Value::Object(obj) => {
                        let Some(raw_id) = obj
                            .get("id")
                            .or_else(|| obj.get("name"))
                            .and_then(Value::as_str)
                        else {
                            continue;
                        };
                        let Some(id) = sanitize_agent_id(raw_id) else {
                            continue;
                        };
                        let label = clean_req_str(
                            obj.get("label")
                                .or_else(|| obj.get("name"))
                                .and_then(Value::as_str)
                                .unwrap_or(&id),
                            &id,
                            MAX_SHORT_LABEL_LEN,
                        );
                        let description = clean_opt_str(
                            obj.get("description").and_then(Value::as_str),
                            MAX_DESC_LEN,
                        );
                        out.push(CatalogAgent {
                            id,
                            label,
                            description,
                        });
                    }
                    _ => {}
                }
            }
            if !out.is_empty() {
                return out;
            }
        }
    }

    let mut out = Vec::new();
    for line in cleaned.lines() {
        let t = line.trim();
        if t.is_empty()
            || t.starts_with('#')
            || t.starts_with("---")
            || t.starts_with("Available")
            || t.to_ascii_lowercase().starts_with("name ")
            || t.to_ascii_lowercase().starts_with("id ")
        {
            continue;
        }
        let t = t
            .strip_prefix("- ")
            .or_else(|| t.strip_prefix("* "))
            .unwrap_or(t)
            .trim();
        let (head, desc) = if let Some((l, r)) = t.split_once(" - ") {
            (l.trim(), Some(r.trim()))
        } else if let Some((l, r)) = t.split_once('\t') {
            (l.trim(), Some(r.trim()))
        } else if let Some((l, r)) = t.split_once(": ") {
            (l.trim(), Some(r.trim()))
        } else {
            let mut it = t.splitn(2, char::is_whitespace);
            (it.next().unwrap_or("").trim(), it.next().map(str::trim))
        };
        let Some(id) = sanitize_agent_id(head) else {
            continue;
        };
        out.push(CatalogAgent {
            label: clean_req_str(head, &id, MAX_SHORT_LABEL_LEN),
            id,
            description: clean_opt_str(desc, MAX_DESC_LEN),
        });
    }
    out
}

fn parse_mcp_list_output(raw: &str, manageable: bool) -> Vec<CatalogMcpServer> {
    let cleaned = strip_ansi(raw);
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if (trimmed.starts_with('[') || trimmed.starts_with('{'))
        && let Ok(val) = serde_json::from_str::<Value>(trimmed)
    {
        if let Some(obj) = val.get("mcpServers").and_then(Value::as_object) {
            return extract_mcp_servers_json(obj, manageable);
        }
        let arr = val
            .as_array()
            .or_else(|| val.get("servers").and_then(Value::as_array))
            .or_else(|| val.get("items").and_then(Value::as_array));
        if let Some(items) = arr {
            let mut out = Vec::new();
            for item in items {
                let Some(obj) = item.as_object() else {
                    continue;
                };
                let Some(name) = obj
                    .get("name")
                    .or_else(|| obj.get("id"))
                    .and_then(Value::as_str)
                    .and_then(|s| clean_opt_str(Some(s), MAX_EXT_ID_LEN))
                else {
                    continue;
                };
                let status = obj
                    .get("status")
                    .and_then(Value::as_str)
                    .map(normalize_mcp_status)
                    .unwrap_or_else(|| {
                        if obj.get("enabled").and_then(Value::as_bool) == Some(false) {
                            "disabled".to_string()
                        } else {
                            "unknown".to_string()
                        }
                    });
                let transport = clean_opt_str(
                    obj.get("transport")
                        .or_else(|| obj.get("type"))
                        .and_then(Value::as_str),
                    MAX_TRANSPORT_LEN,
                );
                let target = clean_opt_str(
                    obj.get("target")
                        .or_else(|| obj.get("url"))
                        .or_else(|| obj.get("command"))
                        .and_then(Value::as_str),
                    MAX_TARGET_LEN,
                );
                out.push(CatalogMcpServer {
                    name,
                    status,
                    transport,
                    target,
                    manageable: Some(manageable),
                });
            }
            return out;
        }
    }

    let mut out = Vec::new();
    for line in cleaned.lines() {
        let t = line.trim();
        let lower = t.to_ascii_lowercase();
        if t.is_empty()
            || lower.starts_with("no mcp")
            || lower.starts_with("checking ")
            || lower.starts_with("name ")
            || t.starts_with("---")
            || t.starts_with("===")
            || t.starts_with("┌")
            || t.starts_with("└")
            || t.starts_with("├")
        {
            continue;
        }
        let t = t
            .trim_start_matches('│')
            .trim_start_matches('●')
            .trim_start_matches('○')
            .trim_start_matches('✓')
            .trim_start_matches('✗')
            .trim_start_matches("✔ ")
            .trim_start_matches("✘ ")
            .trim_start_matches("- ")
            .trim_start_matches("* ")
            .trim();
        let (name_part, rest) = if let Some((l, r)) = t.split_once(':') {
            (l.trim(), r.trim())
        } else if let Some((l, r)) = t.split_once('│') {
            (l.trim(), r.trim())
        } else {
            let mut it = t.splitn(2, char::is_whitespace);
            (it.next().unwrap_or("").trim(), it.next().unwrap_or("").trim())
        };
        let Some(name) = clean_opt_str(Some(name_part), MAX_EXT_ID_LEN) else {
            continue;
        };
        if name.eq_ignore_ascii_case("name") || name.eq_ignore_ascii_case("server") {
            continue;
        }
        let status = if !rest.is_empty() {
            normalize_mcp_status(rest)
        } else {
            "unknown".to_string()
        };
        let rest_lower = rest.to_ascii_lowercase();
        let transport = if rest_lower.contains("sse") {
            Some("sse".to_string())
        } else if rest_lower.contains("http") || rest_lower.contains("https://") {
            Some("http".to_string())
        } else if rest_lower.contains("stdio") || rest_lower.contains("npx ") || rest_lower.contains("node ") {
            Some("stdio".to_string())
        } else {
            None
        };
        let target = rest
            .split(" - ")
            .next()
            .and_then(|s| clean_opt_str(Some(s), MAX_TARGET_LEN));
        out.push(CatalogMcpServer {
            name,
            status,
            transport,
            target,
            manageable: Some(manageable),
        });
    }
    out
}

fn parse_plugin_list_output(raw: &str, manageable: bool) -> Vec<CatalogPlugin> {
    let cleaned = strip_ansi(raw);
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if (trimmed.starts_with('[') || trimmed.starts_with('{'))
        && let Ok(val) = serde_json::from_str::<Value>(trimmed)
    {
        let arr = val
            .as_array()
            .or_else(|| val.get("plugins").and_then(Value::as_array))
            .or_else(|| val.get("items").and_then(Value::as_array));
        if let Some(items) = arr {
            let mut out = Vec::new();
            for item in items {
                match item {
                    Value::String(s) => {
                        if let Some(id) = clean_opt_str(Some(s), MAX_EXT_ID_LEN) {
                            out.push(CatalogPlugin {
                                name: id.clone(),
                                id,
                                enabled: true,
                                version: None,
                                description: None,
                                source: Some("cli".to_string()),
                                manageable: Some(manageable),
                            });
                        }
                    }
                    Value::Object(obj) => {
                        let Some(raw_id) = obj
                            .get("id")
                            .or_else(|| obj.get("name"))
                            .and_then(Value::as_str)
                        else {
                            continue;
                        };
                        let Some(id) = clean_opt_str(Some(raw_id), MAX_EXT_ID_LEN) else {
                            continue;
                        };
                        let name = clean_req_str(
                            obj.get("name").and_then(Value::as_str).unwrap_or(&id),
                            &id,
                            MAX_LABEL_LEN,
                        );
                        let enabled = obj
                            .get("enabled")
                            .and_then(Value::as_bool)
                            .or_else(|| {
                                obj.get("status").and_then(Value::as_str).map(|s| {
                                    let l = s.to_ascii_lowercase();
                                    !l.contains("disabled") && !l.contains("off")
                                })
                            })
                            .unwrap_or(true);
                        let version =
                            clean_opt_str(obj.get("version").and_then(Value::as_str), MAX_VERSION_LEN);
                        let description = clean_opt_str(
                            obj.get("description").and_then(Value::as_str),
                            MAX_DESC_LEN,
                        );
                        let source = clean_opt_str(
                            obj.get("source")
                                .or_else(|| obj.get("marketplace"))
                                .and_then(Value::as_str),
                            MAX_SOURCE_LEN,
                        );
                        out.push(CatalogPlugin {
                            id,
                            name,
                            enabled,
                            version,
                            description,
                            source,
                            manageable: Some(manageable),
                        });
                    }
                    _ => {}
                }
            }
            return out;
        }
    }

    let mut out: Vec<CatalogPlugin> = Vec::new();
    for line in cleaned.lines() {
        let t = line.trim();
        let lower = t.to_ascii_lowercase();
        if t.is_empty()
            || (lower.starts_with("no ") && lower.contains("plugin"))
            || lower.starts_with("installed plugins")
            || lower.ends_with("plugins:")
            || lower == "plugins"
            || lower.starts_with("name ")
            || lower.starts_with("id ")
            || t.starts_with("---")
            || t.starts_with("===")
        {
            continue;
        }
        let t = t
            .trim_start_matches('❯')
            .trim_start_matches("✔ ")
            .trim_start_matches("✓ ")
            .trim_start_matches("✗ ")
            .trim_start_matches("○ ")
            .trim_start_matches("● ")
            .trim_start_matches("- ")
            .trim_start_matches("* ")
            .trim();
        let mut it = t.splitn(2, char::is_whitespace);
        let raw_head = it.next().unwrap_or("").trim();
        let id_part = raw_head.trim_end_matches(':');
        let rest = it.next().unwrap_or("").trim();
        if raw_head.ends_with(':') && rest.is_empty() {
            continue;
        }
        let Some(id) = clean_opt_str(Some(id_part), MAX_EXT_ID_LEN) else {
            continue;
        };
        let rest_lower = rest.to_ascii_lowercase();
        if id.eq_ignore_ascii_case("status") {
            if let Some(last) = out.last_mut() {
                last.enabled = !(rest_lower.contains("disabled")
                    || rest_lower.contains("✗")
                    || rest_lower.contains("off"));
            }
            continue;
        }
        if id.eq_ignore_ascii_case("version") {
            if let Some(last) = out.last_mut() {
                last.version = clean_opt_str((!rest.is_empty()).then_some(rest), MAX_VERSION_LEN);
            }
            continue;
        }
        if id.eq_ignore_ascii_case("scope")
            || id.eq_ignore_ascii_case("source")
            || id.eq_ignore_ascii_case("marketplace")
        {
            if let Some(last) = out.last_mut() {
                last.source = clean_opt_str((!rest.is_empty()).then_some(rest), MAX_SOURCE_LEN);
            }
            continue;
        }
        if id.eq_ignore_ascii_case("description") {
            if let Some(last) = out.last_mut() {
                last.description = clean_opt_str((!rest.is_empty()).then_some(rest), MAX_DESC_LEN);
            }
            continue;
        }
        let enabled = !(rest_lower.contains("disabled") || lower.contains("disabled"));
        let desc = clean_opt_str((!rest.is_empty()).then_some(rest), MAX_DESC_LEN);
        out.push(CatalogPlugin {
            name: id.clone(),
            id,
            enabled,
            version: None,
            description: desc,
            source: Some("cli".to_string()),
            manageable: Some(manageable),
        });
    }
    out
}

fn builtin_commands(provider: ProviderKind) -> Vec<CatalogCommand> {
    let (login_cmd, logout_cmd, doctor_cmd) = match provider {
        ProviderKind::Claude => ("claude", "claude auth logout", "claude doctor"),
        ProviderKind::Codex => ("codex login", "codex logout", "codex --version"),
        ProviderKind::Antigravity => ("agy login", "agy logout", "agy doctor"),
        ProviderKind::Opencode => ("opencode auth login", "opencode auth logout", "opencode doctor"),
    };
    vec![
        CatalogCommand {
            name: "/compact".to_string(),
            source: "builtin".to_string(),
            execution: "native".to_string(),
            description: Some("压缩当前对话上下文".to_string()),
            args_hint: None,
            terminal_cmd: None,
        },
        CatalogCommand {
            name: "/review".to_string(),
            source: "builtin".to_string(),
            execution: "native".to_string(),
            description: Some("审查当前工作区改动".to_string()),
            args_hint: None,
            terminal_cmd: None,
        },
        CatalogCommand {
            name: "/init".to_string(),
            source: "builtin".to_string(),
            execution: "native".to_string(),
            description: Some("初始化项目说明文档".to_string()),
            args_hint: None,
            terminal_cmd: None,
        },
        CatalogCommand {
            name: "/model".to_string(),
            source: "builtin".to_string(),
            execution: "web".to_string(),
            description: Some("打开模型选择器".to_string()),
            args_hint: Some("[模型名]".to_string()),
            terminal_cmd: None,
        },
        CatalogCommand {
            name: "/effort".to_string(),
            source: "builtin".to_string(),
            execution: "web".to_string(),
            description: Some("调整思考强度".to_string()),
            args_hint: Some("[强度]".to_string()),
            terminal_cmd: None,
        },
        CatalogCommand {
            name: "/mode".to_string(),
            source: "builtin".to_string(),
            execution: "web".to_string(),
            description: Some("切换执行模式".to_string()),
            args_hint: Some("[模式]".to_string()),
            terminal_cmd: None,
        },
        CatalogCommand {
            name: "/mcp".to_string(),
            source: "builtin".to_string(),
            execution: "web".to_string(),
            description: Some("查看与管理 MCP 服务".to_string()),
            args_hint: None,
            terminal_cmd: None,
        },
        CatalogCommand {
            name: "/plugin".to_string(),
            source: "builtin".to_string(),
            execution: "web".to_string(),
            description: Some("查看与管理插件".to_string()),
            args_hint: None,
            terminal_cmd: None,
        },
        CatalogCommand {
            name: "/status".to_string(),
            source: "builtin".to_string(),
            execution: "web".to_string(),
            description: Some("查看当前引擎与会话状态".to_string()),
            args_hint: None,
            terminal_cmd: None,
        },
        CatalogCommand {
            name: "/usage".to_string(),
            source: "builtin".to_string(),
            execution: "web".to_string(),
            description: Some("查看本轮与会话用量".to_string()),
            args_hint: None,
            terminal_cmd: None,
        },
        CatalogCommand {
            name: "/login".to_string(),
            source: "builtin".to_string(),
            execution: "terminal".to_string(),
            description: Some("在终端登录或刷新凭证".to_string()),
            args_hint: None,
            terminal_cmd: Some(login_cmd.to_string()),
        },
        CatalogCommand {
            name: "/logout".to_string(),
            source: "builtin".to_string(),
            execution: "terminal".to_string(),
            description: Some("在终端退出登录".to_string()),
            args_hint: None,
            terminal_cmd: Some(logout_cmd.to_string()),
        },
        CatalogCommand {
            name: "/doctor".to_string(),
            source: "builtin".to_string(),
            execution: "terminal".to_string(),
            description: Some("在终端运行环境自检".to_string()),
            args_hint: None,
            terminal_cmd: Some(doctor_cmd.to_string()),
        },
    ]
}

fn default_efforts(provider: ProviderKind) -> Vec<String> {
    let slice: &[&str] = match provider {
        ProviderKind::Claude => &["low", "medium", "high", "max"],
        ProviderKind::Codex => &["minimal", "low", "medium", "high", "xhigh"],
        ProviderKind::Antigravity => &["none", "low", "medium", "high", "xhigh", "max"],
        ProviderKind::Opencode => &["low", "medium", "high", "max"],
    };
    slice.iter().map(|s| (*s).to_string()).collect()
}

fn default_modes(provider: ProviderKind) -> Vec<CatalogMode> {
    let pairs: &[(&str, &str, &str)] = match provider {
        ProviderKind::Claude => &[
            ("default", "默认审批", "敏感操作前请求确认"),
            ("plan", "规划模式", "只做分析与方案，不直接改文件"),
            ("accept-edits", "自动编辑", "自动接受文件修改，命令仍需确认"),
            ("auto", "自动放行", "自动执行允许的工具操作"),
        ],
        ProviderKind::Codex => &[
            ("workspace-write", "工作区可写", "允许在工作区内读写和运行命令"),
            ("read-only", "只读", "仅读取分析，不修改工作区"),
            ("plan", "规划模式", "先生成实施计划"),
            ("full-access", "完全访问", "解除沙箱限制（请谨慎使用）"),
        ],
        ProviderKind::Antigravity => &[
            ("auto", "自动执行", "自动推进任务与工具调用"),
            ("accept-edits", "自动编辑", "自动接受编辑并按需确认命令"),
            ("plan", "规划模式", "仅规划不直接写入改动"),
        ],
        ProviderKind::Opencode => &[
            ("build", "构建", "直接编辑代码并运行工具"),
            ("plan", "规划", "只读分析与方案设计"),
        ],
    };
    pairs
        .iter()
        .map(|(id, label, desc)| CatalogMode {
            id: (*id).to_string(),
            label: (*label).to_string(),
            description: Some((*desc).to_string()),
        })
        .collect()
}

fn fallback_models(provider: ProviderKind) -> Vec<CatalogModel> {
    let items: &[(&str, &str, &str)] = match provider {
        ProviderKind::Claude => &[
            ("claude-opus-4-6", "Claude Opus 4.6", "claude"),
            ("claude-sonnet-4-6", "Claude Sonnet 4.6", "claude"),
            ("claude-haiku-4-5", "Claude Haiku 4.5", "claude"),
            ("opus", "Opus (别名)", "alias"),
            ("sonnet", "Sonnet (别名)", "alias"),
            ("haiku", "Haiku (别名)", "alias"),
        ],
        ProviderKind::Codex => &[
            ("gpt-5.4", "GPT-5.4", "openai"),
            ("gpt-5.3-codex", "GPT-5.3 Codex", "openai"),
            ("gpt-5.2-codex", "GPT-5.2 Codex", "openai"),
            ("o4-mini", "o4-mini", "openai"),
            ("o3", "o3", "openai"),
        ],
        ProviderKind::Antigravity => &[
            ("gemini-2.5-pro", "Gemini 2.5 Pro", "gemini"),
            ("gemini-2.5-flash", "Gemini 2.5 Flash", "gemini"),
        ],
        ProviderKind::Opencode => &[],
    };
    items
        .iter()
        .map(|(id, label, group)| CatalogModel {
            id: (*id).to_string(),
            label: (*label).to_string(),
            group: Some((*group).to_string()),
            efforts: Vec::new(),
            supports_thinking: Some(true),
        })
        .collect()
}

fn sanitize_and_finalize(mut cat: ProviderCatalog) -> ProviderCatalog {
    cat.default_model = cat.default_model.filter(|m| valid_model_id(m));
    cat.transport = cat.transport.filter(|t| valid_transport(t));

    // Models (dedup by id, backfill group/efforts/supports_thinking from later entries)
    let mut model_idx: HashMap<String, usize> = HashMap::new();
    let mut models: Vec<CatalogModel> = Vec::new();
    for m in cat.models {
        if !valid_model_id(&m.id) {
            continue;
        }
        let mut effs = Vec::new();
        let mut seen_e = HashSet::new();
        for e in m.efforts {
            if valid_effort(&e) && seen_e.insert(e.clone()) {
                effs.push(e);
                if effs.len() >= MAX_EFFORTS {
                    break;
                }
            }
        }
        if let Some(&idx) = model_idx.get(&m.id) {
            let existing = &mut models[idx];
            if existing.group.is_none() {
                existing.group = m.group.and_then(|g| clean_opt_str(Some(&g), MAX_SHORT_LABEL_LEN));
            }
            if existing.supports_thinking.is_none() {
                existing.supports_thinking = m.supports_thinking;
            }
            for e in effs {
                if existing.efforts.len() < MAX_EFFORTS && !existing.efforts.iter().any(|x| x == &e) {
                    existing.efforts.push(e);
                }
            }
            continue;
        }
        if models.len() >= MAX_MODELS {
            continue;
        }
        model_idx.insert(m.id.clone(), models.len());
        models.push(CatalogModel {
            label: clean_req_str(&m.label, &m.id, MAX_LABEL_LEN),
            group: m.group.and_then(|g| clean_opt_str(Some(&g), MAX_SHORT_LABEL_LEN)),
            efforts: effs,
            supports_thinking: m.supports_thinking,
            id: m.id,
        });
    }
    cat.models = models;

    // Efforts
    let mut seen_efforts = HashSet::new();
    let mut efforts = Vec::new();
    for e in cat.efforts {
        if valid_effort(&e) && seen_efforts.insert(e.clone()) {
            efforts.push(e);
            if efforts.len() >= MAX_EFFORTS {
                break;
            }
        }
    }
    cat.efforts = efforts;

    // Modes
    let mut seen_modes = HashSet::new();
    let mut modes = Vec::new();
    for m in cat.modes {
        if !valid_exec_mode(&m.id) || !seen_modes.insert(m.id.clone()) {
            continue;
        }
        modes.push(CatalogMode {
            label: clean_req_str(&m.label, &m.id, MAX_SHORT_LABEL_LEN),
            description: m.description.and_then(|d| clean_opt_str(Some(&d), MAX_DESC_LEN)),
            id: m.id,
        });
        if modes.len() >= MAX_MODES {
            break;
        }
    }
    cat.modes = modes;

    // Agents
    let mut seen_agents = HashSet::new();
    let mut agents = Vec::new();
    for a in cat.agents {
        let Some(id) = sanitize_agent_id(&a.id) else {
            continue;
        };
        if !seen_agents.insert(id.clone()) {
            continue;
        }
        agents.push(CatalogAgent {
            label: clean_req_str(&a.label, &id, MAX_SHORT_LABEL_LEN),
            description: a.description.and_then(|d| clean_opt_str(Some(&d), MAX_DESC_LEN)),
            id,
        });
        if agents.len() >= MAX_AGENTS {
            break;
        }
    }
    cat.agents = agents;

    // Commands (dedup by name, backfill missing description/args_hint/terminal_cmd)
    let mut cmd_idx: HashMap<String, usize> = HashMap::new();
    let mut commands: Vec<CatalogCommand> = Vec::new();
    for c in cat.commands {
        let Some(name) = clean_opt_str(Some(&c.name), MAX_SHORT_LABEL_LEN) else {
            continue;
        };
        let desc = c.description.and_then(|d| clean_opt_str(Some(&d), MAX_DESC_LEN));
        let hint = c.args_hint.and_then(|a| clean_opt_str(Some(&a), MAX_ARGS_HINT_LEN));
        let term = c.terminal_cmd.and_then(|t| clean_opt_str(Some(&t), MAX_TERMINAL_CMD_LEN));
        if let Some(&idx) = cmd_idx.get(&name) {
            let existing = &mut commands[idx];
            if existing.description.is_none() {
                existing.description = desc;
            }
            if existing.args_hint.is_none() {
                existing.args_hint = hint;
            }
            if existing.terminal_cmd.is_none() {
                existing.terminal_cmd = term;
            }
            continue;
        }
        if commands.len() >= MAX_COMMANDS {
            continue;
        }
        let source = match c.source.as_str() {
            "builtin" | "user" | "project" | "plugin" | "live" => c.source,
            _ => "user".to_string(),
        };
        let execution = match c.execution.as_str() {
            "native" | "web" | "terminal" => c.execution,
            _ => "native".to_string(),
        };
        cmd_idx.insert(name.clone(), commands.len());
        commands.push(CatalogCommand {
            name,
            source,
            execution,
            description: desc,
            args_hint: hint,
            terminal_cmd: term,
        });
    }
    cat.commands = commands;

    // Skills
    let mut seen_skills = HashSet::new();
    let mut skills = Vec::new();
    for s in cat.skills {
        let Some(name) = clean_opt_str(Some(&s.name), MAX_SHORT_LABEL_LEN) else {
            continue;
        };
        if !seen_skills.insert(name.clone()) {
            continue;
        }
        let source = match s.source.as_str() {
            "builtin" | "user" | "project" | "plugin" | "live" => s.source,
            _ => "user".to_string(),
        };
        skills.push(CatalogSkill {
            name,
            source,
            description: s.description.and_then(|d| clean_opt_str(Some(&d), MAX_DESC_LEN)),
            trigger: s.trigger.and_then(|t| clean_opt_str(Some(&t), MAX_TRIGGER_LEN)),
        });
        if skills.len() >= MAX_SKILLS {
            break;
        }
    }
    cat.skills = skills;

    // Plugins
    let mut seen_plugins = HashSet::new();
    let mut plugins = Vec::new();
    for p in cat.plugins {
        let Some(id) = clean_opt_str(Some(&p.id), MAX_EXT_ID_LEN) else {
            continue;
        };
        if !seen_plugins.insert(id.clone()) {
            continue;
        }
        plugins.push(CatalogPlugin {
            name: clean_req_str(&p.name, &id, MAX_LABEL_LEN),
            id,
            enabled: p.enabled,
            version: p.version.and_then(|v| clean_opt_str(Some(&v), MAX_VERSION_LEN)),
            description: p.description.and_then(|d| clean_opt_str(Some(&d), MAX_DESC_LEN)),
            source: p.source.and_then(|s| clean_opt_str(Some(&s), MAX_SOURCE_LEN)),
            manageable: p.manageable,
        });
        if plugins.len() >= MAX_PLUGINS {
            break;
        }
    }
    cat.plugins = plugins;

    // MCP servers (dedup by name, backfill missing transport/target)
    let mut mcp_idx: HashMap<String, usize> = HashMap::new();
    let mut mcps: Vec<CatalogMcpServer> = Vec::new();
    for s in cat.mcp_servers {
        let Some(name) = clean_opt_str(Some(&s.name), MAX_EXT_ID_LEN) else {
            continue;
        };
        let transport = s.transport.and_then(|t| clean_opt_str(Some(&t), MAX_TRANSPORT_LEN));
        let target = s.target.and_then(|t| clean_opt_str(Some(&t), MAX_TARGET_LEN));
        if let Some(&idx) = mcp_idx.get(&name) {
            let existing = &mut mcps[idx];
            if existing.transport.is_none() {
                existing.transport = transport;
            }
            if existing.target.is_none() {
                existing.target = target;
            }
            if existing.manageable.is_none() {
                existing.manageable = s.manageable;
            }
            continue;
        }
        if mcps.len() >= MAX_MCP_SERVERS {
            continue;
        }
        let status = match s.status.as_str() {
            "connected" | "enabled" | "disabled" | "error" | "unknown" => s.status,
            other => normalize_mcp_status(other),
        };
        mcp_idx.insert(name.clone(), mcps.len());
        mcps.push(CatalogMcpServer {
            name,
            status,
            transport,
            target,
            manageable: s.manageable,
        });
    }
    cat.mcp_servers = mcps;

    // Ensure serialized frame fits within MAX_AGENT_EVENT_BYTES
    let frame_size = |c: &ProviderCatalog| -> usize {
        serde_json::to_vec(&c.to_frame())
            .map(|b| b.len())
            .unwrap_or(usize::MAX)
    };
    if frame_size(&cat) > MAX_AGENT_EVENT_BYTES {
        for c in &mut cat.commands {
            c.description = None;
        }
        for s in &mut cat.skills {
            s.description = None;
        }
        for p in &mut cat.plugins {
            p.description = None;
        }
        for a in &mut cat.agents {
            a.description = None;
        }
    }
    while frame_size(&cat) > MAX_AGENT_EVENT_BYTES {
        if !cat.skills.is_empty() {
            cat.skills.pop();
        } else if !cat.commands.is_empty() {
            cat.commands.pop();
        } else if !cat.plugins.is_empty() {
            cat.plugins.pop();
        } else if !cat.mcp_servers.is_empty() {
            cat.mcp_servers.pop();
        } else if !cat.models.is_empty() {
            cat.models.pop();
        } else {
            break;
        }
    }
    cat
}

fn merge_server_override(mut base: ProviderCatalog, srv: ProviderCatalog) -> ProviderCatalog {
    if srv.transport.as_deref().is_some_and(valid_transport) {
        base.transport = srv.transport;
    }
    if srv.default_model.as_deref().is_some_and(valid_model_id) {
        base.default_model = srv.default_model;
    }
    let mut models = srv.models;
    models.extend(base.models);
    base.models = models;

    if !srv.efforts.is_empty() {
        let mut efforts = srv.efforts;
        efforts.extend(base.efforts);
        base.efforts = efforts;
    }
    if !srv.modes.is_empty() {
        let mut modes = srv.modes;
        modes.extend(base.modes);
        base.modes = modes;
    }
    let mut agents = srv.agents;
    agents.extend(base.agents);
    base.agents = agents;

    let mut commands = srv.commands;
    commands.extend(base.commands);
    base.commands = commands;

    let mut skills = srv.skills;
    skills.extend(base.skills);
    base.skills = skills;

    let mut plugins = srv.plugins;
    plugins.extend(base.plugins);
    base.plugins = plugins;

    let mut mcps = srv.mcp_servers;
    mcps.extend(base.mcp_servers);
    base.mcp_servers = mcps;

    base
}

fn probe_claude(
    cli_path: Option<&Path>,
    home: &Path,
    workdir: &Path,
    live_meta: Option<&LiveInitMetadata>,
    cat: &mut ProviderCatalog,
) {
    let path_env = path_env_for(ProviderKind::Claude);
    // Live metadata takes priority for commands/skills/mcp/plugins/model
    if let Some(lm) = live_meta {
        if lm.model.as_deref().is_some_and(valid_model_id) {
            cat.default_model = lm.model.clone();
        }
        for cmd in &lm.slash_commands {
            let name = if cmd.starts_with('/') {
                cmd.clone()
            } else {
                format!("/{cmd}")
            };
            cat.commands.push(CatalogCommand {
                name,
                source: "live".to_string(),
                execution: "native".to_string(),
                description: None,
                args_hint: None,
                terminal_cmd: None,
            });
        }
        for skill in &lm.skills {
            cat.skills.push(CatalogSkill {
                name: skill.clone(),
                source: "live".to_string(),
                description: None,
                trigger: None,
            });
        }
        cat.mcp_servers.extend(lm.mcp_servers.clone());
        cat.plugins.extend(lm.plugins.clone());
    }

    // CLI probes (live state before config fallback)
    if let Some(bin) = cli_path {
        if let Some(out) = run_probe_cmd(
            bin,
            workdir,
            home,
            path_env,
            &["mcp", "list"],
            DEFAULT_PROBE_TIMEOUT,
        ) {
            cat.mcp_servers.extend(parse_mcp_list_output(&out, true));
        }
        if let Some(out) = run_probe_cmd(
            bin,
            workdir,
            home,
            path_env,
            &["plugin", "list"],
            DEFAULT_PROBE_TIMEOUT,
        ) {
            cat.plugins.extend(parse_plugin_list_output(&out, true));
        }
    }

    // File scans
    cat.commands.extend(scan_markdown_commands(&workdir.join(".claude/commands"), "project"));
    cat.commands.extend(scan_markdown_commands(&home.join(".claude/commands"), "user"));
    cat.skills.extend(scan_skills_dir(&workdir.join(".claude/skills"), "project"));
    cat.skills.extend(scan_skills_dir(&home.join(".claude/skills"), "user"));

    if let Some(settings) = read_safe_json(&home.join(".claude/settings.json")) {
        if cat.default_model.is_none()
            && let Some(m) = settings.get("model").and_then(Value::as_str)
            && valid_model_id(m)
        {
            cat.default_model = Some(m.to_string());
        }
        if let Some(enabled_plugins) = settings.get("enabledPlugins").and_then(Value::as_object) {
            for (id, val) in enabled_plugins {
                let enabled = val.as_bool().unwrap_or(false);
                if let Some(clean_id) = clean_opt_str(Some(id), MAX_EXT_ID_LEN) {
                    let display = clean_id.split('@').next().unwrap_or(&clean_id).to_string();
                    cat.plugins.push(CatalogPlugin {
                        id: clean_id,
                        name: display,
                        enabled,
                        version: None,
                        description: None,
                        source: Some("settings".to_string()),
                        manageable: Some(true),
                    });
                }
            }
        }
    }

    if let Some(mcp_json) = read_safe_json(&workdir.join(".mcp.json"))
        && let Some(servers) = mcp_json.get("mcpServers").and_then(Value::as_object)
    {
        cat.mcp_servers.extend(extract_mcp_servers_json(servers, true));
    }

    if let Some(claude_json) = read_safe_json(&home.join(".claude.json")) {
        if let Some(servers) = claude_json.get("mcpServers").and_then(Value::as_object) {
            cat.mcp_servers.extend(extract_mcp_servers_json(servers, true));
        }
        let wd_key = workdir.to_string_lossy();
        if let Some(proj_servers) = claude_json
            .get("projects")
            .and_then(|p| p.get(wd_key.as_ref()))
            .and_then(|p| p.get("mcpServers"))
            .and_then(Value::as_object)
        {
            cat.mcp_servers.extend(extract_mcp_servers_json(proj_servers, true));
        }
    }

    cat.models.extend(fallback_models(ProviderKind::Claude));
}

fn probe_codex(
    cli_path: Option<&Path>,
    home: &Path,
    workdir: &Path,
    cat: &mut ProviderCatalog,
) {
    let path_env = path_env_for(ProviderKind::Codex);
    if let Some(bin) = cli_path {
        if let Some(out) = run_probe_cmd(
            bin,
            workdir,
            home,
            path_env,
            &["mcp", "list"],
            DEFAULT_PROBE_TIMEOUT,
        ) {
            cat.mcp_servers.extend(parse_mcp_list_output(&out, true));
        }
        if let Some(out) = run_probe_cmd(
            bin,
            workdir,
            home,
            path_env,
            &["plugin", "list"],
            DEFAULT_PROBE_TIMEOUT,
        ) {
            cat.plugins.extend(parse_plugin_list_output(&out, true));
        }
    }

    if let Some(toml_text) = read_safe_file(&home.join(".codex/config.toml"), MAX_SCAN_FILE_BYTES) {
        let parsed = parse_codex_toml(&toml_text);
        if cat.default_model.is_none() {
            cat.default_model = parsed.model;
        }
        cat.mcp_servers.extend(parsed.mcp_servers);
    }

    cat.skills.extend(scan_skills_dir(&workdir.join(".codex/skills"), "project"));
    cat.skills.extend(scan_skills_dir(&workdir.join(".agents/skills"), "project"));
    cat.skills.extend(scan_skills_dir(&home.join(".codex/skills"), "user"));
    cat.skills.extend(scan_skills_dir(&home.join(".agents/skills"), "user"));

    cat.models.extend(fallback_models(ProviderKind::Codex));
}

fn probe_antigravity(
    cli_path: Option<&Path>,
    home: &Path,
    workdir: &Path,
    cat: &mut ProviderCatalog,
) {
    let path_env = path_env_for(ProviderKind::Antigravity);
    if let Some(bin) = cli_path {
        if let Some(out) = run_probe_cmd(
            bin,
            workdir,
            home,
            path_env,
            &["models"],
            DEFAULT_PROBE_TIMEOUT,
        ) {
            cat.models.extend(parse_models_output(&out, false));
        }
        let agents_out = run_probe_cmd(
            bin,
            workdir,
            home,
            path_env,
            &["agents"],
            DEFAULT_PROBE_TIMEOUT,
        )
        .or_else(|| {
            run_probe_cmd(
                bin,
                workdir,
                home,
                path_env,
                &["agent"],
                DEFAULT_PROBE_TIMEOUT,
            )
        });
        if let Some(out) = agents_out {
            cat.agents.extend(parse_agents_output(&out));
        }
        if let Some(out) = run_probe_cmd(
            bin,
            workdir,
            home,
            path_env,
            &["mcp", "list"],
            DEFAULT_PROBE_TIMEOUT,
        ) {
            cat.mcp_servers.extend(parse_mcp_list_output(&out, true));
        }
        let plugins_out = run_probe_cmd(
            bin,
            workdir,
            home,
            path_env,
            &["plugin", "list", "--json"],
            DEFAULT_PROBE_TIMEOUT,
        )
        .or_else(|| {
            run_probe_cmd(
                bin,
                workdir,
                home,
                path_env,
                &["plugin", "list"],
                DEFAULT_PROBE_TIMEOUT,
            )
        });
        if let Some(out) = plugins_out {
            cat.plugins.extend(parse_plugin_list_output(&out, true));
        }
    }

    if let Some(mcp_json) = read_safe_json(&home.join(".gemini/antigravity/mcp_config.json"))
        && let Some(servers) = mcp_json.get("mcpServers").and_then(Value::as_object)
    {
        cat.mcp_servers.extend(extract_mcp_servers_json(servers, true));
    }

    cat.skills.extend(scan_skills_dir(&workdir.join(".agents/skills"), "project"));
    cat.skills.extend(scan_skills_dir(&home.join(".gemini/config/skills"), "user"));
    cat.skills.extend(scan_skills_dir(&home.join(".agents/skills"), "user"));

    if cat.models.is_empty() {
        cat.models.extend(fallback_models(ProviderKind::Antigravity));
    }
}

fn parse_opencode_json(val: &Value, source: &str, cat: &mut ProviderCatalog) {
    if cat.default_model.is_none()
        && let Some(m) = val.get("model").and_then(Value::as_str)
        && valid_model_id(m)
    {
        cat.default_model = Some(m.to_string());
    }
    if let Some(mcp) = val.get("mcp").and_then(Value::as_object) {
        cat.mcp_servers.extend(extract_mcp_servers_json(mcp, false));
    }
    if let Some(plugins) = val.get("plugin").and_then(Value::as_array) {
        for p in plugins {
            match p {
                Value::String(s) => {
                    if let Some(id) = clean_opt_str(Some(s), MAX_EXT_ID_LEN) {
                        cat.plugins.push(CatalogPlugin {
                            name: id.clone(),
                            id,
                            enabled: true,
                            version: None,
                            description: None,
                            source: Some(source.to_string()),
                            manageable: Some(true),
                        });
                    }
                }
                Value::Object(obj) => {
                    if let Some(id) = obj
                        .get("id")
                        .or_else(|| obj.get("name"))
                        .and_then(Value::as_str)
                        .and_then(|s| clean_opt_str(Some(s), MAX_EXT_ID_LEN))
                    {
                        let enabled = obj.get("enabled").and_then(Value::as_bool).unwrap_or(true);
                        let desc = clean_opt_str(
                            obj.get("description").and_then(Value::as_str),
                            MAX_DESC_LEN,
                        );
                        cat.plugins.push(CatalogPlugin {
                            name: clean_req_str(
                                obj.get("name").and_then(Value::as_str).unwrap_or(&id),
                                &id,
                                MAX_LABEL_LEN,
                            ),
                            id,
                            enabled,
                            version: clean_opt_str(
                                obj.get("version").and_then(Value::as_str),
                                MAX_VERSION_LEN,
                            ),
                            description: desc,
                            source: Some(source.to_string()),
                            manageable: Some(true),
                        });
                    }
                }
                _ => {}
            }
        }
    }
    if let Some(agents) = val.get("agent").and_then(Value::as_object) {
        for (id_raw, v) in agents {
            let Some(id) = sanitize_agent_id(id_raw) else {
                continue;
            };
            let desc = v
                .as_object()
                .and_then(|o| o.get("description"))
                .and_then(Value::as_str);
            cat.agents.push(CatalogAgent {
                label: clean_req_str(id_raw, &id, MAX_SHORT_LABEL_LEN),
                id,
                description: clean_opt_str(desc, MAX_DESC_LEN),
            });
        }
    }
}

fn probe_opencode(
    cli_path: Option<&Path>,
    home: &Path,
    workdir: &Path,
    cat: &mut ProviderCatalog,
) {
    let path_env = path_env_for(ProviderKind::Opencode);
    if let Some(bin) = cli_path {
        if let Some(out) = run_probe_cmd(
            bin,
            workdir,
            home,
            path_env,
            &["models"],
            OPENCODE_MODELS_PROBE_TIMEOUT,
        ) {
            cat.models.extend(parse_models_output(&out, true));
        }
        if cat.models.is_empty()
            && let Some(out) = run_probe_cmd(
                bin,
                workdir,
                home,
                path_env,
                &["models", "--standalone"],
                OPENCODE_MODELS_PROBE_TIMEOUT,
            )
        {
            cat.models.extend(parse_models_output(&out, true));
        }
        if let Some(out) = run_probe_cmd(
            bin,
            workdir,
            home,
            path_env,
            &["mcp", "list"],
            DEFAULT_PROBE_TIMEOUT,
        ) {
            cat.mcp_servers.extend(parse_mcp_list_output(&out, false));
        }
        if let Some(out) = run_probe_cmd(
            bin,
            workdir,
            home,
            path_env,
            &["plugin", "list"],
            DEFAULT_PROBE_TIMEOUT,
        ) {
            cat.plugins.extend(parse_plugin_list_output(&out, true));
        }
    }

    if let Some(proj_cfg) = read_safe_json(&workdir.join("opencode.json")) {
        parse_opencode_json(&proj_cfg, "project", cat);
    }
    if let Some(user_cfg) = read_safe_json(&home.join(".config/opencode/opencode.json")) {
        parse_opencode_json(&user_cfg, "user", cat);
    }

    cat.commands.extend(scan_markdown_commands(&workdir.join(".opencode/commands"), "project"));
    cat.commands.extend(scan_markdown_commands(&home.join(".config/opencode/commands"), "user"));
    cat.skills.extend(scan_skills_dir(&workdir.join(".opencode/skills"), "project"));
    cat.skills.extend(scan_skills_dir(&home.join(".config/opencode/skills"), "user"));
    cat.agents.extend(scan_markdown_agents(&workdir.join(".opencode/agents")));
    cat.agents.extend(scan_markdown_agents(&home.join(".config/opencode/agents")));

    if cat.models.is_empty()
        && let Some(ref dm) = cat.default_model
        && valid_model_id(dm)
    {
        let group = dm
            .split_once('/')
            .and_then(|(g, _)| clean_opt_str(Some(g), MAX_SHORT_LABEL_LEN));
        cat.models.push(CatalogModel {
            id: dm.clone(),
            label: clean_req_str(dm, dm, MAX_LABEL_LEN),
            group,
            efforts: Vec::new(),
            supports_thinking: None,
        });
    }
}

pub(crate) fn probe_catalog(
    cfg_root: Option<&Path>,
    home: &Path,
    workdir: &Path,
    provider: ProviderKind,
    live_meta: Option<&LiveInitMetadata>,
    server_override: Option<ProviderCatalog>,
) -> ProviderCatalog {
    let cli_path = resolve_cli(cfg_root, provider.binary_name());
    let mut cat = ProviderCatalog {
        provider: provider.as_str().to_string(),
        default_model: None,
        transport: Some(provider.default_transport().to_string()),
        updated_at: Some(now_unix_secs()),
        models: Vec::new(),
        efforts: default_efforts(provider),
        modes: default_modes(provider),
        agents: Vec::new(),
        commands: Vec::new(),
        skills: Vec::new(),
        plugins: Vec::new(),
        mcp_servers: Vec::new(),
    };

    match provider {
        ProviderKind::Claude => probe_claude(cli_path.as_deref(), home, workdir, live_meta, &mut cat),
        ProviderKind::Codex => probe_codex(cli_path.as_deref(), home, workdir, &mut cat),
        ProviderKind::Antigravity => probe_antigravity(cli_path.as_deref(), home, workdir, &mut cat),
        ProviderKind::Opencode => probe_opencode(cli_path.as_deref(), home, workdir, &mut cat),
    }

    if let Some(srv) = server_override {
        cat = merge_server_override(cat, srv);
    }

    // Always append builtin 3-category commands (dedup preserves discovered/live first)
    cat.commands.extend(builtin_commands(provider));

    // If Antigravity fallback was empty even after override, ensure fallback list
    if provider == ProviderKind::Antigravity && cat.models.is_empty() {
        cat.models.extend(fallback_models(ProviderKind::Antigravity));
    }

    sanitize_and_finalize(cat)
}

fn action_label_zh(action: &str) -> &'static str {
    match action {
        "enable" => "启用",
        "disable" => "禁用",
        "install" => "安装",
        "uninstall" => "卸载",
        _ => "操作",
    }
}

fn kind_label_zh(kind: &str) -> &'static str {
    match kind {
        "plugin" => "插件",
        "mcp" => "MCP 服务",
        _ => "扩展",
    }
}

pub(crate) fn run_extension_action(
    cfg_root: Option<&Path>,
    home: &Path,
    workdir: &Path,
    provider: ProviderKind,
    kind: &str,
    action: &str,
    target: &str,
) -> ExtensionResult {
    let mk_err = |msg: String| ExtensionResult {
        provider: provider.as_str().to_string(),
        kind: kind.to_string(),
        action: action.to_string(),
        target: target.to_string(),
        ok: false,
        message: truncate_utf8(&msg, MAX_MESSAGE_LEN),
    };

    if !matches!(kind, "plugin" | "mcp") {
        return mk_err("不支持的扩展类型。".to_string());
    }
    if !matches!(action, "enable" | "disable" | "install" | "uninstall") {
        return mk_err("不支持的扩展操作。".to_string());
    }
    if !valid_extension_target(target) {
        return mk_err("扩展目标标识无效，已拒绝执行。".to_string());
    }

    let args: Vec<&str> = match (provider, kind, action) {
        (ProviderKind::Antigravity, "plugin", "enable") => vec!["plugin", "enable", target],
        (ProviderKind::Antigravity, "plugin", "disable") => vec!["plugin", "disable", target],
        (ProviderKind::Antigravity, "plugin", "install") => vec!["plugin", "install", target],
        (ProviderKind::Antigravity, "plugin", "uninstall") => vec!["plugin", "uninstall", target],
        (ProviderKind::Antigravity, "mcp", "enable") => vec!["mcp", "enable", target],
        (ProviderKind::Antigravity, "mcp", "disable") => vec!["mcp", "disable", target],
        (ProviderKind::Antigravity, "mcp", "uninstall") => vec!["mcp", "remove", target],

        (ProviderKind::Claude, "plugin", "enable") => vec!["plugin", "enable", target],
        (ProviderKind::Claude, "plugin", "disable") => vec!["plugin", "disable", target],
        (ProviderKind::Claude, "plugin", "install") => vec!["plugin", "install", target],
        (ProviderKind::Claude, "plugin", "uninstall") => vec!["plugin", "uninstall", target],
        (ProviderKind::Claude, "mcp", "uninstall") => vec!["mcp", "remove", target],

        (ProviderKind::Codex, "plugin", "install") => vec!["plugin", "add", target],
        (ProviderKind::Codex, "plugin", "uninstall") => vec!["plugin", "remove", target],
        (ProviderKind::Codex, "mcp", "uninstall") => vec!["mcp", "remove", target],

        (ProviderKind::Opencode, "plugin", "install") => vec!["plugin", "add", target],
        (ProviderKind::Opencode, "plugin", "uninstall") => vec!["plugin", "remove", target],

        _ => {
            return mk_err(format!(
                "{} 暂不支持直接{}该{}，请在桌面终端 CLI 或配置文件中管理。",
                provider.label(),
                action_label_zh(action),
                kind_label_zh(kind),
            ));
        }
    };

    let Some(cli_path) = resolve_cli(cfg_root, provider.binary_name()) else {
        return mk_err(format!("未找到 {} 可执行文件。", provider.label()));
    };
    let path_env = path_env_for(provider);

    match run_cmd_capture(&cli_path, workdir, home, path_env, &args, EXTENSION_ACTION_TIMEOUT) {
        Ok((true, stdout, _)) => {
            let detail = clean_opt_str(Some(&stdout), 600);
            let msg = match detail {
                Some(d) => format!(
                    "已{}{} {}：{d}",
                    action_label_zh(action),
                    kind_label_zh(kind),
                    target
                ),
                None => format!(
                    "已{}{} {}。",
                    action_label_zh(action),
                    kind_label_zh(kind),
                    target
                ),
            };
            ExtensionResult {
                provider: provider.as_str().to_string(),
                kind: kind.to_string(),
                action: action.to_string(),
                target: target.to_string(),
                ok: true,
                message: truncate_utf8(&msg, MAX_MESSAGE_LEN),
            }
        }
        Ok((false, stdout, stderr)) => {
            let raw = if !stderr.trim().is_empty() {
                stderr
            } else {
                stdout
            };
            let detail = clean_opt_str(Some(&raw), 600)
                .unwrap_or_else(|| "命令返回非零退出码".to_string());
            mk_err(format!(
                "{}{} {} 失败：{detail}",
                action_label_zh(action),
                kind_label_zh(kind),
                target
            ))
        }
        Err(err) => mk_err(format!(
            "{}{} {} 失败：{err}",
            action_label_zh(action),
            kind_label_zh(kind),
            target
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use goldcage_protocol::chat::validate_agent_line;
    use std::os::unix::fs::PermissionsExt;

    fn assert_valid_catalog_frame(cat: &ProviderCatalog) {
        let frame = cat.to_frame();
        let line = serde_json::to_string(&frame).unwrap();
        assert!(
            validate_agent_line(&line).is_some(),
            "catalog frame failed protocol validation: {line}"
        );
    }

    fn assert_valid_ext_frame(res: &ExtensionResult) {
        let frame = res.to_frame();
        let line = serde_json::to_string(&frame).unwrap();
        assert!(
            validate_agent_line(&line).is_some(),
            "extension_result frame failed protocol validation: {line}"
        );
    }

    fn write_exec(path: &Path, script: &str) {
        fs::write(path, script).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[test]
    fn frontmatter_and_markdown_scanning() {
        let dir = tempfile::tempdir().unwrap();
        let cmds = dir.path().join("commands");
        fs::create_dir_all(&cmds).unwrap();
        fs::write(
            cmds.join("deploy.md"),
            "---\nname: deploy\ndescription: >-\n  Deploy the app\n  safely\nargument-hint: \"<env>\"\n---\nBody line\n",
        )
        .unwrap();
        let skills = dir.path().join("skills");
        fs::create_dir_all(skills.join("rust-check")).unwrap();
        fs::write(
            skills.join("rust-check/SKILL.md"),
            "---\nname: rust-check\ndescription: Run cargo check\ntrigger: /rust-check\n---\n",
        )
        .unwrap();

        let scanned_cmds = scan_markdown_commands(&cmds, "project");
        assert_eq!(scanned_cmds.len(), 1);
        assert_eq!(scanned_cmds[0].name, "/deploy");
        assert_eq!(scanned_cmds[0].source, "project");
        assert_eq!(scanned_cmds[0].execution, "native");
        assert_eq!(
            scanned_cmds[0].description.as_deref(),
            Some("Deploy the app safely")
        );
        assert_eq!(scanned_cmds[0].args_hint.as_deref(), Some("<env>"));

        let scanned_skills = scan_skills_dir(&skills, "user");
        assert_eq!(scanned_skills.len(), 1);
        assert_eq!(scanned_skills[0].name, "rust-check");
        assert_eq!(scanned_skills[0].trigger.as_deref(), Some("/rust-check"));
    }

    #[test]
    fn symlink_files_and_dirs_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let secret = dir.path().join("secret.md");
        fs::write(&secret, "---\ndescription: secret\n---\n").unwrap();
        let cmds = dir.path().join("commands");
        fs::create_dir_all(&cmds).unwrap();
        std::os::unix::fs::symlink(&secret, cmds.join("leak.md")).unwrap();

        assert!(read_safe_file(&cmds.join("leak.md"), MAX_SCAN_FILE_BYTES).is_none());
        assert!(scan_markdown_commands(&cmds, "user").is_empty());

        let skills = dir.path().join("skills");
        let real_skill = dir.path().join("real_skill");
        fs::create_dir_all(&real_skill).unwrap();
        fs::write(real_skill.join("SKILL.md"), "---\nname: evil\n---\n").unwrap();
        fs::create_dir_all(&skills).unwrap();
        std::os::unix::fs::symlink(&real_skill, skills.join("linked")).unwrap();
        assert!(scan_skills_dir(&skills, "user").is_empty());
    }

    #[test]
    fn parses_codex_toml_safely() {
        let toml = r#"
model = "gpt-5.4" # inline comment
model_reasoning_effort = "high"

[mcp_servers.fs]
command = "npx"
enabled = true

[mcp_servers.fs.env]
command = "should_not_override"

[mcp_servers."remote-docs"]
url = "https://example.com/mcp"
enabled = false
"#;
        let parsed = parse_codex_toml(toml);
        assert_eq!(parsed.model.as_deref(), Some("gpt-5.4"));
        assert_eq!(parsed.mcp_servers.len(), 2);
        assert_eq!(parsed.mcp_servers[0].name, "fs");
        assert_eq!(parsed.mcp_servers[0].status, "enabled");
        assert_eq!(parsed.mcp_servers[0].transport.as_deref(), Some("stdio"));
        assert_eq!(parsed.mcp_servers[0].target.as_deref(), Some("npx"));
        assert_eq!(parsed.mcp_servers[1].name, "remote-docs");
        assert_eq!(parsed.mcp_servers[1].status, "disabled");
        assert_eq!(parsed.mcp_servers[1].transport.as_deref(), Some("http"));
        assert_eq!(
            parsed.mcp_servers[1].target.as_deref(),
            Some("https://example.com/mcp")
        );
    }

    #[test]
    fn probes_all_four_providers_with_fake_clis() {
        let root = tempfile::tempdir().unwrap();
        let bin = root.path().join("bin");
        let home = root.path().join("home");
        let work = root.path().join("work");
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(&work).unwrap();

        // Fake claude
        write_exec(
            &bin.join("claude"),
            r#"#!/bin/sh
if [ "$1" = "mcp" ] && [ "$2" = "list" ]; then
  echo "github: https://api.github.com/mcp - Connected"
  exit 0
fi
if [ "$1" = "plugin" ] && [ "$2" = "list" ]; then
  echo "superpowers@official (enabled)"
  exit 0
fi
exit 1
"#,
        );
        fs::create_dir_all(home.join(".claude/commands")).unwrap();
        fs::write(
            home.join(".claude/commands/ship.md"),
            "---\ndescription: Ship release\n---\n",
        )
        .unwrap();
        let live = LiveInitMetadata {
            model: Some("claude-opus-4-6".to_string()),
            slash_commands: vec!["review".to_string(), "live-cmd".to_string()],
            skills: vec!["live-skill".to_string()],
            mcp_servers: vec![CatalogMcpServer {
                name: "github".to_string(),
                status: "connected".to_string(),
                transport: Some("http".to_string()),
                target: None,
                manageable: Some(true),
            }],
            plugins: Vec::new(),
        };
        let cl_cat = probe_catalog(
            Some(&bin),
            &home,
            &work,
            ProviderKind::Claude,
            Some(&live),
            None,
        );
        assert_valid_catalog_frame(&cl_cat);
        assert_eq!(cl_cat.default_model.as_deref(), Some("claude-opus-4-6"));
        assert!(cl_cat.commands.iter().any(|c| c.name == "/live-cmd" && c.source == "live"));
        assert!(cl_cat.commands.iter().any(|c| c.name == "/ship" && c.source == "user"));
        assert!(cl_cat.commands.iter().any(|c| c.name == "/login" && c.execution == "terminal"));
        assert!(cl_cat.skills.iter().any(|s| s.name == "live-skill"));
        assert!(cl_cat.plugins.iter().any(|p| p.id == "superpowers@official"));
        assert!(cl_cat.mcp_servers.iter().any(|m| m.name == "github" && m.status == "connected"));

        // Fake codex
        write_exec(
            &bin.join("codex"),
            r#"#!/bin/sh
if [ "$1" = "mcp" ] && [ "$2" = "list" ]; then
  echo '[{"name":"ctx7","status":"connected","transport":"http"}]'
  exit 0
fi
exit 1
"#,
        );
        fs::create_dir_all(home.join(".codex")).unwrap();
        fs::write(
            home.join(".codex/config.toml"),
            "model = \"gpt-5.4\"\n[mcp_servers.local]\ncommand = \"local-mcp\"\n",
        )
        .unwrap();
        let cx_cat = probe_catalog(Some(&bin), &home, &work, ProviderKind::Codex, None, None);
        assert_valid_catalog_frame(&cx_cat);
        assert_eq!(cx_cat.default_model.as_deref(), Some("gpt-5.4"));
        assert!(cx_cat.mcp_servers.iter().any(|m| m.name == "ctx7"));
        assert!(cx_cat.mcp_servers.iter().any(|m| m.name == "local"));

        // Fake agy
        write_exec(
            &bin.join("agy"),
            r#"#!/bin/sh
if [ "$1" = "models" ]; then
  printf "gemini-2.5-pro\ngemini-2.5-flash\n"
  exit 0
fi
if [ "$1" = "agents" ]; then
  printf "coder - Writes code\nreviewer - Reviews PRs\n"
  exit 0
fi
if [ "$1" = "plugin" ] && [ "$2" = "list" ] && [ "$3" = "--json" ]; then
  echo '[{"id":"p1","name":"Plugin One","enabled":true,"version":"1.0.0"}]'
  exit 0
fi
exit 1
"#,
        );
        let ag_cat = probe_catalog(
            Some(&bin),
            &home,
            &work,
            ProviderKind::Antigravity,
            None,
            None,
        );
        assert_valid_catalog_frame(&ag_cat);
        assert!(ag_cat.models.iter().any(|m| m.id == "gemini-2.5-pro"));
        assert!(ag_cat.agents.iter().any(|a| a.id == "coder"));
        assert!(ag_cat.plugins.iter().any(|p| p.id == "p1" && p.enabled));

        // Fake opencode
        write_exec(
            &bin.join("opencode"),
            r#"#!/bin/sh
if [ "$1" = "models" ]; then
  printf "anthropic/claude-sonnet-4\nanthropic/claude-sonnet-4#high\nopenai/gpt-5\n"
  exit 0
fi
exit 1
"#,
        );
        let srv = ProviderCatalog {
            provider: "opencode".to_string(),
            default_model: Some("openai/gpt-5".to_string()),
            transport: Some("serve".to_string()),
            updated_at: Some(123),
            models: vec![CatalogModel {
                id: "openai/gpt-5".to_string(),
                label: "GPT-5 Live".to_string(),
                group: Some("openai".to_string()),
                efforts: vec!["high".to_string()],
                supports_thinking: Some(true),
            }],
            efforts: Vec::new(),
            modes: Vec::new(),
            agents: vec![CatalogAgent {
                id: "build".to_string(),
                label: "Build".to_string(),
                description: Some("Live build agent".to_string()),
            }],
            commands: Vec::new(),
            skills: Vec::new(),
            plugins: Vec::new(),
            mcp_servers: Vec::new(),
        };
        let oc_cat = probe_catalog(
            Some(&bin),
            &home,
            &work,
            ProviderKind::Opencode,
            None,
            Some(srv),
        );
        assert_valid_catalog_frame(&oc_cat);
        assert_eq!(oc_cat.transport.as_deref(), Some("serve"));
        assert_eq!(oc_cat.default_model.as_deref(), Some("openai/gpt-5"));
        let sonnet = oc_cat
            .models
            .iter()
            .find(|m| m.id == "anthropic/claude-sonnet-4")
            .unwrap();
        assert_eq!(sonnet.efforts, vec!["high"]);
        assert_eq!(
            oc_cat
                .models
                .iter()
                .find(|m| m.id == "openai/gpt-5")
                .unwrap()
                .label,
            "GPT-5 Live"
        );
        assert!(oc_cat.agents.iter().any(|a| a.id == "build"));
    }

    #[test]
    fn extension_action_validates_targets_and_runs_safely() {
        let root = tempfile::tempdir().unwrap();
        let bin = root.path().join("bin");
        let home = root.path().join("home");
        let work = root.path().join("work");
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(&work).unwrap();

        write_exec(
            &bin.join("agy"),
            r#"#!/bin/sh
echo "ok:$1:$2:$3"
exit 0
"#,
        );

        let bad = run_extension_action(
            Some(&bin),
            &home,
            &work,
            ProviderKind::Antigravity,
            "plugin",
            "enable",
            "--malicious",
        );
        assert!(!bad.ok);
        assert!(validate_agent_line(&serde_json::to_string(&bad.to_frame()).unwrap()).is_none());

        let ok = run_extension_action(
            Some(&bin),
            &home,
            &work,
            ProviderKind::Antigravity,
            "plugin",
            "enable",
            "my-plugin@1.0",
        );
        assert!(ok.ok);
        assert!(ok.message.contains("ok:plugin:enable:my-plugin@1.0"));
        assert_valid_ext_frame(&ok);

        let unsupported = run_extension_action(
            Some(&bin),
            &home,
            &work,
            ProviderKind::Opencode,
            "mcp",
            "enable",
            "fs",
        );
        assert!(!unsupported.ok);
        assert!(unsupported.message.contains("暂不支持"));
        assert_valid_ext_frame(&unsupported);
    }

    #[test]
    fn run_probe_cmd_kills_on_timeout() {
        let root = tempfile::tempdir().unwrap();
        let bin = root.path().join("bin");
        fs::create_dir_all(&bin).unwrap();
        let sleeper = bin.join("sleeper");
        write_exec(&sleeper, "#!/bin/sh\nsleep 5\necho late\n");
        let start = Instant::now();
        let out = run_probe_cmd(
            &sleeper,
            root.path(),
            root.path(),
            "/usr/bin:/bin",
            &[],
            Duration::from_millis(150),
        );
        assert!(out.is_none());
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn parses_claude_and_codex_plugin_text_without_false_positives() {
        let claude_out = "\
Built-in plugins:
  ❯ cc-plugin-agents-md@builtin
    Status: ✔ enabled
    Version: 1.2.0
    Scope: user
    Description: Loads AGENTS.md context
  ❯ cc-plugin-privacy@builtin
    Status: ✗ disabled
";
        let claude_plugins = parse_plugin_list_output(claude_out, true);
        assert_eq!(claude_plugins.len(), 2);
        assert_eq!(claude_plugins[0].id, "cc-plugin-agents-md@builtin");
        assert!(claude_plugins[0].enabled);
        assert_eq!(claude_plugins[0].version.as_deref(), Some("1.2.0"));
        assert_eq!(claude_plugins[0].source.as_deref(), Some("user"));
        assert_eq!(
            claude_plugins[0].description.as_deref(),
            Some("Loads AGENTS.md context")
        );
        assert_eq!(claude_plugins[1].id, "cc-plugin-privacy@builtin");
        assert!(!claude_plugins[1].enabled);

        let codex_out = "No marketplace plugins found.\n";
        let codex_plugins = parse_plugin_list_output(codex_out, true);
        assert!(codex_plugins.is_empty());

        let header_out = "Name  Status\nID    Version\nSection:\nPlugins\n";
        assert!(parse_plugin_list_output(header_out, true).is_empty());
    }

    #[test]
    fn opencode_models_falls_back_to_standalone_when_first_call_fails() {
        let root = tempfile::tempdir().unwrap();
        let bin = root.path().join("bin");
        let home = root.path().join("home");
        let work = root.path().join("work");
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(&work).unwrap();
        write_exec(
            &bin.join("opencode"),
            r#"#!/bin/sh
if [ "$1" = "models" ] && [ "$2" = "--standalone" ]; then
  echo "opencode/big-pickle"
  echo "opencode/deepseek-v4.1-flash-free"
  exit 0
fi
if [ "$1" = "models" ]; then
  exit 1
fi
exit 0
"#,
        );
        let cat = probe_catalog(
            Some(&bin),
            &home,
            &work,
            ProviderKind::Opencode,
            None,
            None,
        );
        let ids: Vec<&str> = cat.models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["opencode/big-pickle", "opencode/deepseek-v4.1-flash-free"]);
    }
}
