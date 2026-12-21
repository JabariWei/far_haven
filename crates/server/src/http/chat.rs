use crate::{
    App,
    http::ws::{WsProtocol, upgrade},
    instance::Instance,
};
use axum::{
    extract::{Path, Query, State, ws::WebSocketUpgrade},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use goldcage_protocol::{
    AgentAction,
    chat::{ChatCommand, present_bool, serialize_command, validate_agent_line, validate_command},
};
use serde::Deserialize;
use std::{collections::HashMap, future::Future, pin::Pin};
use tokio::process::Command;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum ClientFrame {
    Auth {
        session: String,
    },
    Send {
        text: String,
        #[serde(default, deserialize_with = "present_bool")]
        tools: Option<bool>,
        #[serde(default, deserialize_with = "present_bool")]
        auto_read: Option<bool>,
        #[serde(default)]
        provider: Option<String>,
        #[serde(default)]
        model: Option<String>,
        #[serde(default)]
        effort: Option<String>,
        #[serde(default)]
        mode: Option<String>,
        #[serde(default)]
        agent: Option<String>,
        #[serde(default, deserialize_with = "present_bool")]
        native_extensions: Option<bool>,
    },
    Cancel {},
    Reset {},
    Decision {
        id: String,
        allow: bool,
    },
    Providers {},
    Catalog {
        #[serde(default)]
        provider: Option<String>,
        #[serde(default, deserialize_with = "present_bool")]
        refresh: Option<bool>,
    },
    #[serde(rename = "extension_action")]
    ExtensionAction {
        provider: String,
        kind: String,
        action: String,
        target: String,
    },
    Sessions {},
    Create {
        title: String,
        #[serde(default)]
        provider: Option<String>,
        #[serde(default)]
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

struct ChatProto;

impl WsProtocol for ChatProto {
    type AuthData = ();

    fn parse_auth(&self, text: &str) -> Result<(String, Self::AuthData), &'static str> {
        let ClientFrame::Auth { session } =
            serde_json::from_str(text).map_err(|_| "认证帧无效")?
        else {
            return Err("认证帧无效");
        };
        Ok((session, ()))
    }

    fn spawn_cmd<'a>(
        &'a self,
        item: &'a Instance,
        _auth: &'a Self::AuthData,
    ) -> Pin<Box<dyn Future<Output = crate::Result<Command>> + Send + 'a>> {
        Box::pin(async move { item.chat_command().await })
    }

    fn parse_client_line(&self, text: &str) -> Result<String, &'static str> {
        let frame: ClientFrame = serde_json::from_str(text).map_err(|_| "消息格式无效")?;
        let raw = match frame {
            ClientFrame::Send {
                text,
                tools,
                auto_read,
                provider,
                model,
                effort,
                mode,
                agent,
                native_extensions,
            } => ChatCommand::Send {
                text,
                tools,
                auto_read,
                provider,
                model,
                effort,
                mode,
                agent,
                native_extensions,
            },
            ClientFrame::Cancel {} => ChatCommand::Cancel,
            ClientFrame::Reset {} => ChatCommand::Reset,
            ClientFrame::Decision { id, allow } => ChatCommand::Decision { id, allow },
            ClientFrame::Providers {} => ChatCommand::Providers,
            ClientFrame::Catalog { provider, refresh } => {
                ChatCommand::Catalog { provider, refresh }
            }
            ClientFrame::ExtensionAction {
                provider,
                kind,
                action,
                target,
            } => ChatCommand::ExtensionAction {
                provider,
                kind,
                action,
                target,
            },
            ClientFrame::Sessions {} => ChatCommand::Sessions,
            ClientFrame::Create {
                title,
                provider,
                model,
            } => ChatCommand::Create {
                title,
                provider,
                model,
            },
            ClientFrame::Select { id } => ChatCommand::Select { id },
            ClientFrame::Rename { id, title } => ChatCommand::Rename { id, title },
            ClientFrame::Delete { id } => ChatCommand::Delete { id },
            ClientFrame::Auth { .. } => return Err("认证帧只能发送一次"),
        };
        let cmd = validate_command(raw)?;
        serialize_command(&cmd)
    }

    fn validate_agent_line(&self, line: &str) -> Option<AgentAction> {
        validate_agent_line(line)
    }
}

pub async fn ws_handler(
    State(app): State<App>,
    Path(name): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> crate::Api<Response> {
    if !query.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "参数无效"));
    }
    upgrade(app, headers, name, ws, ChatProto)
}
