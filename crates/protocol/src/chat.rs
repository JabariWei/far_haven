use crate::{
    AgentAction, CHAT_MAX_BYTES, MAX_HISTORY_THINKING_BYTES, MAX_HISTORY_TOOL_INPUT_BYTES,
    MAX_HISTORY_TOOL_OUTPUT_BYTES, MAX_HISTORY_TOOLS, MAX_LINE, MAX_SESSIONS,
    MAX_TOOL_EVENT_BYTES, allowed_keys, exact_keys,
    path::{clean_title, is_hex_id, is_session_id},
    valid_agent_id, valid_effort, valid_exec_mode, valid_extension_target, valid_model_id,
    valid_provider_id, valid_tool_name, valid_transport,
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
        #[serde(
            default,
            deserialize_with = "present_bool",
            skip_serializing_if = "Option::is_none"
        )]
        auto_read: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        provider: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        effort: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mode: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent: Option<String>,
        #[serde(
            default,
            deserialize_with = "present_bool",
            skip_serializing_if = "Option::is_none"
        )]
        native_extensions: Option<bool>,
    },
    Cancel,
    Reset,
    Decision {
        id: String,
        allow: bool,
    },
    Providers,
    Catalog {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        provider: Option<String>,
        #[serde(
            default,
            deserialize_with = "present_bool",
            skip_serializing_if = "Option::is_none"
        )]
        refresh: Option<bool>,
    },
    #[serde(rename = "extension_action")]
    ExtensionAction {
        provider: String,
        kind: String,
        action: String,
        target: String,
    },
    Sessions,
    Create {
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        provider: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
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
        ChatCommand::Send {
            text,
            tools,
            auto_read,
            provider,
            model,
            effort,
            mode,
            agent,
            native_extensions,
        } => {
            if text.is_empty() || text.len() > CHAT_MAX_BYTES {
                return Err("消息长度需为 1–16384 字节");
            }
            if !text.chars().any(|c| !c.is_whitespace()) {
                return Err("消息不能全为空白");
            }
            if auto_read == Some(true) && !tools.unwrap_or(false) {
                return Err("仅工具模式支持只读自动放行");
            }
            if let Some(ref p) = provider
                && !valid_provider_id(p)
            {
                return Err("引擎标识无效");
            }
            if let Some(ref m) = model
                && !valid_model_id(m)
            {
                return Err("模型标识无效");
            }
            if let Some(ref e) = effort
                && !valid_effort(e)
            {
                return Err("思考强度标识无效");
            }
            if let Some(ref m) = mode
                && !valid_exec_mode(m)
            {
                return Err("执行模式无效");
            }
            if let Some(ref a) = agent
                && !valid_agent_id(a)
            {
                return Err("代理标识无效");
            }
            Ok(ChatCommand::Send {
                text,
                tools,
                auto_read,
                provider,
                model,
                effort,
                mode,
                agent,
                native_extensions,
            })
        }
        ChatCommand::Catalog { provider, refresh } => {
            if let Some(ref p) = provider
                && !valid_provider_id(p)
            {
                return Err("引擎标识无效");
            }
            Ok(ChatCommand::Catalog { provider, refresh })
        }
        ChatCommand::ExtensionAction {
            provider,
            kind,
            action,
            target,
        } => {
            if !valid_provider_id(&provider) {
                return Err("引擎标识无效");
            }
            if !matches!(kind.as_str(), "plugin" | "mcp") {
                return Err("扩展类型无效");
            }
            if !matches!(action.as_str(), "enable" | "disable" | "install" | "uninstall") {
                return Err("扩展操作无效");
            }
            if !valid_extension_target(&target) {
                return Err("扩展目标标识无效");
            }
            Ok(ChatCommand::ExtensionAction {
                provider,
                kind,
                action,
                target,
            })
        }
        ChatCommand::Decision { id, allow } => {
            if !is_hex_id(&id) {
                return Err("审批请求无效");
            }
            Ok(ChatCommand::Decision { id, allow })
        }
        ChatCommand::Create {
            title,
            provider,
            model,
        } => {
            let title = clean_title(&title).ok_or("会话标题无效")?;
            if let Some(ref p) = provider
                && !valid_provider_id(p)
            {
                return Err("引擎标识无效");
            }
            if let Some(ref m) = model
                && !valid_model_id(m)
            {
                return Err("模型标识无效");
            }
            Ok(ChatCommand::Create {
                title,
                provider,
                model,
            })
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

fn valid_usage(value: &Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    if obj.is_empty() {
        return false;
    }
    obj.iter().all(|(k, v)| match k.as_str() {
        "duration_ms" | "input_tokens" | "output_tokens" | "cache_read_tokens" => {
            v.as_u64().is_some()
        }
        "cost_usd" => v.as_f64().is_some_and(|n| n.is_finite() && n >= 0.0),
        _ => false,
    })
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
            if !allowed_keys(
                value,
                &["type", "role", "text"],
                &["tools", "thinking", "usage"],
            ) {
                return false;
            }
            if let Some(thinking) = value.get("thinking")
                && !thinking
                    .as_str()
                    .is_some_and(|s| s.len() <= MAX_HISTORY_THINKING_BYTES)
            {
                return false;
            }
            if let Some(usage) = value.get("usage")
                && !valid_usage(usage)
            {
                return false;
            }
            if let Some(tools_val) = value.get("tools") {
                let Some(tools) = tools_val.as_array() else {
                    return false;
                };
                if tools.len() > MAX_HISTORY_TOOLS {
                    return false;
                }
                for item in tools {
                    if !allowed_keys(item, &["name", "status"], &["input", "output"]) {
                        return false;
                    }
                    if !item
                        .get("name")
                        .and_then(Value::as_str)
                        .is_some_and(valid_tool_name)
                    {
                        return false;
                    }
                    if !matches!(
                        item.get("status").and_then(Value::as_str),
                        Some("success" | "failed" | "denied")
                    ) {
                        return false;
                    }
                    if let Some(inp) = item.get("input")
                        && !inp
                            .as_str()
                            .is_some_and(|s| s.len() <= MAX_HISTORY_TOOL_INPUT_BYTES)
                    {
                        return false;
                    }
                    if let Some(out) = item.get("output")
                        && !out
                            .as_str()
                            .is_some_and(|s| s.len() <= MAX_HISTORY_TOOL_OUTPUT_BYTES)
                    {
                        return false;
                    }
                }
            }
            true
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
        if !allowed_keys(item, &["id", "title"], &["provider", "model"]) {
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
        if let Some(p) = item.get("provider")
            && !p.as_str().is_some_and(valid_provider_id)
        {
            return false;
        }
        if let Some(m) = item.get("model")
            && !m.as_str().is_some_and(valid_model_id)
        {
            return false;
        }
        seen.push(id);
        active_found |= id == active;
    }
    active_found
}

fn valid_str_len(v: Option<&Value>, max: usize, allow_empty: bool) -> bool {
    v.and_then(Value::as_str)
        .is_some_and(|s| (allow_empty || !s.is_empty()) && s.len() <= max)
}

fn valid_opt_str_len(v: Option<&Value>, max: usize) -> bool {
    v.is_none_or(|val| val.as_str().is_some_and(|s| s.len() <= max))
}

fn valid_providers(value: &Value) -> bool {
    if !exact_keys(value, &["type", "items"]) {
        return false;
    }
    let Some(items) = value.get("items").and_then(Value::as_array) else {
        return false;
    };
    if items.len() > crate::PROVIDER_IDS.len() {
        return false;
    }
    let mut seen = Vec::new();
    for item in items {
        if !allowed_keys(
            item,
            &["id", "label", "available", "capabilities"],
            &["version", "transport"],
        ) {
            return false;
        }
        let Some(id) = item.get("id").and_then(Value::as_str) else {
            return false;
        };
        if !valid_provider_id(id) || seen.contains(&id) {
            return false;
        }
        if !valid_str_len(item.get("label"), 64, false) {
            return false;
        }
        if !item.get("available").is_some_and(Value::is_boolean) {
            return false;
        }
        if !valid_opt_str_len(item.get("version"), 128) {
            return false;
        }
        if let Some(t) = item.get("transport")
            && !t.as_str().is_some_and(valid_transport)
        {
            return false;
        }
        let Some(caps) = item.get("capabilities") else {
            return false;
        };
        const REQ_CAPS: [&str; 4] = ["tools", "approval", "thinking", "resume"];
        const OPT_CAPS: [&str; 7] = [
            "effort", "modes", "agents", "plugins", "mcp", "commands", "skills",
        ];
        if !allowed_keys(caps, &REQ_CAPS, &OPT_CAPS)
            || REQ_CAPS
                .iter()
                .any(|k| !caps.get(*k).is_some_and(Value::is_boolean))
            || OPT_CAPS
                .iter()
                .any(|k| caps.get(*k).is_some_and(|v| !v.is_boolean()))
        {
            return false;
        }
        seen.push(id);
    }
    true
}

fn valid_catalog(value: &Value) -> bool {
    if !allowed_keys(
        value,
        &[
            "type",
            "provider",
            "models",
            "efforts",
            "modes",
            "agents",
            "commands",
            "skills",
            "plugins",
            "mcp_servers",
        ],
        &["default_model", "transport", "updated_at"],
    ) {
        return false;
    }
    if !value
        .get("provider")
        .and_then(Value::as_str)
        .is_some_and(valid_provider_id)
    {
        return false;
    }
    if let Some(m) = value.get("default_model")
        && !m.as_str().is_some_and(valid_model_id)
    {
        return false;
    }
    if let Some(t) = value.get("transport")
        && !t.as_str().is_some_and(valid_transport)
    {
        return false;
    }
    if let Some(u) = value.get("updated_at")
        && !u.as_u64().is_some()
    {
        return false;
    }

    let Some(models) = value.get("models").and_then(Value::as_array) else {
        return false;
    };
    if models.len() > 120 {
        return false;
    }
    for m in models {
        if !allowed_keys(
            m,
            &["id", "label"],
            &["group", "efforts", "supports_thinking"],
        ) {
            return false;
        }
        if !m.get("id").and_then(Value::as_str).is_some_and(valid_model_id)
            || !valid_str_len(m.get("label"), 128, false)
            || !valid_opt_str_len(m.get("group"), 64)
            || m.get("supports_thinking")
                .is_some_and(|v| !v.is_boolean())
        {
            return false;
        }
        if let Some(effs) = m.get("efforts") {
            let Some(arr) = effs.as_array() else {
                return false;
            };
            if arr.len() > 16
                || arr
                    .iter()
                    .any(|e| !e.as_str().is_some_and(valid_effort))
            {
                return false;
            }
        }
    }

    let Some(efforts) = value.get("efforts").and_then(Value::as_array) else {
        return false;
    };
    if efforts.len() > 16
        || efforts
            .iter()
            .any(|e| !e.as_str().is_some_and(valid_effort))
    {
        return false;
    }

    let Some(modes) = value.get("modes").and_then(Value::as_array) else {
        return false;
    };
    if modes.len() > 16 {
        return false;
    }
    for m in modes {
        if !allowed_keys(m, &["id", "label"], &["description"])
            || !m
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(valid_exec_mode)
            || !valid_str_len(m.get("label"), 64, false)
            || !valid_opt_str_len(m.get("description"), 256)
        {
            return false;
        }
    }

    let Some(agents) = value.get("agents").and_then(Value::as_array) else {
        return false;
    };
    if agents.len() > 32 {
        return false;
    }
    for a in agents {
        if !allowed_keys(a, &["id", "label"], &["description"])
            || !a
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(valid_agent_id)
            || !valid_str_len(a.get("label"), 64, false)
            || !valid_opt_str_len(a.get("description"), 256)
        {
            return false;
        }
    }

    let Some(commands) = value.get("commands").and_then(Value::as_array) else {
        return false;
    };
    if commands.len() > 80 {
        return false;
    }
    for c in commands {
        if !allowed_keys(
            c,
            &["name", "source", "execution"],
            &["description", "args_hint", "terminal_cmd"],
        ) || !valid_str_len(c.get("name"), 64, false)
            || !matches!(
                c.get("source").and_then(Value::as_str),
                Some("builtin" | "user" | "project" | "plugin" | "live")
            )
            || !matches!(
                c.get("execution").and_then(Value::as_str),
                Some("native" | "web" | "terminal")
            )
            || !valid_opt_str_len(c.get("description"), 256)
            || !valid_opt_str_len(c.get("args_hint"), 64)
            || !valid_opt_str_len(c.get("terminal_cmd"), 160)
        {
            return false;
        }
    }

    let Some(skills) = value.get("skills").and_then(Value::as_array) else {
        return false;
    };
    if skills.len() > 80 {
        return false;
    }
    for s in skills {
        if !allowed_keys(s, &["name", "source"], &["description", "trigger"])
            || !valid_str_len(s.get("name"), 64, false)
            || !matches!(
                s.get("source").and_then(Value::as_str),
                Some("builtin" | "user" | "project" | "plugin" | "live")
            )
            || !valid_opt_str_len(s.get("description"), 256)
            || !valid_opt_str_len(s.get("trigger"), 80)
        {
            return false;
        }
    }

    let Some(plugins) = value.get("plugins").and_then(Value::as_array) else {
        return false;
    };
    if plugins.len() > 64 {
        return false;
    }
    for p in plugins {
        if !allowed_keys(
            p,
            &["id", "name", "enabled"],
            &["version", "description", "source", "manageable"],
        ) || !valid_str_len(p.get("id"), 128, false)
            || !valid_str_len(p.get("name"), 128, false)
            || !p.get("enabled").is_some_and(Value::is_boolean)
            || !valid_opt_str_len(p.get("version"), 64)
            || !valid_opt_str_len(p.get("description"), 256)
            || !valid_opt_str_len(p.get("source"), 64)
            || p.get("manageable").is_some_and(|v| !v.is_boolean())
        {
            return false;
        }
    }

    let Some(mcps) = value.get("mcp_servers").and_then(Value::as_array) else {
        return false;
    };
    if mcps.len() > 64 {
        return false;
    }
    for s in mcps {
        if !allowed_keys(
            s,
            &["name", "status"],
            &["transport", "target", "manageable"],
        ) || !valid_str_len(s.get("name"), 128, false)
            || !matches!(
                s.get("status").and_then(Value::as_str),
                Some("connected" | "enabled" | "disabled" | "error" | "unknown")
            )
            || !valid_opt_str_len(s.get("transport"), 32)
            || !valid_opt_str_len(s.get("target"), 256)
            || s.get("manageable").is_some_and(|v| !v.is_boolean())
        {
            return false;
        }
    }
    true
}

fn valid_extension_result(value: &Value) -> bool {
    exact_keys(
        value,
        &[
            "type", "provider", "kind", "action", "target", "ok", "message",
        ],
    ) && value
        .get("provider")
        .and_then(Value::as_str)
        .is_some_and(valid_provider_id)
        && matches!(
            value.get("kind").and_then(Value::as_str),
            Some("plugin" | "mcp")
        )
        && matches!(
            value.get("action").and_then(Value::as_str),
            Some("enable" | "disable" | "install" | "uninstall")
        )
        && value
            .get("target")
            .and_then(Value::as_str)
            .is_some_and(valid_extension_target)
        && value.get("ok").is_some_and(Value::is_boolean)
        && valid_str_len(value.get("message"), 1024, true)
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
            allowed_keys(
                &value,
                &["type", "busy"],
                &[
                    "provider",
                    "model",
                    "effort",
                    "mode",
                    "agent",
                    "native_extensions",
                ],
            ) && value.get("busy").is_some_and(Value::is_boolean)
                && value
                    .get("provider")
                    .is_none_or(|p| p.as_str().is_some_and(valid_provider_id))
                && value
                    .get("model")
                    .is_none_or(|m| m.as_str().is_some_and(valid_model_id))
                && value
                    .get("effort")
                    .is_none_or(|e| e.as_str().is_some_and(valid_effort))
                && value
                    .get("mode")
                    .is_none_or(|m| m.as_str().is_some_and(valid_exec_mode))
                && value
                    .get("agent")
                    .is_none_or(|a| a.as_str().is_some_and(valid_agent_id))
                && value
                    .get("native_extensions")
                    .is_none_or(Value::is_boolean)
        }
        "providers" => valid_providers(&value),
        "catalog" => valid_catalog(&value),
        "extension_result" => valid_extension_result(&value),
        "history" => valid_history(&value),
        "user" | "delta" | "thinking" => {
            exact_keys(&value, &["type", "text"])
                && value.get("text").is_some_and(Value::is_string)
        }
        "error" | "management_error" => {
            exact_keys(&value, &["type", "message"])
                && value.get("message").is_some_and(Value::is_string)
        }
        "done" => {
            exact_keys(&value, &["type"])
                || (exact_keys(&value, &["type", "usage"])
                    && value.get("usage").is_some_and(valid_usage))
        }
        "reset" | "busy" => exact_keys(&value, &["type"]),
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_auto_read_send_command() {
        let ok = validate_command(ChatCommand::Send {
            text: "hi".to_string(),
            tools: Some(true),
            auto_read: Some(true),
            provider: None,
            model: None,
            effort: None,
            mode: None,
            agent: None,
            native_extensions: None,
        });
        assert!(ok.is_ok());

        let bad = validate_command(ChatCommand::Send {
            text: "hi".to_string(),
            tools: Some(false),
            auto_read: Some(true),
            provider: None,
            model: None,
            effort: None,
            mode: None,
            agent: None,
            native_extensions: None,
        });
        assert!(bad.is_err());

        let bad_omitted = validate_command(ChatCommand::Send {
            text: "hi".to_string(),
            tools: None,
            auto_read: Some(true),
            provider: None,
            model: None,
            effort: None,
            mode: None,
            agent: None,
            native_extensions: None,
        });
        assert!(bad_omitted.is_err());
    }

    #[test]
    fn validates_multi_provider_commands_and_events() {
        assert!(validate_command(ChatCommand::Providers).is_ok());
        assert!(
            validate_command(ChatCommand::Create {
                title: "Codex 任务".to_string(),
                provider: Some("codex".to_string()),
                model: Some("o4-mini".to_string()),
            })
            .is_ok()
        );
        assert!(
            validate_command(ChatCommand::Create {
                title: "Bad".to_string(),
                provider: Some("unknown".to_string()),
                model: None,
            })
            .is_err()
        );
        assert!(
            validate_command(ChatCommand::Send {
                text: "hello".to_string(),
                tools: None,
                auto_read: None,
                provider: Some("antigravity".to_string()),
                model: Some("google/gemini-2.5-pro".to_string()),
                effort: Some("high".to_string()),
                mode: Some("plan".to_string()),
                agent: Some("coder".to_string()),
                native_extensions: Some(true),
            })
            .is_ok()
        );
        assert!(
            validate_command(ChatCommand::Send {
                text: "hello".to_string(),
                tools: None,
                auto_read: None,
                provider: Some("opencode".to_string()),
                model: Some("anthropic/claude-sonnet-4#high".to_string()),
                effort: None,
                mode: Some("build".to_string()),
                agent: None,
                native_extensions: None,
            })
            .is_ok()
        );
        assert!(
            validate_command(ChatCommand::Send {
                text: "hello".to_string(),
                tools: None,
                auto_read: None,
                provider: Some("opencode".to_string()),
                model: Some("bad model!".to_string()),
                effort: None,
                mode: None,
                agent: None,
                native_extensions: None,
            })
            .is_err()
        );
        assert!(
            validate_command(ChatCommand::Catalog {
                provider: Some("claude".to_string()),
                refresh: Some(true),
            })
            .is_ok()
        );
        assert!(
            validate_command(ChatCommand::ExtensionAction {
                provider: "antigravity".to_string(),
                kind: "plugin".to_string(),
                action: "enable".to_string(),
                target: "my-plugin@1.0".to_string(),
            })
            .is_ok()
        );
        assert!(
            validate_command(ChatCommand::ExtensionAction {
                provider: "claude".to_string(),
                kind: "plugin".to_string(),
                action: "install".to_string(),
                target: "--evil".to_string(),
            })
            .is_err()
        );
        assert_eq!(
            validate_agent_line(
                &json!({
                    "type": "catalog",
                    "provider": "claude",
                    "default_model": "claude-sonnet-4-6",
                    "transport": "cli",
                    "updated_at": 1700000000,
                    "models": [
                        {
                            "id": "claude-sonnet-4-6",
                            "label": "Claude Sonnet 4.6",
                            "group": "Anthropic",
                            "efforts": ["low", "medium", "high"],
                            "supports_thinking": true
                        }
                    ],
                    "efforts": ["low", "medium", "high"],
                    "modes": [{"id": "plan", "label": "规划", "description": "只读规划"}],
                    "agents": [{"id": "general", "label": "通用"}],
                    "commands": [{"name": "compact", "source": "builtin", "execution": "native", "description": "压缩上下文"}],
                    "skills": [{"name": "frontend", "source": "user", "trigger": "$frontend"}],
                    "plugins": [{"id": "demo", "name": "Demo", "enabled": true, "manageable": true}],
                    "mcp_servers": [{"name": "fs", "status": "connected", "transport": "stdio", "manageable": true}]
                })
                .to_string()
            ),
            Some(AgentAction::Forward)
        );
        assert_eq!(
            validate_agent_line(
                &json!({
                    "type": "extension_result",
                    "provider": "claude",
                    "kind": "plugin",
                    "action": "enable",
                    "target": "demo",
                    "ok": true,
                    "message": "已启用"
                })
                .to_string()
            ),
            Some(AgentAction::Forward)
        );
        assert_eq!(
            validate_agent_line(
                &json!({
                    "type": "ready",
                    "busy": false,
                    "provider": "codex",
                    "model": "o4-mini",
                    "effort": "high",
                    "mode": "workspace-write",
                    "native_extensions": true
                })
                .to_string()
            ),
            Some(AgentAction::Forward)
        );
        assert_eq!(
            validate_agent_line(
                &json!({"type": "ready", "busy": false, "provider": "nope"}).to_string()
            ),
            None
        );
        assert_eq!(
            validate_agent_line(
                &json!({
                    "type": "providers",
                    "items": [
                        {
                            "id": "claude",
                            "label": "Claude Code",
                            "available": true,
                            "version": "2.1.0",
                            "capabilities": {"tools": true, "approval": true, "thinking": true, "resume": true}
                        },
                        {
                            "id": "opencode",
                            "label": "OpenCode",
                            "available": false,
                            "capabilities": {"tools": true, "approval": false, "thinking": true, "resume": true}
                        }
                    ]
                })
                .to_string()
            ),
            Some(AgentAction::Forward)
        );
        assert_eq!(
            validate_agent_line(
                &json!({
                    "type": "sessions",
                    "active": "main",
                    "items": [{"id": "main", "title": "默认对话", "provider": "claude", "model": "sonnet"}]
                })
                .to_string()
            ),
            Some(AgentAction::Forward)
        );
        assert_eq!(
            validate_agent_line(
                &json!({
                    "type": "tool",
                    "id": "0123456789abcdef0123456789abcdef",
                    "name": "mcp.fs/read_file",
                    "status": "running",
                    "input": "{}",
                    "output": ""
                })
                .to_string()
            ),
            Some(AgentAction::Forward)
        );
        assert_eq!(
            validate_agent_line(
                &json!({
                    "type": "tool",
                    "id": "0123456789abcdef0123456789abcdef",
                    "name": "bad tool name!",
                    "status": "running",
                    "input": "{}",
                    "output": ""
                })
                .to_string()
            ),
            None
        );
    }

    #[test]
    fn validates_thinking_usage_and_rich_history_frames() {
        assert_eq!(
            validate_agent_line(&json!({"type": "thinking", "text": "let me check"}).to_string()),
            Some(AgentAction::Forward)
        );
        assert_eq!(
            validate_agent_line(&json!({"type": "thinking", "text": "x", "extra": 1}).to_string()),
            None
        );
        assert_eq!(
            validate_agent_line(&json!({"type": "done"}).to_string()),
            Some(AgentAction::Forward)
        );
        assert_eq!(
            validate_agent_line(
                &json!({
                    "type": "done",
                    "usage": {"duration_ms": 1200, "input_tokens": 500, "output_tokens": 120, "cache_read_tokens": 300, "cost_usd": 0.012}
                })
                .to_string()
            ),
            Some(AgentAction::Forward)
        );
        assert_eq!(
            validate_agent_line(&json!({"type": "done", "usage": {}}).to_string()),
            None
        );
        assert_eq!(
            validate_agent_line(&json!({"type": "done", "usage": {"cost_usd": -1.0}}).to_string()),
            None
        );
        assert_eq!(
            validate_agent_line(&json!({"type": "done", "tool": {}}).to_string()),
            None
        );
        assert_eq!(
            validate_agent_line(
                &json!({
                    "type": "history",
                    "role": "assistant",
                    "text": "done",
                    "thinking": "step 1",
                    "tools": [{"name": "Read", "status": "success", "input": "{\"file_path\":\"a.rs\"}", "output": "fn main() {}"}],
                    "usage": {"duration_ms": 800, "output_tokens": 42}
                })
                .to_string()
            ),
            Some(AgentAction::Forward)
        );
        assert_eq!(
            validate_agent_line(
                &json!({
                    "type": "history",
                    "role": "assistant",
                    "text": "legacy",
                    "tools": [{"name": "Bash", "status": "failed"}]
                })
                .to_string()
            ),
            Some(AgentAction::Forward)
        );
        assert_eq!(
            validate_agent_line(
                &json!({
                    "type": "history",
                    "role": "assistant",
                    "text": "bad",
                    "extra": true
                })
                .to_string()
            ),
            None
        );
        assert_eq!(
            validate_agent_line(
                &json!({
                    "type": "history",
                    "role": "assistant",
                    "text": "bad tool",
                    "tools": [{"name": "Read", "status": "pending"}]
                })
                .to_string()
            ),
            None
        );
    }
}
