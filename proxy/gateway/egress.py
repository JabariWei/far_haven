"""Renew a short-lived gateway permit only for a verified global SOCKS exit."""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from http.client import HTTPResponse
from ipaddress import IPv4Address, IPv6Address, ip_address
import json
import os
import re
import signal
import socket
import ssl
import subprocess
import time

PROBE_MARK = 7452
PROBE_TIMEOUT = 6
ROUND_ALARM = 18
PERMIT_TIMEOUT = 45
VERIFY_INTERVAL = 15
RETRY_INTERVAL = 5
STATUS_PATH = "/run/goldcage-egress.json"
DEFAULT_BLOCKED_COUNTRIES = ("CN",)
_COUNTRY_RE = re.compile(r"^[A-Z]{2}$")
_IPV4_RE = re.compile(r"\b((?:[0-9]{1,3}\.){3}[0-9]{1,3})\b")
_IPIP_LOC_RE = re.compile(r"来自于[：:]\s*([^\r\n]+)")


@dataclass(frozen=True)
class ProbeResult:
    name: str
    ip: IPv4Address | IPv6Address
    country: str | None


def parse_countries(raw: str | None, *, default: tuple[str, ...] = ()) -> frozenset[str]:
    tokens = [part.strip().upper() for part in (raw or "").split(",") if part.strip()]
    if not tokens:
        return frozenset(default)
    for token in tokens:
        if not _COUNTRY_RE.match(token):
            raise ValueError(f"invalid ISO country code: {token!r}")
    return frozenset(tokens)


def default_interface() -> bytes:
    try:
        with open("/proc/net/route", encoding="ascii") as routes:
            next(routes, None)
            for line in routes:
                fields = line.split()
                if len(fields) < 4:
                    continue
                iface, dest, _, flags_hex = fields[:4]
                if iface == "tun0" or dest != "00000000":
                    continue
                if int(flags_hex, 16) & 2:
                    return iface.encode("ascii") + b"\0"
    except Exception:
        pass
    return b"eth0\0"


def parse_ipip(body: bytes) -> ProbeResult:
    text = body.decode("utf-8", errors="replace")
    match = _IPV4_RE.search(text)
    if not match:
        raise ValueError("myip.ipip.net: missing IPv4 address")
    ip_obj = IPv4Address(match.group(1))
    loc_match = _IPIP_LOC_RE.search(text)
    loc_text = loc_match.group(1) if loc_match else text
    country: str | None = None
    if "中国" in loc_text:
        if "香港" in loc_text:
            country = "HK"
        elif "澳门" in loc_text:
            country = "MO"
        elif "台湾" in loc_text:
            country = "TW"
        else:
            country = "CN"
    return ProbeResult(name="myip.ipip.net", ip=ip_obj, country=country)


def parse_cf_trace(name: str, body: bytes, *, require_ipv4: bool) -> ProbeResult:
    fields: dict[str, str] = {}
    for line in body.decode("utf-8", errors="replace").splitlines():
        line = line.rstrip("\r")
        if "=" in line:
            key, val = line.split("=", 1)
            fields[key.strip()] = val.strip()
    if "ip" not in fields or "loc" not in fields:
        raise ValueError(f"{name}: missing ip or loc")
    ip_obj = ip_address(fields["ip"])
    if require_ipv4 and not isinstance(ip_obj, IPv4Address):
        raise ValueError(f"{name}: expected IPv4 address")
    loc = fields["loc"].upper()
    if not _COUNTRY_RE.match(loc) or loc in ("XX", "T1"):
        raise ValueError(f"{name}: invalid country code {loc!r}")
    return ProbeResult(name=name, ip=ip_obj, country=loc)


def _format_summary(results: list[ProbeResult]) -> str:
    parts = []
    for r in results:
        tag = f"[{r.country}]" if r.country is not None else ""
        parts.append(f"{r.name}={r.ip}{tag}")
    return ", ".join(parts)


def evaluate(
    results: list[ProbeResult],
    *,
    expected_ipv4: IPv4Address | None = None,
    blocked_countries: frozenset[str] = frozenset(DEFAULT_BLOCKED_COUNTRIES),
    allowed_countries: frozenset[str] = frozenset(),
) -> tuple[bool, str, dict]:
    summary = _format_summary(results)
    meta = {
        "probes": [
            {"name": r.name, "ip": str(r.ip), "country": r.country}
            for r in results
        ]
    }
    if len(results) != 3:
        return False, f"blocked: incomplete probe results ({summary})", meta

    for r in results:
        if not r.ip.is_global:
            return False, f"blocked: non-global egress IP ({summary})", meta

    ipv4s = [r for r in results if isinstance(r.ip, IPv4Address)]
    if len(ipv4s) < 2 or len({r.ip for r in ipv4s}) != 1:
        return False, f"blocked: split egress detected ({summary})", meta
    exit_ipv4 = ipv4s[0].ip

    cf_countries = [r.country for r in results if r.name != "myip.ipip.net"]
    if len(cf_countries) != 2 or any(c is None for c in cf_countries) or len(set(cf_countries)) != 1:
        return False, f"blocked: split country detected ({summary})", meta
    cf_country = cf_countries[0]

    for r in results:
        if r.country is not None and r.country in blocked_countries:
            return False, f"blocked: disallowed country {r.country} ({summary})", meta

    if allowed_countries and cf_country not in allowed_countries:
        return False, f"blocked: country {cf_country} not allowed ({summary})", meta

    if expected_ipv4 is not None and exit_ipv4 != expected_ipv4:
        return False, f"blocked: exit mismatch (observed={exit_ipv4}, expected={expected_ipv4})", meta

    meta["ip"] = str(exit_ipv4)
    meta["country"] = cf_country
    return True, f"verified (ip={exit_ipv4}, country={cf_country})", meta


def probe(upstream, iface, host, path, parser):
    import socks

    # Only this socket can reach the pinned proxy while ordinary egress is
    # closed. SOCKS resolves the host; never consult the host resolver.
    with socks.socksocket() as raw:
        raw.settimeout(PROBE_TIMEOUT)
        raw.setsockopt(socket.SOL_SOCKET, socket.SO_MARK, PROBE_MARK)
        raw.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, iface)
        raw.set_proxy(socks.SOCKS5, upstream["server"], upstream["server_port"],
                      rdns=True, username=upstream.get("username"), password=upstream.get("password"))
        raw.connect((host, 443))
        with ssl.create_default_context().wrap_socket(raw, server_hostname=host) as tls:
            tls.sendall(
                f"GET {path} HTTP/1.1\r\nHost: {host}\r\n"
                f"User-Agent: curl/8.7.1\r\nAccept: */*\r\nConnection: close\r\n\r\n".encode()
            )
            with HTTPResponse(tls) as response:
                response.begin()
                if response.status != 200:
                    raise ValueError(f"{host}: HTTP {response.status}")
                return parser(response.read(4096))


def update(proxy, allow):
    rules = "flush set inet goldcage verified\n"
    if allow:
        rules += f"add element inet goldcage verified {{ {proxy} timeout {PERMIT_TIMEOUT}s }}\n"
    subprocess.run(["nft", "-f", "-"], input=rules, text=True, timeout=3, check=True)


def write_status(payload):
    tmp = f"{STATUS_PATH}.tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False)
        fh.write("\n")
    os.replace(tmp, STATUS_PATH)


def main():
    expected_raw = os.environ.get("EXPECTED_EGRESS_IPV4", "").strip()
    expected = None
    if expected_raw:
        expected = IPv4Address(expected_raw)
        if not expected.is_global:
            raise ValueError(f"EXPECTED_EGRESS_IPV4 must be a global IPv4 address: {expected}")
    blocked = parse_countries(os.environ.get("BLOCKED_EGRESS_COUNTRIES"), default=DEFAULT_BLOCKED_COUNTRIES)
    allowed = parse_countries(os.environ.get("ALLOWED_EGRESS_COUNTRIES"))
    with open("/run/goldcage.json", encoding="utf-8") as config:
        upstream = json.load(config)["outbounds"][0]
    proxy = IPv4Address(upstream["server"])
    iface = default_interface()
    specs = [
        ("myip.ipip.net", "/", parse_ipip),
        ("ipv4.icanhazip.com", "/cdn-cgi/trace", lambda b: parse_cf_trace("ipv4.icanhazip.com", b, require_ipv4=True)),
        ("www.cloudflare.com", "/cdn-cgi/trace", lambda b: parse_cf_trace("www.cloudflare.com", b, require_ipv4=False)),
    ]
    previous = None
    with ThreadPoolExecutor(max_workers=3) as pool:
        while True:
            # A stalled check (including a slow TLS peer) must not keep renewing
            # the kernel permit. The supervisor restarts a stuck worker.
            signal.alarm(ROUND_ALARM)
            futures = [(host, pool.submit(probe, upstream, iface, host, path, parser)) for host, path, parser in specs]
            results: list[ProbeResult] = []
            errors: list[str] = []
            for host, fut in futures:
                try:
                    results.append(fut.result())
                except Exception as error:
                    errors.append(f"{host}: {type(error).__name__}")
            if errors:
                verified = False
                state = f"blocked: probe failed ({', '.join(errors)})"
                meta = {
                    "probes": [
                        {"name": r.name, "ip": str(r.ip), "country": r.country}
                        for r in results
                    ],
                    "errors": errors,
                }
            else:
                verified, state, meta = evaluate(
                    results,
                    expected_ipv4=expected,
                    blocked_countries=blocked,
                    allowed_countries=allowed,
                )
            update(proxy, verified)
            write_status({"verified": verified, "state": state, "checked_at": int(time.time()), **meta})
            if state != previous:
                print("Gateway egress:", state, flush=True)
                previous = state
            signal.alarm(0)
            time.sleep(VERIFY_INTERVAL if verified else RETRY_INTERVAL)


if __name__ == "__main__":
    main()
