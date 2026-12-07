"""HTTP with rate limiting and retries, shared by the source clients.

Retries 429 and 5xx responses and network errors with exponential backoff
(honoring Retry-After when the server sends it). Other 4xx responses return
immediately. Secrets passed in `redact` are scrubbed from error text, and
credentials only ever travel in headers, never in the URL.
"""

from __future__ import annotations

import json
import random
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any

RETRY_STATUS = {429, 500, 502, 503, 504}


class RateLimiter:
    """Spaces calls at least 1 / per_second seconds apart."""

    def __init__(self, per_second: float):
        self.min_interval = 1.0 / per_second
        self._next = 0.0

    def wait(self) -> None:
        now = time.monotonic()
        if now < self._next:
            time.sleep(self._next - now)
            now = self._next
        self._next = now + self.min_interval


@dataclass
class Response:
    status: int | None
    body: bytes
    elapsed_ms: int
    attempts: int
    error: str | None

    def json(self) -> Any:
        return json.loads(self.body)


class HttpClient:
    def __init__(
        self,
        per_second: float,
        headers: dict[str, str] | None = None,
        timeout: float = 60,
        max_attempts: int = 5,
        backoff_base: float = 2.0,
        redact: tuple[str, ...] = (),
    ):
        self.limiter = RateLimiter(per_second)
        self.headers = headers or {}
        self.timeout = timeout
        self.max_attempts = max_attempts
        self.backoff_base = backoff_base
        self.redact = tuple(s for s in redact if s)

    def _scrub(self, text: str) -> str:
        for s in self.redact:
            text = text.replace(s, "***")
        return text

    def request(
        self, method: str, url: str, params: dict[str, Any] | None = None, json_body: Any = None
    ) -> Response:
        if params:
            url = f"{url}?{urllib.parse.urlencode(params)}"
        data = None
        headers = dict(self.headers)
        if json_body is not None:
            data = json.dumps(json_body).encode()
            headers["Content-Type"] = "application/json"
        t0 = time.monotonic()
        status: int | None = None
        body = b""
        error: str | None = None
        attempt = 0
        while attempt < self.max_attempts:
            attempt += 1
            self.limiter.wait()
            retry_after: float | None = None
            try:
                req = urllib.request.Request(url, data=data, headers=headers, method=method)
                with urllib.request.urlopen(req, timeout=self.timeout) as r:
                    status, body, error = r.status, r.read(), None
            except urllib.error.HTTPError as e:
                status, body = e.code, e.read()
                error = f"HTTP {e.code}: {body[:300].decode('utf-8', 'replace')}"
                ra = e.headers.get("Retry-After") if e.headers else None
                if ra and ra.isdigit():
                    retry_after = float(ra)
            except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
                status, body, error = None, b"", f"network error: {e}"
            if status is not None and status not in RETRY_STATUS:
                break
            if attempt < self.max_attempts:
                delay = retry_after if retry_after is not None else self.backoff_base * 2 ** (attempt - 1)
                time.sleep(delay + random.uniform(0, 0.25 * delay))
        return Response(
            status=status,
            body=body,
            elapsed_ms=int((time.monotonic() - t0) * 1000),
            attempts=attempt,
            error=self._scrub(error) if error else None,
        )
