use crate::{AgentAction, MAX_LINE, exact_keys};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub fn check_slot(slot: u8) -> Result<(), &'static str> {
    if (1..=4).contains(&slot) {
        Ok(())
    } else {
        Err("终端参数无效")
    }
}

pub fn check_dims(cols: u16, rows: u16) -> Result<(), &'static str> {
    if (10..=500).contains(&cols) && (3..=200).contains(&rows) {
        Ok(())
    } else {
        Err("终端尺寸无效")
    }
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum TerminalCommand {
    Input { data: String },
    Resize { cols: u16, rows: u16 },
    Terminate,
}

pub fn serialize_command(cmd: &TerminalCommand) -> Result<String, &'static str> {
    let mut line = serde_json::to_string(cmd).map_err(|_| "消息格式无效")?;
    if line.len() >= MAX_LINE {
        return Err("消息过长");
    }
    line.push('\n');
    Ok(line)
}

pub fn validate_agent_line(line: &str) -> Option<AgentAction> {
    let value: Value = serde_json::from_str(line).ok()?;
    let kind = value.get("type")?.as_str()?;
    match kind {
        "ready" if exact_keys(&value, &["type", "resumed"]) => {
            value.get("resumed")?.as_bool()?;
            Some(AgentAction::Forward)
        }
        "output" if exact_keys(&value, &["type", "data"]) => {
            value.get("data")?.as_str()?;
            Some(AgentAction::Forward)
        }
        "exit" if exact_keys(&value, &["type", "code"]) => {
            value.get("code")?.as_i64()?;
            Some(AgentAction::ForwardClose)
        }
        "taken" if exact_keys(&value, &["type"]) => Some(AgentAction::ForwardClose),
        "error" if exact_keys(&value, &["type", "message"]) => {
            value.get("message")?.as_str()?;
            Some(AgentAction::ForwardClose)
        }
        _ => None,
    }
}
