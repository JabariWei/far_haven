//! Safe host directory validation, browsing, and optional native folder picker.

use crate::{Result, compose};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    env, fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::AsyncReadExt,
    process::Command,
    time::timeout,
};

const MAX_DIR_ENTRIES: usize = 300;
const MAX_PATH_BYTES: usize = 1024;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostDirEntry {
    pub name: String,
    pub hidden: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostDirListing {
    pub path: String,
    pub parent: Option<String>,
    pub entries: Vec<HostDirEntry>,
    pub truncated: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostRoot {
    pub label: String,
    pub path: String,
}

pub fn normalize_abs_path(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("路径不能为空");
    }
    if trimmed.len() > MAX_PATH_BYTES {
        return Err("路径过长");
    }
    if trimmed.bytes().any(|b| b == 0 || b == b'\r' || b == b'\n') {
        return Err("路径包含无效字符");
    }
    if !trimmed.starts_with('/') {
        return Err("请填写以 / 开头的绝对路径");
    }

    let mut parts: Vec<&str> = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return Err("路径不能包含 ..");
        }
        parts.push(seg);
    }

    if parts.is_empty() {
        Ok("/".to_string())
    } else {
        Ok(format!("/{}", parts.join("/")))
    }
}

pub fn validate_mount_path(raw: &str) -> Result<String> {
    let norm = normalize_abs_path(raw)?;
    let lower = norm.to_ascii_lowercase();

    const BLOCKED_EXACT: &[&str] = &[
        "/",
        "/system",
        "/library",
        "/applications",
        "/users",
        "/volumes",
        "/etc",
        "/usr",
        "/bin",
        "/sbin",
        "/var",
        "/private",
        "/private/etc",
        "/private/var",
        "/dev",
        "/proc",
        "/sys",
        "/root",
        "/boot",
        "/opt",
        "/tmp",
        "/cores",
    ];
    if BLOCKED_EXACT.contains(&lower.as_str()) {
        return Err("为避免系统风险，不能挂载系统根目录，请选择具体的项目或工作文件夹");
    }

    const BLOCKED_PREFIXES: &[&str] = &[
        "/system/",
        "/etc/",
        "/private/etc/",
        "/proc/",
        "/sys/",
        "/dev/",
    ];
    if BLOCKED_PREFIXES.iter().any(|prefix| lower.starts_with(prefix)) {
        return Err("为避免系统风险，不能挂载系统目录，请选择具体的项目或工作文件夹");
    }

    Ok(norm)
}

pub fn is_broad_home_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    for prefix in ["/users/", "/home/"] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            return !rest.is_empty() && !rest.contains('/');
        }
    }
    false
}

fn parent_of(path: &str) -> Option<String> {
    if path == "/" {
        return None;
    }
    match path.rsplit_once('/') {
        Some(("", _)) => Some("/".to_string()),
        Some((parent, _)) => Some(parent.to_string()),
        None => None,
    }
}

pub fn list_dirs_local(path: &str, show_hidden: bool) -> Result<HostDirListing> {
    let norm = normalize_abs_path(path)?;
    let meta = fs::metadata(&norm).map_err(|_| "目录不存在或无权访问")?;
    if !meta.is_dir() {
        return Err("目标路径不是目录");
    }

    let read_dir = fs::read_dir(&norm).map_err(|_| "无法读取该目录，请检查访问权限")?;
    let mut entries = Vec::new();
    for item in read_dir {
        let Ok(entry) = item else {
            continue;
        };
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() || !ft.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.is_empty() || name == "." || name == ".." {
            continue;
        }
        let hidden = name.starts_with('.');
        if hidden && !show_hidden {
            continue;
        }
        entries.push(HostDirEntry { name, hidden });
    }

    entries.sort_by(|a, b| {
        a.hidden
            .cmp(&b.hidden)
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });

    let truncated = entries.len() > MAX_DIR_ENTRIES;
    if truncated {
        entries.truncate(MAX_DIR_ENTRIES);
    }

    Ok(HostDirListing {
        parent: parent_of(&norm),
        path: norm,
        entries,
        truncated,
    })
}

pub fn run_list_dirs_cli(args: &[String]) -> i32 {
    let mut show_hidden = false;
    let mut check_only = false;
    let mut target: Option<&str> = None;

    for arg in args {
        match arg.as_str() {
            "--hidden" => show_hidden = true,
            "--check-only" => check_only = true,
            s if target.is_none() => target = Some(s),
            _ => {
                eprintln!("invalid arguments");
                return 2;
            }
        }
    }

    let Some(path) = target else {
        eprintln!("missing path");
        return 2;
    };

    if check_only {
        return match fs::metadata(path) {
            Ok(meta) if meta.is_dir() => 0,
            _ => 2,
        };
    }

    match list_dirs_local(path, show_hidden) {
        Ok(listing) => match serde_json::to_string(&listing) {
            Ok(json) => {
                println!("{json}");
                0
            }
            Err(_) => {
                eprintln!("serialize failed");
                3
            }
        },
        Err(msg) => {
            eprintln!("{msg}");
            2
        }
    }
}

fn path_within_cwd(path: &str) -> bool {
    let Ok(cwd) = env::current_dir() else {
        return false;
    };
    let cwd_str = cwd.to_string_lossy();
    let cwd_norm = cwd_str.trim_end_matches('/');
    if cwd_norm.is_empty() {
        return path == "/";
    }
    path == cwd_norm || path.starts_with(&format!("{cwd_norm}/"))
}

fn csv_mount_source(path: &str) -> String {
    if path.contains([',', '"']) {
        format!("\"{}\"", path.replace('"', "\"\""))
    } else {
        path.to_string()
    }
}

async fn panel_image() -> String {
    if let Ok(img) = env::var("GOLDCAGE_PANEL_IMAGE")
        && !img.trim().is_empty()
    {
        return img.trim().to_string();
    }
    if let Ok(hostname) = env::var("HOSTNAME")
        && !hostname.trim().is_empty()
    {
        let mut cmd = compose::docker();
        cmd.stdout(Stdio::piped()).stderr(Stdio::null());
        cmd.args(["inspect", "-f", "{{.Config.Image}}", hostname.trim()]);
        if let Ok(Ok(output)) = timeout(Duration::from_secs(5), cmd.output()).await
            && output.status.success()
        {
            let img = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !img.is_empty() {
                return img;
            }
        }
    }
    "farhaven-panel:latest".to_string()
}

fn map_docker_mount_error(stderr: &str) -> &'static str {
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("mounts denied") || lower.contains("not shared") || lower.contains("file sharing") {
        "Docker 未共享该目录，请在 Docker Desktop 设置的 File Sharing 中放行后重试"
    } else if lower.contains("does not exist") || lower.contains("no such file") {
        "本机目录不存在，请检查路径是否正确"
    } else if lower.contains("permission denied") {
        "无权访问该本机目录"
    } else {
        "无法读取该本机目录，请确认路径存在且 Docker 允许挂载"
    }
}

async fn run_mount_helper(host_path: &str, args: &[&str]) -> std::result::Result<String, &'static str> {
    let image = panel_image().await;
    let mount_spec = format!("type=bind,source={},target=/browse,readonly", csv_mount_source(host_path));
    let mut cmd = compose::docker();
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    cmd.args([
        "run",
        "--rm",
        "--network",
        "none",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--mount",
        &mount_spec,
        "--entrypoint",
        "/usr/local/bin/goldcage-server",
        &image,
        "_list-dirs",
    ]);
    cmd.args(args);

    let mut child = cmd.spawn().map_err(|_| "无法执行 Docker 读取本机目录")?;
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();

    timeout(Duration::from_secs(15), async {
        let mut out_buf = Vec::new();
        let mut err_buf = Vec::new();
        let mut out_reader = stdout.take(1_048_577);
        let mut err_reader = stderr.take(65_536);
        let (r1, r2) = tokio::join!(
            out_reader.read_to_end(&mut out_buf),
            err_reader.read_to_end(&mut err_buf),
        );
        if r1.is_err() || r2.is_err() {
            return Err("读取本机目录输出失败");
        }
        let status = child.wait().await.map_err(|_| "等待 Docker 辅助容器失败")?;
        if !status.success() {
            let err_text = String::from_utf8_lossy(&err_buf);
            return Err(map_docker_mount_error(&err_text));
        }
        if out_buf.len() > 1_048_576 {
            return Err("目录内容过多");
        }
        Ok(String::from_utf8_lossy(&out_buf).into_owned())
    })
    .await
    .map_err(|_| "读取本机目录超时")?
}

pub async fn browse_dirs(raw_path: &str, show_hidden: bool) -> Result<HostDirListing> {
    let norm = normalize_abs_path(raw_path)?;
    if !compose::in_container() || path_within_cwd(&norm) {
        return list_dirs_local(&norm, show_hidden);
    }

    let mut args = vec!["/browse"];
    if show_hidden {
        args.push("--hidden");
    }
    let out = run_mount_helper(&norm, &args).await?;
    let mut listing: HostDirListing = serde_json::from_str(&out).map_err(|_| "解析目录列表失败")?;
    listing.parent = parent_of(&norm);
    listing.path = norm;
    Ok(listing)
}

pub async fn verify_host_dir(raw_path: &str) -> Result<String> {
    let norm = validate_mount_path(raw_path)?;
    if !compose::in_container() || path_within_cwd(&norm) {
        let meta = fs::metadata(&norm).map_err(|_| "本机目录不存在或无权访问")?;
        if !meta.is_dir() {
            return Err("目标路径不是目录");
        }
        return Ok(norm);
    }

    run_mount_helper(&norm, &["--check-only", "/browse"]).await?;
    Ok(norm)
}

pub fn host_roots() -> Vec<HostRoot> {
    let mut roots = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |label: &str, path: String| {
        if let Ok(norm) = normalize_abs_path(&path)
            && seen.insert(norm.clone())
        {
            roots.push(HostRoot {
                label: label.to_string(),
                path: norm,
            });
        }
    };

    if compose::in_container() {
        if let Ok(cwd) = env::current_dir() {
            if let Some(parent) = cwd.parent()
                && parent != Path::new("/")
            {
                push("工作区目录", parent.to_string_lossy().into_owned());
            }
            push("FarHaven 目录", cwd.to_string_lossy().into_owned());
        }
        let platform = env::var("GOLDCAGE_HOST_PLATFORM")
            .unwrap_or_default()
            .to_ascii_lowercase();
        if platform.contains("mac") || platform.contains("darwin") {
            push("用户目录 (/Users)", "/Users".to_string());
            push("外置与共享卷 (/Volumes)", "/Volumes".to_string());
        } else {
            push("用户目录 (/home)", "/home".to_string());
            push("挂载目录 (/mnt)", "/mnt".to_string());
        }
    } else {
        if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
            if home.is_dir() {
                push("主目录", home.to_string_lossy().into_owned());
            }
            let desktop = home.join("Desktop");
            if desktop.is_dir() {
                push("桌面", desktop.to_string_lossy().into_owned());
            }
        }
        if let Ok(cwd) = env::current_dir()
            && let Some(parent) = cwd.parent()
            && parent != Path::new("/")
            && parent.is_dir()
        {
            push("工作区目录", parent.to_string_lossy().into_owned());
        }
        #[cfg(target_os = "macos")]
        if Path::new("/Volumes").is_dir() {
            push("外置与共享卷", "/Volumes".to_string());
        }
    }

    roots
}

pub fn can_native_pick() -> bool {
    !compose::in_container() && (cfg!(target_os = "macos") || cfg!(target_os = "windows"))
}

pub async fn pick_native_folder(initial: Option<&str>) -> Result<Option<String>> {
    if !can_native_pick() {
        return Err("当前模式不支持系统文件夹弹窗，请使用内置目录浏览器");
    }

    let safe_initial = initial
        .and_then(|s| normalize_abs_path(s).ok())
        .filter(|s| Path::new(s).is_dir());

    #[cfg(target_os = "macos")]
    {
        let script = if safe_initial.is_some() {
            "on run argv\nset d to POSIX file (item 1 of argv)\nPOSIX path of (choose folder with prompt \"选择要挂载到工作台（/workspace/code）的本机文件夹\" default location d)\nend run"
        } else {
            "POSIX path of (choose folder with prompt \"选择要挂载到工作台（/workspace/code）的本机文件夹\")"
        };
        let mut cmd = Command::new("osascript");
        cmd.kill_on_drop(true)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .args(["-e", script]);
        if let Some(dir) = &safe_initial {
            cmd.arg(dir);
        }
        let output = timeout(Duration::from_secs(120), cmd.output())
            .await
            .map_err(|_| "选择文件夹超时")?
            .map_err(|_| "无法打开系统文件夹选择器")?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            if stderr.contains("-128") || stderr.to_ascii_lowercase().contains("cancel") {
                return Ok(None);
            }
            return Err("系统文件夹选择器执行失败");
        }
        let picked = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if picked.is_empty() {
            return Ok(None);
        }
        return Ok(Some(normalize_abs_path(&picked)?));
    }

    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("powershell");
        cmd.kill_on_drop(true)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .args([
                "-NoProfile",
                "-Command",
                "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = '选择要挂载到工作台的本机文件夹'; if ($f.ShowDialog() -eq 'OK') { Write-Output $f.SelectedPath }",
            ]);
        let output = timeout(Duration::from_secs(120), cmd.output())
            .await
            .map_err(|_| "选择文件夹超时")?
            .map_err(|_| "无法打开系统文件夹选择器")?;
        if !output.status.success() {
            return Err("系统文件夹选择器执行失败");
        }
        let picked = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if picked.is_empty() {
            return Ok(None);
        }
        return Ok(Some(picked));
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = safe_initial;
        Err("当前平台不支持系统文件夹弹窗，请使用内置目录浏览器")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_and_rejects_invalid_paths() {
        assert_eq!(normalize_abs_path("/Users/alice/dev/").unwrap(), "/Users/alice/dev");
        assert_eq!(normalize_abs_path("//Volumes///workspace//app").unwrap(), "/Volumes/workspace/app");
        assert_eq!(normalize_abs_path("/").unwrap(), "/");
        assert!(normalize_abs_path("").is_err());
        assert!(normalize_abs_path("relative/path").is_err());
        assert!(normalize_abs_path("/Users/alice/../bob").is_err());
        assert!(normalize_abs_path("/Users/alice\n/bob").is_err());
    }

    #[test]
    fn blocks_dangerous_system_roots() {
        for blocked in [
            "/",
            "/System",
            "/System/Library",
            "/Library",
            "/Applications",
            "/Users",
            "/Volumes",
            "/etc",
            "/etc/ssh",
            "/private/etc/hosts",
            "/usr",
            "/dev/null",
            "/proc/1",
            "/sys",
            "/tmp",
        ] {
            assert!(validate_mount_path(blocked).is_err(), "expected blocked: {blocked}");
        }
        assert_eq!(validate_mount_path("/Users/alice/projects/app").unwrap(), "/Users/alice/projects/app");
        assert_eq!(validate_mount_path("/Volumes/workspace/demo").unwrap(), "/Volumes/workspace/demo");
    }

    #[test]
    fn detects_broad_home_paths() {
        assert!(is_broad_home_path("/Users/alice"));
        assert!(is_broad_home_path("/home/dev"));
        assert!(!is_broad_home_path("/Users/alice/projects"));
        assert!(!is_broad_home_path("/Volumes/workspace/far_haven"));
    }

    #[test]
    fn lists_local_dirs_filtering_hidden_and_symlinks() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("beta")).unwrap();
        fs::create_dir(dir.path().join("Alpha")).unwrap();
        fs::create_dir(dir.path().join(".hidden")).unwrap();
        fs::write(dir.path().join("file.txt"), "hi").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(dir.path().join("beta"), dir.path().join("linkdir")).unwrap();

        let p = dir.path().to_str().unwrap();
        let visible = list_dirs_local(p, false).unwrap();
        assert_eq!(
            visible.entries.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(),
            vec!["Alpha", "beta"]
        );
        assert!(!visible.truncated);

        let all = list_dirs_local(p, true).unwrap();
        assert_eq!(
            all.entries.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(),
            vec!["Alpha", "beta", ".hidden"]
        );
    }
}
