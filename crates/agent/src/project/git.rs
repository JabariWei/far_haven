use crate::{fs_safe, project::err};
use goldcage_protocol::{MAX_COMMIT_MESSAGE_BYTES, path::valid_relative};
use serde_json::{Value, json};
use std::io::Read;
use std::os::unix::io::{AsRawFd, OwnedFd};
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const MAX_STATUS_ENTRIES: usize = 500;
const MAX_STATUS_BYTES: usize = 2 * 1024 * 1024;
const MAX_DIFF_BYTES: usize = 256 * 1024;
const MAX_CONFIG_BYTES: usize = 256 * 1024;
const MAX_STDERR_BYTES: usize = 64 * 1024;
const GIT_TIMEOUT: Duration = Duration::from_secs(5);

const SAFE_CONFIG: &[&str] = &[
    "core.hooksPath=/dev/null",
    "core.fsmonitor=false",
    "core.attributesFile=/dev/null",
    "core.excludesFile=/dev/null",
    "gc.auto=0",
    "maintenance.auto=false",
    "submodule.recurse=false",
    "protocol.allow=never",
    "protocol.file.allow=never",
    "protocol.git.allow=never",
    "protocol.http.allow=never",
    "protocol.https.allow=never",
    "protocol.ssh.allow=never",
    "protocol.ext.allow=never",
    "diff.external=",
    "diff.renames=true",
    "diff.ignoreSubmodules=all",
    "diff.noprefix=false",
    "diff.mnemonicPrefix=false",
    "status.relativePaths=false",
    "status.submoduleSummary=false",
    "core.quotePath=false",
    "color.ui=false",
];

struct Repo {
    root_fd: OwnedFd,
    root_abs: PathBuf,
    has_filters: bool,
    has_user_name: bool,
    has_user_email: bool,
}

impl Repo {
    fn open(root: &str) -> Result<Self, Value> {
        let base = std::env::current_dir().map_err(|_| err("io", "无法获取工作区目录"))?;
        let base_fd = fs_safe::open_dir_path(&base, true).map_err(|_| err("io", "无法打开工作区"))?;
        let parts: Vec<&str> = if root.is_empty() {
            Vec::new()
        } else {
            root.split('/').collect()
        };
        let root_fd = fs_safe::open_target_dir(base_fd.as_raw_fd(), &parts)
            .map_err(|_| err("missing", "仓库目录不存在或为符号链接"))?;
        let root_abs = if root.is_empty() {
            base
        } else {
            base.join(root)
        };
        validate_git_layout(&root_fd)?;
        let mut repo = Self {
            root_fd,
            root_abs,
            has_filters: false,
            has_user_name: false,
            has_user_email: false,
        };
        let cfg = load_and_validate_config(&repo)?;
        repo.has_filters = cfg.has_filters;
        repo.has_user_name = cfg.has_user_name;
        repo.has_user_email = cfg.has_user_email;
        verify_git_root(&repo)?;
        Ok(repo)
    }

    fn inspect_target(&self, path: &str) -> Result<bool, Value> {
        let parts: Vec<&str> = path.split('/').collect();
        let name = parts[parts.len() - 1];
        let parent = match fs_safe::open_parent_dir(self.root_fd.as_raw_fd(), &parts) {
            Ok(fd) => fd,
            Err(e) => {
                return match e.raw_os_error() {
                    Some(libc::ENOENT) => Ok(false),
                    Some(libc::ELOOP) => Err(err("unsupported", "不支持操作符号链接")),
                    _ => Err(err("io", "无法访问目标目录")),
                };
            }
        };
        match fs_safe::lstat_at(parent.as_raw_fd(), name) {
            Ok(st) if st.is_reg() => Ok(true),
            Ok(st) if st.is_symlink() => Err(err("unsupported", "不支持操作符号链接")),
            Ok(st) if st.is_dir() => Err(err("unsupported", "不支持对目录执行此 Git 操作")),
            Ok(_) => Err(err("unsupported", "不支持该文件类型")),
            Err(e) if e.raw_os_error() == Some(libc::ENOENT) => Ok(false),
            Err(_) => Err(err("io", "无法检查目标文件")),
        }
    }
}

fn validate_git_layout(root_fd: &OwnedFd) -> Result<(), Value> {
    let git_st = fs_safe::lstat_at(root_fd.as_raw_fd(), ".git")
        .map_err(|_| err("missing", "该目录不是独立的 Git 仓库"))?;
    if !git_st.is_dir() {
        return Err(err("unsupported", "不支持 gitfile 或符号链接形式的 .git"));
    }
    let git_fd = fs_safe::open_dir_at(root_fd.as_raw_fd(), ".git")
        .map_err(|_| err("unsupported", "无法安全打开 .git 目录"))?;
    for forbidden in ["commondir", "config.worktree"] {
        if fs_safe::lstat_at(git_fd.as_raw_fd(), forbidden).is_ok() {
            return Err(err("unsupported", "不支持链接工作树仓库"));
        }
    }
    let head = fs_safe::lstat_at(git_fd.as_raw_fd(), "HEAD")
        .map_err(|_| err("unsupported", "仓库 HEAD 无效"))?;
    if !head.is_reg() {
        return Err(err("unsupported", "仓库 HEAD 不是普通文件"));
    }
    let objects_fd = fs_safe::open_dir_at(git_fd.as_raw_fd(), "objects")
        .map_err(|_| err("unsupported", "仓库 objects 目录无效"))?;
    if let Ok(info_fd) = fs_safe::open_dir_at(objects_fd.as_raw_fd(), "info") {
        for alt in ["alternates", "http-alternates"] {
            if fs_safe::lstat_at(info_fd.as_raw_fd(), alt).is_ok() {
                return Err(err("unsupported", "不支持使用外部 alternates 的仓库"));
            }
        }
        check_no_symlinks_in(info_fd.as_raw_fd())?;
    }
    if let Ok(pack_fd) = fs_safe::open_dir_at(objects_fd.as_raw_fd(), "pack") {
        check_no_symlinks_in(pack_fd.as_raw_fd())?;
    }
    for sub in ["info", "refs"] {
        if let Ok(sub_fd) = fs_safe::open_dir_at(git_fd.as_raw_fd(), sub) {
            check_no_symlinks_in(sub_fd.as_raw_fd())?;
        }
    }
    check_no_symlinks_in(git_fd.as_raw_fd())?;
    check_no_symlinks_in(objects_fd.as_raw_fd())?;
    Ok(())
}

fn check_no_symlinks_in(dir_fd: std::os::unix::io::RawFd) -> Result<(), Value> {
    let entries = fs_safe::list_dir_names(dir_fd).map_err(|_| err("io", "无法检查仓库元数据"))?;
    if entries.iter().any(|(_, st)| st.is_symlink()) {
        return Err(err("unsupported", "仓库元数据包含符号链接，已拒绝"));
    }
    Ok(())
}

struct GitOut {
    code: i32,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    truncated: bool,
}

fn run_git(repo: &Repo, args: &[&str], max_stdout: usize, truncate: bool) -> Result<GitOut, Value> {
    let mut cmd = Command::new("git");
    cmd.env_clear()
        .env("PATH", "/usr/local/bin:/usr/bin:/bin")
        .env("HOME", "/nonexistent")
        .env("XDG_CONFIG_HOME", "/nonexistent")
        .env("LC_ALL", "C")
        .env("LANG", "C")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_SYSTEM", "/dev/null")
        .env("GIT_ATTR_NOSYSTEM", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_EXTERNAL_DIFF", "")
        .env("GIT_EDITOR", "/usr/bin/true")
        .env("GIT_ASKPASS", "/usr/bin/false")
        .env("SSH_ASKPASS", "/usr/bin/false")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "linux")]
    let cwd_path = PathBuf::from(format!("/proc/self/fd/{}", repo.root_fd.as_raw_fd()));
    #[cfg(not(target_os = "linux"))]
    let cwd_path = repo.root_abs.clone();

    cmd.current_dir(&cwd_path);
    cmd.args([
        "--no-pager",
        "--literal-pathspecs",
        "--no-replace-objects",
        "--no-lazy-fetch",
    ]);
    for cfg in SAFE_CONFIG {
        cmd.args(["-c", cfg]);
    }
    cmd.args(args);

    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }

    let mut child = cmd.spawn().map_err(|_| err("io", "无法启动 git 命令"))?;
    let mut stdout_pipe = child.stdout.take().ok_or_else(|| err("io", "git 输出异常"))?;
    let mut stderr_pipe = child.stderr.take().ok_or_else(|| err("io", "git 错误流异常"))?;

    let err_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr_pipe
            .by_ref()
            .take(MAX_STDERR_BYTES as u64)
            .read_to_end(&mut buf);
        buf
    });

    let (tx, rx) = std::sync::mpsc::channel();
    let out_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let mut truncated = false;
        let mut tmp = [0u8; 16 * 1024];
        loop {
            match stdout_pipe.read(&mut tmp) {
                Ok(0) => break,
                Ok(n) => {
                    let rem = max_stdout.saturating_sub(buf.len());
                    if n > rem {
                        buf.extend_from_slice(&tmp[..rem]);
                        truncated = true;
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                }
                Err(_) => break,
            }
        }
        let _ = tx.send((buf, truncated));
    });

    let deadline = Instant::now() + GIT_TIMEOUT;
    let pid = child.id() as i32;
    let (stdout, truncated) = loop {
        if let Ok((buf, tr)) = rx.try_recv() {
            break (buf, tr);
        }
        if Instant::now() >= deadline {
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
            }
            let _ = child.wait();
            let _ = out_handle.join();
            let _ = err_handle.join();
            return Err(err("io", "Git 操作超时"));
        }
        std::thread::sleep(Duration::from_millis(10));
    };

    if truncated {
        unsafe {
            libc::kill(-pid, libc::SIGKILL);
        }
        let _ = child.wait();
        let _ = out_handle.join();
        let stderr = err_handle.join().unwrap_or_default();
        if !truncate {
            return Err(err("limit", "Git 输出超过大小上限"));
        }
        return Ok(GitOut {
            code: 0,
            stdout,
            stderr,
            truncated: true,
        });
    }

    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                unsafe {
                    libc::kill(-pid, libc::SIGKILL);
                }
                let _ = child.wait();
                let _ = err_handle.join();
                return Err(err("io", "Git 操作超时"));
            }
        }
    };
    let _ = out_handle.join();
    let stderr = err_handle.join().unwrap_or_default();
    Ok(GitOut {
        code: status.code().unwrap_or(-1),
        stdout,
        stderr,
        truncated: false,
    })
}

struct RepoConfig {
    has_filters: bool,
    has_user_name: bool,
    has_user_email: bool,
}

fn load_and_validate_config(repo: &Repo) -> Result<RepoConfig, Value> {
    let out = run_git(
        repo,
        &["config", "--file", ".git/config", "--no-includes", "--null", "--list"],
        MAX_CONFIG_BYTES,
        false,
    )?;
    if out.code != 0 {
        return Err(err("unsupported", "无法读取仓库配置"));
    }
    let mut has_filters = false;
    let mut has_user_name = false;
    let mut has_user_email = false;
    for item in out.stdout.split(|b| *b == 0) {
        if item.is_empty() {
            continue;
        }
        let text = String::from_utf8_lossy(item);
        let (k, v) = text.split_once('\n').unwrap_or((text.as_ref(), ""));
        let key = k.to_ascii_lowercase();
        if key == "include.path" || (key.starts_with("includeif.") && key.ends_with(".path")) {
            return Err(err("unsupported", "不支持包含外部配置文件的仓库"));
        }
        if key == "core.worktree" && !v.is_empty() {
            return Err(err("unsupported", "不支持自定义 core.worktree 的仓库"));
        }
        if key == "core.bare" && matches!(v.to_ascii_lowercase().as_str(), "true" | "1" | "yes") {
            return Err(err("unsupported", "不支持裸仓库"));
        }
        if key == "user.name" && !v.trim().is_empty() {
            has_user_name = true;
        }
        if key == "user.email" && !v.trim().is_empty() {
            has_user_email = true;
        }
        if key.starts_with("filter.")
            && (key.ends_with(".clean") || key.ends_with(".smudge") || key.ends_with(".process"))
            && !v.trim().is_empty()
        {
            has_filters = true;
        }
    }
    Ok(RepoConfig {
        has_filters,
        has_user_name,
        has_user_email,
    })
}

fn verify_git_root(repo: &Repo) -> Result<(), Value> {
    let out = run_git(
        repo,
        &[
            "rev-parse",
            "--is-inside-work-tree",
            "--is-bare-repository",
            "--show-prefix",
        ],
        1024,
        false,
    )?;
    if out.code != 0 {
        return Err(err("missing", "该目录不是有效的 Git 仓库"));
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut lines = text.lines();
    let inside = lines.next().unwrap_or("");
    let bare = lines.next().unwrap_or("");
    let prefix = lines.next().unwrap_or("");
    if inside != "true" || bare != "false" || !prefix.is_empty() {
        return Err(err("unsupported", "请选择独立的 Git 仓库根目录"));
    }
    Ok(())
}

struct StatusEntry {
    path: String,
    x: char,
    y: char,
    original: Option<String>,
}

fn parse_status(bytes: &[u8], pre_truncated: bool) -> (Vec<StatusEntry>, bool) {
    let mut parts = bytes.split(|b| *b == 0);
    let mut entries = Vec::new();
    let mut truncated = pre_truncated;
    while let Some(rec) = parts.next() {
        if rec.is_empty() {
            continue;
        }
        if rec.len() < 4 || rec[2] != b' ' {
            if pre_truncated {
                truncated = true;
                break;
            }
            continue;
        }
        let x = rec[0] as char;
        let y = rec[1] as char;
        let Ok(path) = std::str::from_utf8(&rec[3..]) else {
            continue;
        };
        let mut original = None;
        if matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C') {
            match parts.next() {
                Some(orig_b) if !orig_b.is_empty() => {
                    if let Ok(o) = std::str::from_utf8(orig_b) {
                        original = Some(o.to_string());
                    }
                }
                _ => {
                    truncated = true;
                    break;
                }
            }
        }
        if !valid_relative(path, false) {
            continue;
        }
        if let Some(ref o) = original
            && !valid_relative(o, false)
        {
            continue;
        }
        if entries.len() >= MAX_STATUS_ENTRIES {
            truncated = true;
            break;
        }
        entries.push(StatusEntry {
            path: path.to_string(),
            x,
            y,
            original,
        });
    }
    (entries, truncated)
}

fn status_entries(repo: &Repo) -> Result<(Vec<StatusEntry>, bool), Value> {
    let out = run_git(
        repo,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignored=no",
            "--ignore-submodules=all",
        ],
        MAX_STATUS_BYTES,
        true,
    )?;
    if out.code != 0 {
        return Err(err("io", "读取 Git 状态失败"));
    }
    Ok(parse_status(&out.stdout, out.truncated))
}

fn branch_name(repo: &Repo) -> String {
    if let Ok(out) = run_git(repo, &["symbolic-ref", "--quiet", "--short", "HEAD"], 512, false)
        && out.code == 0
    {
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !s.is_empty() {
            return s;
        }
    }
    if let Ok(out) = run_git(repo, &["rev-parse", "--short", "HEAD"], 128, false)
        && out.code == 0
    {
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !s.is_empty() {
            return s;
        }
    }
    "HEAD".to_string()
}

fn has_head(repo: &Repo) -> bool {
    run_git(repo, &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], 128, false)
        .is_ok_and(|o| o.code == 0)
}

fn map_action_err(stderr: &[u8]) -> Value {
    let msg = String::from_utf8_lossy(stderr).to_ascii_lowercase();
    if msg.contains("index.lock") || msg.contains("unable to lock") || msg.contains("did not match") {
        return err("conflict", "Git 索引冲突或文件状态已变化，请刷新后重试");
    }
    err("io", "Git 操作失败")
}

fn decode_utf8_limited(bytes: &[u8], limit: usize) -> (String, bool) {
    let text = String::from_utf8_lossy(bytes);
    if text.len() <= limit {
        return (text.into_owned(), false);
    }
    let mut end = limit;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    (text[..end].to_string(), true)
}

pub fn op_status(root: &str) -> Value {
    let repo = match Repo::open(root) {
        Ok(r) => r,
        Err(v) => return v,
    };
    let (entries, truncated) = match status_entries(&repo) {
        Ok(v) => v,
        Err(v) => return v,
    };
    let branch = branch_name(&repo);
    let list: Vec<Value> = entries
        .into_iter()
        .map(|e| {
            let mut obj = json!({
                "path": e.path,
                "x": e.x.to_string(),
                "y": e.y.to_string(),
            });
            if let Some(orig) = e.original {
                obj["original"] = json!(orig);
            }
            obj
        })
        .collect();
    json!({"ok": true, "branch": branch, "entries": list, "truncated": truncated})
}

pub fn op_diff(root: &str, path: &str, staged: bool) -> Value {
    let repo = match Repo::open(root) {
        Ok(r) => r,
        Err(v) => return v,
    };
    if repo.has_filters {
        return err("unsupported", "仓库配置了自定义 Git filter，已拒绝执行");
    }
    let exists = match repo.inspect_target(path) {
        Ok(e) => e,
        Err(v) => return v,
    };
    let (entries, _) = match status_entries(&repo) {
        Ok(v) => v,
        Err(v) => return v,
    };
    let entry = entries.iter().find(|e| e.path == path);
    if !exists && entry.is_none() {
        return err("missing", "文件不存在");
    }
    let out = if let Some(e) = entry
        && e.x == '?'
        && e.y == '?'
    {
        if staged {
            return json!({"ok": true, "diff": "", "truncated": false});
        }
        run_git(
            &repo,
            &[
                "diff",
                "--no-index",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--",
                "/dev/null",
                path,
            ],
            MAX_DIFF_BYTES,
            true,
        )
    } else {
        let mut args = vec![
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--ignore-submodules=all",
            "--find-renames",
            "--no-color",
        ];
        if staged {
            args.push("--cached");
        }
        args.push("--");
        if let Some(e) = entry
            && let Some(ref orig) = e.original
            && (staged && matches!(e.x, 'R' | 'C') || !staged && matches!(e.y, 'R' | 'C'))
        {
            args.push(orig.as_str());
        }
        args.push(path);
        run_git(&repo, &args, MAX_DIFF_BYTES, true)
    };
    let out = match out {
        Ok(o) => o,
        Err(v) => return v,
    };
    if out.code != 0 && out.code != 1 {
        return err("io", "读取 Git 差异失败");
    }
    let (diff, str_trunc) = decode_utf8_limited(&out.stdout, MAX_DIFF_BYTES);
    json!({"ok": true, "diff": diff, "truncated": out.truncated || str_trunc})
}

pub fn op_stage(root: &str, path: &str) -> Value {
    let repo = match Repo::open(root) {
        Ok(r) => r,
        Err(v) => return v,
    };
    if repo.has_filters {
        return err("unsupported", "仓库配置了自定义 Git filter，已拒绝执行");
    }
    if let Err(v) = repo.inspect_target(path) {
        return v;
    }
    let (entries, _) = match status_entries(&repo) {
        Ok(v) => v,
        Err(v) => return v,
    };
    let Some(entry) = entries.iter().find(|e| e.path == path) else {
        return err("conflict", "文件不在待暂存列表中，请刷新状态");
    };
    if entry.y == ' ' && entry.x != ' ' && entry.x != '?' {
        return json!({"ok": true});
    }
    let mut args = vec!["add", "-A", "--"];
    if entry.x == ' '
        && entry.y == 'R'
        && let Some(ref orig) = entry.original
    {
        args.push(orig.as_str());
    }
    args.push(path);
    match run_git(&repo, &args, 64 * 1024, true) {
        Ok(out) if out.code == 0 => json!({"ok": true}),
        Ok(out) => map_action_err(&out.stderr),
        Err(v) => v,
    }
}

pub fn op_unstage(root: &str, path: &str) -> Value {
    let repo = match Repo::open(root) {
        Ok(r) => r,
        Err(v) => return v,
    };
    if repo.has_filters {
        return err("unsupported", "仓库配置了自定义 Git filter，已拒绝执行");
    }
    let (entries, _) = match status_entries(&repo) {
        Ok(v) => v,
        Err(v) => return v,
    };
    let Some(entry) = entries.iter().find(|e| e.path == path) else {
        return err("conflict", "文件不在已暂存列表中，请刷新状态");
    };
    if entry.x == ' ' || entry.x == '?' {
        return err("conflict", "文件尚未暂存");
    }
    let mut args = if has_head(&repo) {
        vec!["reset", "-q", "HEAD", "--"]
    } else {
        vec!["rm", "--cached", "-f", "-q", "--"]
    };
    if entry.x == 'R'
        && let Some(ref orig) = entry.original
    {
        args.push(orig.as_str());
    }
    args.push(path);
    match run_git(&repo, &args, 64 * 1024, true) {
        Ok(out) if out.code == 0 => json!({"ok": true}),
        Ok(out) => map_action_err(&out.stderr),
        Err(v) => v,
    }
}

pub fn op_commit(root: &str, message: &str) -> Value {
    let repo = match Repo::open(root) {
        Ok(r) => r,
        Err(v) => return v,
    };
    if repo.has_filters {
        return err("unsupported", "仓库配置了自定义 Git filter，已拒绝执行");
    }
    let trimmed = message.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_COMMIT_MESSAGE_BYTES
        || trimmed.chars().any(|c| c.is_control() && c != '\n' && c != '\t')
    {
        return err("invalid_request", "提交说明无效");
    }
    let (entries, _) = match status_entries(&repo) {
        Ok(v) => v,
        Err(v) => return v,
    };
    if !entries.iter().any(|e| e.x != ' ' && e.x != '?') {
        return err("conflict", "暂存区没有可提交的变更");
    }
    let mut args = vec!["-c", "commit.gpgsign=false"];
    if !repo.has_user_name {
        args.extend(["-c", "user.name=FarHaven"]);
    }
    if !repo.has_user_email {
        args.extend(["-c", "user.email=farhaven@localhost"]);
    }
    args.extend(["commit", "--no-verify", "-m", trimmed]);
    match run_git(&repo, &args, 64 * 1024, true) {
        Ok(out) if out.code == 0 => {
            let commit = run_git(&repo, &["rev-parse", "--short", "HEAD"], 128, false)
                .ok()
                .filter(|o| o.code == 0)
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .filter(|s| !s.is_empty());
            if let Some(hash) = commit {
                json!({"ok": true, "commit": hash})
            } else {
                json!({"ok": true})
            }
        }
        Ok(out) => {
            let lower = String::from_utf8_lossy(&out.stderr).to_ascii_lowercase();
            let stdout_lower = String::from_utf8_lossy(&out.stdout).to_ascii_lowercase();
            if lower.contains("nothing to commit") || stdout_lower.contains("nothing to commit") {
                err("conflict", "暂存区没有可提交的变更")
            } else {
                map_action_err(&out.stderr)
            }
        }
        Err(v) => v,
    }
}
