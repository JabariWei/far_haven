use crate::{
    Result,
    instance::{Instance, discover},
};
use serde::Serialize;
use serde_json::Value;
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    process::Command,
    time::timeout,
};

pub struct PlanInfo {
    pub image: String,
    pub port: u16,
    pub storage: &'static str,
    pub source: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveCodeMount {
    pub enabled: bool,
    pub host_path: String,
    pub read_only: bool,
}

pub(crate) fn agent_bin() -> String {
    env::var("GOLDCAGE_AGENT_BIN")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/usr/local/bin/goldcage-agent".to_string())
}

pub(crate) fn docker() -> Command {
    let mut cmd = Command::new("docker");
    cmd.kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    for key in [
        "GOLDCAGE_TOKEN",
        "GOLDCAGE_AGENT_BIN",
        "ALLOW_HOSTRUN_SSH",
        "EXPECTED_EGRESS_IPV4",
        "BLOCKED_EGRESS_COUNTRIES",
        "ALLOWED_EGRESS_COUNTRIES",
        "COMPOSE_FILE",
        "COMPOSE_PROJECT_NAME",
        "COMPOSE_ENV_FILES",
        "BOX_HOSTNAME",
        "DATA_VOLUME",
        "DATA_DIR",
        "DESKTOP_PORT",
        "SINGBOX_CONFIG",
        "PROXY_URL",
        "DESKTOP_IMAGE",
        "SKILLS_DIR",
        "DESKTOP_DIR",
        "DOWNLOADS_DIR",
        "CODE_DIR",
        "CODE_DIR_MODE",
        "LICENSE_KEY",
        "MEM_LIMIT",
        "UI_TITLE",
        "BOX_SCALE",
        "SELKIES_USE_CSS_SCALING",
    ] {
        cmd.env_remove(key);
    }
    cmd
}

async fn capture(cmd: &mut Command, limit: u64, failure: &'static str) -> Result<String> {
    let mut child = cmd
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| "无法执行 Docker，请检查安装和 PATH")?;
    let stdout = child.stdout.take().unwrap();
    timeout(Duration::from_secs(20), async {
        let mut buf = Vec::new();
        stdout
            .take(limit + 1)
            .read_to_end(&mut buf)
            .await
            .map_err(|_| failure)?;
        if buf.len() as u64 > limit {
            return Err("Docker 输出过大，请在服务器上检查");
        }
        if !child.wait().await.map_err(|_| failure)?.success() {
            return Err(failure);
        }
        Ok(String::from_utf8_lossy(&buf).into_owned())
    })
    .await
    .map_err(|_| "Docker 命令超时")?
}

async fn exit(cmd: &mut Command, seconds: u64) -> Result<i32> {
    timeout(
        Duration::from_secs(seconds),
        cmd.stdout(Stdio::null()).status(),
    )
    .await
    .map_err(|_| "Docker 操作超时，请检查服务器")?
    .map_err(|_| "无法执行 Docker")?
    .code()
    .ok_or("Docker 操作被中断")
}

pub async fn ensure_unused(project: &str, volume: &str) -> Result<()> {
    let filter = format!("label=com.docker.compose.project={project}");
    if !capture(
        docker().args(["ps", "-aq", "--filter", &filter]),
        65536,
        "检查容器失败",
    )
    .await?
    .trim()
    .is_empty()
    {
        return Err("Docker 中已存在同名项目");
    }
    if capture(
        docker().args(["volume", "ls", "-q"]),
        1048576,
        "无法检查已有数据卷",
    )
    .await?
    .lines()
    .any(|v| v == volume)
    {
        return Err("Docker 中已存在同名数据卷");
    }
    Ok(())
}

pub async fn running() -> Result<String> {
    let format = concat!(
        "{{.Label \"com.docker.compose.project\"}}\t",
        "{{.Label \"com.docker.compose.service\"}}\t{{.Ports}}\t",
        "{{.Label \"io.goldcage.egress\"}}\t{{.Status}}"
    );
    capture(
        docker().args([
            "ps",
            "--filter",
            "label=com.docker.compose.project",
            "--format",
            format,
        ]),
        1048576,
        "无法连接 Docker，请检查服务和当前用户权限",
    )
    .await
}

pub(crate) fn in_container() -> bool {
    env::var("GOLDCAGE_IN_CONTAINER").ok().as_deref() == Some("1")
        || Path::new("/.dockerenv").exists()
}

pub(crate) fn probe_host() -> String {
    if let Some(host) = env::var("GOLDCAGE_PROBE_HOST").ok().filter(|s| !s.is_empty()) {
        return host;
    }
    if in_container() {
        "host.docker.internal".to_string()
    } else {
        "127.0.0.1".to_string()
    }
}

pub(crate) fn parse_published_ports(text: &str) -> std::collections::HashSet<u16> {
    let mut out = std::collections::HashSet::new();
    for entry in text.split(|c| c == ',' || c == '\n') {
        let Some((left, _)) = entry.trim().split_once("->") else {
            continue;
        };
        let Some(port) = left.rsplit(':').next() else {
            continue;
        };
        let port = port.split('-').next().unwrap_or(port);
        if let Ok(p) = port.parse::<u16>() {
            out.insert(p);
        }
    }
    out
}

pub(crate) async fn published_host_ports() -> std::collections::HashSet<u16> {
    capture(
        docker().args(["ps", "-a", "--format", "{{.Ports}}"]),
        1048576,
        "无法读取端口占用",
    )
    .await
    .map(|text| parse_published_ports(&text))
    .unwrap_or_default()
}

async fn responds_in_desktop(project: &str) -> bool {
    let filter = format!("label=com.docker.compose.project={project}");
    let Ok(ids) = capture(
        docker().args([
            "ps",
            "-q",
            "--filter",
            &filter,
            "--filter",
            "label=com.docker.compose.service=desktop",
        ]),
        4096,
        "检查桌面容器失败",
    )
    .await
    else {
        return false;
    };
    let Some(cid) = ids.split_whitespace().next() else {
        return false;
    };
    exit(
        docker().args([
            "exec",
            cid,
            "curl",
            "-fsS",
            "-o",
            "/dev/null",
            "--max-time",
            "2",
            "http://127.0.0.1:3000/",
        ]),
        6,
    )
    .await
    .is_ok_and(|code| code == 0)
}

async fn responds(project: &str, port: u16) -> bool {
    if responds_host(port).await {
        return true;
    }
    in_container() && responds_in_desktop(project).await
}

async fn responds_host(port: u16) -> bool {
    let host = probe_host();
    let probe = async {
        let mut stream = TcpStream::connect((host.as_str(), port)).await?;
        stream
            .write_all(b"GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
            .await?;
        let mut line = [0; 12];
        stream.read_exact(&mut line).await?;
        Ok::<_, std::io::Error>(
            line.starts_with(b"HTTP/1.")
                && line[8..10] == *b" 2"
                && line[10..].iter().all(u8::is_ascii_digit),
        )
    };
    matches!(timeout(Duration::from_secs(2), probe).await, Ok(Ok(true)))
}

pub async fn status(item: &Instance, lines: &str) -> &'static str {
    let (mut desktop, mut net, mut mapped, mut guarded) = (false, false, false, false);
    let addr = format!("127.0.0.1:{}->3000/tcp", item.port);
    for row in lines.lines() {
        let mut parts = row.split('\t');
        if parts.next() != Some(item.project.as_str()) {
            continue;
        }
        match parts.next() {
            Some("net") => {
                net = true;
                mapped = parts
                    .next()
                    .unwrap_or("")
                    .split(',')
                    .any(|s| s.trim() == addr);
                guarded = parts.next() == Some("guard-v2")
                    && parts.next().is_some_and(|s| s.contains("(healthy)"));
            }
            Some("desktop") => desktop = true,
            _ => (),
        }
    }
    match (net, desktop, mapped) {
        (false, false, _) => "stopped",
        (true, true, true) if guarded && responds(&item.project, item.port).await => "ready",
        _ => "partial",
    }
}

fn validate_plan(item: &Instance, config: &Value) -> Result<PlanInfo> {
    let net = &config["services"]["net"];
    let desktop = &config["services"]["desktop"];
    if net["network_mode"] == "host"
        || !net["entrypoint"].is_null()
        || net["environment"]["SSL_CERT_FILE"].is_string()
        || net["environment"]["SSL_CERT_DIR"].is_string()
        || net["healthcheck"]["test"]
            != serde_json::json!(["CMD", "/usr/local/bin/gateway", "health"])
        || net["healthcheck"]["disable"] == true
        || desktop["depends_on"]["net"]["condition"] != "service_healthy"
        || desktop["depends_on"]["net"]["required"] == false
        || desktop["privileged"] == true
        || !desktop["cap_drop"]
            .as_array()
            .is_some_and(|caps| caps.iter().any(|cap| cap == "NET_RAW" || cap == "ALL"))
        || desktop["cap_add"]
            .as_array()
            .is_some_and(|caps| !caps.is_empty())
    {
        return Err("编排缺少网关断流保护或桌面权限过高，请检查覆盖文件");
    }
    let Some([port]) = net["ports"].as_array().map(Vec::as_slice) else {
        return Err("网关只能发布一个桌面端口");
    };
    let published = &port["published"];
    if port["host_ip"] != "127.0.0.1"
        || port["target"] != 3000
        || port["protocol"].as_str().unwrap_or("tcp") != "tcp"
        || !(published == item.port || published == &item.port.to_string())
        || desktop["network_mode"] != "service:net"
    {
        return Err("编排中的网络或回环端口与实例不一致");
    }
    let mut mounts = desktop["volumes"]
        .as_array()
        .ok_or("缺少桌面挂载")?
        .iter()
        .filter(|v| v["target"] == "/config");
    let mount = mounts.next().ok_or("缺少 /config 挂载")?;
    if mounts.next().is_some() {
        return Err("/config 挂载不唯一");
    }
    let raw_source = mount["source"].as_str().ok_or("无法解析挂载源")?;
    let (storage, source) = if item.data_dir.is_empty() {
        let volume = &config["volumes"][raw_source];
        if mount["type"] != "volume"
            || volume["name"] != item.volume
            || volume["external"] != true
            || item.volume.starts_with('-')
            || !item
                .volume
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
        {
            return Err("合并后的数据卷不是实例指定的外部卷");
        }
        ("volume", item.volume.clone())
    } else {
        if mount["type"] != "bind"
            || !Path::new(raw_source).is_dir()
            || fs::canonicalize(raw_source).ok() != fs::canonicalize(&item.data_dir).ok()
        {
            return Err("数据目录不存在或与编排不一致");
        }
        ("bind", item.data_dir.clone())
    };
    let image = desktop["image"]
        .as_str()
        .filter(|s| !s.is_empty() && !s.starts_with('-'))
        .map(str::to_string)
        .ok_or("桌面镜像无效")?;
    Ok(PlanInfo {
        image,
        port: item.port,
        storage,
        source,
    })
}

struct RebuildLock;

impl Drop for RebuildLock {
    fn drop(&mut self) {
        let _ = fs::remove_dir(".goldcage-rebuild.lock");
    }
}

impl Instance {
    pub(crate) fn dc(&self) -> Command {
        let mut cmd = docker();
        cmd.args(["compose", "-p", &self.project, "--env-file"])
            .arg(&self.env)
            .args(["-f", "compose.yaml"]);
        for file in [
            "compose.override.yaml",
            "compose.override.yml",
            "docker-compose.override.yaml",
            "docker-compose.override.yml",
        ] {
            if Path::new(file).is_file() {
                cmd.args(["-f", file]);
                break;
            }
        }
        cmd
    }

    pub async fn plan_info(&self) -> Result<PlanInfo> {
        let raw = capture(
            self.dc().args(["config", "--format", "json"]),
            2_097_152,
            "无法解析 Compose 编排，请检查 .env、BOX_HOSTNAME 和覆盖文件",
        )
        .await?;
        validate_plan(
            self,
            &serde_json::from_str(&raw).map_err(|_| "编排 JSON 无效")?,
        )
    }

    pub async fn plan(&self) -> Result<String> {
        Ok(self.plan_info().await?.image)
    }

    async fn check_dmi_flag(&self, image: &str) -> Result<bool> {
        match exit(
            docker().args([
                "run",
                "--rm",
                "--network",
                "none",
                "--pull",
                "never",
                "--entrypoint",
                "test",
                image,
                "-d",
                "/sys/devices/virtual/dmi/id",
            ]),
            30,
        )
        .await?
        {
            0 => Ok(true),
            1 => Ok(false),
            _ => Err("无法检查 DMI 挂载条件"),
        }
    }

    pub async fn start(&self) -> Result<()> {
        if !self.proxy.is_file() {
            return Err("找不到实例代理配置");
        }
        for other in discover()? {
            if other.name == self.name {
                continue;
            }
            if other.port == self.port {
                return Err("端口与其他实例冲突");
            }
            if self.data_dir.is_empty() && other.data_dir.is_empty() && other.volume == self.volume
            {
                return Err("数据卷与其他实例冲突");
            }
            if !self.data_dir.is_empty()
                && !other.data_dir.is_empty()
                && fs::canonicalize(&self.data_dir).ok() == fs::canonicalize(&other.data_dir).ok()
            {
                return Err("数据目录与其他实例冲突");
            }
        }
        let image = self.plan().await?;
        if exit(docker().args(["image", "inspect", &image]), 20).await? != 0
            && exit(self.dc().args(["build", "desktop"]), 3600).await? != 0
        {
            return Err("镜像构建失败，请检查构建代理和服务器磁盘空间");
        }
        let mut dc = self.dc();
        if self.check_dmi_flag(&image).await? {
            dc.args(["-f", "compose.dmi.yaml"]);
        }
        if self.data_dir.is_empty()
            && exit(docker().args(["volume", "create", &self.volume]), 30).await? != 0
        {
            return Err("外部卷准备失败");
        }
        if exit(dc.args(["up", "-d", "net", "desktop"]), 600).await? != 0 {
            return Err("启动失败，请检查端口、镜像、TUN 设备和容器日志");
        }
        self.wait_ready().await
    }

    pub async fn wait_ready(&self) -> Result<()> {
        for _ in 0..100 {
            if status(self, &running().await?).await == "ready" {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
        Err("等待桌面超时，请检查 net 和 desktop 日志")
    }

    pub async fn stop(&self) -> Result<()> {
        match exit(self.dc().args(["stop", "desktop", "net"]), 120).await? {
            0 => Ok(()),
            _ => Err("停止失败，请检查 Docker 服务和实例配置"),
        }
    }

    pub async fn live_code_mount(&self) -> Option<LiveCodeMount> {
        let container = format!("{}-desktop-1", self.project);
        let fmt = r#"{{range .Mounts}}{{if eq .Destination "/workspace/code"}}{{.Type}}	{{if eq .Type "volume"}}{{.Name}}{{else}}{{.Source}}{{end}}	{{.RW}}{{end}}{{end}}"#;
        let raw = capture(
            docker().args(["inspect", "-f", fmt, &container]),
            4096,
            "无法读取当前挂载状态",
        )
        .await
        .ok()?;
        let line = raw.trim();
        if line.is_empty() {
            return None;
        }
        let mut parts = line.splitn(3, '\t');
        let kind = parts.next()?;
        let source = parts.next().unwrap_or("");
        let rw = parts.next().unwrap_or("true");
        match kind {
            "bind" => {
                let host_path = source
                    .strip_prefix("/host_mnt")
                    .unwrap_or(source)
                    .to_string();
                Some(LiveCodeMount {
                    enabled: true,
                    host_path,
                    read_only: rw != "true",
                })
            }
            "volume" => Some(LiveCodeMount {
                enabled: false,
                host_path: String::new(),
                read_only: false,
            }),
            _ => None,
        }
    }

    pub async fn remount_desktop(&self) -> Result<()> {
        let image = self.plan().await?;
        let lines = running().await?;
        let (mut net_healthy, mut desktop_running) = (false, false);
        for row in lines.lines() {
            let mut parts = row.split('\t');
            if parts.next() != Some(self.project.as_str()) {
                continue;
            }
            match parts.next() {
                Some("net") => {
                    let _ports = parts.next();
                    let guarded = parts.next() == Some("guard-v2");
                    let healthy = parts.next().is_some_and(|s| s.contains("(healthy)"));
                    net_healthy = guarded && healthy;
                }
                Some("desktop") => desktop_running = true,
                _ => (),
            }
        }
        if !net_healthy && !desktop_running {
            return Ok(());
        }
        if net_healthy {
            let mut dc = self.dc();
            if self.check_dmi_flag(&image).await? {
                dc.args(["-f", "compose.dmi.yaml"]);
            }
            if exit(
                dc.args([
                    "up",
                    "-d",
                    "--no-build",
                    "--no-deps",
                    "--force-recreate",
                    "desktop",
                ]),
                300,
            )
            .await?
                != 0
            {
                return Err("重新挂载桌面容器失败，请检查挂载目录与 Docker 日志");
            }
            self.wait_ready().await
        } else {
            self.start().await
        }
    }

    pub async fn logs(&self) -> Result<String> {
        capture(
            self.dc()
                .args(["logs", "--no-color", "--tail", "100", "net", "desktop"]),
            1_048_576,
            "读取日志失败，请检查服务状态",
        )
        .await
    }

    pub async fn exec_box_cmd(&self, cmd_name: &str) -> Result<i32> {
        let path = format!("/usr/local/bin/{cmd_name}");
        let status = self
            .dc()
            .stdin(Stdio::inherit())
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit())
            .args(["exec", "-u", "root", "desktop", &path])
            .status()
            .await
            .map_err(|_| "无法执行容器内命令")?;
        Ok(status.code().unwrap_or(1))
    }

    pub async fn rebuild(&self, check_only: bool) -> Result<()> {
        let plan = self.plan_info().await?;
        if plan.image.contains('@')
            || plan.image.starts_with("goldcage-recovery:")
            || plan.image.starts_with("goldcage-candidate:")
        {
            return Err("不能重建固定摘要或内部保留标签");
        }
        if plan.storage == "volume" {
            if exit(docker().args(["volume", "inspect", &plan.source]), 20).await? != 0 {
                return Err("数据卷不存在");
            }
        } else if !Path::new(&plan.source).is_dir() {
            return Err("数据目录不存在");
        }
        let cid = capture(
            self.dc().args(["ps", "-a", "-q", "desktop"]),
            4096,
            "无法确定原桌面容器",
        )
        .await?;
        let cid = cid.trim().to_string();
        if cid.is_empty() || cid.contains('\n') {
            return Err("需要唯一的原桌面容器，请先启动该实例");
        }
        let previous_id = capture(
            docker().args(["inspect", "-f", "{{.Image}}", &cid]),
            4096,
            "无法确定原镜像",
        )
        .await?
        .trim()
        .to_string();
        let published_id = capture(
            docker().args(["image", "inspect", "-f", "{{.Id}}", &plan.image]),
            4096,
            "无法查询原发布标签",
        )
        .await
        .ok()
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
        let was_running = capture(
            docker().args(["inspect", "-f", "{{.State.Running}}", &cid]),
            128,
            "无法确定原容器状态",
        )
        .await?
        .trim()
            == "true";
        let actual_raw = capture(
            docker().args([
                "inspect",
                "-f",
                r#"{{range .Mounts}}{{if eq .Destination "/config"}}{{.Type}}:{{if eq .Type "volume"}}{{.Name}}{{else}}{{.Source}}{{end}}{{end}}{{end}}"#,
                &cid,
            ]),
            4096,
            "无法读取原挂载",
        )
        .await?;
        let actual = actual_raw.trim();
        let actual = actual
            .strip_prefix("bind:/host_mnt")
            .map(|rest| format!("bind:{rest}"))
            .unwrap_or_else(|| actual.to_string());
        let expected = format!("{}:{}", plan.storage, plan.source);
        if actual != expected {
            return Err("当前 /config 与目标不一致，请先通过配置确认目录");
        }
        if check_only {
            println!("预检通过：{}（镜像 {}，端口 {}，数据 {}）", self.name, plan.image, plan.port, expected);
            return Ok(());
        }

        fs::create_dir(".goldcage-rebuild.lock")
            .map_err(|_| "无法获得重建锁 .goldcage-rebuild.lock，请确认是否已有重建在进行")?;
        let _lock = RebuildLock;
        let candidate = format!("goldcage-candidate:{}-{}", self.project, std::process::id());
        let recovery = format!("goldcage-recovery:{}", self.project);

        // Build candidate desktop & net without stopping the running desktop.
        let mut build_cmd = self.dc();
        build_cmd.env("DESKTOP_IMAGE", &candidate);
        if exit(build_cmd.args(["build", "--pull", "desktop"]), 3600).await? != 0 {
            return Err("候选桌面镜像构建失败");
        }
        let build_net = exit(self.dc().args(["build", "net"]), 600).await?;
        let agent_check = exit(
            docker().args([
                "run",
                "--rm",
                "--network",
                "none",
                "--entrypoint",
                &agent_bin(),
                &candidate,
                "--help",
            ]),
            30,
        )
        .await?;
        if build_net != 0 || agent_check != 0 {
            let _ = exit(docker().args(["image", "rm", &candidate]), 30).await;
            return Err("候选镜像校验失败（缺少 goldcage-agent 或网关构建失败）");
        }
        let candidate_id = capture(
            docker().args(["image", "inspect", "-f", "{{.Id}}", &candidate]),
            4096,
            "无法读取候选镜像 ID",
        )
        .await?
        .trim()
        .to_string();
        if exit(docker().args(["tag", &previous_id, &recovery]), 20).await? != 0 {
            let _ = exit(docker().args(["image", "rm", &candidate]), 30).await;
            return Err("无法创建恢复标签");
        }

        // Stop old desktop and back up named volume.
        if was_running {
            let _ = self.stop().await;
        }
        if plan.storage == "volume" {
            let backup_res = self.backup_volume(&plan.source, &candidate).await;
            if backup_res.is_err() {
                if was_running {
                    let _ = exit(self.dc().args(["start", "net", "desktop"]), 120).await;
                }
                let _ = exit(docker().args(["image", "rm", &candidate]), 30).await;
                return backup_res;
            }
        }

        // Switch & verify, rolling back on any failure.
        let switch_res = self.activate_image(&candidate, &candidate_id, &plan.image).await;
        if switch_res.is_err() {
            let _ = self.activate_image(&recovery, &previous_id, &plan.image).await;
            if !published_id.is_empty() && published_id != previous_id {
                let _ = exit(docker().args(["tag", &published_id, &plan.image]), 20).await;
            }
            let _ = exit(docker().args(["image", "rm", &candidate]), 30).await;
            return switch_res;
        }
        let _ = exit(docker().args(["image", "rm", &candidate]), 30).await;
        Ok(())
    }

    async fn backup_volume(&self, volume: &str, helper_image: &str) -> Result<()> {
        let home = env::var_os("HOME").map(PathBuf::from).ok_or("无法确定备份目录")?;
        let dir = home.join("goldcage-backups");
        fs::create_dir_all(&dir).map_err(|_| "无法创建备份目录")?;
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let archive = dir.join(format!("{volume}-{ts}-{}.tar.gz", std::process::id()));
        let partial = dir.join(format!(".backup-{}.tmp", std::process::id()));
        let mount = format!("{volume}:/src:ro");
        let file = fs::File::create(&partial).map_err(|_| "无法创建备份临时文件")?;
        let ok = timeout(
            Duration::from_secs(600),
            docker()
                .args(["run", "--rm", "--network", "none", "--entrypoint", "tar", "-v", &mount, helper_image, "czf", "-", "-C", "/src", "."])
                .stdout(Stdio::from(file))
                .status(),
        )
        .await
        .is_ok_and(|r| r.is_ok_and(|s| s.success()));
        if !ok {
            let _ = fs::remove_file(&partial);
            return Err("数据卷备份失败");
        }
        let verify = std::process::Command::new("tar")
            .args(["tzf"])
            .arg(&partial)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        if !verify {
            let _ = fs::remove_file(&partial);
            return Err("备份压缩包校验失败");
        }
        fs::rename(&partial, &archive).map_err(|_| "无法保存备份归档")?;
        println!("备份已校验：{}", archive.display());
        Ok(())
    }

    async fn activate_image(&self, source_tag: &str, expected_id: &str, target_tag: &str) -> Result<()> {
        if exit(docker().args(["tag", source_tag, target_tag]), 20).await? != 0 {
            return Err("镜像标签切换失败");
        }
        let mut dc = self.dc();
        if self.check_dmi_flag(target_tag).await? {
            dc.args(["-f", "compose.dmi.yaml"]);
        }
        if exit(dc.args(["up", "-d", "--no-build", "--pull", "never"]), 600).await? != 0 {
            return Err("新镜像启动失败");
        }
        let cid = capture(
            self.dc().args(["ps", "-a", "-q", "desktop"]),
            4096,
            "无法确认新桌面容器",
        )
        .await?
        .trim()
        .to_string();
        let actual_id = capture(
            docker().args(["inspect", "-f", "{{.Image}}", &cid]),
            4096,
            "无法验证运行镜像",
        )
        .await?
        .trim()
        .to_string();
        if actual_id != expected_id {
            return Err("运行容器使用的镜像与预期不符");
        }
        self.wait_ready().await?;
        if exit(
            self.dc()
                .args(["exec", "-T", "desktop", "test", "-d", "/config/.config"]),
            20,
        )
        .await?
            != 0
        {
            return Err("容器 /config/.config 校验失败");
        }
        Ok(())
    }

    fn agent_exec(&self, subargs: &[&str]) -> Command {
        let mut cmd = docker();
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped());
        cmd.arg("exec")
            .args(["-i", "--user", "abc", "--workdir", "/workspace/code"])
            .arg(format!("{}-desktop-1", self.project))
            .arg(agent_bin())
            .args(subargs);
        cmd
    }

    pub async fn terminal_command(&self, slot: u8, cols: u16, rows: u16) -> Result<Command> {
        goldcage_protocol::terminal::check_slot(slot)?;
        goldcage_protocol::terminal::check_dims(cols, rows)?;
        let s = slot.to_string();
        let c = cols.to_string();
        let r = rows.to_string();
        Ok(self.agent_exec(&["pty", &s, &c, &r]))
    }

    pub async fn chat_command(&self) -> Result<Command> {
        Ok(self.agent_exec(&["chat"]))
    }

    pub fn project_command(&self) -> Command {
        self.agent_exec(&["project", "--serve"])
    }
}

#[cfg(test)]
mod port_tests {
    use super::parse_published_ports;

    #[test]
    fn parses_published_host_ports() {
        let ports = parse_published_ports("127.0.0.1:3100->3000/tcp, 0.0.0.0:8080->80/tcp\n:::9000->9000/tcp\n3000/tcp");
        assert!(ports.contains(&3100));
        assert!(ports.contains(&8080));
        assert!(ports.contains(&9000));
        assert!(!ports.contains(&3000));
        assert_eq!(ports.len(), 3);
    }
}
