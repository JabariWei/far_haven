pub mod files;
pub mod git;
pub mod preview;

use goldcage_protocol::{
    MAX_PROJECT_BODY, MAX_PROJECT_OUTPUT,
    project::{ProjectEnvelopeReq, ProjectEnvelopeRes, ProjectRequest},
};
use serde_json::{Value, json};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::sync::{Arc, Condvar, Mutex};

const MAX_CONCURRENT: usize = 4;

pub fn err(code: &'static str, message: &str) -> Value {
    json!({"ok": false, "code": code, "message": message})
}

pub fn handle(req: ProjectRequest) -> Value {
    if let Err(msg) = req.validate() {
        return err("invalid_request", msg);
    }
    let res = match req {
        ProjectRequest::List { path } => files::op_list(&path),
        ProjectRequest::Read { path } => files::op_read(&path),
        ProjectRequest::Write {
            path,
            text,
            version,
        } => files::op_write(&path, &text, &version),
        ProjectRequest::Create { path } => files::op_create(&path),
        ProjectRequest::Mkdir { path } => files::op_mkdir(&path),
        ProjectRequest::Rename { path, to } => files::op_rename(&path, &to),
        ProjectRequest::Delete { path, version } => files::op_delete(&path, &version),
        ProjectRequest::GitStatus { root } => git::op_status(&root),
        ProjectRequest::GitDiff { root, path, staged } => git::op_diff(&root, &path, staged),
        ProjectRequest::GitStage { root, path } => git::op_stage(&root, &path),
        ProjectRequest::GitUnstage { root, path } => git::op_unstage(&root, &path),
        ProjectRequest::GitCommit { root, message } => git::op_commit(&root, &message),
        ProjectRequest::PreviewFile { path } => preview::op_file(&path),
        ProjectRequest::PreviewHttp { port, path } => preview::op_http(port, &path),
    };
    let encoded = serde_json::to_vec(&res).unwrap_or_default();
    if encoded.len() > MAX_PROJECT_OUTPUT {
        return err("limit", "返回内容超过 4 MiB 上限");
    }
    res
}

pub fn run_once_stdio() -> i32 {
    let mut body = Vec::new();
    let stdin = io::stdin();
    let read = stdin
        .lock()
        .take((MAX_PROJECT_BODY + 1) as u64)
        .read_to_end(&mut body);
    let out = match read {
        Err(_) => err("io", "读取请求失败"),
        Ok(_) if body.len() > MAX_PROJECT_BODY => err("limit", "请求内容过大"),
        Ok(_) => match ProjectRequest::parse(&body) {
            Ok(req) => handle(req),
            Err(msg) => err("invalid_request", msg),
        },
    };
    let line = serde_json::to_vec(&out).unwrap_or_else(|_| {
        r#"{"ok":false,"code":"io","message":"序列化响应失败"}"#.as_bytes().to_vec()
    });
    let stdout = io::stdout();
    let mut w = stdout.lock();
    if w.write_all(&line).is_err() || w.write_all(b"\n").is_err() || w.flush().is_err() {
        return 1;
    }
    0
}

struct Semaphore {
    state: Mutex<usize>,
    cv: Condvar,
}

impl Semaphore {
    fn new(permits: usize) -> Self {
        Self {
            state: Mutex::new(permits),
            cv: Condvar::new(),
        }
    }

    fn acquire(&self) {
        let mut count = self.state.lock().unwrap();
        while *count == 0 {
            count = self.cv.wait(count).unwrap();
        }
        *count -= 1;
    }

    fn release(&self) {
        let mut count = self.state.lock().unwrap();
        *count += 1;
        self.cv.notify_one();
    }
}

pub fn serve_stdio() -> i32 {
    let stdout = Arc::new(Mutex::new(io::stdout()));
    let sem = Arc::new(Semaphore::new(MAX_CONCURRENT));
    let mut handles = Vec::new();

    let stdin = io::stdin();
    let mut reader = BufReader::new(stdin.lock());
    let mut buf = Vec::new();
    let max_env = MAX_PROJECT_BODY + 1024;

    loop {
        buf.clear();
        let n = match reader
            .by_ref()
            .take((max_env + 1) as u64)
            .read_until(b'\n', &mut buf)
        {
            Ok(n) => n,
            Err(_) => break,
        };
        if n == 0 {
            break;
        }
        if buf.len() > max_env {
            // Drain oversized line until newline or EOF.
            if !buf.ends_with(b"\n") {
                let mut sink = [0u8; 4096];
                while let Ok(r) = reader.read(&mut sink) {
                    if r == 0 || sink[..r].contains(&b'\n') {
                        break;
                    }
                }
            }
            continue;
        }
        while buf.last().is_some_and(|b| *b == b'\n' || *b == b'\r') {
            buf.pop();
        }
        if buf.is_empty() {
            continue;
        }
        let Ok(env) = serde_json::from_slice::<ProjectEnvelopeReq>(&buf) else {
            let mut out = stdout.lock().unwrap();
            let _ = out.write_all(r#"{"id":0,"res":{"ok":false,"code":"invalid_request","message":"请求格式无效"}}"#.as_bytes());
            let _ = out.write_all(b"\n");
            let _ = out.flush();
            continue;
        };

        sem.acquire();
        let out_ref = Arc::clone(&stdout);
        let sem_ref = Arc::clone(&sem);
        let handle_join = std::thread::spawn(move || {
            let res = handle(env.req);
            let frame = ProjectEnvelopeRes { id: env.id, res };
            if let Ok(mut bytes) = serde_json::to_vec(&frame) {
                bytes.push(b'\n');
                let mut out = out_ref.lock().unwrap();
                let _ = out.write_all(&bytes);
                let _ = out.flush();
            }
            sem_ref.release();
        });
        handles.push(handle_join);
        // Reap finished thread handles opportunistically.
        handles.retain(|h| !h.is_finished());
    }

    for h in handles {
        let _ = h.join();
    }
    0
}
