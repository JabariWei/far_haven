//! Single canonical non-sourcing `.env` parser and atomic writer shared across server & CLI.

use std::fs;
use std::io::Write;
use std::path::Path;

pub fn get<'a>(text: &'a str, key: &str) -> &'a str {
    for line in text.lines().rev() {
        let line = line.trim_start();
        let line = line.strip_prefix("export ").unwrap_or(line).trim_start();
        if let Some((k, value)) = line.split_once(['=', ':'])
            && k.trim() == key
        {
            let v = value.trim();
            if v.starts_with(['\'', '"']) {
                return v[1..].rsplit_once(&v[..1]).map_or(v, |(s, _)| s);
            }
            return v.split_once(" #").map_or(v, |(s, _)| s.trim_end());
        }
    }
    ""
}

pub fn format_value(value: &str) -> String {
    if value.is_empty() {
        return String::new();
    }
    let needs_quote = value
        .bytes()
        .any(|b| matches!(b, b' ' | b'\t' | b'#' | b'$' | b'"' | b'\'' | b'\\'));
    if !needs_quote {
        return value.to_string();
    }
    if !value.contains('\'') {
        return format!("'{value}'");
    }
    let escaped = value.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{escaped}\"")
}

pub fn set(path: &Path, key: &str, value: &str) -> Result<(), &'static str> {
    if key.is_empty()
        || !key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err("配置键名无效");
    }
    if value.contains(['\r', '\n']) {
        return Err("配置值不能包含换行符");
    }
    if path.is_symlink() {
        return Err("配置文件不能是符号链接");
    }
    let existing = if path.exists() {
        fs::read_to_string(path).map_err(|_| "读取配置文件失败")?
    } else {
        String::new()
    };
    let mut lines: Vec<String> = Vec::new();
    for line in existing.lines() {
        let trimmed = line.trim_start();
        let stripped = trimmed.strip_prefix("export ").unwrap_or(trimmed).trim_start();
        if let Some((k, _)) = stripped.split_once(['=', ':'])
            && k.trim() == key
        {
            continue;
        }
        lines.push(line.to_string());
    }
    lines.push(format!("{key}={}", format_value(value)));
    let mut out = lines.join("\n");
    out.push('\n');

    let parent = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|_| "创建临时配置失败")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(tmp.path(), fs::Permissions::from_mode(0o600));
    }
    tmp.write_all(out.as_bytes()).map_err(|_| "写入配置文件失败")?;
    tmp.flush().map_err(|_| "刷新配置文件失败")?;
    tmp.persist(path).map_err(|_| "保存配置文件失败")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_updates_env_atomically() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join(".env");
        fs::write(&p, "# comment\nexport FOO = 'bar'\nFOO=baz # trailing\nKEEP=1\n").unwrap();
        let txt = fs::read_to_string(&p).unwrap();
        assert_eq!(get(&txt, "FOO"), "baz");
        assert_eq!(get(&txt, "KEEP"), "1");
        set(&p, "FOO", "a b # c").unwrap();
        let next = fs::read_to_string(&p).unwrap();
        assert_eq!(get(&next, "FOO"), "a b # c");
        assert_eq!(get(&next, "KEEP"), "1");
        assert!(next.contains("# comment"));
        assert_eq!(next.matches("FOO=").count(), 1);
    }
}
