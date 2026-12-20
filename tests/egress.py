#!/usr/bin/env python3
"""Offline unit tests for proxy/gateway/egress.py (no Docker or network required)."""
from ipaddress import IPv4Address, IPv6Address
import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("egress", ROOT / "proxy/gateway/egress.py")
assert SPEC and SPEC.loader
egress = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(egress)

US_IP = IPv4Address("207.174.5.100")
PIN_IP = IPv4Address("23.165.184.22")
CN_IP = IPv4Address("218.206.52.162")
US_IPV6 = IPv6Address("2606:4700::1")


def ipip(ip: str, loc: str):
    return egress.parse_ipip(f"当前 IP：{ip}  来自于：{loc}\n".encode("utf-8"))


def cf(name: str, ip: str, loc: str, *, require_ipv4: bool):
    return egress.parse_cf_trace(
        name,
        f"fl=1\nip={ip}\nloc={loc}\n".encode("utf-8"),
        require_ipv4=require_ipv4,
    )


class EgressTest(unittest.TestCase):
    def test_parse_ipip(self):
        self.assertEqual(ipip("218.206.52.162", "中国 云南 昆明  移动").country, "CN")
        self.assertEqual(ipip("207.174.5.100", "中国 香港").country, "HK")
        self.assertEqual(ipip("207.174.5.100", "中国 台湾 台北").country, "TW")
        self.assertEqual(ipip("207.174.5.100", "中国 澳门").country, "MO")
        self.assertIsNone(ipip("207.174.5.100", "美国 加利福尼亚").country)
        with self.assertRaises(ValueError):
            egress.parse_ipip(b"no ip address here")

    def test_parse_cf_trace(self):
        res4 = cf("ipv4.icanhazip.com", "207.174.5.100", "US", require_ipv4=True)
        self.assertEqual((res4.ip, res4.country), (US_IP, "US"))
        self.assertEqual(cf("ipv4.icanhazip.com", "218.206.52.162", "CN", require_ipv4=True).country, "CN")
        res6 = cf("www.cloudflare.com", "2606:4700::1", "US", require_ipv4=False)
        self.assertEqual((res6.ip, res6.country), (US_IPV6, "US"))
        with self.assertRaises(ValueError):
            cf("ipv4.icanhazip.com", "2606:4700::1", "US", require_ipv4=True)
        for bad_loc in ("XX", "T1", "USA"):
            with self.assertRaises(ValueError):
                cf("www.cloudflare.com", "207.174.5.100", bad_loc, require_ipv4=False)
        with self.assertRaises(ValueError):
            egress.parse_cf_trace("www.cloudflare.com", b"ip=207.174.5.100\n", require_ipv4=False)

    def test_parse_countries(self):
        self.assertEqual(egress.parse_countries(None, default=("CN",)), frozenset({"CN"}))
        self.assertEqual(egress.parse_countries("  ", default=("CN",)), frozenset({"CN"}))
        self.assertEqual(egress.parse_countries("cn, hk ,jp"), frozenset({"CN", "HK", "JP"}))
        with self.assertRaises(ValueError):
            egress.parse_countries("US,CHN")

    def test_evaluate_verified_global_overseas(self):
        ok, state, meta = egress.evaluate([
            ipip("207.174.5.100", "美国 加利福尼亚"),
            cf("ipv4.icanhazip.com", "207.174.5.100", "US", require_ipv4=True),
            cf("www.cloudflare.com", "207.174.5.100", "US", require_ipv4=False),
        ])
        self.assertTrue(ok, state)
        self.assertEqual(meta["ip"], "207.174.5.100")
        self.assertEqual(meta["country"], "US")

    def test_evaluate_dual_stack_overseas(self):
        ok, state, meta = egress.evaluate([
            ipip("207.174.5.100", "美国 洛杉矶"),
            cf("ipv4.icanhazip.com", "207.174.5.100", "US", require_ipv4=True),
            cf("www.cloudflare.com", "2606:4700::1", "US", require_ipv4=False),
        ])
        self.assertTrue(ok, state)
        self.assertEqual(meta["ip"], "207.174.5.100")

    def test_evaluate_rule_mode_blacklist_split(self):
        ok, state, _ = egress.evaluate([
            ipip("218.206.52.162", "中国 云南 昆明  移动"),
            cf("ipv4.icanhazip.com", "218.206.52.162", "CN", require_ipv4=True),
            cf("www.cloudflare.com", "207.174.5.100", "US", require_ipv4=False),
        ])
        self.assertFalse(ok)
        self.assertIn("split egress", state)

    def test_evaluate_rule_mode_whitelist_split(self):
        ok, state, _ = egress.evaluate([
            ipip("218.206.52.162", "中国 云南 昆明  移动"),
            cf("ipv4.icanhazip.com", "207.174.5.100", "US", require_ipv4=True),
            cf("www.cloudflare.com", "207.174.5.100", "US", require_ipv4=False),
        ])
        self.assertFalse(ok)
        self.assertIn("split egress", state)

    def test_evaluate_pure_direct_cn(self):
        ok, state, _ = egress.evaluate([
            ipip("218.206.52.162", "中国 云南 昆明  移动"),
            cf("ipv4.icanhazip.com", "218.206.52.162", "CN", require_ipv4=True),
            cf("www.cloudflare.com", "218.206.52.162", "CN", require_ipv4=False),
        ])
        self.assertFalse(ok)
        self.assertIn("disallowed country CN", state)

    def test_evaluate_broadcast_hk_vs_us_and_blocked_hk(self):
        results = [
            ipip("207.174.5.100", "中国 香港"),
            cf("ipv4.icanhazip.com", "207.174.5.100", "US", require_ipv4=True),
            cf("www.cloudflare.com", "207.174.5.100", "US", require_ipv4=False),
        ]
        ok, state, _ = egress.evaluate(results)
        self.assertTrue(ok, state)
        ok_hk, state_hk, _ = egress.evaluate(results, blocked_countries=frozenset({"CN", "HK"}))
        self.assertFalse(ok_hk)
        self.assertIn("disallowed country HK", state_hk)

    def test_evaluate_allowed_countries(self):
        us_results = [
            ipip("207.174.5.100", "美国"),
            cf("ipv4.icanhazip.com", "207.174.5.100", "US", require_ipv4=True),
            cf("www.cloudflare.com", "207.174.5.100", "US", require_ipv4=False),
        ]
        sg_results = [
            ipip("207.174.5.100", "新加坡"),
            cf("ipv4.icanhazip.com", "207.174.5.100", "SG", require_ipv4=True),
            cf("www.cloudflare.com", "207.174.5.100", "SG", require_ipv4=False),
        ]
        self.assertTrue(egress.evaluate(us_results, allowed_countries=frozenset({"US", "JP"}))[0])
        ok_sg, state_sg, _ = egress.evaluate(sg_results, allowed_countries=frozenset({"US", "JP"}))
        self.assertFalse(ok_sg)
        self.assertIn("not allowed", state_sg)

    def test_evaluate_expected_ipv4(self):
        pin_results = [
            ipip(str(PIN_IP), "美国"),
            cf("ipv4.icanhazip.com", str(PIN_IP), "US", require_ipv4=True),
            cf("www.cloudflare.com", str(PIN_IP), "US", require_ipv4=False),
        ]
        other_results = [
            ipip(str(US_IP), "美国"),
            cf("ipv4.icanhazip.com", str(US_IP), "US", require_ipv4=True),
            cf("www.cloudflare.com", str(US_IP), "US", require_ipv4=False),
        ]
        self.assertTrue(egress.evaluate(pin_results, expected_ipv4=PIN_IP)[0])
        ok, state, _ = egress.evaluate(other_results, expected_ipv4=PIN_IP)
        self.assertFalse(ok)
        self.assertIn("exit mismatch", state)

    def test_evaluate_non_global_ips(self):
        for bad_ip in ("10.0.0.1", "192.168.1.1", "100.64.0.1", "127.0.0.1", "198.51.100.7"):
            ok, state, _ = egress.evaluate([
                ipip(bad_ip, "美国"),
                cf("ipv4.icanhazip.com", bad_ip, "US", require_ipv4=True),
                cf("www.cloudflare.com", bad_ip, "US", require_ipv4=False),
            ])
            self.assertFalse(ok, bad_ip)
            self.assertIn("non-global", state)

    def test_evaluate_cf_country_split(self):
        ok, state, _ = egress.evaluate([
            ipip("207.174.5.100", "美国"),
            cf("ipv4.icanhazip.com", "207.174.5.100", "US", require_ipv4=True),
            cf("www.cloudflare.com", "2606:4700::1", "JP", require_ipv4=False),
        ])
        self.assertFalse(ok)
        self.assertIn("split country", state)

    def test_evaluate_ipip_cn_even_if_cf_us(self):
        ok, state, _ = egress.evaluate([
            ipip("207.174.5.100", "中国 北京"),
            cf("ipv4.icanhazip.com", "207.174.5.100", "US", require_ipv4=True),
            cf("www.cloudflare.com", "207.174.5.100", "US", require_ipv4=False),
        ])
        self.assertFalse(ok)
        self.assertIn("disallowed country CN", state)

    def test_evaluate_incomplete_probes(self):
        ok, state, _ = egress.evaluate([
            ipip("207.174.5.100", "美国"),
            cf("ipv4.icanhazip.com", "207.174.5.100", "US", require_ipv4=True),
        ])
        self.assertFalse(ok)
        self.assertIn("incomplete", state)


if __name__ == "__main__":
    unittest.main()
