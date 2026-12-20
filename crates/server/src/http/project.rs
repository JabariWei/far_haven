//! Persistent multiplexed `goldcage-agent project --serve` worker pool per instance.

use crate::{
    App, compose,
    http::{bearer, conflict},
    instance::Instance,
};
use axum::{
    Json,
    body::to_bytes,
    extract::{Path, Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use goldcage_protocol::{
    MAX_PROJECT_BODY, MAX_PROJECT_OUTPUT,
    project::{ProjectEnvelopeReq, ProjectEnvelopeRes, ProjectRequest},
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin},
    sync::{Mutex, Semaphore, oneshot},
    time::{Instant, sleep, timeout},
};

const MAX_CONCURRENT: usize = 4;
const REQUEST_WRITE_TIMEOUT: Duration = Duration::from_secs(1);
const EXCHANGE_TIMEOUT: Duration = Duration::from_secs(10);
const WORKER_IDLE_TIMEOUT: Duration = Duration::from_secs(120);
const REAP_INTERVAL: Duration = Duration::from_secs(30);

struct WorkerHandle {
    stdin: Arc<Mutex<ChildStdin>>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>,
    child: Arc<Mutex<Child>>,
    alive: Arc<std::sync::atomic::AtomicBool>,
    last_used: Arc<Mutex<Instant>>,
    reader_task: tokio::task::JoinHandle<()>,
}

async fn read_bounded_line(
    reader: &mut (impl AsyncBufRead + Unpin),
    limit: usize,
) -> Result<Option<Vec<u8>>, ()> {
    let mut line = Vec::new();
    loop {
        let buf = reader.fill_buf().await.map_err(|_| ())?;
        if buf.is_empty() {
            return if line.is_empty() { Ok(None) } else { Err(()) };
        }
        let found = buf.iter().position(|b| *b == b'\n');
        let take = found.map_or(buf.len(), |i| i + 1);
        if line.len() + take > limit {
            return Err(());
        }
        line.extend_from_slice(&buf[..take]);
        reader.consume(take);
        if found.is_some() {
            return Ok(Some(line));
        }
    }
}

impl WorkerHandle {
    fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    async fn touch(&self) {
        *self.last_used.lock().await = Instant::now();
    }

    async fn shutdown(&self) {
        self.alive.store(false, Ordering::SeqCst);
        self.reader_task.abort();
        let mut child = self.child.lock().await;
        let _ = child.kill().await;
        let _ = child.wait().await;
        let mut pending = self.pending.lock().await;
        pending.clear();
    }
}

pub struct ProjectPool {
    workers: Arc<Mutex<HashMap<String, Arc<WorkerHandle>>>>,
    permits: Semaphore,
    next_id: AtomicU64,
    reaper_started: std::sync::atomic::AtomicBool,
}

impl ProjectPool {
    pub fn new() -> Self {
        Self {
            workers: Arc::new(Mutex::new(HashMap::new())),
            permits: Semaphore::new(MAX_CONCURRENT),
            next_id: AtomicU64::new(1),
            reaper_started: std::sync::atomic::AtomicBool::new(false),
        }
    }

    fn ensure_reaper(&self) {
        if self
            .reaper_started
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
        {
            let workers = Arc::clone(&self.workers);
            tokio::spawn(async move {
                loop {
                    sleep(REAP_INTERVAL).await;
                    let mut stale = Vec::new();
                    {
                        let mut map = workers.lock().await;
                        let now = Instant::now();
                        let mut remove_keys = Vec::new();
                        for (k, w) in map.iter() {
                            let idle = now.duration_since(*w.last_used.lock().await);
                            let busy = !w.pending.lock().await.is_empty();
                            if !w.is_alive() || (!busy && idle >= WORKER_IDLE_TIMEOUT) {
                                remove_keys.push(k.clone());
                            }
                        }
                        for k in remove_keys {
                            if let Some(w) = map.remove(&k) {
                                stale.push(w);
                            }
                        }
                    }
                    for w in stale {
                        w.shutdown().await;
                    }
                }
            });
        }
    }

    pub async fn evict(&self, name: &str) {
        let worker = self.workers.lock().await.remove(name);
        if let Some(w) = worker {
            w.shutdown().await;
        }
    }

    async fn get_or_spawn(&self, item: &Instance) -> Result<Arc<WorkerHandle>, &'static str> {
        self.ensure_reaper();
        let mut map = self.workers.lock().await;
        if let Some(existing) = map.get(&item.name) {
            if existing.is_alive() {
                existing.touch().await;
                return Ok(Arc::clone(existing));
            }
            let old = map.remove(&item.name).unwrap();
            old.shutdown().await;
        }
        let mut child = item
            .project_command()
            .spawn()
            .map_err(|_| "无法启动项目服务")?;
        let Some(stdin) = child.stdin.take() else {
            let _ = child.kill().await;
            return Err("项目服务通道异常");
        };
        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill().await;
            return Err("项目服务通道异常");
        };
        let pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let alive = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let last_used = Arc::new(Mutex::new(Instant::now()));
        let pending_r = Arc::clone(&pending);
        let alive_r = Arc::clone(&alive);
        let last_used_r = Arc::clone(&last_used);
        let reader_task = tokio::spawn(async move {
            let mut reader = BufReader::new(stdout);
            let limit = MAX_PROJECT_OUTPUT + 1024;
            loop {
                match read_bounded_line(&mut reader, limit).await {
                    Ok(Some(buf)) => {
                        *last_used_r.lock().await = Instant::now();
                        if let Ok(env) = serde_json::from_slice::<ProjectEnvelopeRes>(&buf)
                            && let Some(tx) = pending_r.lock().await.remove(&env.id)
                        {
                            let _ = tx.send(env.res);
                        }
                    }
                    Ok(None) | Err(()) => break,
                }
            }
            alive_r.store(false, Ordering::SeqCst);
            pending_r.lock().await.clear();
        });
        let worker = Arc::new(WorkerHandle {
            stdin: Arc::new(Mutex::new(stdin)),
            pending,
            child: Arc::new(Mutex::new(child)),
            alive,
            last_used,
            reader_task,
        });
        map.insert(item.name.clone(), Arc::clone(&worker));
        Ok(worker)
    }

    async fn exchange(
        &self,
        app: &App,
        session: &str,
        item: &Instance,
        req: ProjectRequest,
    ) -> crate::Api<Value> {
        let worker = self.get_or_spawn(item).await.map_err(conflict)?;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let mut line = serde_json::to_vec(&ProjectEnvelopeReq { id, req })
            .map_err(|_| conflict("项目请求序列化失败"))?;
        line.push(b'\n');

        let (tx, rx) = oneshot::channel();
        worker.pending.lock().await.insert(id, tx);

        // Hold auth_gate read lock while writing the request so logout cuts off immediately.
        let write_res = {
            let _read = app.auth_gate.read().await;
            if !app.session_live(session) {
                worker.pending.lock().await.remove(&id);
                return Err((StatusCode::UNAUTHORIZED, "请重新登录"));
            }
            let stdin = Arc::clone(&worker.stdin);
            timeout(REQUEST_WRITE_TIMEOUT, async move {
                let mut w = stdin.lock().await;
                w.write_all(&line).await?;
                w.flush().await
            })
            .await
        };
        if !matches!(write_res, Ok(Ok(()))) {
            worker.pending.lock().await.remove(&id);
            self.evict(&item.name).await;
            return Err(conflict("项目服务通信失败"));
        }

        match timeout(EXCHANGE_TIMEOUT, rx).await {
            Ok(Ok(val)) => Ok(val),
            Ok(Err(_)) => {
                self.evict(&item.name).await;
                Err(conflict("项目服务连接已断开"))
            }
            Err(_) => {
                worker.pending.lock().await.remove(&id);
                Err(conflict("项目服务响应超时"))
            }
        }
    }
}

fn business_error(message: &'static str) -> Response {
    Json(json!({"ok": false, "code": "invalid_request", "message": message})).into_response()
}

fn normalize_response(value: Value) -> Result<Value, &'static str> {
    let obj = value.as_object().ok_or("项目服务返回无效响应")?;
    match obj.get("ok") {
        Some(Value::Bool(true)) => Ok(value),
        Some(Value::Bool(false)) => {
            let code = obj
                .get("code")
                .and_then(Value::as_str)
                .ok_or("项目服务返回无效响应")?;
            let message = obj
                .get("message")
                .and_then(Value::as_str)
                .ok_or("项目服务返回无效响应")?;
            Ok(json!({"ok": false, "code": code, "message": message}))
        }
        _ => Err("项目服务返回无效响应"),
    }
}

pub async fn handle(
    State(app): State<App>,
    Path(name): Path<String>,
    request: Request,
) -> Response {
    let Some(session) = bearer(request.headers()).map(str::to_string) else {
        return (StatusCode::UNAUTHORIZED, "请重新登录").into_response();
    };
    let Ok(_permit) = app.projects.permits.try_acquire() else {
        return (StatusCode::TOO_MANY_REQUESTS, "项目请求过于频繁").into_response();
    };
    let body = match to_bytes(request.into_body(), MAX_PROJECT_BODY).await {
        Ok(bytes) => bytes,
        Err(_) => return (StatusCode::PAYLOAD_TOO_LARGE, "请求内容过大").into_response(),
    };
    let parsed = match ProjectRequest::parse(&body) {
        Ok(req) => req,
        Err(msg) => return business_error(msg),
    };
    let item = match Instance::load(&name) {
        Ok(i) => i,
        Err(msg) => return conflict(msg).into_response(),
    };
    let status = match compose::running().await {
        Ok(lines) => compose::status(&item, &lines).await,
        Err(_) => "unknown",
    };
    if status != "ready" {
        return conflict("实例未就绪").into_response();
    }
    let raw = match app.projects.exchange(&app, &session, &item, parsed).await {
        Ok(v) => v,
        Err(e) => return e.into_response(),
    };
    match normalize_response(raw) {
        Ok(v) => Json(v).into_response(),
        Err(msg) => conflict(msg).into_response(),
    }
}
