"""Ingest jobs. Each one calls a source and leaves the payloads in raw.responses;
datrisk.etl turns them into core rows.

Windows follow docs/implementation-plan.md sections 5 and 10.1. `backfill=True`
fetches full history; otherwise each job re-fetches a short recent window so
late revisions are picked up.
"""

from __future__ import annotations

import datetime as dt
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import psycopg
import yaml

from datrisk.runs import utcnow
from datrisk.sources import CoinGecko, DefiLlama, Sec, SolanaRpc, Yahoo

GROUPS = ("treasury", "market", "onchain", "sec", "equities", "lst", "chain")

HOURLY_START = dt.datetime(2024, 1, 1, tzinfo=dt.UTC)  # STKE pivot is 2024-06
DAILY_START = dt.datetime(2020, 1, 1, tzinfo=dt.UTC)
OHLC_START = dt.datetime(2020, 4, 10, tzinfo=dt.UTC)  # first SOL day on CoinGecko
EQUITY_START = dt.date(2024, 1, 1)  # includes the months before each company's pivot
TX_PER_PAGE = 250
OHLCV_LIMIT = 1000
OHLCV_MAX_PAGES = 40
OHLCV_OVERLAP = {
    "second": dt.timedelta(minutes=2),
    "minute": dt.timedelta(minutes=10),
    "hour": dt.timedelta(hours=3),
    "day": dt.timedelta(days=2),
}


def load_pools(path: Path) -> list[dict[str, Any]]:
    pools = yaml.safe_load(path.read_text())["pools"]
    for p in pools:
        bad = set(p["timeframes"]) - set(OHLCV_OVERLAP)
        if bad:
            raise ValueError(f"{p['name']}: unknown timeframes {sorted(bad)}")
    return pools


def windows(start: dt.datetime, end: dt.datetime, days: int) -> Iterator[tuple[int, int]]:
    """Consecutive [from, to] unix-second windows of at most `days` days."""
    step = dt.timedelta(days=days)
    while start < end:
        stop = min(start + step, end)
        yield int(start.timestamp()), int(stop.timestamp())
        start = stop


# ------------------------------------------------------------------ CoinGecko


def treasury(cg: CoinGecko, companies: list[dict], backfill: bool) -> None:
    cg.get("/companies/public_treasury/solana")
    if backfill:
        cg.get("/entities/list", {"entity_type": "company", "per_page": 250, "page": 1})
    for c in companies:
        eid = c["entity_id"]
        cg.get(f"/public_treasury/{eid}", {"holding_amount_change": "7d,30d,90d"})
        # Validation only: the chart is the step function of transaction balances (catalog F5).
        cg.get(
            f"/public_treasury/{eid}/solana/holding_chart",
            {"days": "max", "include_empty_intervals": "false"},
        )
        for page in range(1, 21):  # no pagination metadata: stop on a short page (catalog F9)
            payload = cg.get(
                f"/public_treasury/{eid}/transaction_history",
                {"coin_ids": "solana", "per_page": TX_PER_PAGE, "page": page, "order": "date_asc"},
            )
            if not payload or len(payload.get("transactions") or []) < TX_PER_PAGE:
                break


def market(cg: CoinGecko, backfill: bool, now: dt.datetime | None = None) -> None:
    now = now or utcnow()
    recent = now - dt.timedelta(days=3)
    # SOL at the US close needs hourly points (plan 5.5); 100 days per request.
    for frm, to in windows(HOURLY_START if backfill else recent, now, 100):
        cg.get(
            "/coins/solana/market_chart/range",
            {"vs_currency": "usd", "from": frm, "to": to, "interval": "hourly"},
        )
    for coin in ("solana", "bitcoin"):
        frm = int((DAILY_START if backfill else recent).timestamp())
        cg.get(
            f"/coins/{coin}/market_chart/range",
            {"vs_currency": "usd", "from": frm, "to": int(now.timestamp()), "interval": "daily"},
        )
    for frm, to in windows(OHLC_START if backfill else now - dt.timedelta(days=7), now, 180):
        cg.get("/coins/solana/ohlc/range", {"vs_currency": "usd", "from": frm, "to": to, "interval": "daily"})
    # Last 24 hours at about 5-minute spacing.
    cg.get("/coins/solana/market_chart", {"vs_currency": "usd", "days": 1})
    cg.get("/global")


def onchain(
    cg: CoinGecko, conn: psycopg.Connection, pools: list[dict], backfill: bool, now: dt.datetime | None = None
) -> None:
    now = now or utcnow()
    for pool in pools:
        for tf, cfg in pool["timeframes"].items():
            start = now - dt.timedelta(hours=cfg["backfill_hours"])
            if not backfill:
                last = conn.execute(
                    """SELECT max(ts) FROM core.onchain_ohlcv
                       WHERE network = %s AND pool_address = %s AND token_mint = %s AND timeframe = %s""",
                    (pool["network"], pool["address"], pool["token_mint"], tf),
                ).fetchone()[0]
                if last:
                    start = max(start, last - OHLCV_OVERLAP[tf])
            _ohlcv_pages(cg, pool, tf, start)


def _ohlcv_pages(cg: CoinGecko, pool: dict, tf: str, start: dt.datetime) -> None:
    endpoint = f"/onchain/networks/{pool['network']}/pools/{pool['address']}/ohlcv/{tf}"
    before: int | None = None
    for _ in range(OHLCV_MAX_PAGES):
        params: dict[str, Any] = {
            "aggregate": 1,
            "limit": OHLCV_LIMIT,
            "currency": "usd",
            "token": pool["token_mint"],
        }
        if before is not None:
            params["before_timestamp"] = before
        payload = cg.get(endpoint, params)
        rows = (((payload or {}).get("data") or {}).get("attributes") or {}).get("ohlcv_list") or []
        if not rows:
            return
        # A page can hold fewer than `limit` candles (day pages stop near 183), so only
        # an empty page, reaching `start`, or a page that does not go further back ends it.
        oldest = min(r[0] for r in rows)
        if oldest <= start.timestamp() or (before is not None and oldest >= before):
            return
        before = oldest - 1


# -------------------------------------------------------- SEC, equities, Solana


def sec(client: Sec, companies: list[dict]) -> None:
    for c in companies:
        if c.get("cik"):
            client.get(f"data.sec.gov/api/xbrl/companyfacts/CIK{c['cik']}.json")
            client.get(f"data.sec.gov/submissions/CIK{c['cik']}.json")


def equities(yahoo: Yahoo, companies: list[dict], backfill: bool, today: dt.date | None = None) -> None:
    today = today or utcnow().date()
    start = EQUITY_START if backfill else today - dt.timedelta(days=15)  # about 10 sessions (plan 5.2)
    for c in companies:
        yahoo.history(c["ticker"], start)
        yahoo.info(c["ticker"])
        yahoo.shares_history(
            c["ticker"], EQUITY_START if backfill else today - dt.timedelta(days=60), allow_empty=not backfill
        )


def lst(rpc: SolanaRpc, companies: list[dict]) -> None:
    pools = [
        (c["lst"]["stake_pool"], c["lst"]["mint"])
        for c in companies
        if (c.get("lst") or {}).get("stake_pool")
    ]
    if not pools:
        return
    rpc.call("getMultipleAccounts", [[p for p, _ in pools], {"encoding": "base64"}])
    # Mint accounts, to cross-check pool_token_supply against the mint supply.
    rpc.call("getMultipleAccounts", [[m for _, m in pools], {"encoding": "jsonParsed"}])


# ------------------------------------------------------- Solana network activity

# DefiLlama daily series for the Solana chain. Each call returns the full history, so the
# same four requests serve the backfill and the daily refresh (docs/analysis-plan.md, I).
# Not used: /overview/active-users/solana, whose coverage changed on 2026-08-23 (daily
# values jump from under 70,000 to over 1.3 million), so it is not one time series.
CHAIN_SERIES = (
    (
        "api.llama.fi/overview/dexs/solana",
        {"excludeTotalDataChart": "false", "excludeTotalDataChartBreakdown": "true"},
    ),
    ("api.llama.fi/summary/fees/solana", {"dataType": "dailyFees"}),
    ("stablecoins.llama.fi/stablecoincharts/Solana", {}),
    ("api.llama.fi/v2/historicalChainTvl/Solana", {}),
)


def chain(client: DefiLlama) -> None:
    for path, params in CHAIN_SERIES:
        client.get(path, params)
