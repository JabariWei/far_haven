#!/usr/bin/env python3
"""Temporarily cut the SOCKS path of a running LOCAL test project, never the host."""
import http.client
import ipaddress
import json
import re
import secrets
import subprocess
import sys


def docker(*args, stdin=None):
    return subprocess.check_output(["docker", *args], input=stdin, text=True, timeout=20).strip()


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def run(project):
    def container(service):
        ids = docker("ps", "-q", "--filter", "label=com.docker.compose.project=" + project,
                     "--filter", "label=com.docker.compose.service=" + service).splitlines()
        check(len(ids) == 1, "expected one running " + service)
        return json.loads(docker("inspect", ids[0]))[0]

    net, desk = container("net"), container("desktop")
    gateway, desktop = net["Id"], desk["Id"]
    check(net["Config"]["Labels"].get("io.goldcage.egress") == "guard-v2"
          and net["HostConfig"]["NetworkMode"] != "host"
          and desk["HostConfig"]["NetworkMode"] == "container:" + gateway,
          "expected guarded shared namespace")
    binding, = net["NetworkSettings"]["Ports"]["3000/tcp"]
    check(binding["HostIp"] == "127.0.0.1", "unexpected port binding")
    proxy = ipaddress.IPv4Address(docker("exec", gateway, "jq", "-r",
                                        ".outbounds[0].server", "/run/goldcage.json"))
    check(proxy.is_private and "dev eth0" in docker("exec", gateway, "ip", "route", "get", str(proxy)),
          "test requires a private Docker host proxy outside the TUN")

    def local():
        conn = http.client.HTTPConnection("127.0.0.1", int(binding["HostPort"]), timeout=4)
        try:
            conn.request("GET", "/")
            response = conn.getresponse()
            check(response.status == 200 and b"/*dpr*/" in response.read(), "desktop unavailable")
        finally:
            conn.close()

    def online(expected):
        # Numeric address: a DNS outage alone must not make this test pass.
        probe = subprocess.run(["docker", "exec", "-u", "abc", desktop, "curl", "-q",
                                "--noproxy", "*", "-sS", "-m", "6", "-o", "/dev/null",
                                "-w", "%{http_code}", "--resolve", "dns.google:443:8.8.8.8",
                                "https://dns.google/"],
                               capture_output=True, text=True, timeout=12)
        if expected:
            check(probe.returncode == 0 and probe.stdout == "200", "HTTPS failed: " + probe.stderr)
        else:
            check(probe.returncode in (7, 28, 35, 52, 56) and probe.stdout == "000",
                  f"unexpected HTTPS result: {probe.returncode} / {probe.stdout}")

    def counters():
        rules = docker("exec", gateway, "nft", "list", "chain", "inet", "goldcage", "output")
        check("policy drop" in rules, "missing default drop")
        return tuple(map(int, re.findall(r"counter packets (\d+)", rules)))

    local()
    online(True)
    for cycle in (1, 2):
        table = "gc_test_" + secrets.token_hex(5)
        # Drop only marked upstream traffic; unmarked leaks must hit the real guard.
        # Kernel timeout restores service even if the test itself is interrupted.
        docker("exec", "-i", gateway, "nft", "-f", "-", stdin=f"""
create table inet {table}
add set inet {table} blocked {{ type ipv4_addr; flags timeout; elements = {{ {proxy} timeout 40s }}; }}
add chain inet {table} outage {{ type filter hook output priority -5; }}
add rule inet {table} outage meta mark 7451 ip daddr @blocked counter drop
""")
        try:
            online(False)
            local()
            blocked = docker("exec", gateway, "nft", "list", "table", "inet", table)
            check(re.search(r"counter packets [1-9]", blocked), "no upstream attempts intercepted")
            dns, direct = counters()
            docker("exec", "-u", "abc", desktop, "python3", "-c", """
import contextlib, socket, sys
for target in [('127.0.0.11', 53), (sys.argv[1], 53)]:
    # Local nft output drops can return EPERM immediately. Verify both kernel
    # counters below regardless of whether sendto itself reports the drop.
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock, contextlib.suppress(PermissionError):
        sock.sendto(b'probe', target)
try:
    socket.create_connection((sys.argv[1], int(sys.argv[2])), timeout=1).close()
except (TimeoutError, PermissionError):
    pass
else:
    raise RuntimeError('desktop connected directly to SOCKS port')
""", str(proxy), docker("exec", gateway, "jq", "-r", ".outbounds[0].server_port",
                        "/run/goldcage.json"))
            new_dns, new_direct = counters()
            check(new_dns > dns and new_direct >= direct + 2, "missing DNS or TCP/UDP drops")
        finally:
            docker("exec", gateway, "nft", "delete", "table", "inet", table)
        online(True)
        local()
        for info in (desk, net):
            check(docker("inspect", "-f", "{{.State.StartedAt}}", info["Id"])
                  == info["State"]["StartedAt"], "container restarted")
        print(f"cycle {cycle}: HTTPS 200 → blocked → 200; desktop 200; "
              f"DNS drops +{new_dns-dns}, direct drops +{new_direct-direct}; no restart")


if __name__ == "__main__":
    if len(sys.argv) != 2 or not re.fullmatch(r"goldcage-[a-z0-9][a-z0-9-]{0,19}", sys.argv[1]):
        sys.exit("Usage: python3 tests/live-gateway.py goldcage-TESTINSTANCE")
    run(sys.argv[1])
