"""Renew a short-lived gateway permit only for a verified SOCKS exit."""
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPResponse
from ipaddress import IPv4Address
import json
import os
import re
import signal
import socket
import ssl
import subprocess
import time

import socks


def probe(upstream, host, path, pattern):
    # Only this socket can reach the pinned proxy while ordinary egress is
    # closed. SOCKS resolves the host; never consult the host resolver.
    with socks.socksocket() as raw:
        raw.settimeout(6)
        raw.setsockopt(socket.SOL_SOCKET, socket.SO_MARK, 7452)
        raw.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, b"eth0\0")
        raw.set_proxy(socks.SOCKS5, upstream["server"], upstream["server_port"],
                      rdns=True, username=upstream.get("username"), password=upstream.get("password"))
        raw.connect((host, 443))
        with ssl.create_default_context().wrap_socket(raw, server_hostname=host) as tls:
            tls.sendall(f"GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n".encode())
            with HTTPResponse(tls) as response:
                response.begin()
                if response.status != 200:
                    raise ValueError(f"{host}: HTTP {response.status}")
                match = re.search(pattern, response.read(4096), re.M)
                if not match:
                    raise ValueError(f"{host}: unexpected response")
                return IPv4Address(match[1].decode("ascii"))


def update(proxy, allow):
    rules = "flush set inet goldcage verified\n"
    if allow:
        rules += f"add element inet goldcage verified {{ {proxy} timeout 60s }}\n"
    subprocess.run(["nft", "-f", "-"], input=rules, text=True, timeout=3, check=True)


def main():
    expected = IPv4Address(os.environ["EXPECTED_EGRESS_IPV4"])
    with open("/run/goldcage.json") as config:
        upstream = json.load(config)["outbounds"][0]
    proxy = IPv4Address(upstream["server"])
    previous = None
    with ThreadPoolExecutor(max_workers=2) as pool:
        while True:
            # A stalled check (including a slow TLS peer) must not keep renewing
            # the kernel permit. The supervisor restarts a stuck worker.
            signal.alarm(18)
            checks = [
                pool.submit(probe, upstream, "myip.ipip.net", "/", rb"([0-9.]+(?:\.[0-9]+){3})\s"),
                pool.submit(probe, upstream, "www.cloudflare.com", "/cdn-cgi/trace", rb"^ip=([0-9.]+)\r?$"),
            ]
            try:
                observed = [check.result() for check in checks]
                state = "verified" if all(ip == expected for ip in observed) else "blocked: exit mismatch"
            except Exception as error:
                state = f"blocked: probe failed ({type(error).__name__})"
            update(proxy, state == "verified")
            if state != previous:
                print("Gateway egress:", state, flush=True)
                previous = state
            signal.alarm(0)
            time.sleep(30 if state == "verified" else 15)


if __name__ == "__main__":
    main()
