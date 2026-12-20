//! Shared WebSocket transport engine for Terminal and Chat channels.

use crate::{App, compose, http::checked_host, instance::Instance};
use axum::{
    extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use goldcage_protocol::{AgentAction, MAX_LINE};
use serde_json::json;
use std::{sync::Arc, time::Duration};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::{OwnedSemaphorePermit, Semaphore, mpsc},
    time::{Instant, sleep_until, timeout},
};

pub const MAX_CONNECTIONS: usize = 8;
const AGENT_QUEUE: usize = 16;
const AUTH_TIMEOUT: Duration = Duration::from_secs(5);
const SEND_TIMEOUT: Duration = Duration::from_secs(5);
const WRITE_TIMEOUT: Duration = Duration::from_secs(3);
const SESSION_CHECK: Duration = Duration::from_secs(1);
const PING_INTERVAL: Duration = Duration::from_secs(20);
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
const EXIT_GRACE: Duration = Duration::from_millis(500);

#[derive(Clone)]
pub struct WsPermits(Arc<Semaphore>);

impl WsPermits {
    pub fn new() -> Self {
        Self(Arc::new(Semaphore::new(MAX_CONNECTIONS)))
    }

    pub fn try_acquire(&self) -> Option<OwnedSemaphorePermit> {
        self.0.clone().try_acquire_owned().ok()
    }
}

pub fn valid_session_token(session: &str) -> bool {
    !session.is_empty() && session.len() <= 256 && session.bytes().all(|b| b.is_ascii_graphic())
}

pub trait WsProtocol: Send + 'static {
    type AuthData: Send;
    fn parse_auth(&self, text: &str) -> Result<(String, Self::AuthData), &'static str>;
    fn spawn_cmd<'a>(
        &'a self,
        item: &'a Instance,
        auth: &'a Self::AuthData,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = crate::Result<Command>> + Send + 'a>>;
    fn parse_client_line(&self, text: &str) -> Result<String, &'static str>;
    fn validate_agent_line(&self, line: &str) -> Option<AgentAction>;
}

pub fn upgrade<P: WsProtocol>(
    app: App,
    headers: HeaderMap,
    name: String,
    ws: WebSocketUpgrade,
    proto: P,
) -> crate::Api<Response> {
    if checked_host(&headers, true).is_none() {
        return Err((StatusCode::FORBIDDEN, "请通过本机地址访问"));
    }
    let Some(permit) = app.ws_permits.try_acquire() else {
        return Err((StatusCode::TOO_MANY_REQUESTS, "连接数已达上限"));
    };
    Ok(ws
        .max_message_size(MAX_LINE)
        .max_frame_size(MAX_LINE)
        .on_upgrade(move |socket| run(app, name, socket, permit, proto)))
}

async fn reject(socket: &mut WebSocket, message: &'static str, reason: &'static str) {
    let text = json!({"type": "error", "message": message, "reason": reason}).to_string();
    let _ = timeout(SEND_TIMEOUT, socket.send(Message::Text(text.into()))).await;
    let _ = timeout(
        SEND_TIMEOUT,
        socket.send(Message::Close(Some(CloseFrame {
            code: 1008,
            reason: reason.into(),
        }))),
    )
    .await;
}

async fn close_with(socket: &mut WebSocket, code: u16, reason: &'static str) {
    let _ = timeout(
        SEND_TIMEOUT,
        socket.send(Message::Close(Some(CloseFrame {
            code,
            reason: reason.into(),
        }))),
    )
    .await;
}

async fn read_agent_line(reader: &mut (impl AsyncBufRead + Unpin)) -> Result<Option<Vec<u8>>, ()> {
    let mut line = Vec::new();
    loop {
        let buf = reader.fill_buf().await.map_err(|_| ())?;
        if buf.is_empty() {
            return if line.is_empty() { Ok(None) } else { Err(()) };
        }
        let found = buf.iter().position(|b| *b == b'\n');
        let take = found.map_or(buf.len(), |i| i + 1);
        if line.len() + take > MAX_LINE {
            return Err(());
        }
        line.extend_from_slice(&buf[..take]);
        reader.consume(take);
        if found.is_some() {
            if line.last() == Some(&b'\n') {
                line.pop();
            }
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            return Ok(Some(line));
        }
    }
}

enum AgentEvent {
    Line(String),
    Closed,
    Invalid,
}

async fn read_agent(stdout: ChildStdout, tx: mpsc::Sender<AgentEvent>) {
    let mut reader = BufReader::new(stdout);
    loop {
        match read_agent_line(&mut reader).await {
            Ok(Some(bytes)) => match String::from_utf8(bytes) {
                Ok(text) => {
                    if tx.send(AgentEvent::Line(text)).await.is_err() {
                        break;
                    }
                }
                Err(_) => {
                    let _ = tx.send(AgentEvent::Invalid).await;
                    break;
                }
            },
            Ok(None) => {
                let _ = tx.send(AgentEvent::Closed).await;
                break;
            }
            Err(()) => {
                let _ = tx.send(AgentEvent::Invalid).await;
                break;
            }
        }
    }
}

async fn write_agent(
    app: &App,
    session: &str,
    stdin: &mut ChildStdin,
    line: &str,
) -> Result<(), &'static str> {
    let _read = app.auth_gate.read().await;
    if !app.session_live(session) {
        return Err("unauthorized");
    }
    match timeout(WRITE_TIMEOUT, async {
        stdin.write_all(line.as_bytes()).await?;
        stdin.flush().await
    })
    .await
    {
        Ok(Ok(())) => Ok(()),
        _ => Err("unavailable"),
    }
}

async fn run<P: WsProtocol>(
    app: App,
    name: String,
    mut socket: WebSocket,
    _permit: OwnedSemaphorePermit,
    proto: P,
) {
    let auth_frame = match timeout(AUTH_TIMEOUT, socket.recv()).await {
        Ok(Some(Ok(Message::Text(text)))) => text,
        _ => {
            reject(&mut socket, "认证超时或格式无效", "unauthorized").await;
            return;
        }
    };
    let (session, auth_data) = match proto.parse_auth(&auth_frame) {
        Ok(v) => v,
        Err(msg) => {
            reject(&mut socket, msg, "bad_request").await;
            return;
        }
    };
    if !valid_session_token(&session) || !app.session_live(&session) {
        reject(&mut socket, "请重新登录", "unauthorized").await;
        return;
    }
    let item = match Instance::load(&name) {
        Ok(i) => i,
        Err(msg) => {
            reject(&mut socket, msg, "unavailable").await;
            return;
        }
    };
    let status = match compose::running().await {
        Ok(lines) => compose::status(&item, &lines).await,
        Err(_) => "unknown",
    };
    if status != "ready" {
        reject(&mut socket, "实例未就绪", "unavailable").await;
        return;
    }

    let mut child: Child = {
        let _read = app.auth_gate.read().await;
        if !app.session_live(&session) {
            reject(&mut socket, "请重新登录", "unauthorized").await;
            return;
        }
        let mut cmd = match proto.spawn_cmd(&item, &auth_data).await {
            Ok(c) => c,
            Err(msg) => {
                reject(&mut socket, msg, "unavailable").await;
                return;
            }
        };
        match cmd.spawn() {
            Ok(c) => c,
            Err(_) => {
                reject(&mut socket, "无法启动容器代理", "unavailable").await;
                return;
            }
        }
    };

    let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        let _ = child.kill().await;
        reject(&mut socket, "代理通道异常", "unavailable").await;
        return;
    };
    let (tx, mut rx) = mpsc::channel(AGENT_QUEUE);
    let reader_task = tokio::spawn(read_agent(stdout, tx));

    let mut last_seen = Instant::now();
    let mut next_ping = Instant::now() + PING_INTERVAL;
    let mut next_check = Instant::now() + SESSION_CHECK;

    loop {
        let next_idle = last_seen + IDLE_TIMEOUT;
        let next_wake = next_ping.min(next_check).min(next_idle);
        tokio::select! {
            _ = sleep_until(next_wake) => {
                let now = Instant::now();
                if now >= next_check {
                    if !app.session_live(&session) {
                        reject(&mut socket, "请重新登录", "unauthorized").await;
                        break;
                    }
                    next_check = now + SESSION_CHECK;
                }
                if now >= next_idle {
                    close_with(&mut socket, 1001, "连接空闲超时").await;
                    break;
                }
                if now >= next_ping {
                    if timeout(SEND_TIMEOUT, socket.send(Message::Ping(Vec::new().into()))).await.is_err() {
                        break;
                    }
                    next_ping = now + PING_INTERVAL;
                }
            }
            ev = rx.recv() => {
                if !app.session_live(&session) {
                    reject(&mut socket, "请重新登录", "unauthorized").await;
                    break;
                }
                match ev {
                    Some(AgentEvent::Line(line)) => match proto.validate_agent_line(&line) {
                        Some(AgentAction::Forward) => {
                            if timeout(SEND_TIMEOUT, socket.send(Message::Text(line.into()))).await.is_err() {
                                break;
                            }
                        }
                        Some(AgentAction::ForwardClose) => {
                            let _ = timeout(SEND_TIMEOUT, socket.send(Message::Text(line.into()))).await;
                            close_with(&mut socket, 1000, "").await;
                            break;
                        }
                        None => {
                            close_with(&mut socket, 1011, "代理输出无效").await;
                            break;
                        }
                    },
                    Some(AgentEvent::Closed) => {
                        close_with(&mut socket, 1011, "代理已退出").await;
                        break;
                    }
                    Some(AgentEvent::Invalid) | None => {
                        close_with(&mut socket, 1011, "代理已退出").await;
                        break;
                    }
                }
            }
            ws_msg = socket.recv() => {
                match ws_msg {
                    Some(Ok(Message::Text(text))) => {
                        last_seen = Instant::now();
                        let line = match proto.parse_client_line(&text) {
                            Ok(l) => l,
                            Err(msg) => {
                                reject(&mut socket, msg, "bad_request").await;
                                break;
                            }
                        };
                        if let Err(reason) = write_agent(&app, &session, &mut stdin, &line).await {
                            let msg = if reason == "unauthorized" { "请重新登录" } else { "写入容器代理失败" };
                            reject(&mut socket, msg, reason).await;
                            break;
                        }
                    }
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => {
                        last_seen = Instant::now();
                    }
                    Some(Ok(Message::Binary(_))) => {
                        reject(&mut socket, "不支持二进制消息", "bad_request").await;
                        break;
                    }
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                }
            }
        }
    }

    drop(stdin);
    let _ = timeout(EXIT_GRACE, child.wait()).await;
    reader_task.abort();
    if child.id().is_some() {
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
}
