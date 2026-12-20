//! Persistent per-slot PTY daemon and stdio proxy (replaces server/pty_agent.py).

use crate::fs_safe;
use goldcage_protocol::terminal::{TerminalCommand, check_dims, check_slot};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::ffi::CString;
use std::io::{self, Read, Write};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::io::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const HISTORY_MAX_CHARS: usize = 32 * 1024;
const OUTPUT_CHUNK_CHARS: usize = 8192;
const MAX_INPUT_LINE: usize = 64 * 1024;
const MAX_OUT_QUEUE: usize = 1024 * 1024;
const PTY_HIGH: usize = 128 * 1024;
const PTY_LOW: usize = 32 * 1024;
const CONNECT_WAIT: Duration = Duration::from_secs(6);
const GRACE_HUP: Duration = Duration::from_millis(250);
const GRACE_TERM: Duration = Duration::from_millis(500);
const GRACE_KILL: Duration = Duration::from_millis(500);
const FORCE_AFTER: Duration = Duration::from_millis(1500);
const FLUSH_AFTER_EXIT: Duration = Duration::from_secs(2);

static STOP_REQUESTED: AtomicBool = AtomicBool::new(false);

extern "C" fn handle_stop(_sig: libc::c_int) {
    STOP_REQUESTED.store(true, Ordering::SeqCst);
}

extern "C" fn handle_chld(_sig: libc::c_int) {}

fn emit_error_stdout(msg: &str) {
    let line = json!({"type": "error", "message": msg}).to_string();
    let _ = fs_safe::write_all_fd(1, format!("{line}\n").as_bytes());
}

fn parse_u16_strict(s: &str) -> Option<u16> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse::<u16>().ok()
}

pub fn run_cli(args: &[String]) -> i32 {
    if args.len() != 3 {
        emit_error_stdout("终端参数无效");
        return 2;
    }
    let Some(slot) = parse_u16_strict(&args[0]).and_then(|v| u8::try_from(v).ok()) else {
        emit_error_stdout("终端参数无效");
        return 2;
    };
    let (Some(cols), Some(rows)) = (parse_u16_strict(&args[1]), parse_u16_strict(&args[2])) else {
        emit_error_stdout("终端尺寸无效");
        return 2;
    };
    if let Err(msg) = check_slot(slot) {
        emit_error_stdout(msg);
        return 2;
    }
    if let Err(msg) = check_dims(cols, rows) {
        emit_error_stdout(msg);
        return 2;
    }

    let dir = match ensure_runtime_dir() {
        Ok(d) => d,
        Err(msg) => {
            emit_error_stdout(msg);
            return 1;
        }
    };
    let sock_path = dir.join(format!("slot-{slot}.sock"));
    let lock_path = dir.join(format!("slot-{slot}.lock"));

    let deadline = Instant::now() + CONNECT_WAIT;
    loop {
        if let Ok(stream) = UnixStream::connect(&sock_path) {
            return run_proxy(stream, cols, rows, None);
        }
        if let Some(lock_fd) = try_open_lock(&lock_path) {
            // Double-check after acquiring lock in case a previous daemon exited without unlinking.
            let _ = std::fs::remove_file(&sock_path);
            let Ok((parent_sock, daemon_sock)) = UnixStream::pair() else {
                emit_error_stdout("无法创建终端通道");
                return 1;
            };
            let pid = unsafe { libc::fork() };
            if pid < 0 {
                emit_error_stdout("无法启动终端进程");
                return 1;
            }
            if pid == 0 {
                drop(parent_sock);
                unsafe {
                    libc::setsid();
                    let devnull = libc::open(b"/dev/null\0".as_ptr().cast(), libc::O_RDWR);
                    if devnull >= 0 {
                        libc::dup2(devnull, 0);
                        libc::dup2(devnull, 1);
                        libc::dup2(devnull, 2);
                        if devnull > 2 {
                            libc::close(devnull);
                        }
                    }
                }
                let code = run_daemon(lock_fd, sock_path, daemon_sock, cols, rows);
                unsafe { libc::_exit(code) };
            }
            drop(daemon_sock);
            drop(lock_fd);
            return run_proxy(parent_sock, cols, rows, Some(pid));
        }
        if Instant::now() >= deadline {
            emit_error_stdout("终端连接超时");
            return 1;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn ensure_runtime_dir() -> Result<PathBuf, &'static str> {
    let uid = unsafe { libc::getuid() };
    let path = PathBuf::from(format!("/tmp/farhaven-pty-{uid}"));
    match std::fs::create_dir(&path) {
        Ok(()) => {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700));
        }
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(_) => return Err("无法创建终端运行时目录"),
    }
    let fd = fs_safe::open_dir_path(&path, false).map_err(|_| "终端运行时目录不安全")?;
    let st = fs_safe::fstat_fd(fd.as_raw_fd()).map_err(|_| "无法检查终端运行时目录")?;
    if !st.is_dir() || st.uid != uid || (st.mode & 0o077) != 0 {
        return Err("终端运行时目录权限不安全");
    }
    Ok(path)
}

fn try_open_lock(path: &Path) -> Option<OwnedFd> {
    let cs = CString::new(path.as_os_str().as_bytes()).ok()?;
    let flags = libc::O_RDWR | libc::O_CREAT | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    let fd = unsafe { libc::open(cs.as_ptr(), flags, 0o600 as libc::c_uint) };
    if fd < 0 {
        return None;
    }
    let owned = unsafe { OwnedFd::from_raw_fd(fd) };
    let st = fs_safe::fstat_fd(owned.as_raw_fd()).ok()?;
    let uid = unsafe { libc::getuid() };
    if !st.is_reg() || st.uid != uid {
        return None;
    }
    match fs_safe::try_flock_exclusive(owned.as_raw_fd()) {
        Ok(true) => Some(owned),
        _ => None,
    }
}

fn detach_stdio() {
    unsafe {
        let devnull = libc::open(b"/dev/null\0".as_ptr().cast(), libc::O_RDWR);
        if devnull >= 0 {
            libc::dup2(devnull, 0);
            libc::dup2(devnull, 1);
            libc::dup2(devnull, 2);
            if devnull > 2 {
                libc::close(devnull);
            }
        }
    }
}

fn run_proxy(stream: UnixStream, cols: u16, rows: u16, daemon_pid: Option<libc::pid_t>) -> i32 {
    unsafe {
        libc::signal(libc::SIGPIPE, libc::SIG_IGN);
        libc::signal(libc::SIGHUP, libc::SIG_IGN);
    }
    let mut writer = match stream.try_clone() {
        Ok(w) => w,
        Err(_) => {
            emit_error_stdout("无法复制终端通道");
            return 1;
        }
    };
    let resize = json!({"type": "resize", "cols": cols, "rows": rows}).to_string() + "\n";
    let _ = writer.write_all(resize.as_bytes());
    let _ = writer.flush();

    let in_thread = std::thread::spawn(move || {
        let stdin = io::stdin();
        let mut lock = stdin.lock();
        let mut buf = [0u8; 64 * 1024];
        loop {
            match lock.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if writer.write_all(&buf[..n]).is_err() {
                        break;
                    }
                    let _ = writer.flush();
                }
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        let _ = writer.shutdown(std::net::Shutdown::Write);
    });

    let mut reader = stream;
    let mut buf = [0u8; 64 * 1024];
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if fs_safe::write_all_fd(1, &buf[..n]).is_err() {
                    break;
                }
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    drop(reader);
    drop(in_thread);

    if let Some(pid) = daemon_pid {
        detach_stdio();
        let mut status: libc::c_int = 0;
        loop {
            let rc = unsafe { libc::waitpid(pid, &mut status, 0) };
            if rc < 0 && io::Error::last_os_error().kind() == io::ErrorKind::Interrupted {
                continue;
            }
            break;
        }
    }
    0
}

// ---------------------------------------------------------------------------
// Daemon implementation
// ---------------------------------------------------------------------------

struct Conn {
    stream: UnixStream,
    in_buf: Vec<u8>,
    out_buf: VecDeque<u8>,
    mid_line: bool,
    paused: bool,
    retired: bool,
    closed: bool,
}

impl Conn {
    fn new(stream: UnixStream) -> Self {
        let _ = fs_safe::set_nonblocking(stream.as_raw_fd(), true);
        Self {
            stream,
            in_buf: Vec::new(),
            out_buf: VecDeque::new(),
            mid_line: false,
            paused: false,
            retired: false,
            closed: false,
        }
    }

    fn fd(&self) -> RawFd {
        self.stream.as_raw_fd()
    }

    fn queue_line(&mut self, line: &str) {
        if self.out_buf.len() + line.len() > MAX_OUT_QUEUE {
            self.closed = true;
            return;
        }
        self.out_buf.extend(line.as_bytes());
    }

    fn replace_tail_with(&mut self, line: &str) {
        // Keep only bytes up through the first newline if we were mid-line, preserving JSON framing.
        if self.mid_line {
            if let Some(nl) = self.out_buf.iter().position(|b| *b == b'\n') {
                self.out_buf.truncate(nl + 1);
            }
        } else {
            self.out_buf.clear();
        }
        self.out_buf.extend(line.as_bytes());
        self.retired = true;
    }

    fn flush_out(&mut self) {
        while !self.out_buf.is_empty() {
            let (front, _) = self.out_buf.as_slices();
            let n = unsafe { libc::write(self.fd(), front.as_ptr().cast(), front.len()) };
            if n < 0 {
                let err = io::Error::last_os_error();
                if matches!(err.kind(), io::ErrorKind::WouldBlock) {
                    break;
                }
                if err.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                self.closed = true;
                break;
            }
            if n == 0 {
                self.closed = true;
                break;
            }
            let n = n as usize;
            let had_nl = self.out_buf.iter().take(n).any(|b| *b == b'\n');
            let ends_nl = n > 0 && self.out_buf[n - 1] == b'\n';
            for _ in 0..n {
                self.out_buf.pop_front();
            }
            if had_nl || !self.out_buf.is_empty() {
                self.mid_line = !ends_nl;
            } else {
                self.mid_line = false;
            }
        }
        if self.retired && self.out_buf.is_empty() {
            self.closed = true;
        }
    }
}

fn set_winsize(fd: RawFd, cols: u16, rows: u16) {
    let ws = libc::winsize {
        ws_row: rows,
        ws_col: cols,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    unsafe {
        libc::ioctl(fd, libc::TIOCSWINSZ, &ws);
    }
}

fn spawn_shell(cols: u16, rows: u16) -> io::Result<(OwnedFd, libc::pid_t)> {
    let mut master: libc::c_int = -1;
    let mut slave: libc::c_int = -1;
    let mut ws = libc::winsize {
        ws_row: rows,
        ws_col: cols,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    if unsafe {
        libc::openpty(
            &mut master,
            &mut slave,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut ws,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    let shell_path = if Path::new("/bin/zsh").is_file() {
        "/bin/zsh"
    } else {
        "/bin/sh"
    };
    let pid = unsafe { libc::fork() };
    if pid < 0 {
        let err = io::Error::last_os_error();
        unsafe {
            libc::close(master);
            libc::close(slave);
        }
        return Err(err);
    }
    if pid == 0 {
        unsafe {
            libc::close(master);
            libc::setsid();
            libc::ioctl(slave, libc::TIOCSCTTY as _, 0);
            libc::dup2(slave, 0);
            libc::dup2(slave, 1);
            libc::dup2(slave, 2);
            if slave > 2 {
                libc::close(slave);
            }
            for fd in 3..1024 {
                libc::close(fd);
            }
            libc::signal(libc::SIGPIPE, libc::SIG_DFL);
            libc::signal(libc::SIGHUP, libc::SIG_DFL);

            let home = if Path::new("/config").is_dir() {
                "/config".to_string()
            } else {
                std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string())
            };
            let prog = CString::new(shell_path).unwrap();
            let arg0 = CString::new(shell_path).unwrap();
            let arg1 = CString::new("-i").unwrap();
            let argv = [arg0.as_ptr(), arg1.as_ptr(), std::ptr::null()];
            let env_owned = [
                format!("HOME={home}"),
                "TERM=xterm-256color".into(),
                "COLORTERM=truecolor".into(),
                "USER=abc".into(),
                "LOGNAME=abc".into(),
                "LANG=en_US.UTF-8".into(),
                "LC_ALL=en_US.UTF-8".into(),
                "TZ=America/Los_Angeles".into(),
                "PATH=/config/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin".into(),
            ];
            let env_cs: Vec<CString> = env_owned
                .iter()
                .filter_map(|s| CString::new(s.as_str()).ok())
                .collect();
            let mut envp: Vec<*const libc::c_char> = env_cs.iter().map(|s| s.as_ptr()).collect();
            envp.push(std::ptr::null());
            libc::execve(prog.as_ptr(), argv.as_ptr(), envp.as_ptr());
            libc::_exit(127);
        }
    }
    unsafe {
        libc::close(slave);
    }
    let master_fd = unsafe { OwnedFd::from_raw_fd(master) };
    fs_safe::set_cloexec(master_fd.as_raw_fd());
    let _ = fs_safe::set_nonblocking(master_fd.as_raw_fd(), true);
    Ok((master_fd, pid))
}

fn signal_session(shell_pid: libc::pid_t, daemon_pid: libc::pid_t, sig: libc::c_int) {
    unsafe {
        libc::kill(-shell_pid, sig);
    }
    #[cfg(target_os = "linux")]
    if let Ok(entries) = std::fs::read_dir("/proc") {
        for ent in entries.flatten() {
            let Ok(pid) = ent.file_name().to_string_lossy().parse::<libc::pid_t>() else {
                continue;
            };
            if pid <= 0 || pid == daemon_pid {
                continue;
            }
            let Ok(stat) = std::fs::read_to_string(ent.path().join("stat")) else {
                continue;
            };
            let Some(rparen) = stat.rfind(')') else {
                continue;
            };
            let fields: Vec<&str> = stat[rparen + 2..].split_whitespace().collect();
            if fields.len() >= 4 {
                let ppid = fields[1].parse::<libc::pid_t>().unwrap_or(-1);
                let sid = fields[3].parse::<libc::pid_t>().unwrap_or(-1);
                if sid == shell_pid || ppid == daemon_pid {
                    unsafe {
                        libc::kill(pid, sig);
                    }
                }
            }
        }
    }
    let _ = daemon_pid;
}

fn decode_utf8_incremental(pending: &mut Vec<u8>, chunk: &[u8], flush: bool) -> String {
    pending.extend_from_slice(chunk);
    let mut out = String::new();
    let mut i = 0;
    while i < pending.len() {
        match std::str::from_utf8(&pending[i..]) {
            Ok(valid) => {
                out.push_str(valid);
                i = pending.len();
            }
            Err(e) => {
                let valid_len = e.valid_up_to();
                if valid_len > 0 {
                    out.push_str(&String::from_utf8_lossy(&pending[i..i + valid_len]));
                    i += valid_len;
                }
                match e.error_len() {
                    Some(bad_len) => {
                        out.push('\u{fffd}');
                        i += bad_len;
                    }
                    None => {
                        if flush {
                            out.push('\u{fffd}');
                            i = pending.len();
                        } else {
                            break;
                        }
                    }
                }
            }
        }
    }
    pending.drain(..i);
    out
}

fn append_history(history: &mut String, text: &str) {
    history.push_str(text);
    let count = history.chars().count();
    if count > HISTORY_MAX_CHARS {
        let drop_chars = count - HISTORY_MAX_CHARS;
        if let Some((idx, _)) = history.char_indices().nth(drop_chars) {
            history.drain(..idx);
        }
    }
}

fn queue_output_chunks(conn: &mut Conn, text: &str) {
    let mut chars = text.chars();
    loop {
        let chunk: String = chars.by_ref().take(OUTPUT_CHUNK_CHARS).collect();
        if chunk.is_empty() {
            break;
        }
        let line = json!({"type": "output", "data": chunk}).to_string() + "\n";
        conn.queue_line(&line);
    }
}

fn wait_exit_code(status: libc::c_int) -> i32 {
    if libc::WIFEXITED(status) {
        libc::WEXITSTATUS(status)
    } else if libc::WIFSIGNALED(status) {
        -libc::WTERMSIG(status)
    } else {
        -1
    }
}

fn run_daemon(
    lock_fd: OwnedFd,
    sock_path: PathBuf,
    first_client: UnixStream,
    cols: u16,
    rows: u16,
) -> i32 {
    unsafe {
        libc::signal(libc::SIGPIPE, libc::SIG_IGN);
        libc::signal(libc::SIGHUP, libc::SIG_IGN);
        libc::signal(libc::SIGTERM, handle_stop as *const () as libc::sighandler_t);
        libc::signal(libc::SIGINT, handle_stop as *const () as libc::sighandler_t);
        libc::signal(libc::SIGCHLD, handle_chld as *const () as libc::sighandler_t);
        #[cfg(target_os = "linux")]
        libc::prctl(36 /* PR_SET_CHILD_SUBREAPER */, 1, 0, 0, 0);
    }

    let listener = match UnixListener::bind(&sock_path) {
        Ok(l) => l,
        Err(_) => return 1,
    };
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&sock_path, std::fs::Permissions::from_mode(0o600));
    }
    let _ = fs_safe::set_nonblocking(listener.as_raw_fd(), true);

    let (master_fd, shell_pid) = match spawn_shell(cols, rows) {
        Ok(v) => v,
        Err(_) => {
            let _ = std::fs::remove_file(&sock_path);
            return 1;
        }
    };
    let daemon_pid = unsafe { libc::getpid() };

    let mut pty_open = true;
    let mut pty_in: VecDeque<u8> = VecDeque::new();
    let mut utf8_pending: Vec<u8> = Vec::new();
    let mut history = String::new();
    let mut retiring: Vec<Conn> = Vec::new();

    // Adopt first client immediately.
    let mut first = Conn::new(first_client);
    let ready = json!({"type": "ready", "resumed": false}).to_string() + "\n";
    let _ = fs_safe::set_nonblocking(first.fd(), false);
    let _ = first.stream.write_all(ready.as_bytes());
    let _ = fs_safe::set_nonblocking(first.fd(), true);
    let mut active: Option<Conn> = Some(first);

    let mut shell_status: Option<i32> = None;
    let mut cleanup_started: Option<Instant> = None;
    let mut cleanup_stage: u8 = 0;
    let mut exit_emitted_at: Option<Instant> = None;
    let mut listener_open = true;

    loop {
        if STOP_REQUESTED.load(Ordering::SeqCst) && cleanup_started.is_none() {
            cleanup_started = Some(Instant::now());
            listener_open = false;
            pty_in.clear();
        }

        // Reap child processes.
        loop {
            let mut st: libc::c_int = 0;
            let pid = unsafe { libc::waitpid(-1, &mut st, libc::WNOHANG) };
            if pid <= 0 {
                break;
            }
            if pid == shell_pid && shell_status.is_none() {
                shell_status = Some(wait_exit_code(st));
                if cleanup_started.is_none() {
                    cleanup_started = Some(Instant::now());
                    listener_open = false;
                    pty_in.clear();
                }
            }
        }

        // Escalate cleanup.
        if let Some(started) = cleanup_started {
            let elapsed = started.elapsed();
            if cleanup_stage == 0 {
                signal_session(shell_pid, daemon_pid, libc::SIGHUP);
                cleanup_stage = 1;
            } else if cleanup_stage == 1 && elapsed >= GRACE_HUP {
                signal_session(shell_pid, daemon_pid, libc::SIGTERM);
                cleanup_stage = 2;
            } else if cleanup_stage == 2 && elapsed >= GRACE_HUP + GRACE_TERM {
                signal_session(shell_pid, daemon_pid, libc::SIGKILL);
                cleanup_stage = 3;
            } else if cleanup_stage == 3 && elapsed >= FORCE_AFTER.max(GRACE_HUP + GRACE_TERM + GRACE_KILL) {
                if shell_status.is_none() {
                    shell_status = Some(-libc::SIGKILL);
                }
                pty_open = false;
            }
        }

        if let Some(code) = shell_status
            && !pty_open
            && exit_emitted_at.is_none()
        {
            if let Some(ref mut c) = active {
                let line = json!({"type": "exit", "code": code}).to_string() + "\n";
                c.queue_line(&line);
                c.retired = true;
            }
            exit_emitted_at = Some(Instant::now());
        }

        if let Some(at) = exit_emitted_at {
            let drained = active.as_ref().is_none_or(|c| c.out_buf.is_empty() || c.closed)
                && retiring.iter().all(|c| c.out_buf.is_empty() || c.closed);
            if drained || at.elapsed() >= FLUSH_AFTER_EXIT {
                break;
            }
        }

        // Build poll set.
        let mut fds: Vec<libc::pollfd> = Vec::new();
        let idx_listener = if listener_open {
            let idx = fds.len();
            fds.push(libc::pollfd {
                fd: listener.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            });
            Some(idx)
        } else {
            None
        };
        let idx_pty = if pty_open {
            let mut ev = libc::POLLIN;
            if !pty_in.is_empty() {
                ev |= libc::POLLOUT;
            }
            let idx = fds.len();
            fds.push(libc::pollfd {
                fd: master_fd.as_raw_fd(),
                events: ev,
                revents: 0,
            });
            Some(idx)
        } else {
            None
        };
        let idx_active = if let Some(ref c) = active {
            let mut ev = 0i16;
            if cleanup_started.is_none() && !c.paused && !c.retired {
                ev |= libc::POLLIN;
            }
            if !c.out_buf.is_empty() {
                ev |= libc::POLLOUT;
            }
            let idx = fds.len();
            fds.push(libc::pollfd {
                fd: c.fd(),
                events: ev,
                revents: 0,
            });
            Some(idx)
        } else {
            None
        };
        let mut idx_retiring = Vec::new();
        for c in &retiring {
            let idx = fds.len();
            fds.push(libc::pollfd {
                fd: c.fd(),
                events: if !c.out_buf.is_empty() { libc::POLLOUT } else { 0 },
                revents: 0,
            });
            idx_retiring.push(idx);
        }

        unsafe {
            libc::poll(fds.as_mut_ptr(), fds.len() as _, 50);
        }

        // Accept new client & take over active session.
        if let Some(idx) = idx_listener
            && (fds[idx].revents & libc::POLLIN) != 0
            && let Ok((stream, _)) = listener.accept()
        {
            if let Some(mut old) = active.take() {
                let taken = json!({"type": "taken"}).to_string() + "\n";
                old.replace_tail_with(&taken);
                retiring.push(old);
            }
            let mut nc = Conn::new(stream);
            let ready = json!({"type": "ready", "resumed": true}).to_string() + "\n";
            let _ = fs_safe::set_nonblocking(nc.fd(), false);
            let _ = nc.stream.write_all(ready.as_bytes());
            let _ = fs_safe::set_nonblocking(nc.fd(), true);
            if !history.is_empty() {
                queue_output_chunks(&mut nc, &history);
            }
            active = Some(nc);
        }

        // PTY I/O.
        if let Some(idx) = idx_pty {
            let rev = fds[idx].revents;
            if (rev & (libc::POLLIN | libc::POLLHUP | libc::POLLERR)) != 0 {
                let mut tmp = [0u8; 16 * 1024];
                for _ in 0..32 {
                    let n = unsafe {
                        libc::read(master_fd.as_raw_fd(), tmp.as_mut_ptr().cast(), tmp.len())
                    };
                    if n < 0 {
                        let err = io::Error::last_os_error();
                        if err.kind() == io::ErrorKind::WouldBlock {
                            break;
                        }
                        if err.kind() == io::ErrorKind::Interrupted {
                            continue;
                        }
                        pty_open = false;
                        break;
                    }
                    if n == 0 {
                        pty_open = false;
                        break;
                    }
                    let text = decode_utf8_incremental(&mut utf8_pending, &tmp[..n as usize], false);
                    if !text.is_empty() {
                        append_history(&mut history, &text);
                        if let Some(ref mut c) = active {
                            queue_output_chunks(c, &text);
                        }
                    }
                }
                if !pty_open {
                    let tail = decode_utf8_incremental(&mut utf8_pending, &[], true);
                    if !tail.is_empty() {
                        append_history(&mut history, &tail);
                        if let Some(ref mut c) = active {
                            queue_output_chunks(c, &tail);
                        }
                    }
                }
            }
            if pty_open && (rev & libc::POLLOUT) != 0 {
                while !pty_in.is_empty() {
                    let (front, _) = pty_in.as_slices();
                    let chunk = front.len().min(64 * 1024);
                    let n = unsafe { libc::write(master_fd.as_raw_fd(), front.as_ptr().cast(), chunk) };
                    if n < 0 {
                        let err = io::Error::last_os_error();
                        if err.kind() == io::ErrorKind::WouldBlock {
                            break;
                        }
                        if err.kind() == io::ErrorKind::Interrupted {
                            continue;
                        }
                        pty_open = false;
                        break;
                    }
                    if n == 0 {
                        break;
                    }
                    for _ in 0..n as usize {
                        pty_in.pop_front();
                    }
                }
                if let Some(ref mut c) = active
                    && c.paused
                    && pty_in.len() <= PTY_LOW
                {
                    c.paused = false;
                }
            }
        }

        // Active client I/O.
        if let Some(idx) = idx_active
            && let Some(ref mut c) = active
        {
            let rev = fds[idx].revents;
            if (rev & (libc::POLLIN | libc::POLLHUP | libc::POLLERR)) != 0 {
                let mut tmp = [0u8; 16 * 1024];
                loop {
                    let n = unsafe { libc::read(c.fd(), tmp.as_mut_ptr().cast(), tmp.len()) };
                    if n < 0 {
                        let err = io::Error::last_os_error();
                        if err.kind() == io::ErrorKind::WouldBlock {
                            break;
                        }
                        if err.kind() == io::ErrorKind::Interrupted {
                            continue;
                        }
                        c.closed = true;
                        break;
                    }
                    if n == 0 {
                        c.closed = true;
                        break;
                    }
                    c.in_buf.extend_from_slice(&tmp[..n as usize]);
                    if c.in_buf.len() > MAX_INPUT_LINE * 2 {
                        let line = json!({"type": "error", "message": "输入行过长"}).to_string() + "\n";
                        c.queue_line(&line);
                        c.retired = true;
                        break;
                    }
                }
                while let Some(nl) = c.in_buf.iter().position(|b| *b == b'\n') {
                    let raw: Vec<u8> = c.in_buf.drain(..=nl).collect();
                    let line = &raw[..raw.len() - 1];
                    if line.len() > MAX_INPUT_LINE {
                        let e = json!({"type": "error", "message": "输入行过长"}).to_string() + "\n";
                        c.queue_line(&e);
                        c.retired = true;
                        break;
                    }
                    let parsed: Result<TerminalCommand, _> = serde_json::from_slice(line);
                    match parsed {
                        Ok(TerminalCommand::Input { data }) => {
                            if pty_open && cleanup_started.is_none() {
                                pty_in.extend(data.as_bytes());
                                if pty_in.len() > PTY_HIGH {
                                    c.paused = true;
                                }
                            }
                        }
                        Ok(TerminalCommand::Resize { cols, rows }) => {
                            if check_dims(cols, rows).is_ok() && pty_open {
                                set_winsize(master_fd.as_raw_fd(), cols, rows);
                            }
                        }
                        Ok(TerminalCommand::Terminate) => {
                            if cleanup_started.is_none() {
                                cleanup_started = Some(Instant::now());
                                listener_open = false;
                                pty_in.clear();
                            }
                        }
                        Err(_) => {
                            let e: Result<Value, _> = serde_json::from_slice(line);
                            let _ = e;
                            let msg = json!({"type": "error", "message": "指令格式无效"}).to_string() + "\n";
                            c.queue_line(&msg);
                            c.retired = true;
                            break;
                        }
                    }
                }
            }
            if !c.out_buf.is_empty() && !c.closed {
                c.flush_out();
            }
            if c.closed {
                active = None;
            }
        }

        // Flush retiring clients.
        for (i, idx) in idx_retiring.into_iter().enumerate() {
            if (fds[idx].revents & (libc::POLLOUT | libc::POLLHUP | libc::POLLERR)) != 0 {
                retiring[i].flush_out();
            }
        }
        retiring.retain(|c| !c.closed);
    }

    signal_session(shell_pid, daemon_pid, libc::SIGKILL);
    let _ = std::fs::remove_file(&sock_path);
    drop(lock_fd);
    0
}
