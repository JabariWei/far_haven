//! Single authoritative preview module: static sanitized file & loopback HTTP snapshots.
//! Zero proxy env usage, no redirects, no subresource fetch in HTTP mode, strict allowlist HTML/CSS rebuild.

use crate::project::{err, files};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use goldcage_protocol::{
    MAX_HTTP_PREVIEW_BYTES, MAX_PREVIEW_IMAGE_OUTPUT, MAX_PREVIEW_OUTPUT,
    path::{allowed_preview_port, valid_preview_http_path, valid_relative},
};
use percent_encoding::{percent_decode, utf8_percent_encode, AsciiSet, CONTROLS};
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::{Duration, Instant};

const HTTP_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_INLINE_ASSETS: usize = 32;
const MAX_INLINE_CSS_BYTES: usize = 256 * 1024;
const MAX_INLINE_CSS_TOTAL: usize = 512 * 1024;
const MAX_INLINE_IMAGE_BYTES: usize = 256 * 1024;
const MAX_INLINE_IMAGE_TOTAL: usize = 768 * 1024;
const MAX_FILE_IMAGE_BYTES: usize = ((MAX_PREVIEW_IMAGE_OUTPUT - 128) / 4) * 3;
const MAX_HTML_DEPTH: usize = 128;
const MAX_HTML_TAGS: usize = 20_000;

const PATH_ENCODE_SET: &AsciiSet = &CONTROLS
    .add(b' ')
    .add(b'"')
    .add(b'<')
    .add(b'>')
    .add(b'`')
    .add(b'#')
    .add(b'{')
    .add(b'}');

const DROP_CONTENT_TAGS: &[&str] = &[
    "script", "iframe", "object", "applet", "svg", "math", "template", "noscript", "noembed",
    "noframes", "xmp", "plaintext", "title", "textarea", "select", "option", "optgroup",
    "datalist", "audio", "video", "canvas", "map", "portal", "frameset",
];

const DROP_VOID_TAGS: &[&str] = &[
    "area", "base", "basefont", "bgsound", "embed", "frame", "image", "input", "isindex",
    "keygen", "meta", "param", "source", "track",
];

const ALLOWED_TAGS: &[&str] = &[
    "a", "abbr", "address", "article", "aside", "b", "bdi", "bdo", "blockquote", "br", "caption",
    "cite", "code", "col", "colgroup", "data", "dd", "del", "details", "dfn", "div", "dl", "dt",
    "em", "figcaption", "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup",
    "hr", "i", "img", "ins", "kbd", "li", "main", "mark", "nav", "ol", "p", "pre", "q", "rp", "rt",
    "ruby", "s", "samp", "section", "small", "span", "strong", "sub", "summary", "sup", "table",
    "tbody", "td", "tfoot", "th", "thead", "time", "tr", "u", "ul", "var", "wbr",
];

const VOID_TAGS: &[&str] = &["br", "col", "hr", "img", "wbr"];

const CSS_BAD_FUNCS: &[&str] = &[
    "url", "src", "image", "image-set", "-webkit-image-set", "cross-fade", "-webkit-cross-fade",
    "element", "paint", "expression",
];

struct AssetState {
    base_dir: String,
    assets_used: usize,
    css_total: usize,
    img_total: usize,
}

impl AssetState {
    fn new(file_path: &str) -> Self {
        let base_dir = match file_path.rsplit_once('/') {
            Some((dir, _)) => dir.to_string(),
            None => String::new(),
        };
        Self {
            base_dir,
            assets_used: 0,
            css_total: 0,
            img_total: 0,
        }
    }

    fn resolve_local(&self, raw_ref: &str, base_dir: &str) -> Option<String> {
        let cleaned = raw_ref.split(['?', '#']).next()?.trim();
        if cleaned.is_empty()
            || cleaned.starts_with('/')
            || cleaned.starts_with("//")
            || cleaned.contains("://")
            || cleaned.contains('\\')
        {
            return None;
        }
        let lower = cleaned.to_ascii_lowercase();
        if lower.starts_with("data:")
            || lower.starts_with("javascript:")
            || lower.starts_with("vbscript:")
            || lower.starts_with("blob:")
            || lower.starts_with("file:")
        {
            return None;
        }
        let decoded = percent_decode(cleaned.as_bytes()).decode_utf8().ok()?;
        let mut parts: Vec<String> = if base_dir.is_empty() {
            Vec::new()
        } else {
            base_dir.split('/').map(str::to_string).collect()
        };
        for seg in decoded.split('/') {
            if seg.is_empty() || seg == "." {
                continue;
            }
            if seg == ".." {
                parts.pop()?;
            } else {
                parts.push(seg.to_string());
            }
        }
        let rel = parts.join("/");
        if valid_relative(&rel, false) {
            Some(rel)
        } else {
            None
        }
    }

    fn read_css(&mut self, href: &str, base_dir: &str) -> Option<(String, String)> {
        if self.assets_used >= MAX_INLINE_ASSETS {
            return None;
        }
        self.assets_used += 1;
        let rel = self.resolve_local(href, base_dir)?;
        if !rel.to_ascii_lowercase().ends_with(".css") {
            return None;
        }
        let rem = MAX_INLINE_CSS_TOTAL.saturating_sub(self.css_total);
        let cap = MAX_INLINE_CSS_BYTES.min(rem);
        if cap == 0 {
            return None;
        }
        let bytes = files::read_bytes(&rel, cap).ok()?;
        self.css_total += bytes.len();
        let next_base = rel.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default();
        let text = String::from_utf8_lossy(&bytes).into_owned();
        Some((text, next_base))
    }

    fn read_image_data_uri(&mut self, src: &str, base_dir: &str) -> Option<String> {
        if self.assets_used >= MAX_INLINE_ASSETS {
            return None;
        }
        self.assets_used += 1;
        let rel = self.resolve_local(src, base_dir)?;
        let mime = image_mime_for_path(&rel)?;
        let rem = MAX_INLINE_IMAGE_TOTAL.saturating_sub(self.img_total);
        let cap = MAX_INLINE_IMAGE_BYTES.min(rem);
        if cap == 0 {
            return None;
        }
        let bytes = files::read_bytes(&rel, cap).ok()?;
        if bytes.is_empty() {
            return None;
        }
        self.img_total += bytes.len();
        Some(format!("data:{mime};base64,{}", B64.encode(bytes)))
    }
}

fn image_mime_for_path(path: &str) -> Option<&'static str> {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".png") {
        Some("image/png")
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        Some("image/jpeg")
    } else if lower.ends_with(".webp") {
        Some("image/webp")
    } else if lower.ends_with(".gif") {
        Some("image/gif")
    } else if lower.ends_with(".avif") {
        Some("image/avif")
    } else {
        None
    }
}

fn text_kind_for_path(path: &str) -> Option<&'static str> {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".html") || lower.ends_with(".htm") {
        Some("html")
    } else if lower.ends_with(".md") || lower.ends_with(".markdown") {
        Some("markdown")
    } else if lower.ends_with(".txt") || lower.ends_with(".json") {
        Some("text")
    } else {
        None
    }
}

fn validate_data_image_uri(raw: &str, max_bytes: usize) -> Option<String> {
    let s = raw.trim();
    let rest = s.strip_prefix("data:").or_else(|| {
        if s.len() >= 5 && s[..5].eq_ignore_ascii_case("data:") {
            Some(&s[5..])
        } else {
            None
        }
    })?;
    let (meta, b64) = rest.split_once(',')?;
    let meta_l = meta.to_ascii_lowercase();
    let mime = match meta_l.as_str() {
        "image/png;base64" => "image/png",
        "image/jpeg;base64" => "image/jpeg",
        "image/webp;base64" => "image/webp",
        "image/gif;base64" => "image/gif",
        "image/avif;base64" => "image/avif",
        _ => return None,
    };
    let clean_b64: String = b64.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    if clean_b64.is_empty() {
        return None;
    }
    let decoded = B64.decode(&clean_b64).ok()?;
    if decoded.is_empty() || decoded.len() > max_bytes {
        return None;
    }
    Some(format!("data:{mime};base64,{}", B64.encode(decoded)))
}

fn ok_response(kind: &'static str, content: String) -> Value {
    let out = json!({"ok": true, "kind": kind, "content": content});
    let len = serde_json::to_vec(&out).map(|v| v.len()).unwrap_or(usize::MAX);
    if kind == "image" {
        if len > MAX_PREVIEW_IMAGE_OUTPUT {
            return err("limit", "图片超过 18 MiB 预览上限");
        }
    } else if len > MAX_PREVIEW_OUTPUT {
        return err("limit", "预览内容超过 2 MiB 上限");
    }
    out
}

pub fn op_file(path: &str) -> Value {
    if !valid_relative(path, false) {
        return err("invalid", "路径无效");
    }
    if let Some(mime) = image_mime_for_path(path) {
        let bytes = match files::read_bytes(path, MAX_FILE_IMAGE_BYTES) {
            Ok(b) => b,
            Err((code, msg)) => return err(code, msg),
        };
        if bytes.is_empty() {
            return err("unsupported", "图片文件为空");
        }
        return ok_response("image", format!("data:{mime};base64,{}", B64.encode(bytes)));
    }
    let Some(kind) = text_kind_for_path(path) else {
        return err("unsupported", "不支持预览该文件类型");
    };
    let bytes = match files::read_bytes(path, MAX_PREVIEW_OUTPUT) {
        Ok(b) => b,
        Err((code, msg)) => return err(code, msg),
    };
    let raw = String::from_utf8_lossy(&bytes);
    let text = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
    if kind == "html" {
        let mut state = AssetState::new(path);
        match sanitize_html(text, Some(&mut state)) {
            Ok(cleaned) => ok_response("html", cleaned),
            Err(v) => v,
        }
    } else {
        ok_response(kind, text.to_string())
    }
}

fn validate_http_path(raw: &str) -> Option<String> {
    if !valid_preview_http_path(raw) {
        return None;
    }
    let before_hash = raw.split('#').next().unwrap_or(raw);
    if before_hash.contains("://") {
        return None;
    }
    // Check up to 8 rounds of percent-decoding to block double-encoded traversal/CRLF/backslash.
    let mut cur = before_hash.to_string();
    for _ in 0..8 {
        if cur.contains("..")
            || cur.contains('\\')
            || cur.starts_with("//")
            || cur.contains("://")
            || cur.chars().any(|c| c.is_control())
        {
            return None;
        }
        let bytes = cur.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' {
                if i + 2 >= bytes.len()
                    || !bytes[i + 1].is_ascii_hexdigit()
                    || !bytes[i + 2].is_ascii_hexdigit()
                {
                    return None;
                }
                i += 3;
            } else {
                i += 1;
            }
        }
        let next = percent_decode(cur.as_bytes()).decode_utf8().ok()?.into_owned();
        if next == cur {
            break;
        }
        cur = next;
    }
    if cur.contains("..")
        || cur.contains('\\')
        || cur.starts_with("//")
        || cur.contains("://")
        || cur.chars().any(|c| c.is_control())
    {
        return None;
    }
    Some(utf8_percent_encode(before_hash, PATH_ENCODE_SET).to_string())
}

fn parse_http_kind(ct_header: &str) -> Option<&'static str> {
    let media = ct_header.split(';').next()?.trim().to_ascii_lowercase();
    if media.is_empty() {
        return None;
    }
    match media.as_str() {
        "text/html" | "application/xhtml+xml" => Some("html"),
        "text/markdown" | "text/x-markdown" => Some("markdown"),
        "image/png" => Some("image"),
        "image/jpeg" => Some("image"),
        "image/webp" => Some("image"),
        "image/gif" => Some("image"),
        "image/avif" => Some("image"),
        "application/json"
        | "application/xml"
        | "application/javascript"
        | "application/x-javascript"
        | "application/ecmascript" => Some("text"),
        m if m.starts_with("text/") => Some("text"),
        m if m.starts_with("application/") && (m.ends_with("+json") || m.ends_with("+xml")) => {
            Some("text")
        }
        _ => None,
    }
}

fn image_mime_from_ct(ct_header: &str) -> Option<&'static str> {
    match ct_header.split(';').next()?.trim().to_ascii_lowercase().as_str() {
        "image/png" => Some("image/png"),
        "image/jpeg" => Some("image/jpeg"),
        "image/webp" => Some("image/webp"),
        "image/gif" => Some("image/gif"),
        "image/avif" => Some("image/avif"),
        _ => None,
    }
}

fn set_remaining_timeout(stream: &TcpStream, deadline: Instant) -> Result<(), Value> {
    let now = Instant::now();
    if now >= deadline {
        return Err(err("io", "请求本地服务超时。"));
    }
    let rem = (deadline - now).max(Duration::from_millis(1));
    let _ = stream.set_read_timeout(Some(rem));
    let _ = stream.set_write_timeout(Some(rem));
    Ok(())
}

fn read_chunked_body(
    stream: &mut TcpStream,
    initial: &[u8],
    deadline: Instant,
    limit: usize,
) -> Result<Vec<u8>, Value> {
    let mut buf = initial.to_vec();
    let mut out = Vec::new();
    let mut pos = 0usize;
    let mut tmp = [0u8; 8192];

    let read_more = |stream: &mut TcpStream, buf: &mut Vec<u8>, tmp: &mut [u8; 8192]| -> Result<usize, Value> {
        set_remaining_timeout(stream, deadline)?;
        match stream.read(tmp) {
            Ok(n) => {
                buf.extend_from_slice(&tmp[..n]);
                Ok(n)
            }
            Err(e) if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) => {
                Err(err("io", "请求本地服务超时。"))
            }
            Err(_) => Err(err("io", "请求本地服务失败。")),
        }
    };

    loop {
        let line_end = loop {
            if let Some(rel) = buf[pos..].windows(2).position(|w| w == b"\r\n") {
                break pos + rel;
            }
            if buf.len() - pos > 1024 {
                return Err(err("io", "本地服务分块响应格式无效"));
            }
            if read_more(stream, &mut buf, &mut tmp)? == 0 {
                return Err(err("io", "本地服务响应提前结束"));
            }
        };
        let size_line = std::str::from_utf8(&buf[pos..line_end])
            .map_err(|_| err("io", "本地服务分块响应格式无效"))?;
        let hex = size_line.split(';').next().unwrap_or("").trim();
        let chunk_len = usize::from_str_radix(hex, 16)
            .map_err(|_| err("io", "本地服务分块响应格式无效"))?;
        pos = line_end + 2;
        if chunk_len == 0 {
            break;
        }
        if out.len() + chunk_len > limit {
            return Err(err("limit", "本地服务响应超过 512 KiB 上限"));
        }
        while buf.len() - pos < chunk_len + 2 {
            if read_more(stream, &mut buf, &mut tmp)? == 0 {
                return Err(err("io", "本地服务响应提前结束"));
            }
        }
        out.extend_from_slice(&buf[pos..pos + chunk_len]);
        if &buf[pos + chunk_len..pos + chunk_len + 2] != b"\r\n" {
            return Err(err("io", "本地服务分块响应格式无效"));
        }
        pos += chunk_len + 2;
        if pos > 16384 {
            buf.drain(..pos);
            pos = 0;
        }
    }
    Ok(out)
}

pub fn op_http(port: u16, raw_path: &str) -> Value {
    if !allowed_preview_port(port) {
        return err("invalid", "预览端口不允许");
    }
    let Some(req_path) = validate_http_path(raw_path) else {
        return err("invalid", "路径无效");
    };
    let deadline = Instant::now() + HTTP_TIMEOUT;
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = match TcpStream::connect_timeout(&addr, HTTP_TIMEOUT) {
        Ok(s) => s,
        Err(e) if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) => {
            return err("io", "请求本地服务超时。");
        }
        Err(_) => return err("io", "请求本地服务失败。"),
    };
    if let Err(v) = set_remaining_timeout(&stream, deadline) {
        return v;
    }
    let req = format!(
        "GET {req_path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: */*\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n"
    );
    if let Err(e) = stream.write_all(req.as_bytes()) {
        return if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) {
            err("io", "请求本地服务超时。")
        } else {
            err("io", "请求本地服务失败。")
        };
    }

    let mut raw = Vec::new();
    let mut tmp = [0u8; 8192];
    let mut content_type = String::new();
    let mut content_encoding = String::new();
    let mut content_length: Option<usize> = None;
    let mut chunked = false;

    let (status_code, header_end) = loop {
        if let Err(v) = set_remaining_timeout(&stream, deadline) {
            return v;
        }
        let n = match stream.read(&mut tmp) {
            Ok(0) => return err("io", "请求本地服务失败。"),
            Ok(n) => n,
            Err(e) if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) => {
                return err("io", "请求本地服务超时。");
            }
            Err(_) => return err("io", "请求本地服务失败。"),
        };
        raw.extend_from_slice(&tmp[..n]);
        if raw.len() > 64 * 1024 {
            return err("io", "本地服务响应头过大");
        }
        let mut headers = [httparse::EMPTY_HEADER; 64];
        let mut resp = httparse::Response::new(&mut headers);
        match resp.parse(&raw) {
            Ok(httparse::Status::Complete(pos)) => {
                let code = resp.code.unwrap_or(0);
                for h in resp.headers.iter() {
                    let name = h.name.to_ascii_lowercase();
                    let val = String::from_utf8_lossy(h.value).trim().to_string();
                    match name.as_str() {
                        "content-type" => content_type = val,
                        "content-encoding" => content_encoding = val.to_ascii_lowercase(),
                        "content-length" => {
                            if let Ok(len) = val.parse::<usize>() {
                                content_length = Some(len);
                            } else {
                                return err("io", "本地服务响应头无效");
                            }
                        }
                        "transfer-encoding" if val.to_ascii_lowercase().contains("chunked") => {
                            chunked = true;
                        }
                        _ => {}
                    }
                }
                break (code, pos);
            }
            Ok(httparse::Status::Partial) => continue,
            Err(_) => return err("io", "本地服务响应格式无效"),
        }
    };

    match status_code {
        200 => {}
        404 | 410 => return err("missing", "本地服务返回 404"),
        300..=399 => return err("unsupported", "预览不跟随重定向"),
        _ => return err("io", "本地服务返回非 200 状态"),
    }
    if !content_encoding.is_empty() && content_encoding != "identity" {
        return err("unsupported", "不支持压缩的本地预览响应");
    }
    let Some(kind) = parse_http_kind(&content_type) else {
        return err("unsupported", "不支持预览该响应类型");
    };
    let body_limit = if kind == "image" {
        MAX_FILE_IMAGE_BYTES
    } else {
        MAX_HTTP_PREVIEW_BYTES
    };
    let limit_msg = if kind == "image" {
        "图片超过 18 MiB 预览上限"
    } else {
        "本地服务响应超过 512 KiB 上限"
    };
    if let Some(len) = content_length
        && len > body_limit
    {
        return err("limit", limit_msg);
    }
    let initial = &raw[header_end..];
    let body = if chunked {
        match read_chunked_body(&mut stream, initial, deadline, body_limit) {
            Ok(b) => b,
            Err(v) => return v,
        }
    } else {
        let mut out = initial.to_vec();
        if out.len() > body_limit {
            return err("limit", limit_msg);
        }
        loop {
            if let Some(exp) = content_length
                && out.len() >= exp
            {
                break;
            }
            if let Err(v) = set_remaining_timeout(&stream, deadline) {
                return v;
            }
            match stream.read(&mut tmp) {
                Ok(0) => break,
                Ok(n) => {
                    if out.len() + n > body_limit {
                        return err("limit", limit_msg);
                    }
                    out.extend_from_slice(&tmp[..n]);
                }
                Err(e) if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) => {
                    return err("io", "请求本地服务超时。");
                }
                Err(_) => return err("io", "请求本地服务失败。"),
            }
        }
        if let Some(exp) = content_length
            && out.len() < exp
        {
            return err("io", "本地服务响应被截断");
        }
        out
    };

    if kind == "image" {
        let Some(mime) = image_mime_from_ct(&content_type) else {
            return err("unsupported", "不支持该图片格式");
        };
        if body.is_empty() {
            return err("unsupported", "图片响应为空");
        }
        return ok_response("image", format!("data:{mime};base64,{}", B64.encode(body)));
    }

    let raw_text = String::from_utf8_lossy(&body);
    let text = raw_text.strip_prefix('\u{feff}').unwrap_or(&raw_text);
    if kind == "html" {
        match sanitize_html(text, None) {
            Ok(cleaned) => ok_response("html", cleaned),
            Err(v) => v,
        }
    } else {
        ok_response(kind, text.to_string())
    }
}

// ---------------------------------------------------------------------------
// Authoritative HTML & CSS allowlist sanitizer
// ---------------------------------------------------------------------------

fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        rest = &rest[amp + 1..];
        if let Some(semi) = rest.find(';').filter(|i| *i <= 12) {
            let ent = &rest[..semi];
            let decoded = match ent {
                "lt" => Some('<'),
                "gt" => Some('>'),
                "amp" => Some('&'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some('\u{00a0}'),
                s if s.starts_with("#x") || s.starts_with("#X") => {
                    u32::from_str_radix(&s[2..], 16).ok().and_then(char::from_u32)
                }
                s if s.starts_with('#') => s[1..].parse::<u32>().ok().and_then(char::from_u32),
                _ => None,
            };
            if let Some(ch) = decoded {
                out.push(ch);
                rest = &rest[semi + 1..];
                continue;
            }
        }
        out.push('&');
    }
    out.push_str(rest);
    out
}

fn decode_css_escapes(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '\\' && i + 1 < chars.len() {
            if chars[i + 1].is_ascii_hexdigit() {
                let mut val: u32 = 0;
                let mut j = i + 1;
                let mut count = 0;
                while j < chars.len() && count < 6 && chars[j].is_ascii_hexdigit() {
                    val = val * 16 + chars[j].to_digit(16).unwrap_or(0);
                    j += 1;
                    count += 1;
                }
                if j < chars.len() && chars[j].is_ascii_whitespace() {
                    j += 1;
                }
                let ch = if val == 0 || val > 0x10ffff {
                    '\u{fffd}'
                } else {
                    char::from_u32(val).unwrap_or('\u{fffd}')
                };
                out.push(ch);
                i = j;
                continue;
            }
            if chars[i + 1] == '\n' {
                i += 2;
                continue;
            }
            out.push(chars[i + 1]);
            i += 2;
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn strip_css_comments(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    let mut quote: Option<u8> = None;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
            if b == b'\\' && i < bytes.len() {
                let nxt = input[i..].chars().next().unwrap();
                out.push(nxt);
                i += nxt.len_utf8();
            } else if b == q {
                quote = None;
            }
            continue;
        }
        if b == b'\'' || b == b'"' {
            quote = Some(b);
            out.push(b as char);
            i += 1;
            continue;
        }
        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(bytes.len());
            continue;
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn find_matching_paren(s: &str, open_idx: usize) -> Option<usize> {
    let mut depth = 0usize;
    let mut quote: Option<u8> = None;
    let bytes = s.as_bytes();
    let mut i = open_idx;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            if b == b'\\' && i + 1 < bytes.len() {
                i += 2;
                continue;
            }
            if b == q {
                quote = None;
            }
            i += 1;
            continue;
        }
        match b {
            b'\'' | b'"' => quote = Some(b),
            b'(' => depth += 1,
            b')' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some(i);
                }
            }
            _ => {}
        }
        i += 1;
    }
    None
}

fn strip_css_at_rules(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    let bytes = input.as_bytes();
    while i < bytes.len() {
        if bytes[i] == b'@' {
            let rest = &input[i + 1..];
            let name_len = rest
                .bytes()
                .take_while(|b| b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_')
                .count();
            let name = rest[..name_len].to_ascii_lowercase();
            if matches!(name.as_str(), "import" | "namespace" | "charset") {
                i += 1 + name_len;
                while i < bytes.len() && bytes[i] != b';' && bytes[i] != b'\n' {
                    i += 1;
                }
                if i < bytes.len() {
                    i += 1;
                }
                continue;
            }
            if matches!(name.as_str(), "font-face" | "document" | "-moz-document") {
                i += 1 + name_len;
                while i < bytes.len() && bytes[i] != b'{' && bytes[i] != b';' {
                    i += 1;
                }
                if i < bytes.len() && bytes[i] == b'{' {
                    let mut depth = 1usize;
                    i += 1;
                    while i < bytes.len() && depth > 0 {
                        match bytes[i] {
                            b'{' => depth += 1,
                            b'}' => depth -= 1,
                            _ => {}
                        }
                        i += 1;
                    }
                } else if i < bytes.len() {
                    i += 1;
                }
                continue;
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn sanitize_css_functions(
    input: &str,
    mut state: Option<&mut AssetState>,
    base_dir: &str,
) -> String {
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < input.len() {
        let ch = input[i..].chars().next().unwrap();
        if ch.is_ascii_alphabetic() || ch == '-' || ch == '_' {
            let start = i;
            let mut end = i;
            while end < input.len() {
                let b = input.as_bytes()[end];
                if b.is_ascii_alphanumeric() || b == b'-' || b == b'_' {
                    end += 1;
                } else {
                    break;
                }
            }
            let ident = &input[start..end];
            let lower = ident.to_ascii_lowercase();
            let mut ws_end = end;
            while ws_end < input.len() && input.as_bytes()[ws_end].is_ascii_whitespace() {
                ws_end += 1;
            }
            if ws_end < input.len()
                && input.as_bytes()[ws_end] == b'('
                && CSS_BAD_FUNCS.contains(&lower.as_str())
            {
                let close = find_matching_paren(input, ws_end).unwrap_or(input.len() - 1);
                let inner = input[ws_end + 1..close]
                    .trim()
                    .trim_matches(['\'', '"'])
                    .trim();
                if lower == "url" {
                    let allowed = if let Some(data_uri) =
                        validate_data_image_uri(inner, MAX_INLINE_IMAGE_BYTES)
                    {
                        Some(data_uri)
                    } else if let Some(ref mut st) = state {
                        st.read_image_data_uri(inner, base_dir)
                    } else {
                        None
                    };
                    if let Some(uri) = allowed {
                        out.push_str(&format!("url(\"{uri}\")"));
                    } else {
                        out.push_str("none");
                    }
                } else {
                    out.push_str("none");
                }
                i = (close + 1).min(input.len());
                continue;
            }
            out.push_str(ident);
            i = end;
            continue;
        }
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn sanitize_css(raw: &str, state: Option<&mut AssetState>, base_dir: &str) -> String {
    let nul_clean = raw.replace('\0', "\u{fffd}");
    let decoded = decode_css_escapes(&nul_clean);
    let no_comments = strip_css_comments(&decoded);
    let no_at = strip_css_at_rules(&no_comments);
    let no_funcs = sanitize_css_functions(&no_at, state, base_dir);
    let mut cleaned = String::with_capacity(no_funcs.len());
    for part in no_funcs.split(';') {
        let lower = part.trim().to_ascii_lowercase();
        if lower.starts_with("behavior:")
            || lower.starts_with("-moz-binding:")
            || lower.starts_with("binding:")
            || lower.contains("javascript:")
            || lower.contains("vbscript:")
        {
            continue;
        }
        if !cleaned.is_empty() {
            cleaned.push(';');
        }
        cleaned.push_str(part);
    }
    let mut out = String::with_capacity(cleaned.len());
    for ch in cleaned.chars() {
        if ch == '<' {
            out.push_str("\\3c ");
        } else if ch.is_control() && !matches!(ch, '\n' | '\r' | '\t') {
            continue;
        } else {
            out.push(ch);
        }
    }
    out
}

fn parse_attrs(raw: &str) -> Vec<(String, String)> {
    let mut attrs = Vec::new();
    let bytes = raw.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] == b'/' {
            break;
        }
        let name_start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'/'
            && bytes[i] != b'>'
        {
            i += 1;
        }
        let name = raw[name_start..i].to_ascii_lowercase();
        if name.is_empty() {
            i += 1;
            continue;
        }
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let val = if i < bytes.len() && bytes[i] == b'=' {
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i >= bytes.len() {
                String::new()
            } else if bytes[i] == b'"' || bytes[i] == b'\'' {
                let q = bytes[i];
                i += 1;
                let vstart = i;
                while i < bytes.len() && bytes[i] != q {
                    i += 1;
                }
                let v = raw[vstart..i].to_string();
                if i < bytes.len() {
                    i += 1;
                }
                v
            } else {
                let vstart = i;
                while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
                    i += 1;
                }
                raw[vstart..i].to_string()
            }
        } else {
            String::new()
        };
        attrs.push((name, decode_entities(&val)));
    }
    attrs
}

fn attr_value<'a>(attrs: &'a [(String, String)], key: &str) -> Option<&'a str> {
    attrs.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
}

fn sanitize_attr(tag: &str, name: &str, value: &str, state: Option<&mut AssetState>) -> Option<String> {
    if name.starts_with("on") || name == "href" || name == "srcdoc" || name == "target" || name.starts_with("data-") {
        return None;
    }
    match name {
        "class" | "id" | "title" => Some(escape_html(value)),
        "lang" if value.len() <= 32 && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') => {
            Some(escape_html(value))
        }
        "dir" if matches!(value.to_ascii_lowercase().as_str(), "ltr" | "rtl" | "auto") => {
            Some(value.to_ascii_lowercase())
        }
        "style" => {
            let base = state.as_ref().map(|s| s.base_dir.clone()).unwrap_or_default();
            Some(escape_html(&sanitize_css(value, state, &base)))
        }
        "alt" if tag == "img" => Some(escape_html(value)),
        "width" | "height" if tag == "img" => {
            let t = value.trim();
            let core = t.strip_suffix('%').unwrap_or(t);
            if !core.is_empty() && core.len() <= 6 && core.bytes().all(|b| b.is_ascii_digit()) {
                Some(t.to_string())
            } else {
                None
            }
        }
        "colspan" | "rowspan" if matches!(tag, "td" | "th") => {
            value.trim().parse::<u16>().ok().filter(|n| (1..=1000).contains(n)).map(|n| n.to_string())
        }
        "scope" if tag == "th" && matches!(value.to_ascii_lowercase().as_str(), "row" | "col" | "rowgroup" | "colgroup") => {
            Some(value.to_ascii_lowercase())
        }
        "span" if matches!(tag, "col" | "colgroup") => {
            value.trim().parse::<u16>().ok().filter(|n| (1..=1000).contains(n)).map(|n| n.to_string())
        }
        "start" if tag == "ol" => value.trim().parse::<i32>().ok().map(|n| n.to_string()),
        "reversed" if tag == "ol" => Some(String::new()),
        "type" if tag == "ol" && matches!(value, "1" | "a" | "A" | "i" | "I") => Some(value.to_string()),
        "value" if tag == "li" => value.trim().parse::<i32>().ok().map(|n| n.to_string()),
        "open" if tag == "details" => Some(String::new()),
        _ => None,
    }
}

fn autoclose(stack: &mut Vec<String>, out: &mut String, tag: &str) {
    let close_if = |s: &[String]| -> bool {
        let Some(top) = s.last() else { return false };
        match tag {
            "p" => top == "p",
            "li" => top == "li",
            "dt" | "dd" => matches!(top.as_str(), "dt" | "dd"),
            "tr" => top == "tr",
            "td" | "th" => matches!(top.as_str(), "td" | "th"),
            _ => false,
        }
    };
    while close_if(stack) {
        if let Some(t) = stack.pop() {
            out.push_str(&format!("</{t}>"));
        }
    }
}

fn sanitize_html(raw: &str, mut state: Option<&mut AssetState>) -> Result<String, Value> {
    let mut out = String::with_capacity(raw.len().min(MAX_PREVIEW_OUTPUT));
    let mut stack: Vec<String> = Vec::new();
    let mut drop_stack: Vec<String> = Vec::new();
    let mut tags_seen = 0usize;
    let mut i = 0usize;
    let bytes = raw.as_bytes();

    while i < bytes.len() {
        if out.len() > MAX_PREVIEW_OUTPUT {
            return Err(err("limit", "清洗后的预览内容超过 2 MiB 上限"));
        }
        if bytes[i] != b'<' {
            let next = raw[i..].find('<').map(|p| i + p).unwrap_or(bytes.len());
            if drop_stack.is_empty() {
                out.push_str(&escape_html(&raw[i..next]));
            }
            i = next;
            continue;
        }
        // Comments
        if raw[i..].starts_with("<!--") {
            let end = raw[i + 4..].find("-->").map(|p| i + 4 + p + 3).unwrap_or(bytes.len());
            i = end;
            continue;
        }
        // Declarations / PI
        if raw[i..].starts_with("<!") || raw[i..].starts_with("<?") {
            let end = raw[i..].find('>').map(|p| i + p + 1).unwrap_or(bytes.len());
            i = end;
            continue;
        }
        let Some(gt_rel) = raw[i..].find('>') else {
            if drop_stack.is_empty() {
                out.push_str(&escape_html(&raw[i..]));
            }
            break;
        };
        let tag_body = &raw[i + 1..i + gt_rel];
        i += gt_rel + 1;
        let trimmed = tag_body.trim();
        if trimmed.is_empty() {
            continue;
        }
        let is_close = trimmed.starts_with('/');
        let inner = if is_close { trimmed[1..].trim() } else { trimmed };
        let name_len = inner
            .bytes()
            .take_while(|b| b.is_ascii_alphanumeric() || *b == b'-')
            .count();
        if name_len == 0 {
            continue;
        }
        let tag = inner[..name_len].to_ascii_lowercase();
        let attr_str = inner[name_len..].trim_end_matches('/');
        let self_close = inner.ends_with('/') || VOID_TAGS.contains(&tag.as_str());

        tags_seen += 1;
        if tags_seen > MAX_HTML_TAGS {
            return Err(err("limit", "HTML 标签数量超过 20000 上限"));
        }

        if is_close {
            if let Some(pos) = drop_stack.iter().rposition(|t| t == &tag) {
                drop_stack.truncate(pos);
                continue;
            }
            if !drop_stack.is_empty() {
                continue;
            }
            if ALLOWED_TAGS.contains(&tag.as_str())
                && !VOID_TAGS.contains(&tag.as_str())
                && let Some(pos) = stack.iter().rposition(|t| t == &tag)
            {
                while stack.len() > pos {
                    let t = stack.pop().unwrap();
                    out.push_str(&format!("</{t}>"));
                }
            }
            continue;
        }

        if !drop_stack.is_empty() {
            if DROP_CONTENT_TAGS.contains(&tag.as_str()) && !self_close {
                drop_stack.push(tag);
            }
            continue;
        }

        if tag == "style" {
            let close_pat = "</style";
            let lower_tail = raw[i..].to_ascii_lowercase();
            let css_end = lower_tail
                .find(close_pat)
                .map(|p| i + p)
                .unwrap_or(bytes.len());
            let css_raw = &raw[i..css_end];
            let base = state.as_ref().map(|s| s.base_dir.clone()).unwrap_or_default();
            let cleaned_css = sanitize_css(css_raw, state.as_deref_mut(), &base);
            if !cleaned_css.trim().is_empty() {
                out.push_str("<style>");
                out.push_str(&cleaned_css);
                out.push_str("</style>");
            }
            i = if css_end < bytes.len() {
                raw[css_end..].find('>').map(|p| css_end + p + 1).unwrap_or(bytes.len())
            } else {
                bytes.len()
            };
            continue;
        }

        if tag == "link" {
            let attrs = parse_attrs(attr_str);
            let rel = attr_value(&attrs, "rel").unwrap_or("").to_ascii_lowercase();
            if rel.split_whitespace().any(|r| r == "stylesheet")
                && let Some(href) = attr_value(&attrs, "href")
                && let Some(ref mut st) = state
            {
                let base = st.base_dir.clone();
                if let Some((css_raw, css_base)) = st.read_css(href, &base) {
                    let cleaned_css = sanitize_css(&css_raw, Some(st), &css_base);
                    if !cleaned_css.trim().is_empty() {
                        out.push_str("<style>");
                        out.push_str(&cleaned_css);
                        out.push_str("</style>");
                    }
                }
            }
            continue;
        }

        if DROP_CONTENT_TAGS.contains(&tag.as_str()) {
            // Skip raw-text content for script/style/xmp/plaintext/etc.
            if matches!(tag.as_str(), "script" | "xmp" | "noframes" | "noembed" | "title" | "textarea") {
                let needle = format!("</{tag}");
                let lower_tail = raw[i..].to_ascii_lowercase();
                if let Some(p) = lower_tail.find(&needle) {
                    let after = i + p;
                    i = raw[after..].find('>').map(|g| after + g + 1).unwrap_or(bytes.len());
                } else {
                    i = bytes.len();
                }
            } else if !self_close {
                drop_stack.push(tag);
            }
            continue;
        }

        if DROP_VOID_TAGS.contains(&tag.as_str()) || !ALLOWED_TAGS.contains(&tag.as_str()) {
            continue;
        }

        let attrs = parse_attrs(attr_str);
        if tag == "img" {
            let src = attr_value(&attrs, "src").unwrap_or("");
            let safe_src = if let Some(uri) = validate_data_image_uri(src, MAX_INLINE_IMAGE_BYTES) {
                Some(uri)
            } else if let Some(ref mut st) = state {
                let base = st.base_dir.clone();
                st.read_image_data_uri(src, &base)
            } else {
                None
            };
            let Some(uri) = safe_src else {
                if let Some(alt) = attr_value(&attrs, "alt")
                    && !alt.is_empty()
                {
                    out.push_str(&escape_html(alt));
                }
                continue;
            };
            out.push_str(&format!("<img src=\"{uri}\""));
            for (k, v) in &attrs {
                if k == "src" {
                    continue;
                }
                if let Some(clean_v) = sanitize_attr(&tag, k, v, state.as_deref_mut()) {
                    out.push_str(&format!(" {k}=\"{clean_v}\""));
                }
            }
            out.push('>');
            continue;
        }

        autoclose(&mut stack, &mut out, &tag);
        if !self_close && stack.len() >= MAX_HTML_DEPTH {
            return Err(err("limit", "HTML 嵌套超过 128 层上限"));
        }

        out.push('<');
        out.push_str(&tag);
        for (k, v) in &attrs {
            if let Some(clean_v) = sanitize_attr(&tag, k, v, state.as_deref_mut()) {
                out.push_str(&format!(" {k}=\"{clean_v}\""));
            }
        }
        out.push('>');
        if !self_close {
            stack.push(tag);
        }
    }

    while let Some(t) = stack.pop() {
        out.push_str(&format!("</{t}>"));
    }
    if out.len() > MAX_PREVIEW_OUTPUT {
        return Err(err("limit", "清洗后的预览内容超过 2 MiB 上限"));
    }
    Ok(out)
}
