pub mod chat;
pub mod project;
pub mod terminal;
pub mod ws;

use crate::{
    Api, App,
    auth::AuthStore,
    compose,
    instance::{self, Instance, NewInstance},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Request, State},
    http::{HeaderMap, StatusCode, header},
    middleware::{self, Next},
    response::Response,
    routing::{get, post},
};
use goldcage_protocol::MAX_PROJECT_BODY;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    env,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tower_http::services::ServeDir;

pub struct Server {
    auth: AuthStore,
    sessions: Mutex<HashMap<String, Instant>>,
    writer: Arc<tokio::sync::Mutex<()>>,
    jobs: Mutex<HashMap<String, &'static str>>,
    pub auth_gate: tokio::sync::RwLock<()>,
    pub ws_permits: ws::WsPermits,
    pub projects: project::ProjectPool,
}

impl Server {
    pub fn session_live(&self, id: &str) -> bool {
        self.sessions
            .lock()
            .unwrap()
            .get(id)
            .is_some_and(|expiry| *expiry > Instant::now())
    }
}

pub fn token() -> String {
    format!(
        "{:032x}{:032x}",
        rand::random::<u128>(),
        rand::random::<u128>()
    )
}

fn issue_session(app: &Server) -> String {
    let id = token();
    let mut sessions = app.sessions.lock().unwrap();
    sessions.retain(|_, expiry| *expiry > Instant::now());
    if sessions.len() >= 32 {
        let oldest = sessions
            .iter()
            .min_by_key(|(_, expiry)| **expiry)
            .unwrap()
            .0
            .clone();
        sessions.remove(&oldest);
    }
    sessions.insert(id.clone(), Instant::now() + Duration::from_secs(12 * 3600));
    id
}

#[derive(Deserialize)]
struct Login {
    #[serde(alias = "key")]
    password: String,
}

#[derive(Deserialize)]
struct SetupPassword {
    password: String,
}

async fn auth_status(State(app): State<App>) -> Json<Value> {
    Json(json!({ "initialized": app.auth.is_initialized() }))
}

async fn auth_setup(
    State(app): State<App>,
    Json(input): Json<SetupPassword>,
) -> Api<(StatusCode, Json<Value>)> {
    app.auth.setup_password(&input.password)?;
    let id = issue_session(&app);
    Ok((StatusCode::CREATED, Json(json!({ "session": id }))))
}

async fn login(State(app): State<App>, Json(input): Json<Login>) -> Api<Json<Value>> {
    if let Err(err) = app.auth.verify(&input.password) {
        if err.0 == StatusCode::UNAUTHORIZED {
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        return Err(err);
    }
    let id = issue_session(&app);
    Ok(Json(json!({ "session": id })))
}

pub fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
}

async fn authorize(State(app): State<App>, req: Request, next: Next) -> Api<Response> {
    let valid = bearer(req.headers()).is_some_and(|id| app.session_live(id));
    if !valid {
        return Err((StatusCode::UNAUTHORIZED, "请重新登录"));
    }
    Ok(next.run(req).await)
}

async fn logout(State(app): State<App>, headers: HeaderMap) -> StatusCode {
    let id = bearer(&headers).map(str::to_string);
    let _gate = app.auth_gate.write().await;
    if let Some(id) = id {
        app.sessions.lock().unwrap().remove(&id);
    }
    StatusCode::NO_CONTENT
}

fn valid_host(host: &str) -> bool {
    let (name, port) = match host.split_once(':') {
        Some((name, port)) => (name, Some(port)),
        None => (host, None),
    };
    matches!(name, "127.0.0.1" | "localhost")
        && port.is_none_or(|port| {
            !port.is_empty()
                && port.len() <= 5
                && !port.starts_with('0')
                && port.bytes().all(|b| b.is_ascii_digit())
                && port.parse::<u16>().is_ok()
        })
}

pub fn checked_host(headers: &HeaderMap, require_origin: bool) -> Option<&str> {
    let host = headers
        .get(header::HOST)?
        .to_str()
        .ok()
        .filter(|host| valid_host(host))?;
    match headers.get(header::ORIGIN) {
        Some(origin) if origin.to_str().ok() != Some(format!("http://{host}").as_str()) => None,
        None if require_origin => None,
        _ => Some(host),
    }
}

async fn guard(req: Request, next: Next) -> Api<Response> {
    let Some(host) = checked_host(req.headers(), false).map(str::to_string) else {
        return Err((StatusCode::FORBIDDEN, "请通过本机地址访问"));
    };
    let mut res = next.run(req).await;
    let csp = format!(
        "default-src 'self'; connect-src 'self' ws://{host}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    );
    for (key, value) in [
        ("cache-control", "no-store"),
        ("x-content-type-options", "nosniff"),
        ("referrer-policy", "no-referrer"),
        ("content-security-policy", csp.as_str()),
    ] {
        res.headers_mut().insert(key, value.parse().unwrap());
    }
    Ok(res)
}

pub fn conflict(msg: &'static str) -> (StatusCode, &'static str) {
    (StatusCode::CONFLICT, msg)
}

async fn list(State(app): State<App>) -> Api<Json<Value>> {
    let instances = instance::discover().map_err(conflict)?;
    let running = compose::running().await;
    let mut rows = Vec::new();
    for item in instances {
        let status = match &running {
            Ok(lines) => compose::status(&item, lines).await,
            Err(_) => "unknown",
        };
        let job = app.jobs.lock().unwrap().get(&item.name).copied();
        rows.push(json!({"name": item.name, "port": item.port, "status": status, "job": job}));
    }
    Ok(Json(json!({
        "instances": rows,
        "dockerError": running.err(),
        "platform": env::var("GOLDCAGE_HOST_PLATFORM")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| env::consts::OS.to_string()),
    })))
}

async fn create(State(app): State<App>, Json(input): Json<NewInstance>) -> Api<StatusCode> {
    let _lock = app
        .writer
        .try_lock()
        .map_err(|_| conflict("另一项变更正在进行，请稍后重试"))?;
    input.create().await.map_err(conflict)?;
    Ok(StatusCode::CREATED)
}

async fn action(
    State(app): State<App>,
    Path((name, op)): Path<(String, String)>,
) -> Api<StatusCode> {
    let lock = app
        .writer
        .clone()
        .try_lock_owned()
        .map_err(|_| conflict("另一项变更正在进行，请稍后重试"))?;
    let item = Instance::load(&name).map_err(conflict)?;
    let label = match op.as_str() {
        "start" => "starting",
        "stop" => "stopping",
        _ => return Err((StatusCode::NOT_FOUND, "操作不存在")),
    };
    app.jobs.lock().unwrap().insert(name.clone(), label);
    let app_task = Arc::clone(&app);
    tokio::spawn(async move {
        let _lock = lock;
        let result = if op == "start" {
            item.start().await
        } else {
            app_task.projects.evict(&name).await;
            item.stop().await
        };
        let mut jobs = app_task.jobs.lock().unwrap();
        match result {
            Ok(()) => {
                jobs.remove(&name);
            }
            Err(msg) => {
                jobs.insert(name, msg);
            }
        }
    });
    Ok(StatusCode::ACCEPTED)
}

async fn logs(Path(name): Path<String>) -> Api<String> {
    Instance::load(&name)
        .map_err(conflict)?
        .logs()
        .await
        .map_err(conflict)
}

pub fn router(auth: AuthStore) -> Router {
    let app = Arc::new(Server {
        auth,
        sessions: Mutex::default(),
        writer: Arc::default(),
        jobs: Mutex::default(),
        auth_gate: tokio::sync::RwLock::new(()),
        ws_permits: ws::WsPermits::new(),
        projects: project::ProjectPool::new(),
    });
    Router::new()
        .route("/api/logout", post(logout))
        .route("/api/instances", get(list).post(create))
        .route("/api/instances/{name}/logs", get(logs))
        .route(
            "/api/instances/{name}/project",
            post(project::handle).layer(DefaultBodyLimit::max(MAX_PROJECT_BODY)),
        )
        .route("/api/instances/{name}/{op}", post(action))
        .route_layer(middleware::from_fn_with_state(app.clone(), authorize))
        .route("/api/auth/status", get(auth_status))
        .route("/api/auth/setup", post(auth_setup))
        .route("/api/login", post(login))
        .route("/api/instances/{name}/terminal", get(terminal::ws_handler))
        .route("/api/instances/{name}/chat", get(chat::ws_handler))
        .fallback_service(ServeDir::new("web/dist"))
        .layer(DefaultBodyLimit::max(4096))
        .layer(middleware::from_fn(guard))
        .with_state(app)
}
