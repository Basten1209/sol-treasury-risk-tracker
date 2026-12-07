import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import ClassVar

import pytest

from datrisk.http import HttpClient, RateLimiter


class _Handler(BaseHTTPRequestHandler):
    script: ClassVar[list[tuple[int, dict[str, str], bytes]]] = []
    seen: ClassVar[list[str]] = []

    def do_GET(self):
        _Handler.seen.append(self.path)
        status, headers, body = _Handler.script.pop(0)
        self.send_response(status)
        for k, v in headers.items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


@pytest.fixture()
def server():
    srv = HTTPServer(("127.0.0.1", 0), _Handler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    _Handler.seen = []
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


def test_retries_429_then_succeeds(server):
    _Handler.script = [(429, {"Retry-After": "0"}, b"slow down"), (200, {}, b'{"ok": true}')]
    r = HttpClient(per_second=100, backoff_base=0.01).request("GET", server + "/x", {"a": 1})
    assert r.status == 200 and r.json() == {"ok": True}
    assert r.attempts == 2
    assert _Handler.seen == ["/x?a=1", "/x?a=1"]


def test_does_not_retry_404_and_scrubs_secrets(server):
    _Handler.script = [(404, {}, b"no such key SECRET123")]
    r = HttpClient(per_second=100, redact=("SECRET123",)).request("GET", server + "/missing")
    assert r.status == 404 and r.attempts == 1
    assert "SECRET123" not in r.error and "***" in r.error


def test_gives_up_after_max_attempts(server):
    _Handler.script = [(503, {}, b"")] * 3
    r = HttpClient(per_second=100, max_attempts=3, backoff_base=0.01).request("GET", server + "/down")
    assert r.status == 503 and r.attempts == 3


def test_rate_limiter_spaces_calls():
    limiter = RateLimiter(per_second=20)  # 50 ms apart
    t0 = time.monotonic()
    for _ in range(5):
        limiter.wait()
    assert time.monotonic() - t0 >= 0.19
