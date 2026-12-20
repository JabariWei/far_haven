use crate::{
    AgentAction, CHAT_MAX_BYTES, MAX_HISTORY_TOOLS, MAX_LINE, MAX_SESSIONS, MAX_TOOL_EVENT_BYTES,
    exact_keys,
    path::{clean_title, is_hex_id, is_session_id},
    valid_tool_name,
};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

pub fn present_u16<'de, D: Deserializer<'de>>(d: D) -> Result<Option<u16>, D::Error> {
    u16::deserialize(d).map(Some)
}

pub fn present_bool<'de, D: Deserializer<'de>>(d: D) -> Result<Option<bool>, D::Error> {
    bool::deserialize(d).map(Some)
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum ChatCommand {
    Send {
        text: String,
        #[serde(
            default,
            deserialize_with = "present_bool",
            skip_serializing_if = "Option::is_none"
        )]
        tools: Option<bool>,
    },
    Cancel,
    Reset,
    Decision {
        id: String,
        allow: bool,
    },
    Sessions,
    Create {
        title: String,
    },
    Select {
        id: String,
    },
    Rename {
        id: String,
        title: String,
    },
    Delete {
        id: String,
    },
}

pub fn validate_command(cmd: ChatCommand) -> Result<ChatCommand, &'static str> {
    match cmd {
        ChatCommand::Send { text, tools } => {
            if text.is_empty() || text.len() > CHAT_MAX_BYTES {
                return Err("消息长度需为 1–16384 字节");
            }
            if !text.chars().any(|c| !c.is_whitespace()) {
                return Err("消息不能全为空白");
            }
            Ok(ChatCommand::Send { text, tools })
        }
        ChatCommand::Decision { id, allow } => {
            if !is_hex_id(&id) {
                return Err("审批请求无效");
            }
            Ok(ChatCommand::Decision { id, allow })
        }
        ChatCommand::Create { title } => {
            let title = clean_title(&title).ok_or("会话标题无效")?;
            Ok(ChatCommand::Create { title })
        }
        ChatCommand::Select { id } => {
            if !is_session_id(&id) {
                return Err("会话标识无效");
            }
            Ok(ChatCommand::Select { id })
        }
        ChatCommand::Rename { id, title } => {
            if !is_session_id(&id) {
                return Err("会话标识无效");
            }
            let title = clean_title(&title).ok_or("会话标题无效")?;
            Ok(ChatCommand::Rename { id, title })
        }
        ChatCommand::Delete { id } => {
            if id == "main" {
                return Err("不能删除主会话");
            }
            if !is_hex_id(&id) {
                return Err("会话标识无效");
            }
            Ok(ChatCommand::Delete { id })
        }
        other => Ok(other),
    }
}

pub fn serialize_command(cmd: &ChatCommand) -> Result<String, &'static str> {
    let mut line = serde_json::to_string(cmd).map_err(|_| "消息格式无效")?;
    if line.len() >= MAX_LINE {
        return Err("消息过长");
    }
    line.push('\n');
    Ok(line)
}

fn valid_history(value: &Value) -> bool {
    let Some(role) = value.get("role").and_then(Value::as_str) else {
        return false;
    };
    if !value.get("text").is_some_and(Value::is_string) {
        return false;
    }
    match role {
        "user" => exact_keys(value, &["type", "role", "text"]),
        "assistant" => {
            if exact_keys(value, &["type", "role", "text"]) {
                return true;
            }
            if !exact_keys(value, &["type", "role", "text", "tools"]) {
                return false;
            }
            let Some(tools) = value.get("tools").and_then(Value::as_array) else {
                return false;
            };
            tools.len() <= MAX_HISTORY_TOOLS
                && tools.iter().all(|item| {
                    exact_keys(item, &["name", "status"])
                        && item
                            .get("name")
                            .and_then(Value::as_str)
                            .is_some_and(valid_tool_name)
                        && matches!(
                            item.get("status").and_then(Value::as_str),
                            Some("success" | "failed" | "denied")
                        )
                })
        }
        _ => false,
    }
}

fn valid_sessions(value: &Value) -> bool {
    if !exact_keys(value, &["type", "active", "items"]) {
        return false;
    }
    let Some(active) = value.get("active").and_then(Value::as_str) else {
        return false;
    };
    if !is_session_id(active) {
        return false;
    }
    let Some(items) = value.get("items").and_then(Value::as_array) else {
        return false;
    };
    if items.len() > MAX_SESSIONS {
        return false;
    }
    let mut seen = Vec::new();
    let mut active_found = false;
    for item in items {
        if !exact_keys(item, &["id", "title"]) {
            return false;
        }
        let Some(id) = item.get("id").and_then(Value::as_str) else {
            return false;
        };
        let Some(title) = item.get("title").and_then(Value::as_str) else {
            return false;
        };
        if !is_session_id(id) || clean_title(title).is_none() || seen.contains(&id) {
            return false;
        }
        seen.push(id);
        active_found |= id == active;
    }
    active_found
}

fn valid_tool_frame(value: &Value) -> bool {
    if !exact_keys(value, &["type", "id", "name", "status", "input", "output"]) {
        return false;
    }
    let Some(id) = value.get("id").and_then(Value::as_str) else {
        return false;
    };
    if !is_hex_id(id)
        || !value
            .get("name")
            .and_then(Value::as_str)
            .is_some_and(valid_tool_name)
        || !matches!(
            value.get("status").and_then(Value::as_str),
            Some("pending" | "running" | "success" | "failed" | "denied")
        )
    {
        return false;
    }
    ["input", "output"].iter().all(|key| {
        value
            .get(*key)
            .and_then(Value::as_str)
            .is_some_and(|text| text.len() <= MAX_TOOL_EVENT_BYTES)
    })
}

pub fn validate_agent_line(line: &str) -> Option<AgentAction> {
    let value: Value = serde_json::from_str(line).ok()?;
    let obj = value.as_object()?;
    if obj.contains_key("reason") {
        return None;
    }
    let kind = value.get("type")?.as_str()?;
    let valid = match kind {
        "ready" => {
            exact_keys(&value, &["type", "busy"])
                && value.get("busy").is_some_and(Value::is_boolean)
        }
        "history" => valid_history(&value),
        "user" | "delta" => {
            exact_keys(&value, &["type", "text"])
                && value.get("text").is_some_and(Value::is_string)
        }
        "error" | "management_error" => {
            exact_keys(&value, &["type", "message"])
                && value.get("message").is_some_and(Value::is_string)
        }
        "done" | "reset" | "busy" => exact_keys(&value, &["type"]),
        "sessions" => valid_sessions(&value),
        "selected" => {
            exact_keys(&value, &["type", "id"])
                && value
                    .get("id")
                    .and_then(Value::as_str)
                    .is_some_and(is_session_id)
        }
        "tool" => valid_tool_frame(&value),
        _ => false,
    };
    valid.then_some(AgentAction::Forward)
}
