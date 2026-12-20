#!/usr/bin/env python3
"""Linux integration test. Requires a local Docker engine, Compose, jq in net and /dev/net/tun.

Run only on a disposable test machine. A local SOCKS5 fixture answers a synthetic
HTTP request without forwarding it. A separate listener detects direct traffic.
"""
import contextlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import socketserver
import ssl
import subprocess
import tempfile
import threading
import time


ROOT = Path(__file__).resolve().parents[1]
TEST_IP = "198.51.100.7"
PROBE_HOSTS = {"myip.ipip.net", "ipv4.icanhazip.com", "www.cloudflare.com"}
US_IP = "207.174.5.100"
CN_IP = "218.206.52.162"


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True, timeout=120).strip()


def make_probe_cert(directory):
    cert = directory / "probe.pem"
    key = directory / "probe.key"
    san = ",".join(f"DNS:{host}" for host in sorted(PROBE_HOSTS))
    subprocess.check_call([
        "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
        "-keyout", str(key), "-out", str(cert), "-days", "2",
        "-subj", "/CN=myip.ipip.net", "-addext", f"subjectAltName={san}",
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return cert, key


def probe_body(host, mode):
    if mode == "cn":
        ip, loc, ipip_loc = CN_IP, "CN", "中国 云南 昆明  移动"
    elif mode == "split":
        if host == "www.cloudflare.com":
            ip, loc, ipip_loc = US_IP, "US", "美国 加利福尼亚"
        else:
            ip, loc, ipip_loc = CN_IP, "CN", "中国 云南 昆明  移动"
    else:
        ip, loc, ipip_loc = US_IP, "US", "美国 加利福尼亚"
    if host == "myip.ipip.net":
        return f"当前 IP：{ip}  来自于：{ipip_loc}\n".encode("utf-8")
    return f"fl=1\nip={ip}\nloc={loc}\n".encode("utf-8")


class Socks(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(4)
        if self.server.stall:
            with contextlib.suppress(TimeoutError, ConnectionError):
                self.rfile.read(1024)
            return
        if self.rfile.read(1) != b"\x05":
            return
        self.rfile.read(int.from_bytes(self.rfile.read(1), "big"))
        self.wfile.write(b"\x05\x00")
        hdr = self.rfile.read(4)
        if len(hdr) != 4 or hdr[:3] != b"\x05\x01\x00":
            return
        atyp = hdr[3]
        if atyp == 1:
            target = socket.inet_ntoa(self.rfile.read(4))
        elif atyp == 3:
            length = int.from_bytes(self.rfile.read(1), "big")
            target = self.rfile.read(length).decode("ascii", "ignore")
        else:
            self.wfile.write(b"\x05\x08\x00\x01" + bytes(6))
            return
        port = int.from_bytes(self.rfile.read(2), "big")
        if target == TEST_IP and port == 80:
            self.wfile.write(b"\x05\x00\x00\x01" + bytes(6))
            if self.rfile.readline(512).startswith(b"GET "):
                self.server.requests += 1
                self.wfile.write(b"HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nproxied")
            return
        if target in PROBE_HOSTS and port == 443 and self.server.tls_context is not None:
            self.wfile.write(b"\x05\x00\x00\x01" + bytes(6))
            body = probe_body(target, self.server.egress_mode)
            with contextlib.suppress(OSError, ssl.SSLError):
                with self.server.tls_context.wrap_socket(self.connection, server_side=True) as tls:
                    tls.settimeout(4)
                    tls.recv(2048)
                    tls.sendall(
                        f"HTTP/1.1 200 OK\r\nContent-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode("ascii")
                        + body
                    )
            return
        self.wfile.write(b"\x05\x02\x00\x01" + bytes(6))


class Sink(socketserver.BaseRequestHandler):
    def handle(self):
        self.server.received.set()


@contextlib.contextmanager
def listen(address, handler, udp=False, tls_context=None, egress_mode="us"):
    cls = socketserver.ThreadingUDPServer if udp else socketserver.ThreadingTCPServer
    cls.allow_reuse_address = True
    with cls(address, handler) as srv:
        srv.stall = False
        srv.received = threading.Event()
        srv.requests = 0
        srv.tls_context = tls_context
        srv.egress_mode = egress_mode
        threading.Thread(target=srv.serve_forever, args=(.05,), daemon=True).start()
        try:
            yield srv
        finally:
            srv.shutdown()


def run(directory):
    project = "guard-" + secrets.token_hex(5)
    volume = project + "-data"
    image = project + "-net"
    config = json.loads((ROOT / "proxy/sing-box.json.example").read_text())
    bridge = docker("network", "inspect", "bridge", "-f", "{{(index .IPAM.Config 0).Gateway}}")
    assert bridge.startswith("172."), "use a local Linux Docker bridge with default addressing"
    with socket.socket() as sock:
        sock.bind((bridge, 0))
        proxy = bridge, sock.getsockname()[1]
    config["outbounds"][0]["server_port"] = proxy[1]
    (directory / "proxy").mkdir()
    (directory / "proxy/sing-box.json").write_text(json.dumps(config))
    shutil.copy(ROOT / "proxy/resolv.conf", directory / "proxy")
    shutil.copy(ROOT / "compose.yaml", directory)
    (directory / "desktop").mkdir()
    shutil.copy(ROOT / "desktop/seccomp.json", directory / "desktop")
    shutil.copytree(ROOT / "proxy/gateway", directory / "proxy/gateway")
    # Exercise the real Compose startup gate with a tiny /init in place of XFCE.
    init = directory / "init"
    init.write_text("""#!/bin/sh
if [ "$1" = reply ]; then
    read -r line
    read -r blank
    printf 'HTTP/1.0 200 OK\\r\\nContent-Length: 6\\r\\n\\r\\nalive\\n'
else
    exec nc -lk -p 3000 -e /init reply
fi
""")
    init.chmod(0o755)
    cert, key = make_probe_cert(directory)
    tls_context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls_context.load_cert_chain(certfile=str(cert), keyfile=str(key))
    (directory / "override.yaml").write_text(
        f"services:\n  net:\n    image: {image}\n"
        f"    environment:\n      SSL_CERT_FILE: /run/test-probe.pem\n"
        f"    volumes: ['./probe.pem:/run/test-probe.pem:ro']\n"
        f"  desktop:\n    volumes: ['./init:/init:ro']\n"
    )
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    (directory / ".env").write_text(
        f"BOX_HOSTNAME=test\nDATA_VOLUME={volume}\nDESKTOP_IMAGE={image}\nDESKTOP_PORT={port}\n"
    )
    for name in (
        "BOX_HOSTNAME DATA_VOLUME DESKTOP_IMAGE DESKTOP_PORT DATA_DIR SINGBOX_CONFIG "
        "SKILLS_DIR CODE_DIR DESKTOP_DIR DOWNLOADS_DIR EXPECTED_EGRESS_IPV4 "
        "BLOCKED_EGRESS_COUNTRIES ALLOWED_EGRESS_COUNTRIES"
    ).split():
        os.environ.pop(name, None)

    def dc(*args):
        return docker("compose", "-p", project, "--env-file", str(directory / ".env"),
                      "-f", str(directory / "compose.yaml"), "-f", str(directory / "override.yaml"), *args)

    def desktop():
        with socket.create_connection(("127.0.0.1", port), timeout=2) as conn:
            conn.sendall(b"GET / HTTP/1.0\r\n\r\n")
            assert conn.makefile("rb").read().endswith(b"alive\n")

    def request(success):
        result = docker("exec", desk, "sh", "-c",
                        f"exec 2>/dev/null; timeout 3 wget -qO- http://{TEST_IP}/ || echo blocked")
        assert result == ("proxied" if success else "blocked"), result

    def wait_egress(expected, timeout=25):
        deadline = time.monotonic() + timeout
        while True:
            raw = docker("exec", net, "cat", "/run/goldcage-egress.json")
            status = json.loads(raw)
            if status.get("verified") is expected:
                return status
            if time.monotonic() > deadline:
                raise AssertionError(f"timed out waiting for egress verified={expected}: {status}")
            time.sleep(0.5)

    def counters():
        rules = docker("exec", net, "nft", "list", "chain", "inet", "goldcage", "output")
        assert "policy drop" in rules
        dns, default = re.findall(r"counter packets (\d+)", rules)
        return int(dns), int(default)

    def direct():
        # Dropped even though the Docker bridge range is excluded from TUN.
        dns, dropped = counters()
        docker("exec", desk, "sh", "-c", f"""exec 2>/dev/null
            echo test | nc -u -w1 {bridge} {sink_port} &
            echo test | nc -u -w1 127.0.0.11 53 &
            timeout 1 nc {bridge} {sink_port} </dev/null || :
            wait
        """)
        new_dns, new_dropped = counters()
        assert new_dns > dns and new_dropped >= dropped + 2, "kernel did not count the expected drops"
        assert not tcp.received.is_set() and not udp.received.is_set(), "unexpected direct packet"

    docker("build", "-q", "-t", image, str(directory / "proxy/gateway"))
    docker("volume", "create", volume)
    try:
        # A bad ruleset or missing kernel capability must never be treated as success.
        denied = subprocess.run([
            "docker", "run", "--rm", "--network", "bridge", "--cap-drop", "NET_ADMIN",
            "--add-host", f"host.docker.internal:{bridge}",
            "-v", f"{directory}/proxy/sing-box.json:/etc/sing-box/config.json:ro",
            image, "configure",
        ], capture_output=True, text=True, timeout=15)
        assert denied.returncode == 1 and "Operation not permitted" in denied.stderr, denied
        print("missing NET_ADMIN: firewall setup rejected")
        # Reproduce the second Docker bridge's address collision without changing
        # the host's networks or depending on Docker's address allocation order.
        alternate = docker(
            "run", "--rm", "--network", "bridge", "--cap-add", "NET_ADMIN",
            "--add-host", f"host.docker.internal:{bridge}",
            "-v", f"{directory}/proxy/sing-box.json:/etc/sing-box/config.json:ro",
            "--entrypoint", "sh", image, "-ec",
            "ip addr add 172.19.0.1/32 dev lo\ngateway configure\n"
            "jq -r '.inbounds[0].address[0]' /run/goldcage.json",
        )
        assert alternate == "10.255.255.1/30", alternate
        print("occupied TUN address: alternate subnet selected")
        dc("up", "-d", "--no-build", "--pull", "never")
        desk, net = dc("ps", "-q", "desktop"), dc("ps", "-q", "net")
        assert desk and net
        info = docker("ps", "--filter", "id=" + net, "--format",
                      '{{.Label "io.goldcage.egress"}} {{.Status}}')
        assert "guard-v2" in info and "(healthy)" in info, info
        started = docker("inspect", "-f", "{{.State.StartedAt}}", desk)
        with listen((bridge, 0), Sink) as tcp:
            sink_port = tcp.server_address[1]
            with listen((bridge, sink_port), Sink, udp=True) as udp:
                desktop()
                request(False)
                direct()
                print("cold start without proxy: desktop alive, direct TCP/UDP blocked")
                with listen(proxy, Socks, tls_context=tls_context, egress_mode="cn") as upstream:
                    state = wait_egress(False)
                    request(False)
                    assert "CN" in state.get("state", ""), state
                    print("direct CN egress: blocked")
                    upstream.egress_mode = "split"
                    state = wait_egress(False)
                    # Wait for at least one split probe result after mode switch.
                    deadline = time.monotonic() + 15
                    while "split" not in state.get("state", ""):
                        if time.monotonic() > deadline:
                            raise AssertionError(f"expected split egress block, got {state}")
                        time.sleep(0.5)
                        state = json.loads(docker("exec", net, "cat", "/run/goldcage-egress.json"))
                    request(False)
                    print("split egress: blocked")
                    upstream.egress_mode = "us"
                    wait_egress(True)
                    request(True)
                    upstream.egress_mode = "cn"
                    wait_egress(False)
                    request(False)
                    print("re-check CN egress after verified: blocked again")
                for cycle in range(2):
                    with listen(proxy, Socks, tls_context=tls_context, egress_mode="us") as upstream:
                        wait_egress(True)
                        request(True)
                        upstream.stall = True
                        wait_egress(False)
                        request(False)
                        desktop()
                        direct()
                        upstream.stall = False
                        wait_egress(True)
                        request(True)
                        assert upstream.requests == 2
                    request(False)
                    desktop()
                    print(f"outage cycle {cycle + 1}: recovered through SOCKS only")
                with listen(proxy, Socks, tls_context=tls_context, egress_mode="us"):
                    docker("exec", net, "pkill", "-KILL", "-x", "sing-box")
                    docker("exec", net, "timeout", "1", "sh", "-c",
                           "while test -d /sys/class/net/tun0; do sleep .02; done")
                    direct()
                    desktop()
                    # Bound the wait for the supervised process to recreate the TUN.
                    docker("exec", net, "timeout", "10", "sh", "-c",
                           "until gateway health; do sleep .2; done")
                    wait_egress(True)
                    request(True)
                    counters()
                    assert started == docker("inspect", "-f", "{{.State.StartedAt}}", desk)
                    print("sing-box crash: rules persisted, desktop never restarted, proxy recovered")
                    # Corrupt the mounted file in place. A failed HUP reload must retain
                    # the drop policy and keep retrying without reopening the desktop.
                    path = directory / "proxy/sing-box.json"
                    path.write_text(json.dumps({**config, "outbounds": [{"type": "direct"}]}))
                    docker("kill", "-s", "HUP", net)
                    docker("exec", net, "timeout", "5", "sh", "-c",
                           "while test -d /sys/class/net/tun0; do sleep .1; done")
                    deadline = time.monotonic() + 6
                    while "expected a single SOCKS5" not in dc("logs", "--tail", "10", "net"):
                        if time.monotonic() > deadline:
                            raise AssertionError("gateway did not reject the direct outbound")
                        time.sleep(.2)
                    direct()
                    desktop()
                    path.write_text(json.dumps(config))
                    docker("exec", net, "timeout", "15", "sh", "-c",
                           "until gateway health; do sleep .2; done")
                    wait_egress(True)
                    request(True)
                    assert started == docker("inspect", "-f", "{{.State.StartedAt}}", desk)
                    print("invalid reload: no direct fallback, corrected config recovered")
    except Exception:
        print(dc("logs", "--tail", "20", "net", "desktop"))
        raise
    finally:
        dc("down", "--volumes")
        docker("volume", "rm", volume)
        docker("image", "rm", image)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        run(Path(tmp))
