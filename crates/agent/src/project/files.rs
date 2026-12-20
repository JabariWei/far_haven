use crate::{fs_safe, project::err, sha256::sha256_hex};
use goldcage_protocol::{MAX_TEXT_BYTES, path::valid_relative};
use serde_json::{Value, json};
use std::cmp::Ordering;
use std::io;
use std::os::unix::io::{AsRawFd, OwnedFd};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

const MAX_LIST_ENTRIES: usize = 1000;
const LOCK_TIMEOUT: Duration = Duration::from_secs(1);

fn process_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn split_rel(path: &str) -> Vec<&str> {
    if path.is_empty() {
        Vec::new()
    } else {
        path.split('/').collect()
    }
}

fn map_io_err(e: io::Error) -> Value {
    match e.raw_os_error() {
        Some(libc::ENOENT) => err("missing", "文件或目录不存在"),
        Some(libc::EEXIST) => err("conflict", "目标已存在"),
        Some(libc::ELOOP) => err("unsupported", "不支持操作符号链接"),
        Some(libc::EISDIR) => err("unsupported", "目标是目录，不能按文件读写"),
        Some(libc::ENOTDIR) => err("invalid", "路径中有非目录项"),
        Some(libc::ENOTEMPTY) => err("conflict", "目录不为空，无法删除"),
        Some(libc::EXDEV) => err("unsupported", "不支持跨文件系统移动"),
        Some(libc::EFBIG) => err("limit", "文件超过大小上限"),
        Some(libc::EINVAL) => err("unsupported", "不支持该文件类型"),
        Some(libc::ENOTSUP) => err("unsupported", "当前文件系统不支持该操作"),
        Some(libc::EAGAIN) => err("conflict", "文件已被其他操作修改，请刷新后重试"),
        _ => err("io", "文件操作失败"),
    }
}

fn with_locked_root<F>(f: F) -> Value
where
    F: FnOnce(&OwnedFd) -> Value,
{
    let _guard = process_lock().lock().unwrap();
    let root = match fs_safe::open_root() {
        Ok(fd) => fd,
        Err(e) => return map_io_err(e),
    };
    match fs_safe::lock_exclusive_timeout(root.as_raw_fd(), LOCK_TIMEOUT) {
        Ok(true) => {
            let res = f(&root);
            fs_safe::flock_unlock(root.as_raw_fd());
            res
        }
        Ok(false) => err("conflict", "目录正在被其他操作占用，请稍后重试"),
        Err(e) => map_io_err(e),
    }
}

fn decode_text(bytes: &[u8]) -> Result<String, Value> {
    if bytes.contains(&0) {
        return Err(err("unsupported", "不支持读写二进制文件"));
    }
    String::from_utf8(bytes.to_vec()).map_err(|_| err("unsupported", "文件不是有效的 UTF-8 文本"))
}

pub fn read_bytes(path: &str, limit: usize) -> Result<Vec<u8>, (&'static str, &'static str)> {
    if !valid_relative(path, false) {
        return Err(("invalid", "路径无效"));
    }
    let parts = split_rel(path);
    let name = parts[parts.len() - 1];
    let root = fs_safe::open_root().map_err(|_| ("io", "无法打开工作区"))?;
    let parent = fs_safe::open_parent_dir(root.as_raw_fd(), &parts).map_err(|e| match e.raw_os_error() {
        Some(libc::ENOENT) => ("missing", "文件不存在"),
        Some(libc::ELOOP) => ("unsupported", "不支持读取符号链接"),
        _ => ("io", "无法打开目录"),
    })?;
    let (fd, _) = fs_safe::open_regular_at(parent.as_raw_fd(), name).map_err(|e| match e.raw_os_error() {
        Some(libc::ENOENT) => ("missing", "文件不存在"),
        Some(libc::ELOOP) => ("unsupported", "不支持读取符号链接"),
        Some(libc::EISDIR) => ("unsupported", "目标是目录"),
        Some(libc::EINVAL) => ("unsupported", "不支持该文件类型"),
        _ => ("io", "读取文件失败"),
    })?;
    fs_safe::read_fd_limited(fd.as_raw_fd(), limit).map_err(|e| match e.raw_os_error() {
        Some(libc::EFBIG) => ("limit", "文件超过大小上限"),
        _ => ("io", "读取文件失败"),
    })
}

pub fn op_list(path: &str) -> Value {
    let root = match fs_safe::open_root() {
        Ok(fd) => fd,
        Err(e) => return map_io_err(e),
    };
    let parts = split_rel(path);
    let target = match fs_safe::open_target_dir(root.as_raw_fd(), &parts) {
        Ok(fd) => fd,
        Err(e) => return map_io_err(e),
    };
    let raw_entries = match fs_safe::list_dir_names(target.as_raw_fd()) {
        Ok(v) => v,
        Err(e) => return map_io_err(e),
    };
    let mut items: Vec<(String, &'static str, u64)> = raw_entries
        .into_iter()
        .filter(|(name, _)| valid_relative(name, false))
        .map(|(name, st)| {
            let kind = if st.is_dir() {
                "dir"
            } else if st.is_reg() {
                "file"
            } else if st.is_symlink() {
                "link"
            } else {
                "other"
            };
            (name, kind, st.size)
        })
        .collect();
    items.sort_by(|a, b| match (a.1 == "dir", b.1 == "dir") {
        (true, false) => Ordering::Less,
        (false, true) => Ordering::Greater,
        _ => a.0.cmp(&b.0),
    });
    let truncated = items.len() > MAX_LIST_ENTRIES;
    items.truncate(MAX_LIST_ENTRIES);
    let entries: Vec<Value> = items
        .into_iter()
        .map(|(name, kind, size)| json!({"name": name, "kind": kind, "size": size}))
        .collect();
    json!({"ok": true, "entries": entries, "truncated": truncated})
}

pub fn op_read(path: &str) -> Value {
    let root = match fs_safe::open_root() {
        Ok(fd) => fd,
        Err(e) => return map_io_err(e),
    };
    let parts = split_rel(path);
    let name = parts[parts.len() - 1];
    let parent = match fs_safe::open_parent_dir(root.as_raw_fd(), &parts) {
        Ok(fd) => fd,
        Err(e) => return map_io_err(e),
    };
    let (fd, _) = match fs_safe::open_regular_at(parent.as_raw_fd(), name) {
        Ok(v) => v,
        Err(e) => return map_io_err(e),
    };
    let bytes = match fs_safe::read_fd_limited(fd.as_raw_fd(), MAX_TEXT_BYTES) {
        Ok(b) => b,
        Err(e) => return map_io_err(e),
    };
    let text = match decode_text(&bytes) {
        Ok(t) => t,
        Err(v) => return v,
    };
    let version = sha256_hex(&bytes);
    json!({"ok": true, "text": text, "version": version})
}

pub fn op_write(path: &str, text: &str, version: &str) -> Value {
    let data = text.as_bytes();
    if data.len() > MAX_TEXT_BYTES || data.contains(&0) {
        return err("invalid_request", "文件内容无效");
    }
    with_locked_root(|root| {
        let parts = split_rel(path);
        let name = parts[parts.len() - 1];
        let parent = match fs_safe::open_parent_dir(root.as_raw_fd(), &parts) {
            Ok(fd) => fd,
            Err(e) => return map_io_err(e),
        };
        let (fd, st) = match fs_safe::open_regular_at(parent.as_raw_fd(), name) {
            Ok(v) => v,
            Err(e) => return map_io_err(e),
        };
        let current = match fs_safe::read_fd_limited(fd.as_raw_fd(), MAX_TEXT_BYTES) {
            Ok(b) => b,
            Err(e) => return map_io_err(e),
        };
        if let Err(v) = decode_text(&current) {
            return v;
        }
        if sha256_hex(&current) != version {
            return err("conflict", "文件已被其他操作修改，请先查看最新内容");
        }
        if let Err(e) = fs_safe::atomic_replace_at(parent.as_raw_fd(), name, data, st.mode, Some(st)) {
            return map_io_err(e);
        }
        json!({"ok": true, "version": sha256_hex(data)})
    })
}

pub fn op_create(path: &str) -> Value {
    with_locked_root(|root| {
        let parts = split_rel(path);
        let name = parts[parts.len() - 1];
        let parent = match fs_safe::open_parent_dir(root.as_raw_fd(), &parts) {
            Ok(fd) => fd,
            Err(e) => return map_io_err(e),
        };
        match fs_safe::create_exclusive_at(parent.as_raw_fd(), name, 0o666) {
            Ok(fd) => {
                let _ = fs_safe::fsync_fd(fd.as_raw_fd());
                json!({"ok": true, "version": sha256_hex(b"")})
            }
            Err(e) => map_io_err(e),
        }
    })
}

pub fn op_mkdir(path: &str) -> Value {
    with_locked_root(|root| {
        let parts = split_rel(path);
        let name = parts[parts.len() - 1];
        let parent = match fs_safe::open_parent_dir(root.as_raw_fd(), &parts) {
            Ok(fd) => fd,
            Err(e) => return map_io_err(e),
        };
        match fs_safe::mkdir_at(parent.as_raw_fd(), name, 0o777) {
            Ok(()) => json!({"ok": true}),
            Err(e) => map_io_err(e),
        }
    })
}

pub fn op_rename(path: &str, to: &str) -> Value {
    if path == to {
        return err("conflict", "目标路径已存在");
    }
    if to.starts_with(&format!("{path}/")) {
        return err("invalid", "不能将目录移动到自身内部");
    }
    with_locked_root(|root| {
        let src_parts = split_rel(path);
        let dst_parts = split_rel(to);
        let src_name = src_parts[src_parts.len() - 1];
        let dst_name = dst_parts[dst_parts.len() - 1];
        let src_parent = match fs_safe::open_parent_dir(root.as_raw_fd(), &src_parts) {
            Ok(fd) => fd,
            Err(e) => return map_io_err(e),
        };
        let src_st = match fs_safe::lstat_at(src_parent.as_raw_fd(), src_name) {
            Ok(st) => st,
            Err(e) => return map_io_err(e),
        };
        if src_st.is_symlink() || (!src_st.is_reg() && !src_st.is_dir()) {
            return err("unsupported", "不支持移动符号链接或特殊文件");
        }
        let dst_parent = match fs_safe::open_parent_dir(root.as_raw_fd(), &dst_parts) {
            Ok(fd) => fd,
            Err(e) => return map_io_err(e),
        };
        if let Err(e) = fs_safe::rename_noreplace_at(
            src_parent.as_raw_fd(),
            src_name,
            dst_parent.as_raw_fd(),
            dst_name,
            src_st.is_dir(),
        ) {
            return map_io_err(e);
        }
        json!({"ok": true})
    })
}

pub fn op_delete(path: &str, version: &str) -> Value {
    with_locked_root(|root| {
        let parts = split_rel(path);
        let name = parts[parts.len() - 1];
        let parent = match fs_safe::open_parent_dir(root.as_raw_fd(), &parts) {
            Ok(fd) => fd,
            Err(e) => return map_io_err(e),
        };
        let st = match fs_safe::lstat_at(parent.as_raw_fd(), name) {
            Ok(st) => st,
            Err(e) => return map_io_err(e),
        };
        if st.is_dir() {
            if !version.is_empty() {
                return err("conflict", "目标已变为目录，请刷新后重试");
            }
            let dir_fd = match fs_safe::open_dir_at(parent.as_raw_fd(), name) {
                Ok(fd) => fd,
                Err(e) => return map_io_err(e),
            };
            let post = match fs_safe::fstat_fd(dir_fd.as_raw_fd()) {
                Ok(s) => s,
                Err(e) => return map_io_err(e),
            };
            if post.dev != st.dev || post.ino != st.ino {
                return err("conflict", "目录已变化，请刷新后重试");
            }
            match fs_safe::dir_is_empty(dir_fd.as_raw_fd()) {
                Ok(true) => {}
                Ok(false) => return err("conflict", "目录不为空，无法删除"),
                Err(e) => return map_io_err(e),
            }
            return match fs_safe::unlink_at(parent.as_raw_fd(), name, true) {
                Ok(()) => json!({"ok": true}),
                Err(e) => map_io_err(e),
            };
        }
        if !st.is_reg() {
            return err("unsupported", "不支持删除符号链接或特殊文件");
        }
        if version.is_empty() {
            return err("conflict", "目标不是目录，请刷新后重试");
        }
        let (fd, open_st) = match fs_safe::open_regular_at(parent.as_raw_fd(), name) {
            Ok(v) => v,
            Err(e) => return map_io_err(e),
        };
        let bytes = match fs_safe::read_fd_limited(fd.as_raw_fd(), MAX_TEXT_BYTES) {
            Ok(b) => b,
            Err(e) => return map_io_err(e),
        };
        if let Err(v) = decode_text(&bytes) {
            return v;
        }
        if sha256_hex(&bytes) != version {
            return err("conflict", "文件已被其他操作修改，请刷新后重试");
        }
        let cur = match fs_safe::lstat_at(parent.as_raw_fd(), name) {
            Ok(s) => s,
            Err(e) => return map_io_err(e),
        };
        if !cur.is_reg() || !cur.same_version(&open_st) {
            return err("conflict", "文件已变化，请刷新后重试");
        }
        match fs_safe::unlink_at(parent.as_raw_fd(), name, false) {
            Ok(()) => json!({"ok": true}),
            Err(e) => map_io_err(e),
        }
    })
}
