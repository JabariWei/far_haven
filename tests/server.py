#!/usr/bin/env python3
"""Exercise goldcage-server over loopback with an isolated Docker CLI fixture + real goldcage-agent."""
import http.client
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer


def fixture_exec(argv):
    """Fake `docker exec -i --user abc --workdir /workspace/code goldcage-work-desktop-1 /usr/local/bin/goldcage-agent ...`."""
    assert argv[:8] == [
        "exec", "-i", "--user", "abc", "--workdir", "/workspace/code",
        "goldcage-work-desktop-1", "/usr/local/bin/goldcage-agent",
    ], argv
    sub = argv[8:]
    pid = os.getpid()

    def log(**record):
        with open("exec.log", "a", encoding="utf-8") as f:
            f.write(json.dumps(record) + "\n")

    if sub == ["project", "--serve"]:
        agent_bin = os.environ["TEST_AGENT_BIN"]
        log(kind="exec", pid=pid, mode="project", argv=argv)
        proc = subprocess.Popen(
            [agent_bin, "project", "--serve"],
            stdin=sys.stdin.buffer,
            stdout=sys.stdout.buffer,
            stderr=sys.stderr.buffer,
        )
        raise SystemExit(proc.wait())

    if sub == ["pty", "1", "80", "24"]:
        mode = "terminal"
    elif sub == ["chat"]:
        mode = "chat"
    else:
        raise AssertionError(f"unexpected agent args: {sub}")

    def reply(obj):
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()

    log(kind="exec", pid=pid, mode=mode, argv=argv)
    if mode == "terminal":
        reply({"type": "ready", "resumed": False})
    else:
        reply({"type": "ready", "busy": False})

    for line in sys.stdin:
        msg = json.loads(line)
        log(kind="in", pid=pid, mode=mode, msg=msg)
        if mode == "terminal":
            if msg["type"] == "input":
                reply({"type": "output", "data": msg["data"]})
            elif msg["type"] == "terminate":
                reply({"type": "exit", "code": 0})
                break
        else:
            if msg["type"] == "send":
                reply({"type": "user", "text": msg["text"]})
                reply({"type": "delta", "text": "ok"})
                reply({"type": "done"})
            elif msg["type"] == "sessions":
                reply({"type": "sessions", "active": "main", "items": [{"id": "main", "title": "默认对话"}]})
            elif msg["type"] == "cancel":
                reply({"type": "done"})
            elif msg["type"] == "reset":
                reply({"type": "reset"})


def docker(argv):
    if argv[:1] == ["exec"]:
        fixture_exec(argv)
        return
    if argv[:2] == ["ps", "-aq"]:
        return
    if argv[:1] == ["ps"]:
        running = Path("running")
        if running.exists():
            print(running.read_text(encoding="utf-8"), end="")
        return
    if argv[:2] == ["volume", "ls"]:
        for p in sorted(Path(".").iterdir()):
            if p.name.startswith("desktop-") and p.name.endswith("_config"):
                print(p.name)
        return
    if argv[:2] == ["volume", "create"]:
        Path(argv[2]).mkdir(exist_ok=True)
        return
    if argv[:2] == ["image", "inspect"]:
        return
    if argv[:1] == ["inspect"]:
        env_path = Path("instances/work/.env")
        fields = {}
        if env_path.exists():
            for line in env_path.read_text(encoding="utf-8").splitlines():
                if "=" in line and not line.lstrip().startswith("#"):
                    k, v = line.split("=", 1)
                    fields[k.strip()] = v.strip().strip("'\"")
        code_dir = fields.get("CODE_DIR", "")
        code_mode = fields.get("CODE_DIR_MODE", "rw")
        if code_dir:
            rw = "false" if code_mode == "ro" else "true"
            print(f"bind\t{code_dir}\t{rw}")
        else:
            print("volume\tgoldcage-work_scratch-code\ttrue")
        return
    if argv[:1] == ["run"]:
        # DMI probe
        raise SystemExit(1)
    if argv[:1] == ["compose"]:
        if "config" in argv:
            env_idx = argv.index("--env-file")
            env_text = Path(argv[env_idx + 1]).read_text(encoding="utf-8")
            fields = {}
            for line in env_text.splitlines():
                if "=" in line and not line.lstrip().startswith("#"):
                    k, v = line.split("=", 1)
                    fields[k.strip()] = v.strip().strip("'\"")
            port = int(fields.get("DESKTOP_PORT", "3000"))
            vol = fields.get("DATA_VOLUME", "desktop_config")
            cfg = {
                "services": {
                    "net": {
                        "healthcheck": {"test": ["CMD", "/usr/local/bin/gateway", "health"]},
                        "ports": [{"host_ip": "127.0.0.1", "target": 3000, "published": str(port), "protocol": "tcp"}],
                    },
                    "desktop": {
                        "image": "goldcage-desktop:latest",
                        "network_mode": "service:net",
                        "depends_on": {"net": {"condition": "service_healthy"}},
                        "cap_drop": ["NET_RAW"],
                        "volumes": [{"type": "volume", "source": "data", "target": "/config"}],
                    },
                },
                "volumes": {"data": {"name": vol, "external": True}},
            }
            print(json.dumps(cfg))
            return
        if "up" in argv:
            with open("compose.log", "a", encoding="utf-8") as f:
                f.write(json.dumps(argv) + "\n")
            desktop_port = int(Path("desktop_port").read_text(encoding="utf-8"))
            Path("running").write_text(
                f"goldcage-work\tnet\t127.0.0.1:{desktop_port}->3000/tcp\tguard-v2\tUp 5 seconds (healthy)\n"
                f"goldcage-work\tdesktop\t\t\tUp 5 seconds\n",
                encoding="utf-8",
            )
            return
        if "stop" in argv:
            Path("running").unlink(missing_ok=True)
            return
        if "logs" in argv:
            print("goldcage-work: log fixture")
            return
    raise AssertionError(f"unexpected docker call: {argv}")


def wait_log(root, pred, timeout=5.0):
    deadline = time.monotonic() + timeout
    log = root / "exec.log"
    while time.monotonic() < deadline:
        if log.exists():
            rows = [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines() if line.strip()]
            if pred(rows):
                return rows
        time.sleep(0.05)
    raise AssertionError("timed out waiting for exec.log")


def check(port, root, key, server_bin, env):
    def send(path, body=None, auth=True, headers=None, method=None):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        hdrs = dict(headers or {})
        hdrs.setdefault("Host", f"127.0.0.1:{port}")
        if auth:
            hdrs.setdefault("Authorization", f"Bearer {session}")
        if body is not None and "Content-Type" not in hdrs:
            hdrs["Content-Type"] = "application/json"
        m = method or ("POST" if body is not None else "GET")
        conn.request(m, f"/api/{path}", body=body, headers=hdrs)
        res = conn.getresponse()
        data = res.read()
        fields = {k.lower(): v for k, v in res.getheaders()}
        conn.close()
        return res.status, data, fields

    def api(path, expected=200, payload=None):
        body = json.dumps(payload).encode() if payload is not None else None
        status, data, fields = send(path, body=body)
        assert status == expected, (path, status, data[:200])
        assert "content-security-policy" in fields and "*" not in fields["content-security-policy"]
        return json.loads(data) if data and fields.get("content-type", "").startswith("application/json") else data.decode("utf-8", "replace")

    session = ""
    # Host / Origin guards
    for bad_host in ("evil.com", "127.0.0.1.evil.com", "127.0.0.1:0", "127.0.0.1:99999", "[::1]:8787"):
        st, _, _ = send("instances", auth=False, headers={"Host": bad_host})
        assert st == 403, (bad_host, st)
    st, _, _ = send("instances", auth=False, headers={"Origin": "http://evil.com"})
    assert st == 403, st

    # Auth required
    st, _, _ = send("instances", auth=False)
    assert st == 401
    st, data, _ = send("login", json.dumps({"key": key}).encode(), auth=False)
    assert st == 200, (st, data)
    session = json.loads(data)["session"]

    # Create instance
    api("instances", 201, {"name": "work", "host": "host.docker.internal", "socks": 7890, "http": 7890})

    # Verify CLI subcommands against the created workspace
    cli_env = dict(env)
    cli_env.pop("GOLDCAGE_TOKEN", None)
    listed_cli = subprocess.check_output([server_bin, "list", "--json"], cwd=root, env=cli_env, text=True)
    names = [r["name"] for r in json.loads(listed_cli)]
    assert "default" in names and "work" in names, names

    plan_out = subprocess.check_output([server_bin, "plan", "work"], cwd=root, env=cli_env, text=True).strip()
    assert plan_out.startswith("goldcage-desktop:latest\t"), plan_out

    proxy_out = subprocess.check_output([server_bin, "proxy", "get", "instances/work/sing-box.json"], cwd=root, env=cli_env, text=True).strip()
    assert proxy_out == "7890", proxy_out
    subprocess.check_call([server_bin, "proxy", "set", "instances/work/sing-box.json", "192.168.1.10", "1080"], cwd=root, env=cli_env)
    assert subprocess.check_output([server_bin, "proxy", "get", "instances/work/sing-box.json"], cwd=root, env=cli_env, text=True).strip() == "192.168.1.10:1080"

    subprocess.check_call([server_bin, "env", "set", "instances/work/.env", "TEST_K", "hello world # 1"], cwd=root, env=cli_env)
    assert subprocess.check_output([server_bin, "env", "get", "instances/work/.env", "TEST_K"], cwd=root, env=cli_env, text=True).strip() == "hello world # 1"

    work_item = [x for x in api("instances")["instances"] if x["name"] == "work"][0]
    work_port = work_item["port"]
    (root / "desktop_port").write_text(str(work_port), encoding="utf-8")

    # Start fake desktop HTTP server on work_port
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"ok")
        def log_message(self, *args):
            pass

    desktop = HTTPServer(("127.0.0.1", work_port), Handler)
    threading.Thread(target=desktop.serve_forever, daemon=True).start()
    try:
        api("instances/work/start", 202, {})
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            row = [x for x in api("instances")["instances"] if x["name"] == "work"][0]
            if row["status"] == "ready":
                break
            time.sleep(0.1)
        else:
            raise AssertionError("work did not become ready")

        # WebSocket checks (using moved tools/ws.py)
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
        import ws as wsmod

        # Origin missing rejected
        try:
            sock = socket.create_connection(("127.0.0.1", port), timeout=5)
            sock.sendall(
                f"GET /api/instances/work/chat HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
                "Sec-WebSocket-Version: 13\r\n\r\n".encode()
            )
            head = sock.recv(1024).decode("latin1")
            sock.close()
            assert "403" in head, head
        finally:
            pass

        def recv_json(w):
            op, payload = w.recv()
            assert op == 1, (op, payload)
            return json.loads(payload.decode("utf-8"))

        # Terminal WS round-trip
        t_ws = wsmod.WS(f"ws://127.0.0.1:{port}/api/instances/work/terminal?slot=1")
        t_ws.send(json.dumps({"type": "auth", "session": session, "cols": 80, "rows": 24}))
        assert recv_json(t_ws)["type"] == "ready"
        t_ws.send(json.dumps({"type": "input", "data": "hi"}))
        assert recv_json(t_ws) == {"type": "output", "data": "hi"}
        t_ws.send(json.dumps({"type": "terminate"}))
        assert recv_json(t_ws)["type"] == "exit"
        t_ws.close()

        # Chat WS round-trip + verify no session token leaks to agent stdin
        c_ws = wsmod.WS(f"ws://127.0.0.1:{port}/api/instances/work/chat")
        c_ws.send(json.dumps({"type": "auth", "session": session}))
        assert recv_json(c_ws)["type"] == "ready"
        c_ws.send(json.dumps({"type": "send", "text": "ping", "tools": False}))
        assert recv_json(c_ws)["type"] == "user"
        assert recv_json(c_ws)["type"] == "delta"
        assert recv_json(c_ws)["type"] == "done"
        c_ws.close()

        rows = wait_log(root, lambda rs: any(r.get("mode") == "chat" and r.get("kind") == "in" for r in rs))
        for r in rows:
            assert session not in json.dumps(r), r

        # Project validation rejects bad payloads without spawning docker exec
        def project(body):
            raw = body if isinstance(body, (bytes, bytearray)) else json.dumps(body, separators=(",", ":")).encode()
            return send("instances/work/project", raw)

        valid_body = json.dumps({"op": "list", "path": ""}, separators=(",", ":")).encode()
        bad_cases = [
            {}, {"op": "unknown"}, {"op": "list"}, {"op": "list", "path": "", "extra": 1},
            {"op": "read", "path": ".GIT/config"}, {"op": "read", "path": "../a"},
            {"op": "preview_http", "port": 3000, "path": "/"},
            {"op": "preview_http", "port": 5173, "path": "//evil"},
            {"op": "write", "path": "a", "text": "x", "version": "short"},
            {"op": "delete", "path": "a", "version": "XYZ"},
        ]
        for case in bad_cases:
            st, data, _ = project(case)
            assert st == 200, (case, st, data)
            obj = json.loads(data)
            assert obj["ok"] is False and obj["code"] == "invalid_request"
            assert obj["message"] and all(ord(c) > 127 for c in obj["message"])

        log_rows = [json.loads(l) for l in (root / "exec.log").read_text(encoding="utf-8").splitlines() if l.strip()]
        assert not any(r.get("mode") == "project" for r in log_rows), "bad requests must not spawn project worker"

        # 4 MiB cap on project vs 4096 on other routes
        st, data, _ = project(b" " * (4 * 1024 * 1024 + 1))
        assert st == 413, (st, data[:80])
        st, _, _ = send("login", b'{"key":"x"}' + b" " * 4200, auth=False)
        assert st == 413

        # Persistent worker reuse: list + preview_file spawn ONLY ONE `project --serve` exec!
        st, data, _ = project(valid_body)
        assert st == 200 and json.loads(data)["ok"] is True, (st, data)
        (root / "preview.txt").write_text("持久化代理测试 OK\n", encoding="utf-8")
        st, data, _ = project({"op": "preview_file", "path": "preview.txt"})
        assert st == 200, (st, data)
        obj = json.loads(data)
        assert obj["ok"] is True and "持久化代理测试 OK" in obj["content"], obj

        log_rows = [json.loads(l) for l in (root / "exec.log").read_text(encoding="utf-8").splitlines() if l.strip()]
        proj_spawns = [r for r in log_rows if r.get("kind") == "exec" and r.get("mode") == "project"]
        assert len(proj_spawns) == 1, f"expected 1 persistent worker spawn, got {proj_spawns}"

        # Host directory browsing and dynamic mount API
        from urllib.parse import urlencode
        browse_root = root / "host_projects"
        (browse_root / "alpha").mkdir(parents=True)
        (browse_root / "beta").mkdir()
        (browse_root / ".secret").mkdir()
        os.symlink(browse_root / "beta", browse_root / "sym")

        dirs_resp = api("host/dirs")
        assert isinstance(dirs_resp["roots"], list)
        listed = api("host/dirs?" + urlencode({"path": str(browse_root)}))
        names = [e["name"] for e in listed["listing"]["entries"]]
        assert names == ["alpha", "beta"], names

        mount_info = api("instances/work/mount")
        assert mount_info["configured"]["enabled"] is False
        assert mount_info["live"]["enabled"] is False
        assert mount_info["containerPath"] == "/workspace/code"

        # Dangerous and non-existent paths must be rejected
        for bad_path in ("/", "/etc", str(root / "does-not-exist")):
            api("instances/work/mount", 409, {"enabled": True, "hostPath": bad_path, "readOnly": False})

        # Enable read-write mount dynamically on running instance
        target_dir = str(browse_root / "alpha")
        res = api("instances/work/mount", 202, {"enabled": True, "hostPath": target_dir, "readOnly": False})
        assert res["applied"] is True and res["configured"]["enabled"] is True

        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            m = api("instances/work/mount")
            if m["job"] is None:
                break
            time.sleep(0.05)
        assert m["configured"] == {"enabled": True, "hostPath": target_dir, "readOnly": False}, m
        assert m["live"] == {"enabled": True, "hostPath": target_dir, "readOnly": False}, m
        assert m["pendingRestart"] is False, m

        compose_rows = [json.loads(l) for l in (root / "compose.log").read_text(encoding="utf-8").splitlines() if l.strip()]
        assert any("--force-recreate" in r and "--no-deps" in r and "desktop" in r for r in compose_rows), compose_rows

        env_txt = (root / "instances/work/.env").read_text(encoding="utf-8")
        assert f"CODE_DIR={target_dir}" in env_txt
        assert "CODE_DIR_MODE=rw" in env_txt

        # Switch to read-only mount
        api("instances/work/mount", 202, {"enabled": True, "hostPath": target_dir, "readOnly": True})
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            m = api("instances/work/mount")
            if m["job"] is None:
                break
            time.sleep(0.05)
        assert m["live"]["readOnly"] is True, m
        assert "CODE_DIR_MODE=ro" in (root / "instances/work/.env").read_text(encoding="utf-8")

        # Disable mount back to isolated volume
        api("instances/work/mount", 202, {"enabled": False, "hostPath": "", "readOnly": False})
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            m = api("instances/work/mount")
            if m["job"] is None:
                break
            time.sleep(0.05)
        assert m["configured"]["enabled"] is False and m["live"]["enabled"] is False, m
        env_txt = (root / "instances/work/.env").read_text(encoding="utf-8")
        assert "CODE_DIR=\n" in env_txt

        # Logout cuts off immediately
        api("logout", 204, {})
        st, _, _ = project(valid_body)
        assert st == 401
        api("instances", 401)
    finally:
        desktop.shutdown()


def check_first_run_password(server_bin, root):
    env = dict(os.environ, GOLDCAGE_PORT="0", GOLDCAGE_AUTH_FILE=str(root / "first-run-auth.json"))
    env.pop("GOLDCAGE_TOKEN", None)
    with subprocess.Popen([server_bin], cwd=root, env=env, stdout=subprocess.PIPE, text=True) as proc:
        try:
            line = proc.stdout.readline()
            port = int(line.split("127.0.0.1:")[1].split()[0])

            def send(path, body=None, auth_token=None):
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
                hdrs = {"Host": f"127.0.0.1:{port}"}
                if auth_token:
                    hdrs["Authorization"] = f"Bearer {auth_token}"
                if body is not None:
                    hdrs["Content-Type"] = "application/json"
                m = "POST" if body is not None else "GET"
                conn.request(m, f"/api/{path}", body=body, headers=hdrs)
                res = conn.getresponse()
                data = res.read()
                conn.close()
                return res.status, data

            st, data = send("auth/status")
            assert st == 200 and json.loads(data) == {"initialized": False}, (st, data)
            st, _ = send("login", json.dumps({"password": "mypassword"}).encode())
            assert st == 409, st
            st, _ = send("auth/setup", json.dumps({"password": "12345"}).encode())
            assert st == 400, st
            st, data = send("auth/setup", json.dumps({"password": "mypassword"}).encode())
            assert st == 201, (st, data)
            sess = json.loads(data)["session"]
            assert sess
            st, _ = send("instances", auth_token=sess)
            assert st == 200, st
            st, _ = send("auth/setup", json.dumps({"password": "anotherpw"}).encode())
            assert st == 409, st
            st, data = send("auth/status")
            assert st == 200 and json.loads(data) == {"initialized": True}, (st, data)
            st, _ = send("login", json.dumps({"password": "wrongpassword"}).encode())
            assert st == 401, st
            st, data = send("login", json.dumps({"password": "mypassword"}).encode())
            assert st == 200 and json.loads(data).get("session"), (st, data)
        finally:
            proc.terminate()


def run():
    server_bin = sys.argv[1]
    agent_bin = sys.argv[2]
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        shutil.copy(__file__, root / "docker")
        (root / "docker").chmod(0o700)
        (root / "proxy").mkdir()
        shutil.copy("proxy/sing-box.json.example", root / "proxy")
        shutil.copy("compose.yaml", root)
        (root / ".env").write_text("DESKTOP_PORT=3100\nDATA_VOLUME=test-home\n", encoding="utf-8")
        (root / "web/dist").mkdir(parents=True)
        (root / "web/dist/index.html").write_text("test", encoding="utf-8")
        check_first_run_password(server_bin, root)
        key = os.urandom(32).hex()
        env = dict(
            os.environ,
            PATH=directory + os.pathsep + os.environ["PATH"],
            TEST_AGENT_BIN=agent_bin,
            GOLDCAGE_PORT="0",
            GOLDCAGE_TOKEN=key,
            DESKTOP_PORT="3101",
            DATA_VOLUME="wrong",
        )
        with subprocess.Popen([server_bin], cwd=root, env=env, stdout=subprocess.PIPE, text=True) as proc:
            try:
                port = int(proc.stdout.readline().split("127.0.0.1:")[1].split()[0])
                check(port, root, key, server_bin, env)
            finally:
                proc.terminate()


if __name__ == "__main__":
    if Path(sys.argv[0]).name == "docker":
        docker(sys.argv[1:])
    else:
        run()
