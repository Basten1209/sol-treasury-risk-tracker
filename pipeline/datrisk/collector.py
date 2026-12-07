"""Persistent SOL spot collector (plan 10.1 `spot`).

Polls /simple/price every `interval` seconds, stores the payload, and writes the
row to core.coin_prices (series 'spot', keyed by the provider's last_updated_at)
right away. A missed minute stays missing; the 5-minute series from the market
job covers gaps. One ops.runs row per UTC day keeps runs bounded.
"""

from __future__ import annotations

import signal
import time

import psycopg

from datrisk import etl, settings
from datrisk.runs import Run, utcnow
from datrisk.sources import CoinGecko

SPOT_PARAMS = {
    "ids": "solana",
    "vs_currencies": "usd",
    "include_market_cap": "true",
    "include_24hr_vol": "true",
    "include_last_updated_at": "true",
}


def collect_spot(interval: float = 60.0, max_iterations: int | None = None) -> int:
    stop = False

    def _stop(signum, frame):
        nonlocal stop
        stop = True

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    key, plan = settings.coingecko()
    done = 0
    with psycopg.connect(settings.database_url(), autocommit=True) as conn:
        ctx = etl.Context(conn)
        run, day = None, None
        try:
            while not stop and (max_iterations is None or done < max_iterations):
                tick = time.monotonic()
                today = utcnow().date()
                if run is None or today != day:
                    if run is not None:
                        run.finish()
                    run, day = Run(conn, "collect-spot", as_of=today).start(), today
                    cg = CoinGecko(run, key, plan, per_second=1.0)
                fetched_at = utcnow()
                payload = cg.get("/simple/price", SPOT_PARAMS)
                if payload is not None and cg.last_raw_id:
                    req = etl.Request(
                        "coingecko", "/simple/price", SPOT_PARAMS, payload, fetched_at, cg.last_raw_id
                    )
                    etl.apply_request(conn, req, ctx)
                    price = payload.get("solana", {}).get("usd")
                    print(f"{fetched_at:%Y-%m-%d %H:%M:%S}Z SOL {price}", flush=True)
                done += 1
                remaining = interval - (time.monotonic() - tick)
                while remaining > 0 and not stop and (max_iterations is None or done < max_iterations):
                    time.sleep(min(remaining, 1.0))
                    remaining -= 1.0
        finally:
            if run is not None:
                run.finish()
    return done
