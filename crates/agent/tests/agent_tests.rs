use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn agent_bin() -> &'static str {
    env!("CARGO_BIN_EXE_goldcage-agent")
}

fn call_project(cwd: &Path, req: Value) -> Value {
    let mut child = Command::new(agent_bin())
        .arg("project")
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(&serde_json::to_vec(&req).unwrap())
        .unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success(), "stderr: {}", String::from_utf8_lossy(&out.stderr));
    serde_json::from_slice(&out.stdout).unwrap()
}

#[test]
fn project_files_crud_conflict_and_symlink_blocking() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();

    assert_eq!(call_project(root, json!({"op": "mkdir", "path": "sub"}))["ok"], true);
    let created = call_project(root, json!({"op": "create", "path": "sub/a.txt"}));
    assert_eq!(created["ok"], true);
    let v0 = created["version"].as_str().unwrap().to_string();
    assert_eq!(v0.len(), 64);

    // Write ok
    let written = call_project(
        root,
        json!({"op": "write", "path": "sub/a.txt", "text": "你好\n", "version": v0}),
    );
    assert_eq!(written["ok"], true);
    let v1 = written["version"].as_str().unwrap().to_string();
    assert_ne!(v0, v1);

    // Stale version conflict
    let conflict = call_project(
        root,
        json!({"op": "write", "path": "sub/a.txt", "text": "bad", "version": v0}),
    );
    assert_eq!(conflict["ok"], false);
    assert_eq!(conflict["code"], "conflict");

    // Read round-trip
    let read = call_project(root, json!({"op": "read", "path": "sub/a.txt"}));
    assert_eq!(read["text"], "你好\n");
    assert_eq!(read["version"], v1);

    // Symlink rejected
    std::os::unix::fs::symlink(root.join("sub/a.txt"), root.join("link.txt")).unwrap();
    let sym = call_project(root, json!({"op": "read", "path": "link.txt"}));
    assert_eq!(sym["ok"], false);
    assert_eq!(sym["code"], "unsupported");

    // Rename without overwrite
    let ren = call_project(root, json!({"op": "rename", "path": "sub/a.txt", "to": "sub/b.txt"}));
    assert_eq!(ren["ok"], true);
    let listed = call_project(root, json!({"op": "list", "path": "sub"}));
    assert_eq!(listed["entries"].as_array().unwrap().len(), 1);
    assert_eq!(listed["entries"][0]["name"], "b.txt");

    // Non-empty dir delete rejected
    let bad_del = call_project(root, json!({"op": "delete", "path": "sub", "version": ""}));
    assert_eq!(bad_del["ok"], false);
    assert_eq!(bad_del["code"], "conflict");

    // File delete + empty dir delete
    assert_eq!(
        call_project(root, json!({"op": "delete", "path": "sub/b.txt", "version": v1}))["ok"],
        true
    );
    assert_eq!(
        call_project(root, json!({"op": "delete", "path": "sub", "version": ""}))["ok"],
        true
    );
}

#[test]
fn project_serve_multiplexes_requests() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("hello.txt"), "world").unwrap();

    let mut child = Command::new(agent_bin())
        .args(["project", "--serve"])
        .current_dir(dir.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut reader = BufReader::new(child.stdout.take().unwrap());

    for (id, req) in [
        (1, json!({"op": "list", "path": ""})),
        (2, json!({"op": "read", "path": "hello.txt"})),
        (3, json!({"op": "preview_file", "path": "hello.txt"})),
    ] {
        let line = json!({"id": id, "req": req}).to_string() + "\n";
        stdin.write_all(line.as_bytes()).unwrap();
    }
    stdin.flush().unwrap();
    drop(stdin);

    let mut seen = Vec::new();
    for _ in 0..3 {
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        let v: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(v["res"]["ok"], true, "{v}");
        seen.push(v["id"].as_u64().unwrap());
    }
    seen.sort();
    assert_eq!(seen, vec![1, 2, 3]);
    assert!(child.wait().unwrap().success());
}

#[test]
fn project_git_status_diff_stage_unstage_and_filter_block() {
    if Command::new("git").arg("--version").output().is_err() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let git = |args: &[&str]| {
        let out = Command::new("git").current_dir(root).args(args).output().unwrap();
        assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
    };
    git(&["init", "-b", "main"]);
    git(&["config", "user.email", "test@example.com"]);
    git(&["config", "user.name", "Test"]);
    std::fs::write(root.join("note.txt"), "one\n").unwrap();

    // Unborn repo status / stage / unstage
    let st = call_project(root, json!({"op": "git_status", "root": ""}));
    assert_eq!(st["ok"], true);
    assert_eq!(st["entries"][0]["x"], "?");
    let diff = call_project(root, json!({"op": "git_diff", "root": "", "path": "note.txt", "staged": false}));
    assert_eq!(diff["ok"], true);
    assert!(diff["diff"].as_str().unwrap().contains("+one"));
    assert_eq!(call_project(root, json!({"op": "git_stage", "root": "", "path": "note.txt"}))["ok"], true);
    assert_eq!(call_project(root, json!({"op": "git_unstage", "root": "", "path": "note.txt"}))["ok"], true);

    // Commit, modify, stage
    git(&["add", "note.txt"]);
    git(&["commit", "-m", "init"]);
    std::fs::write(root.join("note.txt"), "one\ntwo\n").unwrap();
    assert_eq!(call_project(root, json!({"op": "git_stage", "root": "", "path": "note.txt"}))["ok"], true);
    let staged_diff = call_project(root, json!({"op": "git_diff", "root": "", "path": "note.txt", "staged": true}));
    assert!(staged_diff["diff"].as_str().unwrap().contains("+two"));
    assert_eq!(call_project(root, json!({"op": "git_unstage", "root": "", "path": "note.txt"}))["ok"], true);

    // Custom filter must be blocked
    git(&["config", "filter.evil.clean", "/bin/sh -c 'exit 1'"]);
    let blocked = call_project(root, json!({"op": "git_diff", "root": "", "path": "note.txt", "staged": false}));
    assert_eq!(blocked["ok"], false);
    assert_eq!(blocked["code"], "unsupported");
}

#[test]
fn project_preview_sanitizes_html_css_and_inlines_local_assets() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::write(
        root.join("style.css"),
        "body { color: green; } @import url(https://evil.example/x.css); p { background: url(https://evil.example/a.png); behavior: url(x); }",
    )
    .unwrap();
    std::fs::write(
        root.join("page.html"),
        r#"<html><head><style>.hdr{color:navy}</style><link rel="stylesheet" href="style.css"><script>alert(1)</script></head><body><div onclick="evil()" class="ok">Hello<style>.x{content:"</style><script>alert(2)</script>"}</style></div><img src="https://evil.example/t.png" alt="blocked"><a href="javascript:alert(3)">link</a><svg><script>alert(4)</script></svg></body></html>"#,
    )
    .unwrap();
    let res = call_project(root, json!({"op": "preview_file", "path": "page.html"}));
    assert_eq!(res["ok"], true, "{res}");
    assert_eq!(res["kind"], "html");
    let html = res["content"].as_str().unwrap();
    assert!(!html.to_ascii_lowercase().contains("<script"), "{html}");
    assert!(!html.to_ascii_lowercase().contains("onclick"), "{html}");
    assert!(!html.to_ascii_lowercase().contains("href="), "{html}");
    assert!(!html.to_ascii_lowercase().contains("<svg"), "{html}");
    assert!(!html.contains("https://evil.example"), "{html}");
    assert!(!html.to_ascii_lowercase().contains("@import"), "{html}");
    assert!(!html.to_ascii_lowercase().contains("behavior:"), "{html}");
    assert!(html.contains(".hdr{color:navy}"), "{html}");
    assert!(html.contains("color: green"), "{html}");
    assert!(html.contains("blocked"), "{html}");
    assert!(html.contains("class=\"ok\""), "{html}");
}

#[test]
fn project_preview_http_enforces_status_encoding_and_sanitization() {
    let listener = match TcpListener::bind("127.0.0.1:8081") {
        Ok(l) => l,
        Err(_) => return, // Port busy in environment; skip live loopback bind.
    };
    let handle = std::thread::spawn(move || {
        for stream in listener.incoming().take(3) {
            let mut s = stream.unwrap();
            let mut buf = [0u8; 2048];
            let n = s.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            let first = req.lines().next().unwrap_or("");
            let resp = if first.starts_with("GET /redir ") {
                "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:8081/ok\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
            } else if first.starts_with("GET /gzip ") {
                "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Encoding: gzip\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".to_string()
            } else {
                let body = "<h1>Hi</h1><script>boom()</script>";
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{:x}\r\n{body}\r\n0\r\n\r\n",
                    body.len()
                )
            };
            let _ = s.write_all(resp.as_bytes());
        }
    });

    let dir = tempfile::tempdir().unwrap();
    let ok = call_project(dir.path(), json!({"op": "preview_http", "port": 8081, "path": "/html"}));
    assert_eq!(ok["ok"], true, "{ok}");
    assert_eq!(ok["kind"], "html");
    assert!(ok["content"].as_str().unwrap().contains("<h1>Hi</h1>"));
    assert!(!ok["content"].as_str().unwrap().contains("<script"));

    let redir = call_project(dir.path(), json!({"op": "preview_http", "port": 8081, "path": "/redir"}));
    assert_eq!(redir["ok"], false);
    assert_eq!(redir["code"], "unsupported");

    let gz = call_project(dir.path(), json!({"op": "preview_http", "port": 8081, "path": "/gzip"}));
    assert_eq!(gz["ok"], false);
    assert_eq!(gz["code"], "unsupported");

    let _ = handle.join();
}

#[test]
fn chat_agent_handles_qa_tools_and_sessions() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mock_cli = root.join("claude");
    std::fs::write(
        &mock_cli,
        r#"#!/bin/sh
case "$*" in
  *permission-prompt-tool*)
    read -r user_msg
    printf '%s\n' '{"type":"system","subtype":"init","session_id":"cli-sess-1"}'
    printf '%s\n' '{"type":"control_request","request_id":"req-1","request":{"subtype":"can_use_tool","tool_name":"Bash","toolUseID":"tu-1","input":{"command":"echo hi"}}}'
    read -r resp
    case "$resp" in
      *'"behavior":"allow"'*)
        printf '%s\n' '{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu-1","content":"hi","is_error":false}]}}'
        printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Tool ran"}}}'
        printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"Tool ran","session_id":"cli-sess-1"}'
        ;;
      *)
        printf '%s\n' '{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu-1","content":"denied","is_error":true}]}}'
        printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"Tool denied","session_id":"cli-sess-1"}'
        ;;
    esac
    ;;
  *)
    cat >/dev/null
    printf '%s\n' '{"type":"system","subtype":"init","session_id":"cli-qa-1"}'
    printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello "}}}'
    printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Rust"}}}'
    printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"Hello Rust","session_id":"cli-qa-1"}'
    ;;
esac
"#,
    )
    .unwrap();
    std::fs::set_permissions(&mock_cli, std::fs::Permissions::from_mode(0o755)).unwrap();

    let mut child = Command::new(agent_bin())
        .arg("chat")
        .env("FARHAVEN_CHAT_ROOT", root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut reader = BufReader::new(child.stdout.take().unwrap());

    let read_ev = |r: &mut BufReader<_>| -> Value {
        let mut line = String::new();
        r.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    };

    assert_eq!(read_ev(&mut reader)["type"], "ready");

    // QA turn
    writeln!(stdin, "{}", json!({"type": "send", "text": "hi"})).unwrap();
    stdin.flush().unwrap();
    let mut got_done = false;
    let mut text = String::new();
    while !got_done {
        let ev = read_ev(&mut reader);
        if ev["type"] == "delta" {
            text.push_str(ev["text"].as_str().unwrap());
        } else if ev["type"] == "done" {
            got_done = true;
        }
    }
    assert_eq!(text, "Hello Rust");

    // Create second session and run tool approval turn
    writeln!(stdin, "{}", json!({"type": "create", "title": "工具会话"})).unwrap();
    stdin.flush().unwrap();
    let mut new_sid = String::new();
    loop {
        let ev = read_ev(&mut reader);
        if ev["type"] == "selected" {
            new_sid = ev["id"].as_str().unwrap().to_string();
        } else if ev["type"] == "sessions" {
            assert_eq!(ev["active"], new_sid);
            break;
        }
    }

    writeln!(stdin, "{}", json!({"type": "send", "text": "run", "tools": true})).unwrap();
    stdin.flush().unwrap();
    let pending_id = loop {
        let ev = read_ev(&mut reader);
        if ev["type"] == "tool" && ev["status"] == "pending" {
            break ev["id"].as_str().unwrap().to_string();
        }
    };
    writeln!(stdin, "{}", json!({"type": "decision", "id": pending_id, "allow": true})).unwrap();
    stdin.flush().unwrap();
    let mut saw_success = false;
    loop {
        let ev = read_ev(&mut reader);
        if ev["type"] == "tool" && ev["status"] == "success" {
            saw_success = true;
        } else if ev["type"] == "done" {
            break;
        }
    }
    assert!(saw_success);

    // Delete second session -> falls back to main
    writeln!(stdin, "{}", json!({"type": "delete", "id": new_sid})).unwrap();
    stdin.flush().unwrap();
    loop {
        let ev = read_ev(&mut reader);
        if ev["type"] == "sessions" {
            assert_eq!(ev["active"], "main");
            assert_eq!(ev["items"].as_array().unwrap().len(), 1);
            break;
        }
    }

    drop(stdin);
    assert!(child.wait().unwrap().success());
}

#[test]
fn pty_agent_runs_shell_replays_history_takes_over_and_terminates() {
    let mut c1 = Command::new(agent_bin())
        .args(["pty", "4", "80", "24"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut in1 = c1.stdin.take().unwrap();
    let out1 = c1.stdout.take().unwrap();
    let events1 = Arc::new(Mutex::new(Vec::<Value>::new()));
    let ev1_clone = Arc::clone(&events1);
    let t1 = std::thread::spawn(move || {
        for line in BufReader::new(out1).lines().map_while(Result::ok) {
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                ev1_clone.lock().unwrap().push(v);
            }
        }
    });

    let wait_for = |evs: &Arc<Mutex<Vec<Value>>>, pred: &dyn Fn(&Value) -> bool| -> bool {
        let dl = Instant::now() + Duration::from_secs(5);
        while Instant::now() < dl {
            if evs.lock().unwrap().iter().any(pred) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        false
    };

    assert!(wait_for(&events1, &|v| v["type"] == "ready" && v["resumed"] == false));
    writeln!(in1, "{}", json!({"type": "input", "data": "echo PTY_TOKEN_OK\r"})).unwrap();
    in1.flush().unwrap();
    assert!(wait_for(&events1, &|v| {
        v["type"] == "output" && v["data"].as_str().is_some_and(|s| s.contains("PTY_TOKEN_OK"))
    }));

    // Second client takes over slot 4.
    let mut c2 = Command::new(agent_bin())
        .args(["pty", "4", "100", "30"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut in2 = c2.stdin.take().unwrap();
    let out2 = c2.stdout.take().unwrap();
    let events2 = Arc::new(Mutex::new(Vec::<Value>::new()));
    let ev2_clone = Arc::clone(&events2);
    let t2 = std::thread::spawn(move || {
        for line in BufReader::new(out2).lines().map_while(Result::ok) {
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                ev2_clone.lock().unwrap().push(v);
            }
        }
    });

    assert!(wait_for(&events1, &|v| v["type"] == "taken"));
    assert!(wait_for(&events2, &|v| v["type"] == "ready" && v["resumed"] == true));
    assert!(wait_for(&events2, &|v| {
        v["type"] == "output" && v["data"].as_str().is_some_and(|s| s.contains("PTY_TOKEN_OK"))
    }));

    writeln!(in2, "{}", json!({"type": "terminate"})).unwrap();
    in2.flush().unwrap();
    assert!(wait_for(&events2, &|v| v["type"] == "exit"));

    drop(in1);
    drop(in2);
    let _ = c1.wait();
    let _ = c2.wait();
    let _ = t1.join();
    let _ = t2.join();
}

#[test]
fn project_git_commit_validates_and_commits_with_fallback_identity() {
    if Command::new("git").arg("--version").output().is_err() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let git = |args: &[&str]| {
        let out = Command::new("git").current_dir(root).args(args).output().unwrap();
        assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).to_string()
    };
    git(&["init", "-b", "main"]);
    std::fs::write(root.join("note.txt"), "hello\n").unwrap();

    // Nothing staged -> conflict
    let empty = call_project(root, json!({"op": "git_commit", "root": "", "message": "init"}));
    assert_eq!(empty["ok"], false);
    assert_eq!(empty["code"], "conflict");

    // Stage and commit without local user.name/user.email using fallback identity & leading dash message
    assert_eq!(call_project(root, json!({"op": "git_stage", "root": "", "path": "note.txt"}))["ok"], true);
    let committed = call_project(
        root,
        json!({"op": "git_commit", "root": "", "message": "-feat: 初始化仓库\n\n支持中文提交说明"}),
    );
    assert_eq!(committed["ok"], true, "{committed}");
    let hash = committed["commit"].as_str().unwrap_or("");
    assert!(!hash.is_empty());

    let log = git(&["log", "-1", "--format=%an|%ae|%B"]);
    assert!(log.starts_with("FarHaven|farhaven@localhost|-feat: 初始化仓库"), "{log}");

    let status = call_project(root, json!({"op": "git_status", "root": ""}));
    assert_eq!(status["entries"].as_array().unwrap().len(), 0);

    // Custom filter blocks commit
    std::fs::write(root.join("note.txt"), "hello\nworld\n").unwrap();
    assert_eq!(call_project(root, json!({"op": "git_stage", "root": "", "path": "note.txt"}))["ok"], true);
    git(&["config", "filter.evil.clean", "/bin/sh -c 'exit 1'"]);
    let blocked = call_project(root, json!({"op": "git_commit", "root": "", "message": "blocked"}));
    assert_eq!(blocked["ok"], false);
    assert_eq!(blocked["code"], "unsupported");
}

#[test]
fn chat_agent_streams_thinking_auto_read_rich_history_and_usage() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mock_cli = root.join("claude");
    std::fs::write(
        &mock_cli,
        r#"#!/bin/sh
case "$*" in
  *permission-prompt-tool*)
    read -r user_msg
    printf '%s\n' '{"type":"system","subtype":"init","session_id":"cli-s2-1"}'
    printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"先读取文件"}}}'
    printf '%s\n' '{"type":"control_request","request_id":"req-read","request":{"subtype":"can_use_tool","tool_name":"Read","toolUseID":"tu-read","input":{"file_path":"README.md"}}}'
    read -r resp_read
    case "$resp_read" in
      *'"behavior":"allow"'*)
        printf '%s\n' '{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu-read","content":"readme content","is_error":false}]}}'
        ;;
      *)
        printf '%s\n' '{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu-read","content":"unexpected deny","is_error":true}]}}'
        ;;
    esac
    printf '%s\n' '{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"先读取文件"},{"type":"text","text":"First step."}]}}'
    printf '%s\n' '{"type":"control_request","request_id":"req-bash","request":{"subtype":"can_use_tool","tool_name":"Bash","toolUseID":"tu-bash","input":{"command":"echo ok"}}}'
    read -r resp_bash
    case "$resp_bash" in
      *'"behavior":"allow"'*)
        printf '%s\n' '{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu-bash","content":"ok","is_error":false}]}}'
        ;;
      *)
        printf '%s\n' '{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu-bash","content":"denied","is_error":true}]}}'
        ;;
    esac
    printf '%s\n' '{"type":"assistant","message":{"content":[{"type":"text","text":"Second step."}]}}'
    printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"First step.Second step.","duration_ms":1234,"total_cost_usd":0.015,"usage":{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":20},"session_id":"cli-s2-1"}'
    ;;
  *)
    cat >/dev/null
    printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"noop","session_id":"cli-s2-0"}'
    ;;
esac
"#,
    )
    .unwrap();
    std::fs::set_permissions(&mock_cli, std::fs::Permissions::from_mode(0o755)).unwrap();

    let mut child = Command::new(agent_bin())
        .arg("chat")
        .env("FARHAVEN_CHAT_ROOT", root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut reader = BufReader::new(child.stdout.take().unwrap());

    let read_ev = |r: &mut BufReader<_>| -> Value {
        let mut line = String::new();
        r.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    };

    assert_eq!(read_ev(&mut reader)["type"], "ready");
    writeln!(
        stdin,
        "{}",
        json!({"type": "send", "text": "inspect", "tools": true, "auto_read": true})
    )
    .unwrap();
    stdin.flush().unwrap();

    let mut saw_thinking = false;
    let mut saw_read_running_without_pending = false;
    let mut saw_read_success = false;
    let mut saw_bash_pending = false;
    let mut saw_bash_success = false;
    let done_usage: Option<Value>;

    loop {
        let ev = read_ev(&mut reader);
        match ev["type"].as_str().unwrap_or("") {
            "thinking" => {
                if ev["text"] == "先读取文件" {
                    saw_thinking = true;
                }
            }
            "tool" => {
                let name = ev["name"].as_str().unwrap_or("");
                let status = ev["status"].as_str().unwrap_or("");
                if name == "Read" && status == "pending" {
                    panic!("Read should be auto-approved when auto_read is true");
                }
                if name == "Read" && status == "running" {
                    saw_read_running_without_pending = true;
                }
                if name == "Read" && status == "success" {
                    assert_eq!(ev["output"], "readme content");
                    saw_read_success = true;
                }
                if name == "Bash" && status == "pending" {
                    saw_bash_pending = true;
                    let id = ev["id"].as_str().unwrap().to_string();
                    writeln!(stdin, "{}", json!({"type": "decision", "id": id, "allow": true}))
                        .unwrap();
                    stdin.flush().unwrap();
                }
                if name == "Bash" && status == "success" {
                    saw_bash_success = true;
                }
            }
            "done" => {
                done_usage = ev.get("usage").cloned();
                break;
            }
            "error" => panic!("unexpected error: {ev}"),
            _ => {}
        }
    }

    assert!(saw_thinking);
    assert!(saw_read_running_without_pending);
    assert!(saw_read_success);
    assert!(saw_bash_pending);
    assert!(saw_bash_success);
    let usage = done_usage.expect("done should include usage");
    assert_eq!(usage["duration_ms"], 1234);
    assert_eq!(usage["input_tokens"], 100);
    assert_eq!(usage["output_tokens"], 50);
    assert_eq!(usage["cache_read_tokens"], 20);

    drop(stdin);
    assert!(child.wait().unwrap().success());

    // Restart agent and verify rich structured history replay.
    let mut c2 = Command::new(agent_bin())
        .arg("chat")
        .env("FARHAVEN_CHAT_ROOT", root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let in2 = c2.stdin.take().unwrap();
    let mut r2 = BufReader::new(c2.stdout.take().unwrap());
    let mut replayed_assistant: Option<Value> = None;
    loop {
        let ev = read_ev(&mut r2);
        if ev["type"] == "history" && ev["role"] == "assistant" {
            replayed_assistant = Some(ev);
        } else if ev["type"] == "ready" {
            break;
        }
    }
    drop(in2);
    assert!(c2.wait().unwrap().success());

    let hist = replayed_assistant.expect("should replay assistant history");
    assert_eq!(hist["text"], "First step.\n\nSecond step.");
    assert_eq!(hist["thinking"], "先读取文件");
    assert_eq!(hist["usage"]["duration_ms"], 1234);
    let tools = hist["tools"].as_array().expect("rich history tools");
    assert_eq!(tools.len(), 2);
    assert_eq!(tools[0]["name"], "Read");
    assert_eq!(tools[0]["output"], "readme content");
    assert!(tools[0]["input"].as_str().unwrap().contains("README.md"));
    assert_eq!(tools[1]["name"], "Bash");
    assert_eq!(tools[1]["status"], "success");
}

fn write_exec_script(path: &Path, body: &str) {
    std::fs::write(path, body).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

#[test]
fn chat_agent_probes_all_four_providers_and_runs_codex_opencode_antigravity() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();

    // 1. Mock claude (only responds to --version in this test)
    write_exec_script(
        &root.join("claude"),
        "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 'claude 2.1.0'; exit 0; fi\nexit 1\n",
    );

    // 2. Mock codex
    let codex_args = root.join("codex.args");
    write_exec_script(
        &root.join("codex"),
        &format!(
            r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo 'codex 0.42.0'; exit 0; fi
printf '%s\n' "$*" >> "{}"
cat >/dev/null
printf '%s\n' '{{"type":"thread.started","thread_id":"codex-thread-1"}}'
printf '%s\n' '{{"type":"item.completed","item":{{"id":"r1","type":"reasoning","text":"checking codex"}}}}'
printf '%s\n' '{{"type":"item.completed","item":{{"id":"c1","type":"command_execution","command":"echo hi","aggregated_output":"hi","exit_code":0,"status":"completed"}}}}'
printf '%s\n' '{{"type":"item.completed","item":{{"id":"m1","type":"agent_message","text":"Codex reply ok."}}}}'
printf '%s\n' '{{"type":"turn.completed","usage":{{"input_tokens":80,"cached_input_tokens":10,"output_tokens":20}}}}'
"#,
            codex_args.display()
        ),
    );

    // 3. Mock opencode
    let opencode_args = root.join("opencode.args");
    write_exec_script(
        &root.join("opencode"),
        &format!(
            r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo 'opencode 2.6.0'; exit 0; fi
printf '%s\n' "$*" >> "{}"
printf '%s\n' '{{"type":"step_start","sessionID":"oc-ses-1","part":{{"id":"p0","type":"step-start"}}}}'
printf '%s\n' '{{"type":"tool_use","sessionID":"oc-ses-1","part":{{"id":"p1","callID":"call-1","tool":"read","state":{{"status":"completed","input":{{"filePath":"README.md"}},"output":"readme"}}}}}}'
printf '%s\n' '{{"type":"text","sessionID":"oc-ses-1","part":{{"id":"p2","type":"text","text":"OpenCode reply ok."}}}}'
printf '%s\n' '{{"type":"step_finish","sessionID":"oc-ses-1","part":{{"id":"p3","type":"step-finish","cost":0.01,"tokens":{{"input":60,"output":15,"cache":{{"read":5}}}}}}}}'
"#,
            opencode_args.display()
        ),
    );

    // 4. Mock agy (Antigravity CLI)
    let agy_args = root.join("agy.args");
    write_exec_script(
        &root.join("agy"),
        &format!(
            r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo 'agy 1.2.3'; exit 0; fi
printf '%s\n' "$*" >> "{}"
printf '%s\n' '{{"event":"init","session_id":"agy-conv-1"}}'
printf '%s\n' '{{"event":"step_update","type":"thought","content":"thinking in agy"}}'
printf '%s\n' '{{"event":"step_update","type":"tool_call","tool_id":"t1","tool_name":"read_file","args":{{"path":"src/main.rs"}}}}'
printf '%s\n' '{{"event":"step_update","type":"tool_result","tool_id":"t1","status":"success","output":"fn main() {{}}"}}'
printf '%s\n' '{{"event":"step_update","type":"text","content":"Antigravity reply ok."}}'
printf '%s\n' '{{"event":"result","status":"SUCCESS","usage":{{"input_tokens":40,"output_tokens":12,"cache_read_tokens":8}}}}'
"#,
            agy_args.display()
        ),
    );

    let mut child = Command::new(agent_bin())
        .arg("chat")
        .env("FARHAVEN_CHAT_ROOT", root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut reader = BufReader::new(child.stdout.take().unwrap());

    let read_ev = |r: &mut BufReader<_>| -> Value {
        let mut line = String::new();
        r.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    };

    // First frame must still be `ready`.
    assert_eq!(read_ev(&mut reader)["type"], "ready");

    // Request providers probe.
    writeln!(stdin, "{}", json!({"type": "providers"})).unwrap();
    stdin.flush().unwrap();
    let prov = read_ev(&mut reader);
    assert_eq!(prov["type"], "providers");
    let items = prov["items"].as_array().unwrap();
    assert_eq!(items.len(), 4);
    for expected_id in ["claude", "codex", "antigravity", "opencode"] {
        let found = items
            .iter()
            .find(|p| p["id"] == expected_id)
            .expect("provider present");
        assert_eq!(found["available"], true, "{found}");
        assert!(found["version"].as_str().is_some_and(|v| !v.is_empty()));
    }

    let run_turn = |stdin: &mut std::process::ChildStdin, reader: &mut BufReader<_>, text: &str, provider: &str| -> (String, String, Vec<Value>, Option<Value>) {
        writeln!(
            stdin,
            "{}",
            json!({"type": "send", "text": text, "tools": true, "provider": provider})
        )
        .unwrap();
        stdin.flush().unwrap();
        let mut got_text = String::new();
        let mut got_thinking = String::new();
        let mut tools = Vec::new();
        let usage;
        loop {
            let ev = read_ev(reader);
            match ev["type"].as_str().unwrap_or("") {
                "delta" => got_text.push_str(ev["text"].as_str().unwrap_or("")),
                "thinking" => got_thinking.push_str(ev["text"].as_str().unwrap_or("")),
                "tool" => tools.push(ev),
                "done" => {
                    usage = ev.get("usage").cloned();
                    break;
                }
                "error" => panic!("{provider} unexpected error: {ev}"),
                _ => {}
            }
        }
        (got_text, got_thinking, tools, usage)
    };

    // Create dedicated session for Codex and run two turns to verify `exec resume`.
    writeln!(stdin, "{}", json!({"type": "create", "title": "Codex", "provider": "codex"})).unwrap();
    stdin.flush().unwrap();
    let mut codex_sid = String::new();
    loop {
        let ev = read_ev(&mut reader);
        if ev["type"] == "selected" {
            codex_sid = ev["id"].as_str().unwrap().to_string();
        } else if ev["type"] == "ready" {
            break;
        }
    }
    assert!(!codex_sid.is_empty());
    let (txt, think, tools, usage) = run_turn(&mut stdin, &mut reader, "codex step 1", "codex");
    assert_eq!(txt, "Codex reply ok.");
    assert!(think.contains("checking codex"));
    assert!(tools.iter().any(|t| t["name"] == "Bash" && t["status"] == "success"));
    assert_eq!(usage.unwrap()["input_tokens"], 80);

    let _ = run_turn(&mut stdin, &mut reader, "codex step 2", "codex");
    let cargs = std::fs::read_to_string(&codex_args).unwrap();
    assert!(cargs.contains("exec resume codex-thread-1"), "{cargs}");

    // Create OpenCode session and verify `--session` resume.
    writeln!(stdin, "{}", json!({"type": "create", "title": "OpenCode", "provider": "opencode"})).unwrap();
    stdin.flush().unwrap();
    loop {
        if read_ev(&mut reader)["type"] == "ready" {
            break;
        }
    }
    let (txt, _, tools, usage) = run_turn(&mut stdin, &mut reader, "oc step 1", "opencode");
    assert_eq!(txt, "OpenCode reply ok.");
    assert!(tools.iter().any(|t| t["name"] == "Read" && t["status"] == "success"));
    assert_eq!(usage.unwrap()["output_tokens"], 15);
    let _ = run_turn(&mut stdin, &mut reader, "oc step 2", "opencode");
    let oargs = std::fs::read_to_string(&opencode_args).unwrap();
    assert!(oargs.contains("--session oc-ses-1"), "{oargs}");

    // Create Antigravity session and verify `--conversation` resume.
    writeln!(stdin, "{}", json!({"type": "create", "title": "AGY", "provider": "antigravity"})).unwrap();
    stdin.flush().unwrap();
    loop {
        if read_ev(&mut reader)["type"] == "ready" {
            break;
        }
    }
    let (txt, think, tools, usage) = run_turn(&mut stdin, &mut reader, "agy step 1", "antigravity");
    assert_eq!(txt, "Antigravity reply ok.");
    assert!(think.contains("thinking in agy"));
    assert!(tools.iter().any(|t| t["name"] == "Read" && t["status"] == "success"));
    assert_eq!(usage.unwrap()["cache_read_tokens"], 8);
    let _ = run_turn(&mut stdin, &mut reader, "agy step 2", "antigravity");
    let aargs = std::fs::read_to_string(&agy_args).unwrap();
    assert!(aargs.contains("--conversation agy-conv-1"), "{aargs}");

    // Verify switching back to Codex preserves its provider metadata.
    writeln!(stdin, "{}", json!({"type": "select", "id": codex_sid})).unwrap();
    stdin.flush().unwrap();
    let ready_ev;
    loop {
        let ev = read_ev(&mut reader);
        if ev["type"] == "ready" {
            ready_ev = ev;
            break;
        }
    }
    assert_eq!(ready_ev["provider"], "codex");

    drop(stdin);
    assert!(child.wait().unwrap().success());
}
