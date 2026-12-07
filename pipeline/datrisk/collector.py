"""Persistent SOL spot collector (plan 10.1 `spot`).

Polls /simple/price every `interval` seconds and appends each response to a
local spool file. Every `flush_every` seconds (0 = after every poll) the spool
is written to PostgreSQL over one short connection: raw.responses, ops.requests
under a `collect-spot` run, and core.coin_prices (series spot, keyed by the
provider's last_updated_at).

Batching matters on Neon's free plan: compute scales to zero after 5 idle
minutes and the plan allows 100 CU-hours a month, so a write every minute keeps
the compute awake around the clock (about 180 CU-hours). An hourly flush keeps
it near 20. If the database is unreachable the spool keeps growing and is
written on the next successful flush. A missed minute stays missing; the
5-minute series from the market job covers gaps.
"""

from __future__ import annotations

import datetime as dt
import json
import signal
import sys
import time
from pathlib import Path
from typing import Any

import psycopg

from datrisk import etl, settings
from datrisk.http import HttpClient
from datrisk.runs import Run, utcnow
from datrisk.sources import COINGECKO_PLANS

ENDPOINT = "/simple/price"
SPOT_PARAMS = {
    "ids": "solana",
    "vs_currencies": "usd",
    "include_market_cap": "true",
    "include_24hr_vol": "true",
    "include_last_updated_at": "true",
}
DEFAULT_SPOOL_DIR = settings.ROOT / "data" / "local" / "spool"


def _log(msg: str) -> None:
    print(f"{utcnow():%Y-%m-%d %H:%M:%S}Z {msg}", flush=True)


def poll(http: HttpClient, base: str) -> dict[str, Any]:
    fetched_at = utcnow()
    r = http.request("GET", base + ENDPOINT, SPOT_PARAMS)
    return {
        "fetched_at": fetched_at.isoformat(),
        "status": r.status,
        "payload": r.json() if r.status == 200 else None,
        "elapsed_ms": r.elapsed_ms,
        "error": r.error,
    }


def append(spool: Path, record: dict[str, Any]) -> None:
    with spool.open("a") as f:
        f.write(json.dumps(record, separators=(",", ":")) + "\n")


def flush(db_url: str, spool: Path) -> int:
    """Write spooled polls to the database. Returns the number of polls written.

    The spool is renamed to `<name>.flushing` first, so polls that arrive during a
    flush go to a fresh spool, and a flush that fails part-way is retried from the
    leftover file before anything newer.
    """
    pending = spool.with_name(spool.name + ".flushing")
    written = 0
    for _ in range(2):  # leftover from a failed flush first, then the current spool
        if not pending.exists():
            if not spool.exists() or spool.stat().st_size == 0:
                break
            spool.rename(pending)
        records = [json.loads(line) for line in pending.read_text().splitlines() if line.strip()]
        if records:
            with psycopg.connect(db_url, autocommit=True) as conn:
                ctx = etl.Context(conn)
                with Run(conn, "collect-spot", as_of=utcnow().date()) as run:
                    for r in records:
                        fetched_at = dt.datetime.fromisoformat(r["fetched_at"])
                        ok = r["status"] == 200 and r["payload"] is not None
                        rid = run.record(
                            "coingecko", ENDPOINT, SPOT_PARAMS, r["status"], r["payload"] if ok else None,
                            fetched_at, r["elapsed_ms"], r["error"],
                        )  # fmt: skip
                        if rid:
                            req = etl.Request(
                                "coingecko", ENDPOINT, SPOT_PARAMS, r["payload"], fetched_at, rid
                            )
                            etl.apply_request(conn, req, ctx)
            written += len(records)
        pending.unlink()
    return written


def collect_spot(
    interval: float = 60.0,
    flush_every: float = 0.0,
    spool_dir: Path = DEFAULT_SPOOL_DIR,
    max_iterations: int | None = None,
) -> int:
    stop = False

    def _stop(signum, frame):
        nonlocal stop
        stop = True

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    key, plan = settings.coingecko()
    db_url = settings.database_url()
    base, header = COINGECKO_PLANS[plan]
    http = HttpClient(1.0, headers={header: key, "accept": "application/json"}, redact=(key,), max_attempts=3)
    spool = Path(spool_dir) / "spot.jsonl"
    spool.parent.mkdir(parents=True, exist_ok=True)
    _log(f"collect-spot: every {interval:g}s, flush every {flush_every:g}s, spool {spool}")

    def try_flush() -> bool:
        try:
            n = flush(db_url, spool)
        except psycopg.Error as e:
            _log(f"flush failed, keeping spool: {type(e).__name__}: {str(e).splitlines()[0][:200]}")
            return False
        if n and flush_every:
            _log(f"flushed {n} polls")
        return True

    polls, last_flush = 0, time.monotonic()
    try:
        while not stop and (max_iterations is None or polls < max_iterations):
            tick = time.monotonic()
            rec = poll(http, base)
            append(spool, rec)
            polls += 1
            price = ((rec["payload"] or {}).get("solana") or {}).get("usd")
            _log(f"SOL {price}" if price is not None else f"poll failed: {rec['error']}")
            due = flush_every <= 0 or time.monotonic() - last_flush >= flush_every
            if due and try_flush():
                last_flush = time.monotonic()
            remaining = interval - (time.monotonic() - tick)
            while remaining > 0 and not stop and (max_iterations is None or polls < max_iterations):
                time.sleep(min(remaining, 1.0))
                remaining = interval - (time.monotonic() - tick)
    finally:
        if not try_flush():
            print("spool left for the next start", file=sys.stderr)
    return polls
