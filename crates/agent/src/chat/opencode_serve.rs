//! Stage 3 OpenCode `serve` HTTP/SSE bridge with loopback-only safety.

use super::claude::{ANSWER_MAX_BYTES, THINKING_MAX_BYTES};
use super::provider::{
    HistoryTool, TurnOutput, UsageStats, base_env_command, clip_append, deterministic_hex_id,
    emit_chunked_text, emit_tool_frame, normalize_tool_name, truncate_text, valid_cli_sid,
};
use goldcage_protocol::{
    MAX_HISTORY_TOOL_INPUT_BYTES, MAX_HISTORY_TOOL_OUTPUT_BYTES, MAX_HISTORY_TOOLS, valid_agent_id,
    valid_effort, valid_model_id,
};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{ErrorKind, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, mpsc};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

const OPENCODE_PATH_ENV: &str = "/config/.opencode/bin:/config/.local/bin:/usr/local/bin:/usr/bin:/bin";
const START_TIMEOUT: Duration = Duration::from_millis(2500);
const START_POLL_INTERVAL: Duration = Duration::from_millis(100);
const PROBE_TIMEOUT: Duration = Duration::from_millis(1500);
const ADOPT_PROBE_TIMEOUT: Duration = Duration::from_millis(500);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const ABORT_TIMEOUT: Duration = Duration::from_millis(800);
const SSE_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const SSE_READ_TIMEOUT: Duration = Duration::from_millis(250);
const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_SSE_EVENT_BYTES: usize = 4 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
struct LoopbackTarget {
    addr: SocketAddr,
    host_header: String,
    base_url: String,
}

fn parse_loopback_base_url(raw: &str) -> Option<LoopbackTarget> {
    let trimmed = raw.trim().trim_end_matches('/');
    let rest = trimmed.strip_prefix("http://")?;
    if rest.is_empty()
        || rest.contains('@')
        || rest.contains('/')
        || rest.contains('?')
        || rest.contains('#')
        || rest.bytes().any(|b| b.is_ascii_whitespace() || b.is_ascii_control())
    {
        return None;
    }
    if let Some(v6_rest) = rest.strip_prefix("[::1]:") {
        let port: u16 = v6_rest.parse().ok()?;
        if port == 0 {
            return None;
        }
        return Some(LoopbackTarget {
            addr: SocketAddr::new(IpAddr::V6(Ipv6Addr::LOCALHOST), port),
            host_header: format!("[::1]:{port}"),
            base_url: format!("http://[::1]:{port}"),
        });
    }
    if let Some(v4_rest) = rest.strip_prefix("127.0.0.1:") {
        let port: u16 = v4_rest.parse().ok()?;
        if port == 0 {
            return None;
        }
        return Some(LoopbackTarget {
            addr: SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port),
            host_header: format!("127.0.0.1:{port}"),
            base_url: format!("http://127.0.0.1:{port}"),
        });
    }
    None
}

fn valid_path_segment(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':')
        })
}

fn valid_request_path(path: &str) -> bool {
    path.starts_with('/')
        && path.len() <= 512
        && path
            .bytes()
            .all(|b| !b.is_ascii_whitespace() && !b.is_ascii_control())
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct HttpResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl HttpResponse {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    fn is_success(&self) -> bool {
        (200..300).contains(&self.status)
    }

    fn is_json_body(&self) -> bool {
        if self
            .header("content-type")
            .is_some_and(|v| v.to_ascii_lowercase().contains("text/html"))
        {
            return false;
        }
        serde_json::from_slice::<Value>(&self.body).is_ok()
    }

    fn is_chunked(&self) -> bool {
        self.header("transfer-encoding")
            .is_some_and(|v| v.to_ascii_lowercase().contains("chunked"))
    }

    fn content_length(&self) -> Option<usize> {
        self.header("content-length")
            .and_then(|v| v.trim().parse::<usize>().ok())
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|pos| pos + 4)
}

fn parse_response_head(head_bytes: &[u8]) -> Result<(u16, Vec<(String, String)>), String> {
    let mut header_slots = [httparse::EMPTY_HEADER; 64];
    let mut resp = httparse::Response::new(&mut header_slots);
    match resp.parse(head_bytes) {
        Ok(httparse::Status::Complete(_)) => {
            let status = resp
                .code
                .ok_or_else(|| "missing HTTP status code".to_string())?;
            let headers = resp
                .headers
                .iter()
                .map(|h| {
                    (
                        h.name.to_ascii_lowercase(),
                        String::from_utf8_lossy(h.value).trim().to_string(),
                    )
                })
                .collect();
            Ok((status, headers))
        }
        Ok(httparse::Status::Partial) => Err("incomplete HTTP response headers".to_string()),
        Err(err) => Err(format!("invalid HTTP response: {err}")),
    }
}

fn decode_chunked(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut pos = 0;
    loop {
        let rem = &data[pos..];
        let Some(crlf) = rem.windows(2).position(|w| w == b"\r\n") else {
            return Err("truncated chunk size line".to_string());
        };
        let size_line = std::str::from_utf8(&rem[..crlf])
            .map_err(|_| "invalid chunk size utf8".to_string())?;
        let hex = size_line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(hex, 16)
            .map_err(|_| "invalid chunk size hex".to_string())?;
        pos += crlf + 2;
        if size == 0 {
            return Ok(out);
        }
        if out.len().saturating_add(size) > MAX_BODY_BYTES {
            return Err("chunked response body exceeded limit".to_string());
        }
        let end = pos
            .checked_add(size)
            .ok_or_else(|| "chunk size overflow".to_string())?;
        if data.len() < end + 2 {
            return Err("truncated chunk payload".to_string());
        }
        out.extend_from_slice(&data[pos..end]);
        if &data[end..end + 2] != b"\r\n" {
            return Err("missing chunk trailing CRLF".to_string());
        }
        pos = end + 2;
    }
}

fn parse_http_response(raw: &[u8]) -> Result<HttpResponse, String> {
    let head_end = find_header_end(raw).ok_or_else(|| "missing HTTP header terminator".to_string())?;
    let (status, headers) = parse_response_head(&raw[..head_end])?;
    let body_raw = &raw[head_end..];
    let mut resp = HttpResponse {
        status,
        headers,
        body: Vec::new(),
    };
    if resp.is_chunked() {
        resp.body = decode_chunked(body_raw)?;
    } else if let Some(len) = resp.content_length() {
        if len > MAX_BODY_BYTES {
            return Err("HTTP response body exceeded limit".to_string());
        }
        if body_raw.len() < len {
            return Err("truncated HTTP response body".to_string());
        }
        resp.body = body_raw[..len].to_vec();
    } else {
        if body_raw.len() > MAX_BODY_BYTES {
            return Err("HTTP response body exceeded limit".to_string());
        }
        resp.body = body_raw.to_vec();
    }
    Ok(resp)
}

fn read_until_headers(stream: &mut TcpStream) -> Result<(u16, Vec<(String, String)>, Vec<u8>), String> {
    let mut buf = Vec::with_capacity(1024);
    let mut tmp = [0u8; 4096];
    loop {
        if let Some(head_end) = find_header_end(&buf) {
            let (status, headers) = parse_response_head(&buf[..head_end])?;
            let leftover = buf[head_end..].to_vec();
            return Ok((status, headers, leftover));
        }
        if buf.len() >= MAX_HEADER_BYTES {
            return Err("HTTP response headers exceeded limit".to_string());
        }
        let n = stream
            .read(&mut tmp)
            .map_err(|e| format!("HTTP read failed: {e}"))?;
        if n == 0 {
            return Err("EOF before HTTP headers completed".to_string());
        }
        buf.extend_from_slice(&tmp[..n]);
    }
}

fn read_exact_capped(stream: &mut TcpStream, initial: Vec<u8>, target_len: usize) -> Result<Vec<u8>, String> {
    if target_len > MAX_BODY_BYTES {
        return Err("HTTP response body exceeded limit".to_string());
    }
    let mut buf = initial;
    if buf.len() >= target_len {
        buf.truncate(target_len);
        return Ok(buf);
    }
    let mut tmp = [0u8; 8192];
    while buf.len() < target_len {
        let want = (target_len - buf.len()).min(tmp.len());
        let n = stream
            .read(&mut tmp[..want])
            .map_err(|e| format!("HTTP body read failed: {e}"))?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&tmp[..n]);
    }
    if buf.len() < target_len {
        return Err("truncated HTTP response body".to_string());
    }
    Ok(buf)
}

fn read_chunked_stream(stream: &mut TcpStream, initial: Vec<u8>) -> Result<Vec<u8>, String> {
    let mut raw = initial;
    let mut tmp = [0u8; 8192];
    loop {
        match decode_chunked(&raw) {
            Ok(decoded) => return Ok(decoded),
            Err(err) if err.starts_with("truncated") => {
                if raw.len() > MAX_BODY_BYTES + 65536 {
                    return Err("chunked response exceeded limit".to_string());
                }
                let n = stream
                    .read(&mut tmp)
                    .map_err(|e| format!("HTTP chunk read failed: {e}"))?;
                if n == 0 {
                    return Err(err);
                }
                raw.extend_from_slice(&tmp[..n]);
            }
            Err(err) => return Err(err),
        }
    }
}

fn read_to_eof_capped(stream: &mut TcpStream, initial: Vec<u8>) -> Result<Vec<u8>, String> {
    let mut buf = initial;
    let mut tmp = [0u8; 8192];
    loop {
        if buf.len() >= MAX_BODY_BYTES {
            return Err("HTTP response body exceeded limit".to_string());
        }
        let n = stream
            .read(&mut tmp)
            .map_err(|e| format!("HTTP body read failed: {e}"))?;
        if n == 0 {
            return Ok(buf);
        }
        let take = n.min(MAX_BODY_BYTES - buf.len());
        buf.extend_from_slice(&tmp[..take]);
        if take < n {
            return Err("HTTP response body exceeded limit".to_string());
        }
    }
}

fn http_request(
    target: &LoopbackTarget,
    method: &str,
    path: &str,
    body: Option<&[u8]>,
    timeout: Duration,
) -> Result<HttpResponse, String> {
    if !valid_request_path(path) {
        return Err("invalid HTTP request path".to_string());
    }
    let mut stream = TcpStream::connect_timeout(&target.addr, timeout)
        .map_err(|e| format!("connect failed: {e}"))?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let _ = stream.set_nodelay(true);

    let mut req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {}\r\nAccept: application/json\r\nConnection: close\r\n",
        target.host_header
    );
    if let Some(payload) = body {
        req.push_str("Content-Type: application/json\r\n");
        req.push_str(&format!("Content-Length: {}\r\n", payload.len()));
    }
    req.push_str("\r\n");
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("HTTP write header failed: {e}"))?;
    if let Some(payload) = body {
        stream
            .write_all(payload)
            .map_err(|e| format!("HTTP write body failed: {e}"))?;
    }
    let _ = stream.flush();

    let (status, headers, leftover) = read_until_headers(&mut stream)?;
    let mut resp = HttpResponse {
        status,
        headers,
        body: Vec::new(),
    };
    if status == 204 || status == 304 {
        return Ok(resp);
    }
    if resp.is_chunked() {
        resp.body = read_chunked_stream(&mut stream, leftover)?;
    } else if let Some(len) = resp.content_length() {
        resp.body = read_exact_capped(&mut stream, leftover, len)?;
    } else {
        resp.body = read_to_eof_capped(&mut stream, leftover)?;
    }
    Ok(resp)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SseEvent {
    pub event: Option<String>,
    pub data: String,
}

#[derive(Default)]
pub(crate) struct SseParser {
    event_type: Option<String>,
    data_lines: Vec<String>,
    data_bytes: usize,
}

impl SseParser {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn push_line(&mut self, raw_line: &str) -> Option<SseEvent> {
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() {
            return self.flush();
        }
        if line.starts_with(':') {
            return None;
        }
        let (field, value) = match line.split_once(':') {
            Some((k, v)) => (k, v.strip_prefix(' ').unwrap_or(v)),
            None => (line, ""),
        };
        match field {
            "event" => {
                self.event_type = (!value.is_empty()).then(|| value.to_string());
            }
            "data" => {
                if self.data_bytes.saturating_add(value.len()) <= MAX_SSE_EVENT_BYTES {
                    self.data_bytes += value.len() + 1;
                    self.data_lines.push(value.to_string());
                }
            }
            _ => {}
        }
        None
    }

    pub(crate) fn flush(&mut self) -> Option<SseEvent> {
        if self.data_lines.is_empty() {
            self.event_type = None;
            return None;
        }
        let event = self.event_type.take();
        let data = self.data_lines.join("\n");
        self.data_lines.clear();
        self.data_bytes = 0;
        Some(SseEvent { event, data })
    }
}

struct ChunkedLineDecoder {
    raw: Vec<u8>,
    state: ChunkDecodeState,
    line_buf: Vec<u8>,
}

enum ChunkDecodeState {
    Size,
    Data(usize),
    DataCrlf,
    Done,
}

impl ChunkedLineDecoder {
    fn new(initial: Vec<u8>) -> Self {
        Self {
            raw: initial,
            state: ChunkDecodeState::Size,
            line_buf: Vec::new(),
        }
    }

    fn feed(&mut self, bytes: &[u8]) -> (Vec<String>, bool) {
        self.raw.extend_from_slice(bytes);
        let mut lines = Vec::new();
        let mut plain_out = Vec::new();
        loop {
            match self.state {
                ChunkDecodeState::Size => {
                    let Some(pos) = self.raw.windows(2).position(|w| w == b"\r\n") else {
                        break;
                    };
                    let size_str = String::from_utf8_lossy(&self.raw[..pos]);
                    let hex = size_str.split(';').next().unwrap_or("").trim();
                    let Ok(sz) = usize::from_str_radix(hex, 16) else {
                        self.state = ChunkDecodeState::Done;
                        break;
                    };
                    self.raw.drain(..pos + 2);
                    if sz == 0 {
                        self.state = ChunkDecodeState::Done;
                        break;
                    }
                    self.state = ChunkDecodeState::Data(sz);
                }
                ChunkDecodeState::Data(rem) => {
                    if self.raw.is_empty() {
                        break;
                    }
                    let take = rem.min(self.raw.len());
                    plain_out.extend_from_slice(&self.raw[..take]);
                    self.raw.drain(..take);
                    if take == rem {
                        self.state = ChunkDecodeState::DataCrlf;
                    } else {
                        self.state = ChunkDecodeState::Data(rem - take);
                    }
                }
                ChunkDecodeState::DataCrlf => {
                    if self.raw.len() < 2 {
                        break;
                    }
                    self.raw.drain(..2);
                    self.state = ChunkDecodeState::Size;
                }
                ChunkDecodeState::Done => break,
            }
        }
        if !plain_out.is_empty() {
            extract_lines(&mut self.line_buf, &plain_out, &mut lines);
        }
        let done = matches!(self.state, ChunkDecodeState::Done);
        (lines, done)
    }
}

fn extract_lines(buf: &mut Vec<u8>, incoming: &[u8], out: &mut Vec<String>) {
    if buf.len().saturating_add(incoming.len()) > MAX_SSE_EVENT_BYTES {
        buf.clear();
        return;
    }
    buf.extend_from_slice(incoming);
    while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
        let line_bytes: Vec<u8> = buf.drain(..=pos).collect();
        let trimmed = line_bytes.strip_suffix(b"\n").unwrap_or(&line_bytes);
        out.push(String::from_utf8_lossy(trimmed).into_owned());
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct ServeModelEntry {
    pub id: String,
    pub label: String,
    pub group: Option<String>,
    pub variants: Vec<String>,
    pub is_default: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct ServeNamedEntry {
    pub id: String,
    pub label: String,
    pub description: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct ServeCatalogSnapshot {
    pub models: Vec<ServeModelEntry>,
    pub agents: Vec<ServeNamedEntry>,
    pub commands: Vec<ServeNamedEntry>,
    pub mcp_servers: Vec<ServeNamedEntry>,
}

fn non_empty_str(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn parse_provider_models(val: &Value) -> Vec<ServeModelEntry> {
    let mut out = Vec::new();
    let default_map = val.get("default").and_then(Value::as_object);
    let providers_val = val
        .get("all")
        .or_else(|| val.get("providers"))
        .or_else(|| val.get("data"))
        .unwrap_or(val);
    let Some(providers) = providers_val.as_array() else {
        return out;
    };
    for prov in providers {
        let Some(prov_id) = non_empty_str(prov.get("id")) else {
            continue;
        };
        let prov_label = non_empty_str(prov.get("name")).unwrap_or_else(|| prov_id.clone());
        let default_for_prov = default_map
            .and_then(|m| m.get(&prov_id))
            .and_then(Value::as_str);
        let Some(models_val) = prov.get("models") else {
            continue;
        };
        let mut push_model = |model_key: &str, m: &Value| {
            let raw_id = non_empty_str(m.get("id")).unwrap_or_else(|| model_key.to_string());
            let full_id = if raw_id.contains('/') {
                raw_id.clone()
            } else {
                format!("{prov_id}/{raw_id}")
            };
            if !valid_model_id(&full_id) {
                return;
            }
            let label = non_empty_str(m.get("name")).unwrap_or_else(|| raw_id.clone());
            let mut variants = Vec::new();
            if let Some(vars) = m.get("variants") {
                if let Some(obj) = vars.as_object() {
                    for k in obj.keys() {
                        if valid_effort(k) {
                            variants.push(k.clone());
                        }
                    }
                } else if let Some(arr) = vars.as_array() {
                    for item in arr {
                        let maybe = item.as_str().or_else(|| item.get("id").and_then(Value::as_str));
                        if let Some(v) = maybe
                            && valid_effort(v)
                        {
                            variants.push(v.to_string());
                        }
                    }
                }
            }
            let is_default = default_for_prov == Some(raw_id.as_str())
                || default_for_prov == Some(full_id.as_str());
            out.push(ServeModelEntry {
                id: full_id,
                label,
                group: Some(prov_label.clone()),
                variants,
                is_default,
            });
        };
        if let Some(obj) = models_val.as_object() {
            for (k, v) in obj {
                push_model(k, v);
            }
        } else if let Some(arr) = models_val.as_array() {
            for v in arr {
                if let Some(k) = v.get("id").and_then(Value::as_str) {
                    push_model(k, v);
                }
            }
        }
    }
    out
}

fn parse_named_entries(val: &Value) -> Vec<ServeNamedEntry> {
    let mut out = Vec::new();
    let list_val = val
        .get("data")
        .or_else(|| val.get("items"))
        .unwrap_or(val);
    if let Some(arr) = list_val.as_array() {
        for item in arr {
            let id = non_empty_str(item.get("name"))
                .or_else(|| non_empty_str(item.get("id")));
            let Some(id) = id else {
                continue;
            };
            let label = non_empty_str(item.get("title"))
                .or_else(|| non_empty_str(item.get("label")))
                .unwrap_or_else(|| id.clone());
            let description = non_empty_str(item.get("description"));
            out.push(ServeNamedEntry {
                id,
                label,
                description,
            });
        }
    } else if let Some(obj) = list_val.as_object() {
        for (key, item) in obj {
            let id = key.trim();
            if id.is_empty() {
                continue;
            }
            let label = non_empty_str(item.get("name"))
                .or_else(|| non_empty_str(item.get("title")))
                .unwrap_or_else(|| id.to_string());
            let description = non_empty_str(item.get("description"))
                .or_else(|| non_empty_str(item.get("status")));
            out.push(ServeNamedEntry {
                id: id.to_string(),
                label,
                description,
            });
        }
    }
    out
}

fn kill_child_group(child: &mut Child) {
    let pid = child.id() as i32;
    if pid > 0 {
        unsafe {
            libc::kill(-pid, libc::SIGKILL);
        }
    }
    let _ = child.wait();
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum HealthState {
    Ready,
    Incompatible,
    Pending,
}

fn check_health(target: &LoopbackTarget, timeout: Duration) -> HealthState {
    let mut saw_html_ok = false;
    for path in ["/global/health", "/provider"] {
        if let Ok(resp) = http_request(target, "GET", path, None, timeout)
            && resp.is_success()
        {
            if resp.is_json_body() {
                return HealthState::Ready;
            }
            if resp
                .header("content-type")
                .is_some_and(|v| v.to_ascii_lowercase().contains("text/html"))
            {
                saw_html_ok = true;
            }
        }
    }
    if saw_html_ok {
        HealthState::Incompatible
    } else {
        HealthState::Pending
    }
}

fn probe_health(target: &LoopbackTarget, timeout: Duration) -> bool {
    check_health(target, timeout) == HealthState::Ready
}

pub(crate) struct OpencodeServeManager {
    cli_path: PathBuf,
    workdir: PathBuf,
    home: PathBuf,
    child: Option<Child>,
    base_url: Option<String>,
    target: Option<LoopbackTarget>,
}

impl OpencodeServeManager {
    pub(crate) fn new(cli_path: PathBuf, workdir: PathBuf, home: PathBuf) -> Self {
        Self {
            cli_path,
            workdir,
            home,
            child: None,
            base_url: None,
            target: None,
        }
    }

    pub(crate) fn base_url(&self) -> Option<&str> {
        self.base_url.as_deref()
    }

    pub(crate) fn ensure_running(&mut self) -> Result<String, String> {
        if let (Some(target), Some(url)) = (&self.target, &self.base_url) {
            let alive = match self.child.as_mut() {
                Some(c) => matches!(c.try_wait(), Ok(None)),
                None => true,
            };
            if alive && probe_health(target, ADOPT_PROBE_TIMEOUT) {
                return Ok(url.clone());
            }
            self.stop();
        }

        if let Ok(env_url) = std::env::var("OPENCODE_SERVER_URL")
            && let Some(target) = parse_loopback_base_url(&env_url)
            && probe_health(&target, ADOPT_PROBE_TIMEOUT)
        {
            let url = target.base_url.clone();
            self.base_url = Some(url.clone());
            self.target = Some(target);
            return Ok(url);
        }

        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|e| format!("failed to allocate loopback port: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("failed to read local port: {e}"))?
            .port();
        drop(listener);

        let url = format!("http://127.0.0.1:{port}");
        let target = parse_loopback_base_url(&url)
            .ok_or_else(|| "invalid loopback address".to_string())?;

        let mut cmd = base_env_command(&self.cli_path, &self.workdir, &self.home, OPENCODE_PATH_ENV);
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .args([
                "serve",
                "--hostname",
                "127.0.0.1",
                "--port",
                &port.to_string(),
            ]);

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to spawn opencode serve: {e}"))?;

        let deadline = Instant::now() + START_TIMEOUT;
        while Instant::now() < deadline {
            match child.try_wait() {
                Ok(Some(status)) => {
                    return Err(format!("opencode serve exited early: {status}"));
                }
                Ok(None) => {}
                Err(e) => {
                    kill_child_group(&mut child);
                    return Err(format!("opencode serve wait failed: {e}"));
                }
            }
            match check_health(&target, Duration::from_millis(250)) {
                HealthState::Ready => {
                    self.child = Some(child);
                    self.base_url = Some(url.clone());
                    self.target = Some(target);
                    return Ok(url);
                }
                HealthState::Incompatible => {
                    kill_child_group(&mut child);
                    return Err("opencode serve returned HTML SPA instead of JSON API".to_string());
                }
                HealthState::Pending => {}
            }
            std::thread::sleep(START_POLL_INTERVAL);
        }

        kill_child_group(&mut child);
        Err("opencode serve health check timed out".to_string())
    }

    pub(crate) fn probe_catalog(&mut self) -> Option<ServeCatalogSnapshot> {
        if self.target.is_none() {
            self.ensure_running().ok()?;
        }
        let target = self.target.clone()?;
        let mut snapshot = ServeCatalogSnapshot::default();
        let mut any_ok = false;

        if let Ok(resp) = http_request(&target, "GET", "/provider", None, PROBE_TIMEOUT)
            && resp.is_success()
            && let Ok(val) = serde_json::from_slice::<Value>(&resp.body)
        {
            any_ok = true;
            snapshot.models = parse_provider_models(&val);
        }
        if let Ok(resp) = http_request(&target, "GET", "/agent", None, PROBE_TIMEOUT)
            && resp.is_success()
            && let Ok(val) = serde_json::from_slice::<Value>(&resp.body)
        {
            any_ok = true;
            snapshot.agents = parse_named_entries(&val);
        }
        if let Ok(resp) = http_request(&target, "GET", "/command", None, PROBE_TIMEOUT)
            && resp.is_success()
            && let Ok(val) = serde_json::from_slice::<Value>(&resp.body)
        {
            any_ok = true;
            snapshot.commands = parse_named_entries(&val);
        }
        if let Ok(resp) = http_request(&target, "GET", "/mcp", None, PROBE_TIMEOUT)
            && resp.is_success()
            && let Ok(val) = serde_json::from_slice::<Value>(&resp.body)
        {
            any_ok = true;
            snapshot.mcp_servers = parse_named_entries(&val);
        }

        any_ok.then_some(snapshot)
    }

    pub(crate) fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            kill_child_group(&mut child);
            self.base_url = None;
            self.target = None;
        }
    }
}

impl Drop for OpencodeServeManager {
    fn drop(&mut self) {
        self.stop();
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ServeAction {
    Continue,
    Idle,
    Error(String),
}

#[derive(Clone, Debug)]
pub(crate) enum ServeStreamEvent {
    Line(String),
    Closed,
    Error(String),
}

struct ServeToolAccum {
    name: String,
    status: &'static str,
    input: String,
    output: String,
}

fn map_serve_tool_status(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "completed" | "success" | "succeeded" | "done" => "success",
        "error" | "failed" => "failed",
        "denied" | "rejected" => "denied",
        "pending" => "pending",
        _ => "running",
    }
}

fn compact_value(val: Option<&Value>) -> String {
    match val {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(other) => serde_json::to_string(other).unwrap_or_default(),
    }
}

fn extract_serve_error(obj: &Value) -> String {
    for candidate in [
        obj.get("error").and_then(|e| e.get("data")).and_then(|d| d.get("message")),
        obj.get("error").and_then(|e| e.get("message")),
        obj.get("error").and_then(|e| e.get("name")),
        obj.get("error"),
        obj.get("message"),
    ] {
        if let Some(s) = candidate.and_then(Value::as_str)
            && !s.trim().is_empty()
        {
            return s.to_string();
        }
    }
    "opencode serve error".to_string()
}

fn split_model_and_variant(model: Option<&str>, effort: Option<&str>) -> (Option<(String, String)>, Option<String>) {
    let mut resolved_effort = effort
        .filter(|e| valid_effort(e))
        .map(str::to_string);
    let Some(raw_model) = model.filter(|m| valid_model_id(m)) else {
        return (None, resolved_effort);
    };
    let (base, hash_var) = match raw_model.split_once('#') {
        Some((b, v)) => (b, Some(v)),
        None => (raw_model, None),
    };
    if resolved_effort.is_none()
        && let Some(v) = hash_var
        && valid_effort(v)
    {
        resolved_effort = Some(v.to_string());
    }
    let model_pair = base
        .split_once('/')
        .filter(|(p, m)| !p.is_empty() && !m.is_empty())
        .map(|(p, m)| (p.to_string(), m.to_string()));
    (model_pair, resolved_effort)
}

fn spawn_sse_reader(
    target: LoopbackTarget,
    stop_flag: Arc<AtomicBool>,
    tx: mpsc::Sender<ServeStreamEvent>,
) -> Result<JoinHandle<()>, String> {
    let mut stream = TcpStream::connect_timeout(&target.addr, SSE_CONNECT_TIMEOUT)
        .map_err(|e| format!("SSE connect failed: {e}"))?;
    let _ = stream.set_read_timeout(Some(SSE_READ_TIMEOUT));
    let _ = stream.set_write_timeout(Some(SSE_CONNECT_TIMEOUT));
    let _ = stream.set_nodelay(true);

    let req = format!(
        "GET /event HTTP/1.1\r\nHost: {}\r\nAccept: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
        target.host_header
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("SSE request write failed: {e}"))?;
    let _ = stream.flush();

    let mut header_buf = Vec::with_capacity(512);
    let mut tmp = [0u8; 4096];
    let (status, headers, leftover) = loop {
        if stop_flag.load(Ordering::Relaxed) {
            return Err("SSE stream cancelled before response".to_string());
        }
        if let Some(head_end) = find_header_end(&header_buf) {
            let (status, headers) = parse_response_head(&header_buf[..head_end])?;
            break (status, headers, header_buf[head_end..].to_vec());
        }
        if header_buf.len() >= MAX_HEADER_BYTES {
            return Err("SSE response headers exceeded limit".to_string());
        }
        match stream.read(&mut tmp) {
            Ok(0) => return Err("SSE stream closed before headers".to_string()),
            Ok(n) => header_buf.extend_from_slice(&tmp[..n]),
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => continue,
            Err(e) => return Err(format!("SSE header read failed: {e}")),
        }
    };
    if !(200..300).contains(&status) {
        return Err(format!("SSE endpoint returned HTTP {status}"));
    }
    let chunked = headers.iter().any(|(k, v)| {
        k.eq_ignore_ascii_case("transfer-encoding")
            && v.to_ascii_lowercase().contains("chunked")
    });

    let handle = std::thread::spawn(move || {
        let mut sse = SseParser::new();
        let mut plain_buf = Vec::new();
        let mut chunk_dec = chunked.then(|| ChunkedLineDecoder::new(Vec::new()));
        let mut buf = [0u8; 8192];

        let mut dispatch_lines = |lines: Vec<String>| -> bool {
            for line in lines {
                if let Some(ev) = sse.push_line(&line)
                    && tx.send(ServeStreamEvent::Line(ev.data)).is_err()
                {
                    return false;
                }
            }
            true
        };

        if !leftover.is_empty() {
            let (lines, done) = if let Some(dec) = chunk_dec.as_mut() {
                dec.feed(&leftover)
            } else {
                let mut lines = Vec::new();
                extract_lines(&mut plain_buf, &leftover, &mut lines);
                (lines, false)
            };
            if !dispatch_lines(lines) || done {
                let _ = tx.send(ServeStreamEvent::Closed);
                return;
            }
        }

        while !stop_flag.load(Ordering::Relaxed) {
            match stream.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let (lines, done) = if let Some(dec) = chunk_dec.as_mut() {
                        dec.feed(&buf[..n])
                    } else {
                        let mut lines = Vec::new();
                        extract_lines(&mut plain_buf, &buf[..n], &mut lines);
                        (lines, false)
                    };
                    if !dispatch_lines(lines) || done {
                        break;
                    }
                }
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                    continue;
                }
                Err(e) => {
                    let _ = tx.send(ServeStreamEvent::Error(format!("SSE read error: {e}")));
                    return;
                }
            }
        }
        if let Some(ev) = sse.flush() {
            let _ = tx.send(ServeStreamEvent::Line(ev.data));
        }
        let _ = tx.send(ServeStreamEvent::Closed);
    });
    Ok(handle)
}

pub(crate) struct OpencodeServeTurn {
    target: LoopbackTarget,
    base_url: String,
    session_id: String,
    stop_flag: Arc<AtomicBool>,
    sse_thread: Option<JoinHandle<()>>,
    text_streamed: String,
    text_bytes: usize,
    text_parts: HashMap<String, String>,
    thinking_streamed: String,
    thinking_bytes: usize,
    thinking_parts: HashMap<String, String>,
    tools: HashMap<String, ServeToolAccum>,
    tool_order: Vec<String>,
    pending_permissions: HashMap<String, (String, String)>,
    tool_seq: u64,
    input_tokens: u64,
    output_tokens: u64,
    cache_read_tokens: u64,
    has_tokens: bool,
    cost_usd: f64,
    has_cost: bool,
    seen_usage_msgs: HashMap<String, (u64, u64, u64, f64)>,
    error: Option<String>,
}

impl OpencodeServeTurn {
    fn empty(target: LoopbackTarget, session_id: String, stop_flag: Arc<AtomicBool>, sse_thread: Option<JoinHandle<()>>) -> Self {
        let base_url = target.base_url.clone();
        Self {
            target,
            base_url,
            session_id,
            stop_flag,
            sse_thread,
            text_streamed: String::new(),
            text_bytes: 0,
            text_parts: HashMap::new(),
            thinking_streamed: String::new(),
            thinking_bytes: 0,
            thinking_parts: HashMap::new(),
            tools: HashMap::new(),
            tool_order: Vec::new(),
            pending_permissions: HashMap::new(),
            tool_seq: 0,
            input_tokens: 0,
            output_tokens: 0,
            cache_read_tokens: 0,
            has_tokens: false,
            cost_usd: 0.0,
            has_cost: false,
            seen_usage_msgs: HashMap::new(),
            error: None,
        }
    }

    #[cfg(test)]
    pub(crate) fn new_for_test(base_url: &str, session_id: &str) -> Result<Self, String> {
        let target = parse_loopback_base_url(base_url)
            .ok_or_else(|| "invalid loopback base URL".to_string())?;
        Ok(Self::empty(
            target,
            session_id.to_string(),
            Arc::new(AtomicBool::new(false)),
            None,
        ))
    }

    pub(crate) fn session_id(&self) -> &str {
        &self.session_id
    }

    pub(crate) fn base_url(&self) -> &str {
        &self.base_url
    }

    pub(crate) fn create_or_get_session(
        base_url: &str,
        existing_sid: Option<&str>,
    ) -> Result<String, String> {
        let target = parse_loopback_base_url(base_url)
            .ok_or_else(|| "invalid loopback opencode serve URL".to_string())?;
        if let Some(sid) = existing_sid.filter(|s| valid_cli_sid(s)) {
            let path = format!("/session/{sid}");
            if let Ok(resp) = http_request(&target, "GET", &path, None, REQUEST_TIMEOUT)
                && resp.is_success()
            {
                return Ok(sid.to_string());
            }
        }
        let resp = http_request(&target, "POST", "/session", Some(b"{}"), REQUEST_TIMEOUT)?;
        if !resp.is_success() {
            return Err(format!("POST /session failed with HTTP {}", resp.status));
        }
        let val: Value = serde_json::from_slice(&resp.body)
            .map_err(|e| format!("invalid /session JSON: {e}"))?;
        let sid = val
            .get("id")
            .or_else(|| val.get("sessionID"))
            .or_else(|| val.get("data").and_then(|d| d.get("id")))
            .and_then(Value::as_str)
            .ok_or_else(|| "missing session id in POST /session response".to_string())?;
        if !valid_cli_sid(sid) {
            return Err("invalid session id returned by opencode serve".to_string());
        }
        Ok(sid.to_string())
    }

    pub(crate) fn start_prompt(
        base_url: &str,
        existing_sid: Option<&str>,
        prompt: &str,
        model: Option<&str>,
        effort: Option<&str>,
        agent: Option<&str>,
        tx: mpsc::Sender<ServeStreamEvent>,
    ) -> Result<Self, String> {
        let target = parse_loopback_base_url(base_url)
            .ok_or_else(|| "invalid loopback opencode serve URL".to_string())?;
        let session_id = Self::create_or_get_session(base_url, existing_sid)?;
        let stop_flag = Arc::new(AtomicBool::new(false));
        let sse_thread = spawn_sse_reader(target.clone(), Arc::clone(&stop_flag), tx)?;

        let mut payload = json!({
            "parts": [{ "type": "text", "text": prompt }],
        });
        let (model_pair, variant) = split_model_and_variant(model, effort);
        if let Some((provider_id, model_id)) = model_pair {
            payload["model"] = json!({
                "providerID": provider_id,
                "modelID": model_id,
            });
        }
        if let Some(v) = variant {
            payload["variant"] = Value::String(v);
        }
        if let Some(a) = agent.filter(|a| valid_agent_id(a)) {
            payload["agent"] = Value::String(a.to_string());
        }
        let body = serde_json::to_vec(&payload)
            .map_err(|e| format!("failed to encode prompt_async body: {e}"))?;
        let path = format!("/session/{session_id}/prompt_async");
        match http_request(&target, "POST", &path, Some(&body), REQUEST_TIMEOUT) {
            Ok(resp) if resp.is_success() => {
                Ok(Self::empty(target, session_id, stop_flag, Some(sse_thread)))
            }
            Ok(resp) => {
                stop_flag.store(true, Ordering::Relaxed);
                Err(format!(
                    "POST {path} failed with HTTP {}",
                    resp.status
                ))
            }
            Err(err) => {
                stop_flag.store(true, Ordering::Relaxed);
                Err(err)
            }
        }
    }

    pub(crate) fn handle_event(&mut self, raw_json: &str, emit: &dyn Fn(&Value)) -> ServeAction {
        let Ok(obj) = serde_json::from_str::<Value>(raw_json) else {
            return ServeAction::Continue;
        };
        if !obj.is_object() {
            return ServeAction::Continue;
        }
        let props = obj.get("properties").unwrap_or(&obj);
        let ev_sid = props
            .get("sessionID")
            .or_else(|| props.get("part").and_then(|p| p.get("sessionID")))
            .or_else(|| props.get("info").and_then(|i| i.get("sessionID")))
            .or_else(|| obj.get("sessionID"))
            .and_then(Value::as_str);
        if let Some(sid) = ev_sid
            && !self.session_id.is_empty()
            && sid != self.session_id
        {
            return ServeAction::Continue;
        }

        match obj.get("type").and_then(Value::as_str) {
            Some("message.part.updated") => {
                self.on_part_updated(props, emit);
                ServeAction::Continue
            }
            Some("message.updated") => {
                self.on_message_updated(props);
                ServeAction::Continue
            }
            Some("permission.updated") => {
                self.on_permission_updated(props, emit);
                ServeAction::Continue
            }
            Some("session.idle") => ServeAction::Idle,
            Some("session.error") => {
                let msg = extract_serve_error(props);
                self.error = Some(msg.clone());
                ServeAction::Error(msg)
            }
            _ => ServeAction::Continue,
        }
    }

    fn on_part_updated(&mut self, props: &Value, emit: &dyn Fn(&Value)) {
        let Some(part) = props.get("part") else {
            return;
        };
        let explicit_delta = props.get("delta").and_then(Value::as_str);
        match part.get("type").and_then(Value::as_str) {
            Some("text") => {
                let delta = self.compute_text_delta(part, explicit_delta, false);
                if let Some(d) = delta
                    && let Some(clipped) = clip_append(
                        &mut self.text_streamed,
                        &mut self.text_bytes,
                        ANSWER_MAX_BYTES,
                        &d,
                    )
                {
                    emit_chunked_text(emit, "delta", &clipped);
                }
            }
            Some("reasoning") => {
                let delta = self.compute_text_delta(part, explicit_delta, true);
                if let Some(d) = delta
                    && let Some(clipped) = clip_append(
                        &mut self.thinking_streamed,
                        &mut self.thinking_bytes,
                        THINKING_MAX_BYTES,
                        &d,
                    )
                {
                    emit_chunked_text(emit, "thinking", &clipped);
                }
            }
            Some("tool") => self.on_tool_part(part, emit),
            _ => {}
        }
    }

    fn compute_text_delta(
        &mut self,
        part: &Value,
        explicit_delta: Option<&str>,
        is_thinking: bool,
    ) -> Option<String> {
        let map = if is_thinking {
            &mut self.thinking_parts
        } else {
            &mut self.text_parts
        };
        let pid = part.get("id").and_then(Value::as_str);
        if let Some(d) = explicit_delta.filter(|s| !s.is_empty()) {
            if let Some(pid) = pid {
                let entry = map.entry(pid.to_string()).or_default();
                entry.push_str(d);
            }
            return Some(d.to_string());
        }
        let raw = part.get("text").and_then(Value::as_str).filter(|s| !s.is_empty())?;
        if let Some(pid) = pid {
            if let Some(prev) = map.get(pid) {
                if raw == prev {
                    return None;
                }
                let slice = raw
                    .strip_prefix(prev.as_str())
                    .unwrap_or(raw)
                    .to_string();
                map.insert(pid.to_string(), raw.to_string());
                (!slice.is_empty()).then_some(slice)
            } else {
                map.insert(pid.to_string(), raw.to_string());
                Some(raw.to_string())
            }
        } else {
            Some(raw.to_string())
        }
    }

    fn on_tool_part(&mut self, part: &Value, emit: &dyn Fn(&Value)) {
        let call_key = part
            .get("callID")
            .or_else(|| part.get("id"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                self.tool_seq += 1;
                format!("opencode-serve-tool-{}", self.tool_seq)
            });
        let id = deterministic_hex_id(&call_key);
        let raw_name = part
            .get("tool")
            .or_else(|| part.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("Tool");
        let name = normalize_tool_name(raw_name);
        let state = part.get("state");
        let status = state
            .and_then(|s| s.get("status"))
            .and_then(Value::as_str)
            .map(map_serve_tool_status)
            .unwrap_or("running");
        let input = compact_value(state.and_then(|s| s.get("input")));
        let output = {
            let out = compact_value(state.and_then(|s| s.get("output")));
            if !out.is_empty() {
                out
            } else {
                compact_value(state.and_then(|s| s.get("error")))
            }
        };

        let entry = self.tools.entry(id.clone()).or_insert_with(|| {
            self.tool_order.push(id.clone());
            ServeToolAccum {
                name: name.clone(),
                status,
                input: String::new(),
                output: String::new(),
            }
        });
        entry.name = name.clone();
        entry.status = status;
        if !input.is_empty() {
            entry.input = input.clone();
        }
        if !output.is_empty() {
            entry.output = output.clone();
        }
        let emit_inp = if !input.is_empty() {
            input.as_str()
        } else {
            entry.input.as_str()
        };
        let emit_out = if !output.is_empty() {
            output.as_str()
        } else {
            entry.output.as_str()
        };
        emit_tool_frame(emit, &id, &name, status, emit_inp, emit_out);
    }

    fn on_permission_updated(&mut self, props: &Value, emit: &dyn Fn(&Value)) {
        let Some(perm_id) = props
            .get("id")
            .or_else(|| props.get("permissionID"))
            .and_then(Value::as_str)
            .filter(|s| valid_path_segment(s))
        else {
            return;
        };
        let sid = props
            .get("sessionID")
            .and_then(Value::as_str)
            .filter(|s| valid_path_segment(s))
            .unwrap_or(self.session_id.as_str())
            .to_string();
        if !valid_path_segment(&sid) {
            return;
        }
        let call_key = props
            .get("callID")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(perm_id);
        let id = deterministic_hex_id(call_key);
        let raw_name = props
            .get("tool")
            .or_else(|| props.get("permission"))
            .or_else(|| props.get("title"))
            .or_else(|| props.get("type"))
            .and_then(Value::as_str)
            .unwrap_or("Tool");
        let name = normalize_tool_name(raw_name);
        let input = {
            let meta = compact_value(props.get("metadata").or_else(|| props.get("input")));
            if !meta.is_empty() {
                meta
            } else {
                compact_value(props.get("pattern").or_else(|| props.get("patterns")))
            }
        };

        self.pending_permissions
            .insert(id.clone(), (sid, perm_id.to_string()));
        let entry = self.tools.entry(id.clone()).or_insert_with(|| {
            self.tool_order.push(id.clone());
            ServeToolAccum {
                name: name.clone(),
                status: "pending",
                input: String::new(),
                output: String::new(),
            }
        });
        entry.name = name.clone();
        entry.status = "pending";
        if !input.is_empty() {
            entry.input = input.clone();
        }
        emit_tool_frame(emit, &id, &name, "pending", &entry.input, &entry.output);
    }

    fn on_message_updated(&mut self, props: &Value) {
        let Some(info) = props.get("info") else {
            return;
        };
        let Some(msg_id) = info.get("id").and_then(Value::as_str) else {
            return;
        };
        let mut inp = 0u64;
        let mut out = 0u64;
        let mut cache = 0u64;
        let mut has_tok = false;
        if let Some(tokens) = info.get("tokens") {
            if let Some(v) = tokens.get("input").and_then(Value::as_u64) {
                inp = v;
                has_tok = true;
            }
            if let Some(v) = tokens.get("output").and_then(Value::as_u64) {
                out = v;
                has_tok = true;
            }
            if let Some(v) = tokens
                .get("cache")
                .and_then(|c| c.get("read"))
                .and_then(Value::as_u64)
            {
                cache = v;
                has_tok = true;
            }
        }
        let cost = info
            .get("cost")
            .and_then(Value::as_f64)
            .filter(|c| c.is_finite() && *c >= 0.0)
            .unwrap_or(0.0);
        let has_c = info.get("cost").and_then(Value::as_f64).is_some_and(|c| c.is_finite() && c >= 0.0);
        if !has_tok && !has_c {
            return;
        }
        let prev = self
            .seen_usage_msgs
            .insert(msg_id.to_string(), (inp, out, cache, cost))
            .unwrap_or((0, 0, 0, 0.0));
        if has_tok {
            self.input_tokens = self.input_tokens.saturating_sub(prev.0).saturating_add(inp);
            self.output_tokens = self.output_tokens.saturating_sub(prev.1).saturating_add(out);
            self.cache_read_tokens = self
                .cache_read_tokens
                .saturating_sub(prev.2)
                .saturating_add(cache);
            self.has_tokens = true;
        }
        if has_c {
            self.cost_usd = (self.cost_usd - prev.3 + cost).max(0.0);
            self.has_cost = true;
        }
    }

    pub(crate) fn decide(&mut self, tool_id: &str, allow: bool) -> bool {
        let Some((sid, pid)) = self.pending_permissions.remove(tool_id) else {
            return false;
        };
        if !valid_path_segment(&sid) || !valid_path_segment(&pid) {
            return false;
        }
        let decision = if allow { "once" } else { "reject" };
        let body = json!({ "response": decision });
        let Ok(bytes) = serde_json::to_vec(&body) else {
            return false;
        };
        let path = format!("/session/{sid}/permissions/{pid}");
        http_request(&self.target, "POST", &path, Some(&bytes), REQUEST_TIMEOUT)
            .is_ok_and(|r| r.is_success())
    }

    pub(crate) fn cancel(&mut self) {
        self.stop_flag.store(true, Ordering::Relaxed);
        if valid_path_segment(&self.session_id) {
            let path = format!("/session/{}/abort", self.session_id);
            let _ = http_request(&self.target, "POST", &path, Some(b"{}"), ABORT_TIMEOUT);
        }
    }

    pub(crate) fn finish(self) -> TurnOutput {
        self.stop_flag.store(true, Ordering::Relaxed);
        let mut tools = Vec::new();
        for id in &self.tool_order {
            if let Some(rec) = self.tools.get(id)
                && matches!(rec.status, "success" | "failed" | "denied")
            {
                let input = (!rec.input.is_empty()).then(|| {
                    truncate_text(&rec.input, MAX_HISTORY_TOOL_INPUT_BYTES, "…（已截断）")
                });
                let output = (!rec.output.is_empty()).then(|| {
                    truncate_text(&rec.output, MAX_HISTORY_TOOL_OUTPUT_BYTES, "…（已截断）")
                });
                tools.push(HistoryTool {
                    name: rec.name.clone(),
                    status: rec.status.to_string(),
                    input,
                    output,
                });
                if tools.len() >= MAX_HISTORY_TOOLS {
                    break;
                }
            }
        }
        let usage = if self.has_tokens || self.has_cost {
            let stats = UsageStats {
                duration_ms: None,
                input_tokens: self.has_tokens.then_some(self.input_tokens),
                output_tokens: self.has_tokens.then_some(self.output_tokens),
                cache_read_tokens: (self.has_tokens && self.cache_read_tokens > 0)
                    .then_some(self.cache_read_tokens),
                cost_usd: self.has_cost.then_some(self.cost_usd),
            };
            (!stats.is_empty()).then_some(stats)
        } else {
            None
        };
        TurnOutput {
            text: self.text_streamed.clone(),
            thinking: self.thinking_streamed.clone(),
            tools,
            usage,
            session_id: (!self.session_id.is_empty()).then(|| self.session_id.clone()),
            error: self.error.clone(),
        }
    }
}

impl Drop for OpencodeServeTurn {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::Relaxed);
        let _ = self.sse_thread.take();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn validates_loopback_urls_only() {
        assert_eq!(
            parse_loopback_base_url("http://127.0.0.1:4096").unwrap().base_url,
            "http://127.0.0.1:4096"
        );
        assert_eq!(
            parse_loopback_base_url("http://[::1]:4096/").unwrap().base_url,
            "http://[::1]:4096"
        );
        assert!(parse_loopback_base_url("http://localhost:4096").is_none());
        assert!(parse_loopback_base_url("http://169.254.169.254:80").is_none());
        assert!(parse_loopback_base_url("https://127.0.0.1:4096").is_none());
        assert!(parse_loopback_base_url("http://127.0.0.1:4096/path").is_none());
        assert!(parse_loopback_base_url("http://user@127.0.0.1:4096").is_none());
        assert!(parse_loopback_base_url("http://127.0.0.1:0").is_none());
    }

    #[test]
    fn parses_http_responses_content_length_and_chunked() {
        let raw_cl = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\n\r\n{\"ok\":true}";
        let resp = parse_http_response(raw_cl).unwrap();
        assert_eq!(resp.status, 200);
        assert_eq!(resp.body, br#"{"ok":true}"#);

        let raw_chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5;ext=1\r\nhello\r\n6\r\n world\r\n0\r\n\r\n";
        let resp2 = parse_http_response(raw_chunked).unwrap();
        assert_eq!(resp2.status, 200);
        assert_eq!(resp2.body, b"hello world");
    }

    #[test]
    fn parses_sse_multiline_and_comments() {
        let mut parser = SseParser::new();
        assert!(parser.push_line(": keep-alive").is_none());
        assert!(parser.push_line("event: message\r").is_none());
        assert!(parser.push_line("data: {\"a\":").is_none());
        assert!(parser.push_line("data: 1}").is_none());
        let ev = parser.push_line("").expect("expected SSE event");
        assert_eq!(ev.event.as_deref(), Some("message"));
        assert_eq!(ev.data, "{\"a\":\n1}");
    }

    #[test]
    fn handles_part_updated_permission_and_idle() {
        let mut turn = OpencodeServeTurn::new_for_test("http://127.0.0.1:4096", "ses_1").unwrap();
        let events = RefCell::new(Vec::<Value>::new());
        let emit = |v: &Value| events.borrow_mut().push(v.clone());

        assert_eq!(
            turn.handle_event(
                r#"{"type":"message.part.updated","properties":{"part":{"id":"r1","sessionID":"ses_1","type":"reasoning","text":"plan"},"delta":"plan"}}"#,
                &emit,
            ),
            ServeAction::Continue
        );
        assert_eq!(
            turn.handle_event(
                r#"{"type":"message.part.updated","properties":{"part":{"id":"t1","sessionID":"ses_1","type":"text","text":"Hello"},"delta":"Hello"}}"#,
                &emit,
            ),
            ServeAction::Continue
        );
        assert_eq!(
            turn.handle_event(
                r#"{"type":"message.part.updated","properties":{"part":{"id":"t1","sessionID":"ses_1","type":"text","text":"Hello world"}}}"#,
                &emit,
            ),
            ServeAction::Continue
        );
        // Other session ignored
        assert_eq!(
            turn.handle_event(
                r#"{"type":"message.part.updated","properties":{"part":{"id":"t2","sessionID":"ses_other","type":"text","text":"IGNORED"}}}"#,
                &emit,
            ),
            ServeAction::Continue
        );
        // Tool running -> completed
        assert_eq!(
            turn.handle_event(
                r#"{"type":"message.part.updated","properties":{"part":{"sessionID":"ses_1","callID":"c1","type":"tool","tool":"bash","state":{"status":"completed","input":{"command":"echo hi"},"output":"hi"}}}}"#,
                &emit,
            ),
            ServeAction::Continue
        );
        // Permission request
        assert_eq!(
            turn.handle_event(
                r#"{"type":"permission.updated","properties":{"id":"perm_1","sessionID":"ses_1","callID":"c2","type":"edit","metadata":{"path":"src/lib.rs"}}}"#,
                &emit,
            ),
            ServeAction::Continue
        );
        assert_eq!(
            turn.handle_event(
                r#"{"type":"session.idle","properties":{"sessionID":"ses_1"}}"#,
                &emit,
            ),
            ServeAction::Idle
        );

        let evs = events.borrow();
        let deltas: String = evs
            .iter()
            .filter(|e| e["type"] == "delta")
            .filter_map(|e| e["text"].as_str())
            .collect();
        assert_eq!(deltas, "Hello world");
        let pending = evs
            .iter()
            .find(|e| e["type"] == "tool" && e["status"] == "pending")
            .expect("expected pending tool frame");
        assert_eq!(pending["name"], "Edit");
        let perm_tool_id = pending["id"].as_str().unwrap().to_string();
        assert!(turn.pending_permissions.contains_key(&perm_tool_id));

        let out = turn.finish();
        assert_eq!(out.text, "Hello world");
        assert_eq!(out.thinking, "plan");
        assert_eq!(out.tools.len(), 1);
        assert_eq!(out.tools[0].status, "success");
    }

    #[test]
    fn decide_sends_permission_post_to_mock_server() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let base_url = format!("http://127.0.0.1:{port}");

        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut buf = Vec::new();
            let mut tmp = [0u8; 1024];
            loop {
                let n = stream.read(&mut tmp).unwrap();
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&tmp[..n]);
                if let Some(end) = find_header_end(&buf) {
                    let head = String::from_utf8_lossy(&buf[..end]).into_owned();
                    let content_len: usize = head
                        .lines()
                        .find_map(|l| {
                            let (k, v) = l.split_once(':')?;
                            k.eq_ignore_ascii_case("content-length")
                                .then(|| v.trim().parse().ok())
                                .flatten()
                        })
                        .unwrap_or(0);
                    if buf.len() >= end + content_len {
                        let resp = b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\ntrue";
                        stream.write_all(resp).unwrap();
                        return String::from_utf8_lossy(&buf[..end + content_len]).into_owned();
                    }
                }
            }
            String::new()
        });

        let mut turn = OpencodeServeTurn::new_for_test(&base_url, "ses_mock").unwrap();
        let events = RefCell::new(Vec::<Value>::new());
        let emit = |v: &Value| events.borrow_mut().push(v.clone());
        turn.handle_event(
            r#"{"type":"permission.updated","properties":{"id":"perm_abc","sessionID":"ses_mock","callID":"call_xyz","type":"bash","metadata":{"command":"ls"}}}"#,
            &emit,
        );
        let tool_id = events.borrow()[0]["id"].as_str().unwrap().to_string();
        assert!(turn.decide(&tool_id, true));

        let received = server.join().unwrap();
        assert!(received.starts_with("POST /session/ses_mock/permissions/perm_abc HTTP/1.1"));
        assert!(received.contains(r#"{"response":"once"}"#));
        // Second call returns false (already removed).
        assert!(!turn.decide(&tool_id, false));
    }

    #[test]
    fn splits_model_and_variant() {
        let (m, v) = split_model_and_variant(Some("openai/gpt-5#high"), None);
        assert_eq!(m, Some(("openai".to_string(), "gpt-5".to_string())));
        assert_eq!(v.as_deref(), Some("high"));

        let (m2, v2) = split_model_and_variant(Some("anthropic/claude-sonnet-4"), Some("medium"));
        assert_eq!(
            m2,
            Some(("anthropic".to_string(), "claude-sonnet-4".to_string()))
        );
        assert_eq!(v2.as_deref(), Some("medium"));
    }

    #[test]
    fn check_health_rejects_html_spa_and_accepts_json() {
        let html_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let html_addr = html_listener.local_addr().unwrap();
        let html_srv = std::thread::spawn(move || {
            for _ in 0..2 {
                if let Ok((mut stream, _)) = html_listener.accept() {
                    let mut buf = [0u8; 1024];
                    let _ = stream.read(&mut buf);
                    let resp = b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 15\r\nConnection: close\r\n\r\n<!doctype html>";
                    let _ = stream.write_all(resp);
                }
            }
        });
        let html_target = parse_loopback_base_url(&format!("http://127.0.0.1:{}", html_addr.port())).unwrap();
        assert_eq!(
            check_health(&html_target, Duration::from_millis(500)),
            HealthState::Incompatible
        );
        assert!(!probe_health(&html_target, Duration::from_millis(500)));
        let _ = html_srv.join();

        let json_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let json_addr = json_listener.local_addr().unwrap();
        let json_srv = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = json_listener.accept() {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf);
                let resp = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 16\r\nConnection: close\r\n\r\n{\"healthy\":true}";
                let _ = stream.write_all(resp);
            }
        });
        let json_target = parse_loopback_base_url(&format!("http://127.0.0.1:{}", json_addr.port())).unwrap();
        assert_eq!(
            check_health(&json_target, Duration::from_millis(500)),
            HealthState::Ready
        );
        let _ = json_srv.join();
    }
}
