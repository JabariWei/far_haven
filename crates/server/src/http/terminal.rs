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
    terminal::{TerminalCommand, check_dims, check_slot, serialize_command, validate_agent_line},
};
use serde::Deserialize;
use std::{collections::HashMap, future::Future, pin::Pin};
use tokio::process::Command;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum ClientFrame {
    Auth {
        session: String,
        cols: u16,
        rows: u16,
    },
    Input {
        data: String,
    },
    Resize {
        cols: u16,
        rows: u16,
    },
    Terminate {},
}

struct TerminalProto {
    slot: u8,
}

impl WsProtocol for TerminalProto {
    type AuthData = (u16, u16);

    fn parse_auth(&self, text: &str) -> Result<(String, Self::AuthData), &'static str> {
        let ClientFrame::Auth {
            session,
            cols,
            rows,
        } = serde_json::from_str(text).map_err(|_| "认证帧无效")?
        else {
            return Err("认证帧无效");
        };
        check_dims(cols, rows)?;
        Ok((session, (cols, rows)))
    }

    fn spawn_cmd<'a>(
        &'a self,
        item: &'a Instance,
        auth: &'a Self::AuthData,
    ) -> Pin<Box<dyn Future<Output = crate::Result<Command>> + Send + 'a>> {
        let (cols, rows) = *auth;
        let slot = self.slot;
        Box::pin(async move { item.terminal_command(slot, cols, rows).await })
    }

    fn parse_client_line(&self, text: &str) -> Result<String, &'static str> {
        let frame: ClientFrame = serde_json::from_str(text).map_err(|_| "消息格式无效")?;
        let cmd = match frame {
            ClientFrame::Input { data } => TerminalCommand::Input { data },
            ClientFrame::Resize { cols, rows } => {
                check_dims(cols, rows)?;
                TerminalCommand::Resize { cols, rows }
            }
            ClientFrame::Terminate {} => TerminalCommand::Terminate,
            ClientFrame::Auth { .. } => return Err("认证帧只能发送一次"),
        };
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
    if query.len() != 1 {
        return Err((StatusCode::BAD_REQUEST, "终端参数无效"));
    }
    let Some(slot) = query
        .get("slot")
        .and_then(|s| s.parse::<u8>().ok())
        .filter(|s| check_slot(*s).is_ok())
    else {
        return Err((StatusCode::BAD_REQUEST, "终端参数无效"));
    };
    upgrade(app, headers, name, ws, TerminalProto { slot })
}
