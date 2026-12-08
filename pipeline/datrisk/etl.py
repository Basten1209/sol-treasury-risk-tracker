"""ETL: raw payloads -> core tables.

Parsers are pure functions from one stored payload (plus its endpoint, params
and fetch time) to rows for core tables. `apply_request` dispatches by source
and endpoint and upserts the rows; `run_etl` replays the requests of one run,
or of every run, so the core schema can be rebuilt from raw at any time.

Conventions (docs/coingecko-api-catalog.md): CoinGecko 0 or null for a missing
value becomes NULL (F3); snapshot tables use the request's fetch time, so every
fetch is a point in the history even when the payload did not change.
"""

from __future__ import annotations

import base64
import datetime as dt
import re
import struct
import sys
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

Rows = dict[str, list[dict[str, Any]]]

SEC_REPORT_FORMS = {"10-Q", "10-K", "10-Q/A", "10-K/A", "6-K", "6-K/A", "40-F", "20-F"}
STAKE_POOL_PROGRAMS = {
    "SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY",  # SanctumSpl (dfdvSOL, fwdSOL)
    "SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy",  # SPL Stake Pool
}
URL_DATE = re.compile(r"/(20\d\d)/(\d\d)/(\d\d)/")
ANNOUNCE_WINDOW_DAYS = 14
FIXED_LAG_WEEKDAYS = 10
B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


# ------------------------------------------------------------------ helpers


def nz(value: Any) -> Any:
    """CoinGecko uses 0 (and sometimes "") for missing values."""
    return None if value in (None, "", 0) else value


def from_ms(ts: float) -> dt.datetime:
    return dt.datetime.fromtimestamp(ts / 1000, dt.UTC)


def from_s(ts: float) -> dt.datetime:
    return dt.datetime.fromtimestamp(ts, dt.UTC)


def url_date(url: str | None) -> dt.date | None:
    m = URL_DATE.search(url or "")
    if not m:
        return None
    try:
        return dt.date(int(m[1]), int(m[2]), int(m[3]))
    except ValueError:
        return None


def add_weekdays(day: dt.date, n: int) -> dt.date:
    """Monday-Friday arithmetic. Exchange holidays are ignored (the as-of step uses XNYS)."""
    while n > 0:
        day += dt.timedelta(days=1)
        if day.weekday() < 5:
            n -= 1
    return day


def b58encode(b: bytes) -> str:
    n = int.from_bytes(b, "big")
    s = ""
    while n:
        n, r = divmod(n, 58)
        s = B58[r] + s
    return "1" * (len(b) - len(b.lstrip(b"\0"))) + s


def decode_stake_pool(data_b64: str) -> dict[str, Any] | None:
    """SPL Stake Pool account layout (shared by SanctumSpl)."""
    d = base64.b64decode(data_b64)
    if len(d) < 282 or d[0] != 1:  # account_type 1 = StakePool
        return None
    total, supply, epoch = struct.unpack_from("<QQQ", d, 258)
    return {
        "pool_mint": b58encode(d[162:194]),
        "total_lamports": total,
        "pool_token_supply": supply,
        "last_update_epoch": epoch,
    }


@dataclass
class Request:
    source: str
    endpoint: str
    params: dict[str, Any]
    payload: Any
    fetched_at: dt.datetime
    raw_id: str


class Context:
    """Company config the parsers need (FK targets, SEC tags by CIK)."""

    def __init__(self, conn: psycopg.Connection):
        rows = conn.execute("SELECT entity_id, cik, config FROM core.companies").fetchall()
        self.entities = {r[0] for r in rows}
        self.by_cik = {r[1]: r[2] for r in rows if r[1]}


# ------------------------------------------------------- CoinGecko: treasury


def parse_company_list(req: Request, m: re.Match, ctx: Context) -> Rows:
    rows = [
        {
            "coin_id": m["coin"],
            "cg_symbol": c["symbol"],
            "fetched_at": req.fetched_at,
            "name": c["name"],
            "country": c.get("country"),
            "total_holdings": c.get("total_holdings") or 0,
            "total_entry_value_usd": nz(c.get("total_entry_value_usd")),
            "total_current_value_usd": c.get("total_current_value_usd"),
            "pct_of_supply": c.get("percentage_of_total_supply"),
            "raw_id": req.raw_id,
        }
        for c in req.payload.get("companies") or []
    ]
    return {"core.treasury_company_snapshots": rows}


def parse_entity(req: Request, m: re.Match, ctx: Context) -> Rows:
    eid = m["entity"]
    if eid not in ctx.entities:
        return {}
    p = req.payload
    rows = [
        {
            "entity_id": eid,
            "coin_id": h["coin_id"],
            "fetched_at": req.fetched_at,
            "amount": h.get("amount") or 0,
            "amount_per_share": nz(h.get("amount_per_share")),
            "cg_m_nav": nz(p.get("m_nav")),
            "cg_nav_per_share": nz(p.get("total_asset_value_per_share_usd")),
            "avg_entry_usd": nz(h.get("average_entry_value_usd")),
            "current_value_usd": h.get("current_value_usd"),
            "unrealized_pnl": h.get("unrealized_pnl"),
            "raw_id": req.raw_id,
        }
        for h in p.get("holdings") or []
    ]
    return {"core.treasury_snapshots": rows}


def parse_transactions(req: Request, m: re.Match, ctx: Context) -> Rows:
    eid = m["entity"]
    if eid not in ctx.entities:
        return {}
    rows = []
    for t in req.payload.get("transactions") or []:
        url = t.get("source_url") or None
        announced = url_date(url)
        rows.append(
            {
                "entity_id": eid,
                "coin_id": t.get("coin_id") or "solana",
                "tx_date": from_ms(t["date"]).date(),
                "holding_balance": t["holding_balance"],
                "type": t["type"],
                "holding_net_change": t["holding_net_change"],
                "value_usd": nz(t.get("transaction_value_usd")),
                "avg_entry_usd": nz(t.get("average_entry_value_usd")),
                "source_url": url,
                "announced_date": announced,
                "announced_date_source": "source_url" if announced else None,
                "first_seen_at": req.fetched_at,
                "raw_id": req.raw_id,
            }
        )
    return {"core.treasury_transactions": rows}


# --------------------------------------------------------- CoinGecko: prices


def _chart_rows(coin: str, series: str, req: Request) -> Rows:
    p = req.payload
    caps = {int(t): v for t, v in p.get("market_caps") or []}
    vols = {int(t): v for t, v in p.get("total_volumes") or []}
    rows = [
        {
            "coin_id": coin,
            "series": series,
            "source_ts": from_ms(t),
            "price_usd": price,
            "market_cap_usd": nz(caps.get(int(t))),
            "volume_24h_usd": nz(vols.get(int(t))),
            "fetched_at": req.fetched_at,
            "raw_id": req.raw_id,
        }
        for t, price in p.get("prices") or []
        if price is not None
    ]
    return {"core.coin_prices": rows}


def parse_market_chart_range(req: Request, m: re.Match, ctx: Context) -> Rows:
    series = req.params.get("interval")
    return _chart_rows(m["coin"], series, req) if series in ("hourly", "daily") else {}


def parse_market_chart_recent(req: Request, m: re.Match, ctx: Context) -> Rows:
    # days=1 returns about 5-minute spacing; other `days` values are not collected.
    return _chart_rows(m["coin"], "5m", req) if str(req.params.get("days")) == "1" else {}


def parse_simple_price(req: Request, m: re.Match, ctx: Context) -> Rows:
    rows = [
        {
            "coin_id": coin,
            "series": "spot",
            "source_ts": from_s(v["last_updated_at"]),
            "price_usd": v["usd"],
            "market_cap_usd": nz(v.get("usd_market_cap")),
            "volume_24h_usd": nz(v.get("usd_24h_vol")),
            "fetched_at": req.fetched_at,
            "raw_id": req.raw_id,
        }
        for coin, v in req.payload.items()
        if v.get("usd") is not None and v.get("last_updated_at")
    ]
    return {"core.coin_prices": rows}


def parse_ohlc_range(req: Request, m: re.Match, ctx: Context) -> Rows:
    if req.params.get("interval") != "daily":
        return {}
    rows = [
        {
            # The timestamp is the candle close (catalog F15).
            "coin_id": m["coin"],
            "day": (from_ms(ts) - dt.timedelta(days=1)).date(),
            "open": o,
            "high": h,
            "low": low,
            "close": c,
            "raw_id": req.raw_id,
        }
        for ts, o, h, low, c in req.payload
    ]
    return {"core.coin_ohlc_daily": rows}


def parse_global(req: Request, m: re.Match, ctx: Context) -> Rows:
    d = req.payload["data"]
    fng = d.get("fear_and_greed_index") or {}
    row = {
        "fetched_at": req.fetched_at,
        "total_mcap_usd": (d.get("total_market_cap") or {}).get("usd"),
        "btc_dominance": (d.get("market_cap_percentage") or {}).get("btc"),
        "sol_dominance": (d.get("market_cap_percentage") or {}).get("sol"),
        "fear_greed_value": fng.get("value"),
        "fear_greed_label": fng.get("sentiment"),
        "raw_id": req.raw_id,
    }
    return {"core.market_snapshots": [row]}


def parse_onchain_ohlcv(req: Request, m: re.Match, ctx: Context) -> Rows:
    attrs = ((req.payload.get("data") or {}).get("attributes")) or {}
    token = req.params.get("token") or (((req.payload.get("meta") or {}).get("base")) or {}).get("address")
    if not token:
        return {}
    rows = [
        {
            "network": m["network"],
            "pool_address": m["pool"],
            "token_mint": token,
            "timeframe": m["tf"],
            "ts": from_s(ts),
            "o": o,
            "h": h,
            "l": low,
            "c": c,
            "volume_usd": v,
            "raw_id": req.raw_id,
        }
        for ts, o, h, low, c, v in attrs.get("ohlcv_list") or []
    ]
    return {"core.onchain_ohlcv": rows}


# ---------------------------------------------------------------------- SEC


# Instant crypto-asset facts kept per quarter end (ASU 2023-08 disclosures; docs/analysis-plan.md B).
CRYPTO_TAGS = (
    "CryptoAssetCost",
    "CryptoAssetCostRestricted",
    "CryptoAssetFairValue",
    "CryptoAssetFairValueRestricted",
    "CryptoAssetFairValueNoncurrent",
    "CryptoAssetNumberOfUnits",
    "CryptoAssetNumberOfRestrictedUnits",
)


# Balance-sheet line items that are debt or preferred-like claims. A fact under one of these that
# the company's config neither sums nor ignores is kept on the row (xbrl_tags._other), and the
# build's quality gate warns when it is material: companies rename tags between filings, and a tag
# the config misses silently drops that claim from EV (UPXI's convertible notes, 2025-11 to 2026-11).
CLAIM_TAGS = frozenset({
    "ConvertibleNotesPayable", "ConvertibleNotesPayableCurrent", "ConvertibleLongTermNotesPayable",
    "ConvertibleDebt", "ConvertibleDebtCurrent", "ConvertibleDebtNoncurrent", "ConvertibleSubordinatedDebt",
    "LongTermDebt", "LongTermDebtCurrent", "LongTermDebtNoncurrent", "DebtCurrent",
    "DebtLongtermAndShorttermCombinedAmount", "OtherLongTermDebt", "OtherLongTermDebtNoncurrent",
    "NotesPayable", "NotesPayableCurrent", "LongTermNotesPayable", "OtherNotesPayable",
    "NotesPayableRelatedPartiesClassifiedCurrent", "NotesPayableRelatedPartiesNoncurrent",
    "ShortTermBorrowings", "LoansPayable", "LoansPayableCurrent", "LongTermLoansPayable",
    "LineOfCredit", "LinesOfCreditCurrent", "LongTermLineOfCredit",
    "SecuredDebt", "SecuredDebtCurrent", "SecuredLongTermDebt",
    "UnsecuredDebt", "UnsecuredDebtCurrent", "UnsecuredLongTermDebt", "SeniorNotes", "SeniorLongTermNotes",
    "TemporaryEquityCarryingAmountAttributableToParent",
    "TemporaryEquityCarryingAmountIncludingPortionAttributableToNoncontrollingInterests",
    "RedeemableNoncontrollingInterestEquityPreferredCarryingAmount",
})  # fmt: skip


def _first_reports(units: dict[str, list[dict]], unit: str) -> dict[str, dict]:
    """Per balance-sheet date, the fact from the earliest filing that reported it."""
    out: dict[str, dict] = {}
    for f in units.get(unit, []):
        if "start" in f or f.get("form") not in SEC_REPORT_FORMS:
            continue
        cur = out.get(f["end"])
        if cur is None or f["filed"] < cur["filed"]:
            out[f["end"]] = f
    return out


def tag_groups(tags: list) -> list[list[str]]:
    """A config entry is one XBRL tag, or a list of alternative tags for the same line item in
    order of preference: the first one the filing reports is used, never their sum."""
    return [[t] if isinstance(t, str) else list(t) for t in tags]


def _filing_url(cik: str, accn: str) -> str:
    return f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{accn.replace('-', '')}/"


def parse_companyfacts(req: Request, m: re.Match, ctx: Context) -> Rows:
    cik = m["cik"]
    cfg = ctx.by_cik.get(cik)
    if not cfg:
        return {}
    facts = req.payload.get("facts") or {}
    bs = cfg["balance_sheet"]
    ns = facts.get(bs["taxonomy"]) or {}
    groups = {k: tag_groups(bs[f"{k}_tags"]) for k in ("debt", "preferred", "cash")}
    configured = {t for gs in groups.values() for g in gs for t in g}

    def reports(tag: str) -> dict[str, dict]:
        return _first_reports((ns.get(tag) or {}).get("units") or {}, bs["currency"])

    per_tag = {tag: reports(tag) for tag in configured}
    others = {
        tag: reports(tag) for tag in CLAIM_TAGS - configured - set(bs.get("ignore_tags") or []) if tag in ns
    }
    ends = sorted(set().union(*per_tag.values())) if per_tag else []
    bs_rows = []
    for end in ends:
        # The row is the balance sheet as first filed: the earliest report of any configured tag for
        # this date, and only the facts in that filing. A later filing that restates the date under
        # another tag (as a prior-period comparative) neither changes the row nor delays it.
        found = [f for tag in configured if (f := per_tag[tag].get(end))]
        first = min(found, key=lambda f: f["filed"])
        tags_json: dict[str, Any] = {}

        def value(
            group: list[str], first: dict = first, end: str = end, tags_json: dict = tags_json
        ) -> float:
            # A line with no fact in that filing counts as 0 (the instrument did not exist yet,
            # e.g. DFDV before its 2025 convertible notes); xbrl_tags keeps the null visible.
            hits = {t: f["val"] for t in group if (f := per_tag[t].get(end)) and f["filed"] == first["filed"]}
            if not hits:
                tags_json[group[0]] = None
                return 0.0
            tag = next(iter(hits))  # alternatives are listed in order of preference
            tags_json[tag] = hits[tag]
            return hits[tag]

        debt = [(g, value(g)) for g in groups["debt"]]
        preferred = sum(value(g) for g in groups["preferred"])
        cash = sum(value(g) for g in groups["cash"])
        if groups["cash"] and not any(tags_json.get(t) is not None for g in groups["cash"] for t in g):
            # A balance sheet always reports cash. A date with debt facts and no cash fact is not a
            # balance-sheet date (a subsequent event disclosed in a note): it must not become the
            # latest balance sheet with cash counted as 0.
            continue
        other = {
            tag: f["val"]
            for tag, rep in sorted(others.items())
            if (f := rep.get(end)) and f["filed"] == first["filed"] and f["val"]
        }
        if other:
            tags_json["_other"] = other
        bs_rows.append(
            {
                "ticker": cfg["ticker"],
                "as_of": dt.date.fromisoformat(end),
                "source": "sec",
                "currency": bs["currency"],
                "debt_total": sum(v for _, v in debt),
                "debt_convertible": sum(v for g, v in debt if any("Convertible" in t for t in g)),
                "preferred": preferred,
                "cash": cash,
                "xbrl_tags": Jsonb(tags_json),
                "filed_at": dt.date.fromisoformat(first["filed"]),
                "source_url": _filing_url(cik, first["accn"]),
                "raw_id": req.raw_id,
            }
        )
    shares = ((facts.get("dei") or {}).get("EntityCommonStockSharesOutstanding") or {}).get("units") or {}
    share_rows = [
        {
            "ticker": cfg["ticker"],
            "as_of": dt.date.fromisoformat(end),
            "source": "sec",
            "shares": f["val"],
            "filed_at": dt.date.fromisoformat(f["filed"]),
            "source_url": _filing_url(cik, f["accn"]),
            "raw_id": req.raw_id,
        }
        for end, f in _first_reports(shares, "shares").items()
        if f["val"] > 0
    ]
    crypto_rows = [
        {
            "ticker": cfg["ticker"],
            "source": "sec",
            "tag": tag,
            "unit": unit,
            "period_end": dt.date.fromisoformat(end),
            "value": f["val"],
            "form": f["form"],
            "filed_at": dt.date.fromisoformat(f["filed"]),
            "source_url": _filing_url(cik, f["accn"]),
            "note": None,
            "raw_id": req.raw_id,
        }
        for tag in CRYPTO_TAGS
        for unit in ((facts.get("us-gaap") or {}).get(tag) or {}).get("units") or {}
        for end, f in _first_reports(facts["us-gaap"][tag]["units"], unit).items()
    ]
    return {
        "core.balance_sheet": bs_rows,
        "core.shares_outstanding": share_rows,
        "core.crypto_asset_facts": crypto_rows,
    }


# ----------------------------------------------------------------- yfinance


def _scale(x: float | None, factor: float) -> float | None:
    return None if x is None else x * factor


def parse_yf_history(req: Request, m: re.Match, ctx: Context) -> Rows:
    """Undo later splits so prices and volume are as traded (migration 002).

    The provider adjusts every row for all splits up to the fetch date. Walking
    backwards from the newest row, each row is multiplied by the product of the
    split ratios that happened after it.
    """
    ticker = req.params["ticker"]
    rows = []
    factor = 1.0  # product of split ratios after the current row
    for r in sorted(req.payload, key=lambda r: r["date"], reverse=True):
        ratio = r.get("stock_splits") or 1.0
        if r.get("close") is not None:
            rows.append(
                {
                    "ticker": ticker,
                    "session_date": dt.date.fromisoformat(r["date"]),
                    "open": _scale(r["open"], factor),
                    "high": _scale(r["high"], factor),
                    "low": _scale(r["low"], factor),
                    "close": _scale(r["close"], factor),
                    "split_ratio": ratio,
                    "adj_close": r.get("adj_close"),
                    "volume": None if r["volume"] is None else r["volume"] / factor,
                    "source": "yfinance",
                    "fetched_at": req.fetched_at,
                    "raw_id": req.raw_id,
                }
            )
        factor *= ratio  # applies to rows before the split date
    rows.reverse()
    return {"core.equity_prices_daily": rows}


def parse_yf_shares_history(req: Request, m: re.Match, ctx: Context) -> Rows:
    rows = [
        {
            "ticker": req.params["ticker"],
            "as_of": dt.date.fromisoformat(r["date"]),
            "source": "yfinance",
            "shares": r["shares"],
            "filed_at": None,
            "source_url": None,
            "raw_id": req.raw_id,
        }
        for r in req.payload
    ]
    return {"core.shares_outstanding": rows}


def parse_yf_info(req: Request, m: re.Match, ctx: Context) -> Rows:
    ticker = req.params["ticker"]
    p = req.payload
    out: Rows = {
        "core.shares_outstanding": [
            {
                "ticker": ticker,
                "as_of": req.fetched_at.date(),
                "source": "yfinance",
                "shares": p["sharesOutstanding"],
                "filed_at": None,
                "source_url": None,
                "raw_id": req.raw_id,
            }
        ]
    }
    if p.get("totalDebt") is not None or p.get("totalCash") is not None:
        quarter = p.get("mostRecentQuarter")
        out["core.balance_sheet"] = [
            {
                "ticker": ticker,
                "as_of": from_s(quarter).date() if quarter else req.fetched_at.date(),
                "source": "yfinance",
                "currency": p.get("financialCurrency") or p.get("currency") or "USD",
                "debt_total": p.get("totalDebt"),
                "debt_convertible": None,
                "preferred": None,
                "cash": p.get("totalCash"),
                "xbrl_tags": None,
                "filed_at": None,
                "source_url": None,
                "raw_id": req.raw_id,
            }
        ]
    return out


# ------------------------------------------------------------- Solana RPC


def parse_stake_pools(req: Request, m: re.Match, ctx: Context) -> Rows:
    args = req.params.get("params") or []
    if len(args) < 2 or (args[1] or {}).get("encoding") != "base64":
        return {}
    rows = []
    slot = req.payload["context"]["slot"]
    for address, acc in zip(args[0], req.payload.get("value") or [], strict=False):
        if not acc or acc.get("owner") not in STAKE_POOL_PROGRAMS:
            continue
        pool = decode_stake_pool(acc["data"][0])
        if not pool or pool["pool_token_supply"] == 0:
            continue
        rows.append(
            {
                "lst_mint": pool["pool_mint"],
                "slot": slot,
                "stake_pool": address,
                "epoch": pool["last_update_epoch"],
                "total_lamports": pool["total_lamports"],
                "pool_token_supply": pool["pool_token_supply"],
                "observed_at": req.fetched_at,
                "raw_id": req.raw_id,
            }
        )
    return {"core.lst_exchange_rates": rows}


# ----------------------------------------------------------- DefiLlama


def _chain_rows(chain: str, metric: str, points: list[tuple[Any, Any]], req: Request) -> Rows:
    """Daily (UTC) values; the day still in progress at fetch time is dropped."""
    today = req.fetched_at.astimezone(dt.UTC).date()
    rows = []
    for ts, value in points:
        day = from_s(float(ts)).date()
        if day >= today or value is None:
            continue
        rows.append(
            {
                "chain": chain.lower(),
                "metric": metric,
                "day": day,
                "value": float(value),
                "available_at": dt.datetime.combine(day + dt.timedelta(days=1), dt.time(), dt.UTC),
                "raw_id": req.raw_id,
            }
        )
    return {"core.chain_metrics_daily": rows}


def parse_llama_chart(metric: str) -> Callable[[Request, re.Match, Context], Rows]:
    """Endpoints that return {"totalDataChart": [[unix seconds, value], ...]}."""

    def parse(req: Request, m: re.Match, ctx: Context) -> Rows:
        return _chain_rows(m["chain"], metric, req.payload.get("totalDataChart") or [], req)

    return parse


def parse_llama_tvl(req: Request, m: re.Match, ctx: Context) -> Rows:
    return _chain_rows(m["chain"], "tvl_usd", [(p["date"], p.get("tvl")) for p in req.payload], req)


def parse_llama_stablecoins(req: Request, m: re.Match, ctx: Context) -> Rows:
    """Sum over pegs (USD, EUR, ...) of the circulating supply valued in USD."""
    points = [(p["date"], sum((p.get("totalCirculatingUSD") or {}).values()) or None) for p in req.payload]
    return _chain_rows(m["chain"], "stablecoins_usd", points, req)


# --------------------------------------------------------------- dispatch

Parser = Callable[[Request, re.Match, Context], Rows]
HANDLERS: list[tuple[str, re.Pattern, Parser]] = [
    ("coingecko", re.compile(r"^/companies/public_treasury/(?P<coin>[a-z0-9-]+)$"), parse_company_list),
    ("coingecko", re.compile(r"^/public_treasury/(?P<entity>[a-z0-9-]+)$"), parse_entity),
    (
        "coingecko",
        re.compile(r"^/public_treasury/(?P<entity>[a-z0-9-]+)/transaction_history$"),
        parse_transactions,
    ),
    ("coingecko", re.compile(r"^/coins/(?P<coin>[a-z0-9-]+)/market_chart/range$"), parse_market_chart_range),
    ("coingecko", re.compile(r"^/coins/(?P<coin>[a-z0-9-]+)/market_chart$"), parse_market_chart_recent),
    ("coingecko", re.compile(r"^/simple/price$"), parse_simple_price),
    ("coingecko", re.compile(r"^/coins/(?P<coin>[a-z0-9-]+)/ohlc/range$"), parse_ohlc_range),
    ("coingecko", re.compile(r"^/global$"), parse_global),
    (
        "coingecko",
        re.compile(
            r"^/onchain/networks/(?P<network>[a-z0-9-]+)/pools/(?P<pool>\w+)/ohlcv/(?P<tf>second|minute|hour|day)$"
        ),
        parse_onchain_ohlcv,
    ),
    (
        "sec",
        re.compile(r"^data\.sec\.gov/api/xbrl/companyfacts/CIK(?P<cik>\d{10})\.json$"),
        parse_companyfacts,
    ),
    ("yfinance", re.compile(r"^history$"), parse_yf_history),
    ("yfinance", re.compile(r"^info$"), parse_yf_info),
    ("yfinance", re.compile(r"^shares_history$"), parse_yf_shares_history),
    ("solana_rpc", re.compile(r"^getMultipleAccounts$"), parse_stake_pools),
    (
        "defillama",
        re.compile(r"^api\.llama\.fi/overview/dexs/(?P<chain>\w+)$"),
        parse_llama_chart("dex_volume_usd"),
    ),
    (
        "defillama",
        re.compile(r"^api\.llama\.fi/summary/fees/(?P<chain>\w+)$"),
        parse_llama_chart("chain_fees_usd"),
    ),
    (
        "defillama",
        re.compile(r"^stablecoins\.llama\.fi/stablecoincharts/(?P<chain>\w+)$"),
        parse_llama_stablecoins,
    ),
    ("defillama", re.compile(r"^api\.llama\.fi/v2/historicalChainTvl/(?P<chain>\w+)$"), parse_llama_tvl),
]

CONFLICT_KEYS = {
    "core.treasury_company_snapshots": ("coin_id", "cg_symbol", "fetched_at"),
    "core.treasury_snapshots": ("entity_id", "coin_id", "fetched_at"),
    "core.treasury_transactions": ("entity_id", "coin_id", "tx_date", "holding_balance"),
    "core.equity_prices_daily": ("ticker", "session_date"),
    "core.shares_outstanding": ("ticker", "as_of", "source"),
    "core.balance_sheet": ("ticker", "as_of", "source"),
    "core.crypto_asset_facts": ("ticker", "source", "tag", "unit", "period_end"),
    "core.coin_prices": ("coin_id", "series", "source_ts"),
    "core.coin_ohlc_daily": ("coin_id", "day"),
    "core.onchain_ohlcv": ("network", "pool_address", "token_mint", "timeframe", "ts"),
    "core.market_snapshots": ("fetched_at",),
    "core.lst_exchange_rates": ("lst_mint", "slot"),
    "core.chain_metrics_daily": ("chain", "metric", "day"),
}
# A URL-derived announcement date is never replaced by a NULL from a later payload.
CUSTOM_SET = {
    "core.treasury_transactions": {
        "announced_date": "COALESCE(EXCLUDED.announced_date, t.announced_date)",
        "announced_date_source": (
            "CASE WHEN EXCLUDED.announced_date IS NOT NULL THEN EXCLUDED.announced_date_source "
            "ELSE t.announced_date_source END"
        ),
        # the earliest fetch that returned the row, whatever order payloads are replayed in
        "first_seen_at": "LEAST(t.first_seen_at, EXCLUDED.first_seen_at)",
    }
}


def parse(req: Request, ctx: Context) -> Rows | None:
    """Rows for a stored request, or None when no parser handles it (raw only)."""
    for source, pattern, parser in HANDLERS:
        if source == req.source and (m := pattern.match(req.endpoint)):
            return parser(req, m, ctx)
    return None


def upsert(conn: psycopg.Connection, table: str, rows: list[dict[str, Any]]) -> int:
    if not rows:
        return 0
    cols = list(rows[0])
    keys = CONFLICT_KEYS[table]
    custom = CUSTOM_SET.get(table, {})
    sets = ", ".join(f"{c} = {custom.get(c, f'EXCLUDED.{c}')}" for c in cols if c not in keys)
    sql = (
        f"INSERT INTO {table} AS t ({', '.join(cols)}) VALUES ({', '.join(['%s'] * len(cols))}) "
        f"ON CONFLICT ({', '.join(keys)}) DO UPDATE SET {sets}"
    )
    with conn.cursor() as cur:
        cur.executemany(sql, [tuple(r[c] for c in cols) for r in rows])
    return len(rows)


# Tables a companyfacts payload fully determines for one company: (table, key columns besides ticker).
SEC_OWNED = {
    "core.balance_sheet": ("as_of",),
    "core.shares_outstanding": ("as_of",),
    "core.crypto_asset_facts": ("tag", "unit", "period_end"),
}


def prune_sec_rows(conn: psycopg.Connection, table: str, rows: list[dict[str, Any]]) -> None:
    """Delete the SEC rows of the payload's company that the payload no longer yields. companyfacts
    is the company's whole filing history, so a row missing from the parse is one a filing withdrew
    or the parser stopped producing (a date that is not a balance sheet); an upsert alone would
    leave it behind for good."""
    if not rows:
        return
    keys = SEC_OWNED[table]
    keep = [tuple(r[k] for k in keys) for r in rows]
    placeholders = ", ".join(["(" + ", ".join(["%s"] * len(keys)) + ")"] * len(keep))
    conn.execute(
        f"DELETE FROM {table} WHERE ticker = %s AND source = 'sec' AND ({', '.join(keys)}) NOT IN ({placeholders})",
        (rows[0]["ticker"], *[v for k in keep for v in k]),
    )


def apply_request(conn: psycopg.Connection, req: Request, ctx: Context) -> dict[str, int] | None:
    rows = parse(req, ctx)
    if rows is None:
        return None
    with conn.transaction():
        counts = {table: upsert(conn, table, rs) for table, rs in rows.items()}
        if "companyfacts" in req.endpoint:
            for table in SEC_OWNED:
                prune_sec_rows(conn, table, rows.get(table) or [])
        return counts


# ------------------------------------------------------------- post steps


def derive_unattributed(conn: psycopg.Connection) -> int:
    """Balance change not explained by holding_net_change (catalog F6)."""
    cur = conn.execute(
        """
        WITH o AS (
            SELECT entity_id, coin_id, tx_date, holding_balance,
                   holding_balance - (COALESCE(lag(holding_balance) OVER w, 0) + holding_net_change) AS ua
            FROM core.treasury_transactions
            WINDOW w AS (PARTITION BY entity_id, coin_id ORDER BY tx_date, holding_balance)
        )
        UPDATE core.treasury_transactions t SET unattributed_change = o.ua
        FROM o
        WHERE (t.entity_id, t.coin_id, t.tx_date, t.holding_balance)
              = (o.entity_id, o.coin_id, o.tx_date, o.holding_balance)
          AND t.unattributed_change IS DISTINCT FROM o.ua
        """
    )
    return cur.rowcount


ACCESSION = re.compile(r"/(\d{18})/")
MAX_REPORT_LAG_DAYS = 120  # a 10-K is due within 90 days of the year end, 105 with an extension


def is_quarter_end(day: dt.date) -> bool:
    return day.month in (3, 6, 9, 12) and (day + dt.timedelta(days=1)).day == 1


def announcement(
    tx_date: dt.date,
    balance: float,
    url: str | None,
    filings: dict[str, tuple[str, dt.date]],
    event_dates: list[dt.date],
    unit_reports: list[tuple[dt.date, float, dt.date]],
) -> tuple[dt.date, str]:
    """When the market could know a transaction that has no date in its source URL (plan 5.6).

    filings: accession number (18 digits) -> (form, filing date); event_dates: sorted filing dates
    of the company's announcement forms (8-K/6-K); unit_reports: (period end, SOL count, filing date)
    from 10-Q/10-K XBRL. Most specific rule first:

    1. periodic_report: the "transaction" is the balance a report gives for a quarter end. Either
       its balance equals the SOL count a 10-Q/10-K gives for that date, or it is dated at a quarter
       end and its URL is an SEC filing. Known when that document was filed, not at the period end.
    2. sec_filing: the first 8-K/6-K filed within 14 days of the transaction (a purchase announced at
       the time, even when the URL cites a later 10-Q); failing that, the SEC filing its URL names.
    3. fixed_lag: the transaction date plus 10 weekdays.
    """
    acc = ACCESSION.search(url or "")
    cited = filings.get(acc.group(1)) if acc else None
    periodic = [
        filed
        for end, units, filed in unit_reports
        # the report for that period, not a comparative in a filing a year later
        if balance
        and end == tx_date
        and abs(units / balance - 1) < 1e-4
        and (filed - end).days <= MAX_REPORT_LAG_DAYS
    ]
    if cited and cited[1] >= tx_date and is_quarter_end(tx_date):
        periodic.append(cited[1])
    if periodic:
        return min(periodic), "periodic_report"
    window = tx_date + dt.timedelta(days=ANNOUNCE_WINDOW_DAYS)
    hit = next((d for d in event_dates if tx_date <= d <= window), None)
    if hit:
        return hit, "sec_filing"
    if cited and cited[1] >= tx_date:
        return cited[1], "sec_filing"
    return add_weekdays(tx_date, FIXED_LAG_WEEKDAYS), "fixed_lag"


def derive_announcements(conn: psycopg.Connection) -> dict[str, int]:
    """Announcement dates for transactions without one from source_url: see `announcement`."""
    rows = conn.execute(
        """
        SELECT t.entity_id, t.coin_id, t.tx_date, t.holding_balance, c.cik, c.ticker,
               c.config->'announcement_forms', t.announced_date, t.announced_date_source, t.source_url
        FROM core.treasury_transactions t JOIN core.companies c USING (entity_id)
        WHERE t.announced_date_source IS NULL
           OR t.announced_date_source IN ('sec_filing', 'periodic_report', 'fixed_lag')
        """
    ).fetchall()
    units: dict[str, list[tuple[dt.date, float, dt.date]]] = {}
    for ticker, end, value, filed in conn.execute(
        """SELECT ticker, period_end, value, filed_at FROM core.crypto_asset_facts
           WHERE source = 'sec' AND tag = 'CryptoAssetNumberOfUnits' AND unit !~* '(usd|usdc|usdt)'"""
    ).fetchall():
        units.setdefault(ticker, []).append((end, float(value), filed))
    filings: dict[str, dict[str, tuple[str, dt.date]]] = {}
    counts = {"periodic_report": 0, "sec_filing": 0, "fixed_lag": 0}
    with conn.transaction():
        for eid, coin, tx_date, balance, cik, ticker, forms, old_date, old_source, url in rows:
            forms = tuple(forms or ["8-K"])
            if cik not in filings:
                filings[cik] = _filings(conn, cik) if cik else {}
            events = sorted(
                d for f, d in filings[cik].values() if f in forms or f.removesuffix("/A") in forms
            )
            new = announcement(tx_date, float(balance), url, filings[cik], events, units.get(ticker, []))
            counts[new[1]] += 1
            if (old_date, old_source) != new:
                conn.execute(
                    """UPDATE core.treasury_transactions SET announced_date = %s, announced_date_source = %s
                       WHERE entity_id = %s AND coin_id = %s AND tx_date = %s AND holding_balance = %s""",
                    (*new, eid, coin, tx_date, balance),
                )
    return counts


def _filings(conn: psycopg.Connection, cik: str) -> dict[str, tuple[str, dt.date]]:
    """Accession number without dashes -> (form, filing date), from the latest submissions payload."""
    row = conn.execute(
        """SELECT payload FROM raw.responses WHERE source = 'sec' AND endpoint = %s
           ORDER BY last_fetched_at DESC LIMIT 1""",
        (f"data.sec.gov/submissions/CIK{cik}.json",),
    ).fetchone()
    if not row:
        return {}
    recent = row[0].get("filings", {}).get("recent", {})
    forms, dates = recent.get("form", []), recent.get("filingDate", [])
    accns = recent.get("accessionNumber") or [f"#{i}" for i in range(len(forms))]
    return {
        a.replace("-", ""): (f, dt.date.fromisoformat(d))
        for a, f, d in zip(accns, forms, dates, strict=False)
    }


# -------------------------------------------------------------------- driver


def run_etl(conn: psycopg.Connection, run_id: Any = None) -> dict[str, int]:
    """Apply every stored request of one run (or all runs, oldest first) to core tables."""
    ctx = Context(conn)
    where = "AND r.run_id = %s" if run_id else ""
    requests = conn.execute(
        f"""SELECT r.source, r.endpoint, r.params, r.fetched_at, r.raw_id
            FROM ops.requests r WHERE r.raw_id IS NOT NULL {where}
            ORDER BY r.fetched_at, r.run_id, r.request_no""",
        (run_id,) if run_id else (),
    ).fetchall()
    totals: dict[str, int] = {"requests": len(requests), "raw_only": 0, "failed": 0}
    payloads: dict[str, Any] = {}
    for source, endpoint, params, fetched_at, rid in requests:
        if rid not in payloads:
            payloads = {
                rid: conn.execute("SELECT payload FROM raw.responses WHERE raw_id = %s", (rid,)).fetchone()[0]
            }
        try:
            counts = apply_request(
                conn, Request(source, endpoint, params, payloads[rid], fetched_at, rid), ctx
            )
        except Exception as e:  # noqa: BLE001 - any payload in an unexpected shape, whatever it raises
            # one payload in an unexpected shape must not keep the rest of the run out of core:
            # the request rolls back on its own (apply_request) and the caller reports the count
            totals["failed"] += 1
            print(f"[etl] {source} {endpoint}: {type(e).__name__}: {e}", file=sys.stderr, flush=True)
            continue
        if counts is None:
            totals["raw_only"] += 1
            continue
        for table, n in counts.items():
            totals[table] = totals.get(table, 0) + n
    totals["unattributed_updated"] = derive_unattributed(conn)
    for k, v in derive_announcements(conn).items():
        totals[f"announced_{k}"] = v
    return totals
