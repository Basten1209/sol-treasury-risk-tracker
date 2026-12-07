"""ops.runs and ops.requests: what each job called, when, and with what result."""

from __future__ import annotations

import datetime as dt
import os
import subprocess
import uuid
from typing import Any, Self

import psycopg
from psycopg.types.json import Jsonb

from datrisk import raw, settings


def utcnow() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def git_sha() -> str | None:
    if os.environ.get("GITHUB_SHA"):
        return os.environ["GITHUB_SHA"]
    try:
        out = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=settings.ROOT,
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        return out.stdout.strip() or None
    except (OSError, subprocess.SubprocessError):
        return None


class Run:
    """One job execution. Use as a context manager, or call start() and finish().

    `conn` must be in autocommit mode; each recorded request commits on its own so
    a crash keeps everything fetched so far.
    """

    def __init__(self, conn: psycopg.Connection, job: str, as_of: dt.date | None = None):
        self.conn = conn
        self.job = job
        self.as_of = as_of
        self.run_id = uuid.uuid4()
        self.request_no = 0
        self.failed = 0
        self.errors: list[str] = []  # job-level problems that did not stop the run

    def start(self) -> Self:
        self.conn.execute(
            "INSERT INTO ops.runs (run_id, job, as_of, git_sha) VALUES (%s, %s, %s, %s)",
            (self.run_id, self.job, self.as_of, git_sha()),
        )
        return self

    def finish(self, error: str | None = None) -> str:
        if error:
            status = "failed"
        elif self.failed or self.errors:
            status = "partial"
            error = "; ".join(self.errors) or None
        else:
            status = "succeeded"
        self.conn.execute(
            "UPDATE ops.runs SET finished_at = now(), status = %s, error = %s WHERE run_id = %s",
            (status, error, self.run_id),
        )
        return status

    def __enter__(self) -> Self:
        return self.start()

    def __exit__(self, exc_type, exc, tb) -> None:
        self.finish(f"{exc_type.__name__}: {exc}" if exc else None)

    def record(
        self,
        source: str,
        endpoint: str,
        params: dict[str, Any],
        http_status: int | None,
        payload: Any,
        fetched_at: dt.datetime,
        elapsed_ms: int | None = None,
        error: str | None = None,
    ) -> str | None:
        """Store a successful payload in raw.responses and log the request. Returns raw_id."""
        rid = None
        with self.conn.transaction():
            if http_status == 200 and payload is not None:
                rid = raw.store(self.conn, source, endpoint, params, http_status, payload, fetched_at)
            self.request_no += 1
            self.conn.execute(
                """
                INSERT INTO ops.requests (run_id, request_no, source, endpoint, params, http_status,
                                          fetched_at, elapsed_ms, error, raw_id)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    self.run_id, self.request_no, source, endpoint, Jsonb(params), http_status,
                    fetched_at, elapsed_ms, error, rid,
                ),
            )  # fmt: skip
        if rid is None:
            self.failed += 1
        return rid
