use crate::{Result, compose, env_file};
use serde::Deserialize;
use serde_json::Value;
use std::{
    fs,
    io::ErrorKind,
    net::TcpListener,
    path::{Path, PathBuf},
};

pub struct Instance {
    pub name: String,
    pub project: String,
    pub env: PathBuf,
    pub port: u16,
    pub volume: String,
    pub data_dir: String,
    pub code_dir: String,
    pub code_dir_read_only: bool,
    pub proxy: PathBuf,
}

const HOST_NAMES: &[&str] = &[
    "alex", "maya", "ryan", "nina", "owen", "iris", "liam", "chloe", "noah", "emma", "lucas",
    "grace", "ethan", "zoe", "leo", "mila",
];
const HOST_SUFFIXES: &[&str] = &["desktop", "pc", "workstation", "dev", "fedora", "box"];

pub fn valid_name(name: &str) -> bool {
    (1..=20).contains(&name.len())
        && !name.starts_with('-')
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

pub fn generate_hostname() -> String {
    let a = (rand::random::<u32>() as usize) % HOST_NAMES.len();
    let b = (rand::random::<u32>() as usize) % HOST_SUFFIXES.len();
    format!("{}-{}", HOST_NAMES[a], HOST_SUFFIXES[b])
}

pub fn proxy_get(path: &Path) -> Result<String> {
    let data = fs::read(path).map_err(|_| "无法读取代理配置")?;
    let val: Value = serde_json::from_slice(&data).map_err(|_| "代理配置格式无效")?;
    let outbounds = val["outbounds"]
        .as_array()
        .ok_or("代理配置缺少 outbounds")?;
    let mut matches = outbounds
        .iter()
        .filter(|o| o["tag"] == "upstream-proxy" && o["type"] == "socks");
    let target = matches.next().ok_or("代理配置缺少 upstream-proxy")?;
    if matches.next().is_some() {
        return Err("代理配置存在多个 upstream-proxy");
    }
    let host = target["server"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("代理 server 无效")?;
    let port = target["server_port"]
        .as_u64()
        .filter(|p| (1..=65535).contains(p))
        .ok_or("代理 server_port 无效")?;
    if host == "host.docker.internal" {
        Ok(port.to_string())
    } else {
        Ok(format!("{host}:{port}"))
    }
}

pub fn proxy_set(path: &Path, host: &str, port: u16) -> Result<()> {
    if port == 0 {
        return Err("请填写 1–65535 的端口");
    }
    validate_proxy_host(host)?;
    let data = fs::read(path).map_err(|_| "无法读取代理配置")?;
    let mut val: Value = serde_json::from_slice(&data).map_err(|_| "代理配置格式无效")?;
    let outbounds = val["outbounds"]
        .as_array_mut()
        .ok_or("代理配置缺少 outbounds")?;
    let count = outbounds
        .iter()
        .filter(|o| o["tag"] == "upstream-proxy" && o["type"] == "socks")
        .count();
    if count != 1 {
        return Err("代理配置必须包含唯一的 upstream-proxy SOCKS 出站");
    }
    let target = outbounds
        .iter_mut()
        .find(|o| o["tag"] == "upstream-proxy" && o["type"] == "socks")
        .unwrap();
    target["server"] = host.into();
    target["server_port"] = port.into();
    let bytes = serde_json::to_vec_pretty(&val).map_err(|_| "序列化代理配置失败")?;
    let parent = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|_| "创建临时代理配置失败")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(tmp.path(), fs::Permissions::from_mode(0o600));
    }
    use std::io::Write;
    tmp.write_all(&bytes).map_err(|_| "写入代理配置失败")?;
    tmp.write_all(b"\n").map_err(|_| "写入代理配置失败")?;
    tmp.flush().map_err(|_| "刷新代理配置失败")?;
    tmp.persist(path).map_err(|_| "保存代理配置失败")?;
    Ok(())
}

pub fn validate_proxy_host(host: &str) -> Result<()> {
    if host == "host.docker.internal" {
        return Ok(());
    }
    let ok = host
        .parse::<std::net::Ipv4Addr>()
        .is_ok_and(|ip| !ip.is_loopback() && (1..224).contains(&ip.octets()[0]));
    if ok {
        Ok(())
    } else {
        Err("为避免代理启动前直连 DNS，请填写 host.docker.internal 或代理的非回环 IPv4 地址")
    }
}

pub fn ensure_default_setup() -> Result<()> {
    let env_path = Path::new(".env");
    if !env_path.exists() {
        fs::copy(".env.example", env_path).map_err(|_| "无法从 .env.example 初始化 .env")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(env_path, fs::Permissions::from_mode(0o600));
        }
    }
    let proxy_path = Path::new("proxy/sing-box.json");
    if !proxy_path.exists() {
        fs::copy("proxy/sing-box.json.example", proxy_path)
            .map_err(|_| "无法从 proxy/sing-box.json.example 初始化代理配置")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(proxy_path, fs::Permissions::from_mode(0o600));
        }
    }
    let text = fs::read_to_string(env_path).map_err(|_| "读取 .env 失败")?;
    let host = env_file::get(&text, "BOX_HOSTNAME");
    if host.is_empty() || host == "debian-desktop" {
        env_file::set(env_path, "BOX_HOSTNAME", &generate_hostname())?;
    }
    if env_file::get(&text, "DATA_VOLUME").is_empty() {
        env_file::set(env_path, "DATA_VOLUME", "desktop_config")?;
    }
    Ok(())
}

impl Instance {
    pub fn load(name: &str) -> Result<Self> {
        if !valid_name(name) {
            return Err("无效的实例名");
        }
        let (file, project) = if name == "default" {
            (PathBuf::from(".env"), "goldcage".to_string())
        } else {
            let directory = Path::new("instances").join(name);
            if Path::new("instances").is_symlink() || directory.is_symlink() {
                return Err("实例目录不能是符号链接");
            }
            (directory.join(".env"), format!("goldcage-{name}"))
        };
        if file.is_symlink() || !file.is_file() {
            return Err("实例配置不存在或是符号链接");
        }
        let text = fs::read_to_string(&file).map_err(|_| "读取实例配置失败")?;
        let port = match env_file::get(&text, "DESKTOP_PORT") {
            "" => 3000,
            s => s
                .parse::<u16>()
                .ok()
                .filter(|p| *p != 0)
                .ok_or("实例端口无效")?,
        };
        let volume = match env_file::get(&text, "DATA_VOLUME") {
            "" => "desktop_config",
            v => v,
        };
        let proxy = match env_file::get(&text, "SINGBOX_CONFIG") {
            "" => "proxy/sing-box.json",
            v => v,
        };
        let code_dir = env_file::get(&text, "CODE_DIR");
        let code_dir_read_only = !code_dir.is_empty() && env_file::get(&text, "CODE_DIR_MODE") == "ro";
        Ok(Self {
            name: name.to_string(),
            project,
            env: file,
            port,
            volume: volume.into(),
            data_dir: env_file::get(&text, "DATA_DIR").into(),
            code_dir: code_dir.into(),
            code_dir_read_only,
            proxy: proxy.into(),
        })
    }
}

pub fn discover() -> Result<Vec<Instance>> {
    let root = Path::new("instances");
    if root.is_symlink() {
        return Err("instances 不能是符号链接");
    }
    let mut names = Vec::new();
    if root.try_exists().map_err(|_| "无法检查 instances")? {
        for entry in fs::read_dir(root).map_err(|_| "无法读取实例目录")? {
            let entry = entry.map_err(|_| "无法读取实例")?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if valid_name(&name)
                && name != "default"
                && !entry.path().is_symlink()
                && entry
                    .path()
                    .join(".env")
                    .try_exists()
                    .map_err(|_| "无法检查实例配置")?
            {
                names.push(name);
            }
        }
    }
    names.sort();
    if Path::new(".env")
        .try_exists()
        .map_err(|_| "无法检查 .env")?
    {
        names.insert(0, "default".into());
    }
    names.iter().map(|n| Instance::load(n)).collect()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewInstance {
    pub name: String,
    pub host: String,
    pub socks: u16,
    pub http: Option<u16>,
}

struct CreationLock;

impl Drop for CreationLock {
    fn drop(&mut self) {
        let _ = fs::remove_dir("instances/.creating");
    }
}

async fn free_port(existing: &[Instance]) -> Result<u16> {
    let in_container = compose::in_container();
    let published = if in_container {
        compose::published_host_ports().await
    } else {
        Default::default()
    };
    let host = compose::probe_host();
    for port in 3100..=u16::MAX {
        if existing.iter().any(|i| i.port == port) {
            continue;
        }
        if in_container {
            if published.contains(&port) {
                continue;
            }
            let probe = tokio::net::TcpStream::connect((host.as_str(), port));
            if matches!(
                tokio::time::timeout(std::time::Duration::from_millis(150), probe).await,
                Ok(Ok(_))
            ) {
                continue;
            }
            return Ok(port);
        }
        match TcpListener::bind(("127.0.0.1", port)) {
            Ok(_) => return Ok(port),
            Err(e) if e.kind() == ErrorKind::AddrInUse => continue,
            Err(_) => return Err("无法检测端口占用"),
        }
    }
    Err("没有可用的端口")
}

impl NewInstance {
    pub async fn create(self) -> Result<()> {
        let name = &self.name;
        if !valid_name(name) || name == "default" {
            return Err("名称限 1–20 位小写字母、数字和连字符，不能以连字符开头或使用 default");
        }
        validate_proxy_host(&self.host)?;
        if self.socks == 0 || self.http == Some(0) {
            return Err("请填写 1–65535 的端口");
        }
        let root = Path::new("instances");
        if root.is_symlink() {
            return Err("instances 不能是符号链接");
        }
        fs::create_dir_all(root).map_err(|_| "创建实例目录失败")?;
        fs::create_dir(root.join(".creating"))
            .map_err(|_| "无法锁定实例目录，请检查是否正在创建实例")?;
        let _lock = CreationLock;
        let dest = root.join(name);
        if dest.is_symlink() || dest.try_exists().map_err(|_| "无法检查目标目录")? {
            return Err("该实例目录已经存在");
        }
        let existing = discover()?;
        let volume = format!("desktop-{name}_config");
        if existing.iter().any(|i| i.volume == volume) {
            return Err("数据卷已被其他实例使用");
        }
        let project = format!("goldcage-{name}");
        compose::ensure_unused(&project, &volume).await?;
        let port = free_port(&existing).await?;
        let stage = tempfile::tempdir_in(root).map_err(|_| "创建临时目录失败")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(stage.path(), fs::Permissions::from_mode(0o700))
                .map_err(|_| "无法设置实例权限")?;
        }
        let stage_proxy = stage.path().join("sing-box.json");
        fs::copy("proxy/sing-box.json.example", &stage_proxy)
            .map_err(|_| "无法读取代理模板")?;
        proxy_set(&stage_proxy, &self.host, self.socks)?;

        let proxy = format!("./instances/{name}/sing-box.json");
        let build = self
            .http
            .map(|p| format!("http://{}:{p}", self.host))
            .unwrap_or_default();
        let text = format!(
            "BOX_HOSTNAME=dev-{name}\nDATA_VOLUME={volume}\nDATA_DIR=\nDESKTOP_PORT={port}\nSINGBOX_CONFIG={proxy}\nPROXY_URL={build}\nBOX_SCALE=1\nMEM_LIMIT=6g\n"
        );
        let env = stage.path().join(".env");
        fs::write(&env, text).map_err(|_| "保存实例配置失败")?;
        let instance = Instance {
            name: name.clone(),
            project,
            env,
            port,
            volume,
            data_dir: String::new(),
            code_dir: String::new(),
            code_dir_read_only: false,
            proxy: proxy.into(),
        };
        instance.plan().await?;
        fs::rename(stage.path(), dest).map_err(|_| "发布实例配置失败")
    }
}
