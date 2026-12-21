pub mod chat;
pub mod path;
pub mod project;
pub mod terminal;

pub const MAX_LINE: usize = 256 * 1024;
pub const MAX_PROJECT_BODY: usize = 4 * 1024 * 1024;
pub const MAX_PROJECT_OUTPUT: usize = 26 * 1024 * 1024;
pub const MAX_PREVIEW_OUTPUT: usize = 2 * 1024 * 1024;
pub const MAX_PREVIEW_IMAGE_OUTPUT: usize = 24 * 1024 * 1024;
pub const MAX_TEXT_BYTES: usize = 512 * 1024;
pub const MAX_HTTP_PREVIEW_BYTES: usize = 512 * 1024;
pub const CHAT_MAX_BYTES: usize = 16384;
pub const MAX_TITLE_CHARS: usize = 60;
pub const MAX_SESSIONS: usize = 24;
pub const MAX_HISTORY_TOOLS: usize = 32;
pub const MAX_HISTORY_THINKING_BYTES: usize = 32 * 1024;
pub const MAX_HISTORY_TOOL_INPUT_BYTES: usize = 4 * 1024;
pub const MAX_HISTORY_TOOL_OUTPUT_BYTES: usize = 4 * 1024;
pub const MAX_COMMIT_MESSAGE_BYTES: usize = 4096;
pub const MAX_TOOL_INPUT_BYTES: usize = 12 * 1024;
pub const MAX_TOOL_OUTPUT_BYTES: usize = 8 * 1024;
pub const MAX_TOOL_EVENT_BYTES: usize = 16384;
pub const MAX_AGENT_EVENT_BYTES: usize = 220 * 1024;
pub const SESSION_ID_LEN: usize = 32;
pub const TOOL_NAMES: [&str; 6] = ["Read", "Glob", "Grep", "Write", "Edit", "Bash"];
pub const READ_ONLY_TOOLS: [&str; 3] = ["Read", "Glob", "Grep"];
pub const PROVIDER_IDS: [&str; 4] = ["claude", "codex", "antigravity", "opencode"];
pub const PROVIDER_TRANSPORTS: [&str; 3] = ["cli", "serve", "app-server"];
pub const EXEC_MODES: [&str; 8] = [
    "default",
    "plan",
    "build",
    "accept-edits",
    "auto",
    "read-only",
    "workspace-write",
    "full-access",
];
pub const MAX_TOOL_NAME_LEN: usize = 64;
pub const MAX_MODEL_ID_LEN: usize = 128;
pub const MAX_EFFORT_LEN: usize = 32;
pub const MAX_AGENT_ID_LEN: usize = 64;
pub const MAX_EXTENSION_TARGET_LEN: usize = 128;
pub const ALLOWED_PREVIEW_PORTS: [u16; 11] = [
    3001, 4000, 4173, 5000, 5173, 5174, 8000, 8001, 8080, 8081, 8888,
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AgentAction {
    Forward,
    ForwardClose,
}

pub(crate) fn exact_keys(value: &serde_json::Value, keys: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|obj| obj.len() == keys.len() && keys.iter().all(|k| obj.contains_key(*k)))
}

pub(crate) fn allowed_keys(
    value: &serde_json::Value,
    required: &[&str],
    optional: &[&str],
) -> bool {
    value.as_object().is_some_and(|obj| {
        required.iter().all(|k| obj.contains_key(*k))
            && obj
                .keys()
                .all(|k| required.contains(&k.as_str()) || optional.contains(&k.as_str()))
    })
}

pub fn valid_provider_id(id: &str) -> bool {
    PROVIDER_IDS.contains(&id)
}

pub fn valid_transport(transport: &str) -> bool {
    PROVIDER_TRANSPORTS.contains(&transport)
}

pub fn valid_model_id(model: &str) -> bool {
    !model.is_empty()
        && model.len() <= MAX_MODEL_ID_LEN
        && model.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(b, b'_' | b'.' | b':' | b'/' | b'@' | b'-' | b'#')
        })
}

pub fn valid_effort(effort: &str) -> bool {
    !effort.is_empty()
        && effort.len() <= MAX_EFFORT_LEN
        && effort
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

pub fn valid_exec_mode(mode: &str) -> bool {
    EXEC_MODES.contains(&mode)
}

pub fn valid_agent_id(agent: &str) -> bool {
    !agent.is_empty()
        && agent.len() <= MAX_AGENT_ID_LEN
        && !agent.starts_with('-')
        && agent
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'/' | b'-'))
}

pub fn valid_extension_target(target: &str) -> bool {
    !target.is_empty()
        && target.len() <= MAX_EXTENSION_TARGET_LEN
        && !target.starts_with('-')
        && target.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'/' | b'@' | b'-')
        })
}

pub fn valid_tool_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_TOOL_NAME_LEN
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'/' | b'-'))
}

pub fn is_read_only_tool(name: &str) -> bool {
    READ_ONLY_TOOLS.contains(&name)
}
