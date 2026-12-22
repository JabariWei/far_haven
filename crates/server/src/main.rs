mod auth;
mod cli;
mod compose;
mod env_file;
mod host_fs;
mod http;
mod instance;

use axum::http::StatusCode;
use std::{env, path::Path as FsPath, sync::Arc};

pub(crate) type Result<T> = std::result::Result<T, &'static str>;
pub(crate) type Api<T> = std::result::Result<T, (StatusCode, &'static str)>;
pub(crate) type App = Arc<http::Server>;

#[tokio::main]
async fn main() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = env::args().skip(1).collect();
    if let Some(first) = args.first().map(String::as_str) {
        if first == "--generate-token" {
            println!("{}", http::token());
            return Ok(());
        }
        if first != "serve" {
            let code = cli::run(&args).await?;
            std::process::exit(code);
        }
    }

    for file in [
        "compose.yaml",
        "web/dist/index.html",
        "proxy/sing-box.json.example",
    ] {
        if !FsPath::new(file).is_file() {
            return Err(format!("缺少 {file}，请构建 Web 面板并从项目根目录启动").into());
        }
    }
    let env_token = env::var("GOLDCAGE_TOKEN").ok().filter(|s| !s.is_empty());
    let auth_path = auth::default_auth_path();
    let auth = auth::AuthStore::load(auth_path, env_token)?;
    let port: u16 = env::var("GOLDCAGE_PORT")
        .unwrap_or_else(|_| "8787".into())
        .parse()?;
    let host: std::net::IpAddr = env::var("GOLDCAGE_HOST")
        .ok()
        .filter(|s| !s.is_empty())
        .map(|s| s.parse())
        .transpose()?
        .unwrap_or_else(|| std::net::Ipv4Addr::LOCALHOST.into());
    let listener = tokio::net::TcpListener::bind((host, port)).await?;
    println!("FarHaven（远栖） · http://{}", listener.local_addr()?);
    if !auth.is_initialized() {
        println!("首次访问请在浏览器中设置登录密码。");
    }
    axum::serve(listener, http::router(auth)).await?;
    Ok(())
}
