//! Unified orchestration CLI subcommands (replaces duplicated mac/ & windows/ logic).

use crate::{
    compose, env_file,
    instance::{self, Instance, NewInstance},
};
use serde_json::json;
use std::path::Path;

fn select_targets(arg: Option<&str>) -> Result<Vec<Instance>, &'static str> {
    match arg {
        Some("--all") => {
            let list = instance::discover()?;
            if list.is_empty() {
                return Err("还没有任何实例");
            }
            Ok(list)
        }
        Some(name) => Ok(vec![Instance::load(name)?]),
        None => {
            let list = instance::discover()?;
            if list.is_empty() {
                return Err("还没有任何实例");
            }
            if list.iter().any(|i| i.name == "default") {
                Ok(vec![Instance::load("default")?])
            } else {
                Ok(vec![list.into_iter().next().unwrap()])
            }
        }
    }
}

pub async fn run(args: &[String]) -> Result<i32, Box<dyn std::error::Error>> {
    match args[0].as_str() {
        "init-default" => {
            instance::ensure_default_setup().map_err(|e| e.to_string())?;
            Ok(0)
        }
        "_list-dirs" => Ok(crate::host_fs::run_list_dirs_cli(&args[1..])),
        "list" => {
            let json_mode = args.iter().any(|a| a == "--json");
            let list = instance::discover().map_err(|e| e.to_string())?;
            let running = compose::running().await.ok();
            if json_mode {
                let mut rows = Vec::new();
                for item in list {
                    let status = match &running {
                        Some(lines) => compose::status(&item, lines).await,
                        None => "unknown",
                    };
                    rows.push(json!({
                        "name": item.name,
                        "port": item.port,
                        "volume": item.volume,
                        "status": status,
                    }));
                }
                println!("{}", serde_json::to_string(&rows)?);
            } else {
                for item in list {
                    let status = match &running {
                        Some(lines) => compose::status(&item, lines).await,
                        None => "unknown",
                    };
                    println!("{}\thttp://127.0.0.1:{}\t{}", item.name, item.port, status);
                }
            }
            Ok(0)
        }
        "start" => {
            let name = args[1..].iter().find(|a| !a.starts_with("--")).map(String::as_str);
            let all = args[1..].iter().any(|a| a == "--all");
            let targets = select_targets(if all { Some("--all") } else { name })
                .map_err(|e| e.to_string())?;
            for item in targets {
                item.start().await.map_err(|e| e.to_string())?;
                println!("已就绪：{} http://127.0.0.1:{}", item.name, item.port);
            }
            Ok(0)
        }
        "stop" => {
            let name = args[1..].iter().find(|a| !a.starts_with("--")).map(String::as_str);
            let all = args[1..].iter().any(|a| a == "--all");
            let targets = select_targets(if all { Some("--all") } else { name })
                .map_err(|e| e.to_string())?;
            for item in targets {
                item.stop().await.map_err(|e| e.to_string())?;
                println!("已停止：{}", item.name);
            }
            Ok(0)
        }
        "new" => {
            if args.len() < 2 {
                return Err("用法：goldcage-server new <name> --host <host> --socks <port> [--http <port>]".into());
            }
            let name = args[1].clone();
            let mut host = "host.docker.internal".to_string();
            let mut socks: u16 = 0;
            let mut http: Option<u16> = None;
            let mut i = 2;
            while i < args.len() {
                match args[i].as_str() {
                    "--host" if i + 1 < args.len() => {
                        host = args[i + 1].clone();
                        i += 2;
                    }
                    "--socks" if i + 1 < args.len() => {
                        socks = args[i + 1].parse()?;
                        i += 2;
                    }
                    "--http" if i + 1 < args.len() => {
                        http = Some(args[i + 1].parse()?);
                        i += 2;
                    }
                    other => return Err(format!("未知参数：{other}").into()),
                }
            }
            NewInstance {
                name: name.clone(),
                host,
                socks,
                http,
            }
            .create()
            .await
            .map_err(|e| e.to_string())?;
            let created = Instance::load(&name).map_err(|e| e.to_string())?;
            println!(
                "已创建实例 {}：端口 {}，数据卷 {}",
                created.name, created.port, created.volume
            );
            Ok(0)
        }
        "config" => {
            let mut name: Option<String> = None;
            let mut data_dir: Option<String> = None;
            let mut proxy: Option<String> = None;
            let mut build_http: Option<u16> = None;
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--data-dir" if i + 1 < args.len() => {
                        data_dir = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--proxy" if i + 1 < args.len() => {
                        proxy = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--build-http" if i + 1 < args.len() => {
                        build_http = Some(args[i + 1].parse()?);
                        i += 2;
                    }
                    s if !s.starts_with("--") && name.is_none() => {
                        name = Some(s.to_string());
                        i += 1;
                    }
                    other => return Err(format!("未知参数：{other}").into()),
                }
            }
            let item = Instance::load(name.as_deref().unwrap_or("default"))
                .map_err(|e| e.to_string())?;
            if let Some(dir) = data_dir {
                let val = if dir == "-" { "" } else { dir.as_str() };
                env_file::set(&item.env, "DATA_DIR", val).map_err(|e| e.to_string())?;
            }
            if let Some(p) = proxy {
                let (h, port_s) = match p.rsplit_once(':') {
                    Some((h, ps)) => {
                        let h = if matches!(h, "localhost" | "127.0.0.1") {
                            "host.docker.internal"
                        } else {
                            h
                        };
                        (h, ps)
                    }
                    None => ("host.docker.internal", p.as_str()),
                };
                let port: u16 = port_s.parse()?;
                instance::proxy_set(&item.proxy, h, port).map_err(|e| e.to_string())?;
                let http_port = build_http.unwrap_or(port);
                env_file::set(&item.env, "PROXY_URL", &format!("http://{h}:{http_port}"))
                    .map_err(|e| e.to_string())?;
            }
            println!("已更新实例配置：{}", item.name);
            Ok(0)
        }
        "plan" => {
            let item = Instance::load(args.get(1).map(String::as_str).unwrap_or("default"))
                .map_err(|e| e.to_string())?;
            let p = item.plan_info().await.map_err(|e| e.to_string())?;
            println!("{}\t{}\t{}\t{}", p.image, p.port, p.storage, p.source);
            Ok(0)
        }
        "rebuild" => {
            let check_only = args[1..].iter().any(|a| a == "--check");
            let name = args[1..].iter().find(|a| !a.starts_with("--")).map(String::as_str);
            let item = Instance::load(name.unwrap_or("default")).map_err(|e| e.to_string())?;
            item.rebuild(check_only).await.map_err(|e| e.to_string())?;
            Ok(0)
        }
        "logs" => {
            let item = Instance::load(args.get(1).map(String::as_str).unwrap_or("default"))
                .map_err(|e| e.to_string())?;
            print!("{}", item.logs().await.map_err(|e| e.to_string())?);
            Ok(0)
        }
        "check" => {
            let item = Instance::load(args.get(1).map(String::as_str).unwrap_or("default"))
                .map_err(|e| e.to_string())?;
            Ok(item.exec_box_cmd("box-check").await.map_err(|e| e.to_string())?)
        }
        "update" => {
            let item = Instance::load(args.get(1).map(String::as_str).unwrap_or("default"))
                .map_err(|e| e.to_string())?;
            Ok(item.exec_box_cmd("box-update").await.map_err(|e| e.to_string())?)
        }
        "env" => {
            match args.get(1).map(String::as_str) {
                Some("get") if args.len() == 4 => {
                    let text = std::fs::read_to_string(&args[2])?;
                    println!("{}", env_file::get(&text, &args[3]));
                    Ok(0)
                }
                Some("set") if args.len() == 5 => {
                    env_file::set(Path::new(&args[2]), &args[3], &args[4])
                        .map_err(|e| e.to_string())?;
                    Ok(0)
                }
                _ => Err("用法：goldcage-server env <get <file> <key> | set <file> <key> <val>>".into()),
            }
        }
        "proxy" => match args.get(1).map(String::as_str) {
            Some("get") if args.len() == 3 => {
                println!("{}", instance::proxy_get(Path::new(&args[2])).map_err(|e| e.to_string())?);
                Ok(0)
            }
            Some("set") if args.len() == 5 => {
                let port: u16 = args[4].parse()?;
                instance::proxy_set(Path::new(&args[2]), &args[3], port)
                    .map_err(|e| e.to_string())?;
                Ok(0)
            }
            _ => Err("用法：goldcage-server proxy <get <file> | set <file> <host> <port>>".into()),
        },
        "reset-password" => {
            let path = crate::auth::default_auth_path();
            if crate::auth::reset_auth_file(&path).map_err(|e| e.to_string())? {
                println!("已清除密码文件：{}，下次访问浏览器时可重新设置密码。", path.display());
            } else {
                println!("尚未设置密码文件：{}。", path.display());
            }
            Ok(0)
        }
        other => Err(format!("未知子命令：{other}").into()),
    }
}
