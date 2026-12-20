use crate::{ALLOWED_PREVIEW_PORTS, MAX_TITLE_CHARS, SESSION_ID_LEN};

pub fn has_windows_drive(path: &str) -> bool {
    let b = path.as_bytes();
    b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':'
}

pub fn valid_relative(path: &str, allow_empty: bool) -> bool {
    if path.len() > 2048 {
        return false;
    }
    if path.is_empty() {
        return allow_empty;
    }
    if path.starts_with('/')
        || has_windows_drive(path)
        || path.chars().any(|ch| ch.is_control() || ch == '\\')
    {
        return false;
    }
    path.split('/').all(|segment| {
        !segment.is_empty()
            && segment != "."
            && segment != ".."
            && !segment.eq_ignore_ascii_case(".git")
            && segment.len() <= 255
    })
}

pub fn valid_version(version: &str, allow_empty: bool) -> bool {
    (allow_empty && version.is_empty())
        || (version.len() == 64 && version.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
}

pub fn valid_preview_http_path(path: &str) -> bool {
    path.len() <= 2048
        && path.starts_with('/')
        && !path.starts_with("//")
        && !path.chars().any(|ch| ch.is_control() || ch == '\\')
}

pub fn allowed_preview_port(port: u16) -> bool {
    ALLOWED_PREVIEW_PORTS.contains(&port)
}

pub fn is_hex_id(value: &str) -> bool {
    value.len() == SESSION_ID_LEN
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn is_session_id(value: &str) -> bool {
    value == "main" || is_hex_id(value)
}

pub fn clean_title(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > MAX_TITLE_CHARS
        || trimmed
            .chars()
            .any(|ch| ch.is_control() || matches!(ch, '\u{2028}' | '\u{2029}'))
    {
        return None;
    }
    Some(trimmed.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_relative_paths_and_ids() {
        assert!(valid_relative("", true));
        assert!(!valid_relative("", false));
        assert!(valid_relative("src/lib.rs", false));
        assert!(!valid_relative("/etc/passwd", false));
        assert!(!valid_relative("C:/a", false));
        assert!(!valid_relative("a/../b", false));
        assert!(!valid_relative("a/./b", false));
        assert!(!valid_relative(".Git/config", false));
        assert!(!valid_relative("a\\b", false));
        assert!(!valid_relative("a\0b", false));
        assert!(!valid_relative(&"a".repeat(256), false));
        assert!(valid_relative(&"a".repeat(255), false));
        assert!(is_session_id("main"));
        assert!(is_session_id(&"0123456789abcdef".repeat(2)));
        assert!(!is_session_id(&"0123456789ABCDEF".repeat(2)));
        assert_eq!(clean_title("  你好世界  ").as_deref(), Some("你好世界"));
        assert_eq!(clean_title("bad\ntitle"), None);
        assert_eq!(clean_title("bad\u{2028}title"), None);
        assert_eq!(clean_title(&"字".repeat(61)), None);
        assert!(clean_title(&"字".repeat(60)).is_some());
    }
}
