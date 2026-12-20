"""Small local WebSocket client for Selkies and Chrome DevTools."""
import base64
import hashlib
import http.client
import json
import os
import select
import socket
import struct
import threading
import time
from contextlib import closing
from urllib.parse import urlparse

SELKIES_URL = "ws://127.0.0.1:3099/api/websockets"
GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_MESSAGE = 16 * 1024 * 1024


def remaining(deadline):
    seconds = deadline - time.monotonic()
    if seconds <= 0:
        raise TimeoutError("WebSocket/CDP deadline exceeded")
    return seconds


class WS:
    def __init__(self, url, timeout=10, *, origin=True):
        u = urlparse(url)
        if u.scheme != "ws" or u.hostname != "127.0.0.1" or not u.port:
            raise ValueError("expected local ws://127.0.0.1:PORT URL")
        self.timeout = timeout
        self.lock = threading.Lock()
        self.rest = bytearray()
        deadline = time.monotonic() + timeout
        self.sock = socket.create_connection((u.hostname, u.port), timeout)
        try:
            self._upgrade(u, origin, deadline)
        except BaseException:
            self.close()
            raise

    def _upgrade(self, u, origin, deadline):
        host = f"{u.hostname}:{u.port}"
        path = (u.path or "/") + (("?" + u.query) if u.query else "")
        key = base64.b64encode(os.urandom(16)).decode()
        # CDP rejects unlisted browser Origins. This client is not a browser.
        extra = f"Origin: http://{host}\r\n" if origin else ""
        req = (f"GET {path} HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\n"
               f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n"
               f"{extra}\r\n")
        self.sock.sendall(req.encode())
        while b"\r\n\r\n" not in self.rest:
            if len(self.rest) > 16384:
                raise ValueError("oversized WebSocket handshake")
            self._fill(deadline)
        head, self.rest = self.rest.split(b"\r\n\r\n", 1)
        status, *headers = bytes(head).split(b"\r\n")
        fields = {name.lower(): value.strip() for name, value in
                  (line.split(b":", 1) for line in headers)}
        accept = base64.b64encode(hashlib.sha1((key + GUID).encode()).digest())
        if status.split()[1:2] != [b"101"] or fields.get(b"sec-websocket-accept") != accept:
            raise RuntimeError(f"WebSocket upgrade failed: {status!r}")

    def send(self, text):
        if isinstance(text, str):
            self._frame(1, text.encode())
        else:
            self._frame(2, text)

    def _frame(self, op, data):
        n = len(data)
        hdr = bytes([0x80 | op])
        if n < 126:
            hdr += bytes([0x80 | n])
        elif n < 65536:
            hdr += b"\xfe" + struct.pack(">H", n)
        else:
            hdr += b"\xff" + struct.pack(">Q", n)
        mask = os.urandom(4)
        with self.lock:  # main thread and reader's pong must not interleave
            self.sock.sendall(hdr + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def _fill(self, deadline):
        if deadline is not None and not select.select([self.sock], [], [], remaining(deadline))[0]:
            raise TimeoutError("WebSocket read timed out")
        chunk = self.sock.recv(65536)
        if not chunk:
            raise EOFError("WebSocket disconnected")
        self.rest.extend(chunk)

    def _read(self, n, deadline):
        while len(self.rest) < n:
            try:
                self._fill(deadline)
            except socket.timeout:
                if deadline is not None:
                    raise
                # A quiet Selkies connection is normal. Keep partial frames.
        out = bytes(self.rest[:n])
        del self.rest[:n]
        return out

    def recv(self, *, deadline=None, discard=False):
        if deadline is None and not discard:
            deadline = time.monotonic() + self.timeout
        message = bytearray()
        kind = None
        while True:
            if deadline is not None:
                remaining(deadline)
            first, size = self._read(2, deadline)
            op = first & 15
            if first & 0x70 or size & 0x80 or op not in (0, 1, 2, 8, 9, 10):
                raise ValueError("invalid server frame")
            if size == 126:
                size = struct.unpack(">H", self._read(2, deadline))[0]
            elif size == 127:
                size = struct.unpack(">Q", self._read(8, deadline))[0]
            if op >= 8:
                if size > 125 or not first & 128:
                    raise ValueError("invalid control frame")
                payload = self._read(size, deadline)
                if op == 8:
                    raise EOFError("WebSocket closed by peer")
                if op == 9:
                    self._frame(10, payload)
                continue
            if (kind is None) != (op != 0):
                raise ValueError("unexpected WebSocket continuation")
            kind = kind or op
            if discard:
                while size:
                    size -= len(self._read(min(size, 65536), deadline))
            else:
                if len(message) + size > MAX_MESSAGE:
                    raise ValueError("oversized WebSocket message")
                message.extend(self._read(size, deadline))
            if first & 128:
                return kind, bytes(message)

    def close(self):
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self.sock.close()


class CDP:
    """Connect only to the exact page of this run, through loopback."""
    def __init__(self, port, url, timeout=10):
        with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)) as conn:
            conn.request("GET", "/json/list")
            with conn.getresponse() as resp:
                if resp.status != 200:
                    raise RuntimeError(f"CDP HTTP {resp.status}")
                targets = json.loads(resp.read(1024 * 1024))
        pages = [t for t in targets if t["type"] == "page" and t["url"] == url]
        if len(pages) != 1:
            raise RuntimeError("expected exactly one lab page")
        endpoint = pages[0]["webSocketDebuggerUrl"]
        if not endpoint.startswith(f"ws://127.0.0.1:{port}/devtools/page/"):
            raise RuntimeError("unexpected DevTools endpoint")
        self.ws = WS(endpoint, timeout, origin=False)
        self.i = 0

    def call(self, method, params=None, deadline=None):
        limit = time.monotonic() + self.ws.timeout
        deadline = limit if deadline is None else min(limit, deadline)
        self.i += 1
        self.ws.send(json.dumps({"id": self.i, "method": method, "params": params or {}}))
        while True:
            _, p = self.ws.recv(deadline=deadline)
            msg = json.loads(p)
            if msg.get("id") == self.i:
                if "error" in msg:
                    raise RuntimeError(f"CDP {method}: {msg['error']}")
                return msg["result"]

    def eval(self, expr, deadline=None):
        result = self.call("Runtime.evaluate", {"expression": expr, "returnByValue": True}, deadline)
        if "exceptionDetails" in result:
            raise RuntimeError(f"JS evaluation failed: {result['exceptionDetails']['text']}")
        return result["result"]["value"]

    def focus(self):
        self.call("Page.bringToFront")
        if not self.eval("t.focus(); document.readyState==='complete' && "
                         "document.hasFocus() && document.activeElement===t && !!window.lab"):
            raise RuntimeError("lab textarea not ready or not focused")

    def close(self):
        self.ws.close()
