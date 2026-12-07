#!/usr/bin/env python3
"""Diagnostics behind docs/analysis-plan.md: how far the published metrics can be trusted.

    uv run python scripts/diagnose_metrics.py                 # DATABASE_URL from .env
    DATABASE_URL=... uv run python scripts/diagnose_metrics.py  # e.g. the Neon direct URL

Read-only. Prints:
  1. coverage and mNAV range per company
  2. risk score (v1) and its components against the next 20 sessions
     (return, max drawdown, return in excess of beta x SOL), Spearman, pooled core companies
  3. balance-sheet leverage: net claims / SOL value and the SOL price that covers them
  4. future dilution by market-cap mNAV bucket (issuance follows a premium)
  5. AR(1) half-life of log mNAV, and the spread of the 60-session beta
  6. SEC XBRL crypto-asset tags available per company (cost basis, units, restricted SOL)
  7. DFDVx weekend move against DFDV's Monday open gap
  8. purchase prices against SOL over the buying window

Windows overlap and the four core companies share one SOL regime, so section 2 is a sign
check, not a test. The effective sample is far smaller than the row counts.
"""

from __future__ import annotations

import itertools
import json
import os
from decimal import Decimal

import numpy as np
import pandas as pd
import psycopg

from datrisk import settings

DFDVX_POOL = "BtTEuKWDnujPVUmYe9uhcp7sH9fq1H4enYnDbWdompX6"
H = 20  # forward window, sessions


def section(title: str) -> None:
    print(f"\n== {title}")


def load(conn: psycopg.Connection) -> dict[str, pd.DataFrame]:
    q = {
        "f": """SELECT f.*, r.risk_score, r.score_cushion, r.score_leverage, r.score_mnav,
                       r.score_dilution, r.score_forecast, c.cohort
                FROM mart.features_daily f
                JOIN core.companies c USING (entity_id)
                LEFT JOIN mart.risk_daily r USING (entity_id, session_date)
                WHERE f.holdings > 0
                ORDER BY f.ticker, f.session_date""",
        "eq": """SELECT session_date, open::float8 AS open, close::float8 AS close
                 FROM core.equity_prices_daily WHERE ticker = 'DFDV' ORDER BY session_date""",
        "hx": f"""SELECT ts, c::float8 AS c, volume_usd::float8 AS v FROM core.onchain_ohlcv
                  WHERE pool_address = '{DFDVX_POOL}' AND timeframe = 'hour' ORDER BY ts""",
        "tx": """SELECT co.ticker, t.tx_date, t.type, t.holding_net_change::float8 AS q,
                        t.avg_entry_usd::float8 AS px
                 FROM core.treasury_transactions t JOIN core.companies co USING (entity_id)
                 ORDER BY 1, 2""",
        "sol": """SELECT source_ts::date AS d, price_usd::float8 AS p FROM core.coin_prices
                  WHERE coin_id = 'solana' AND series = 'daily' ORDER BY 1""",
    }
    out = {}
    for k, sql in q.items():
        with conn.cursor() as cur:
            cur.execute(sql)
            out[k] = pd.DataFrame(cur.fetchall(), columns=[d.name for d in cur.description])
    f = out["f"]
    for col in f.columns:  # numeric columns arrive as Decimal
        first = f[col].dropna().head(1)
        if len(first) and isinstance(first.iloc[0], Decimal):
            f[col] = f[col].astype(float)
    return out


def coverage(f: pd.DataFrame) -> None:
    section("coverage and mNAV (EV) per company")
    g = f.groupby("ticker").agg(
        first=("session_date", "min"),
        sessions=("session_date", "size"),
        mnav_rows=("mnav", "count"),
        mnav_min=("mnav", "min"),
        mnav_median=("mnav", "median"),
        mnav_max=("mnav", "max"),
        share_below_1=("mnav", lambda s: (s.dropna() < 1).mean()),
    )
    print(g.round(2).to_string())


def forward(f: pd.DataFrame) -> pd.DataFrame:
    parts = []
    for _, g in f[f.cohort == "core"].groupby("ticker"):
        g = g.sort_values("session_date").reset_index(drop=True)
        px, sol = g.close.to_numpy(), g.sol_usclose.to_numpy()
        n = len(g)
        ret, dd, sret = (np.full(n, np.nan) for _ in range(3))
        for i in range(n - H):
            w = px[i : i + H + 1]
            ret[i] = w[-1] / w[0] - 1
            dd[i] = (w / np.maximum.accumulate(w)).min() - 1
            sret[i] = sol[i + H] / sol[i] - 1
        g["fwd_ret"], g["fwd_maxdd"] = ret, dd
        g["fwd_excess"] = ret - g.beta_60 * sret
        g["fwd_dilution_63"] = g.dilution_63.shift(-63)
        parts.append(g)
    return pd.concat(parts)


def score_check(c: pd.DataFrame) -> None:
    section(f"risk score v1 against the next {H} sessions (Spearman, pooled core)")
    print("fwd_maxdd is negative; a useful risk measure correlates NEGATIVELY with it.")
    cols = ["risk_score", "score_cushion", "score_leverage", "score_mnav", "score_dilution",
            "score_forecast", "mnav", "mnav_mcap", "cost_cushion", "beta_60", "sps_change_63"]  # fmt: skip
    rows = []
    for col in cols:
        d = c[[col, "fwd_ret", "fwd_maxdd", "fwd_excess"]].dropna()
        if len(d) < 30:
            rows.append((col, len(d), None, None, None))
            continue
        rows.append((col, len(d), *(d[col].corr(d[y], method="spearman") for y in
                                     ("fwd_ret", "fwd_maxdd", "fwd_excess"))))  # fmt: skip
    print(
        pd.DataFrame(rows, columns=["x", "n", "vs_ret", "vs_maxdd", "vs_excess"])
        .round(3)
        .to_string(index=False)
    )
    print("per company, risk_score vs fwd_maxdd:")
    for t, g in c.groupby("ticker"):
        d = g[["risk_score", "fwd_maxdd"]].dropna()
        print(f"  {t} n={len(d)} rho={d.risk_score.corr(d.fwd_maxdd, method='spearman'):.3f}")


def leverage(f: pd.DataFrame) -> None:
    section("balance-sheet leverage (latest session)")
    f = f.copy()
    f["net_claims"] = f.debt.fillna(0) + f.preferred.fillna(0) - f.cash.fillna(0)
    f["ltv"] = f.net_claims / f.nav
    f["cover_sol_px"] = f.net_claims / f.holdings
    f["ev_over_mcap"] = f.ev / f.market_cap
    last = f.sort_values("session_date").groupby("ticker").tail(1)
    cols = ["ticker", "session_date", "sol_usclose", "net_claims", "ltv", "cover_sol_px", "mnav", "mnav_mcap",
            "ev_over_mcap", "beta_60"]  # fmt: skip
    print(last[cols].round(3).to_string(index=False))
    print("ev_over_mcap is the equity's elasticity to SOL if EV-mNAV stayed constant; compare with beta_60.")


def issuance(c: pd.DataFrame) -> None:
    section("dilution over the next 63 sessions by market-cap mNAV (pooled core)")
    b = pd.cut(c.mnav_mcap, [0, 0.8, 1.0, 1.5, 3, np.inf])
    print(c.groupby(b, observed=True).fwd_dilution_63.agg(["count", "median"]).round(3).to_string())


def dynamics(c: pd.DataFrame) -> None:
    section("log mNAV AR(1) half-life and 60-session beta spread (core)")
    for t, g in c.groupby("ticker"):
        x = np.log(g.mnav.where(g.mnav > 0)).dropna().to_numpy()
        phi = np.polyfit(x[:-1], x[1:], 1)[0] if len(x) > 40 else np.nan
        hl = np.log(0.5) / np.log(phi) if 0 < phi < 1 else np.inf
        b = g.beta_60.dropna()
        print(f"  {t}: phi={phi:.4f} half-life={hl:.1f} sessions | beta_60 min={b.min():.2f} "
              f"p10={b.quantile(.1):.2f} median={b.median():.2f} p90={b.quantile(.9):.2f} max={b.max():.2f}")  # fmt: skip


def xbrl_tags(conn: psycopg.Connection) -> None:
    section("SEC XBRL crypto-asset tags (companyfacts, latest stored payload)")
    ciks = {str(k).lstrip("0"): t for k, t in conn.execute(
        "SELECT cik, ticker FROM core.companies WHERE cik IS NOT NULL")}  # fmt: skip
    rows = conn.execute(
        """SELECT DISTINCT ON (endpoint) endpoint, payload FROM raw.responses
           WHERE source = 'sec' AND endpoint LIKE '%%companyfacts%%'
           ORDER BY endpoint, last_fetched_at DESC"""
    ).fetchall()
    for endpoint, payload in rows:
        cik = endpoint.split("CIK")[-1].split(".")[0].lstrip("0")
        hits = []
        for tags in payload.get("facts", {}).values():
            for tag, body in tags.items():
                if "Crypto" in tag or "DigitalAsset" in tag:
                    units = body.get("units", {})
                    last = max((x.get("end", "") for v in units.values() for x in v), default="")
                    hits.append(f"{tag}(n={sum(len(v) for v in units.values())}, last={last})")
        print(f"  {ciks.get(cik, cik)}: {', '.join(sorted(hits)) or 'none'}")


def weekend(eq: pd.DataFrame, hx: pd.DataFrame) -> None:
    section("DFDVx weekend move vs DFDV Monday open gap")
    eq = eq.assign(session_date=pd.to_datetime(eq.session_date)).set_index("session_date")
    hs = hx.assign(ts=pd.to_datetime(hx.ts, utc=True)).set_index("ts")
    rows = []
    days = list(eq.index)
    for prev, nxt in itertools.pairwise(days):
        if (nxt - prev).days < 3:
            continue
        close = (pd.Timestamp(prev.date(), tz="America/New_York") + pd.Timedelta(hours=16)).tz_convert("UTC")
        open_ = (
            pd.Timestamp(nxt.date(), tz="America/New_York") + pd.Timedelta(hours=9, minutes=30)
        ).tz_convert("UTC")
        a = hs.c[(hs.index <= close) & (hs.index > close - pd.Timedelta(hours=6))]
        b = hs.c[(hs.index < open_) & (hs.index > open_ - pd.Timedelta(hours=12))]
        if a.empty or b.empty:
            continue
        rows.append((np.log(b.iloc[-1] / a.iloc[-1]), np.log(eq.loc[nxt, "open"] / eq.loc[prev, "close"]),
                     np.log(eq.loc[nxt, "close"] / eq.loc[nxt, "open"])))  # fmt: skip
    w = pd.DataFrame(rows, columns=["weekend", "gap", "open_to_close"])
    if len(w) < 6:
        print(f"  only {len(w)} weekends with hourly candles")
        return
    print(f"  weekends={len(w)} corr(weekend, gap)={w.weekend.corr(w.gap):.3f} "
          f"sign hit={(np.sign(w.weekend) == np.sign(w.gap)).mean():.3f} "
          f"slope={np.polyfit(w.weekend, w.gap, 1)[0]:.3f} "
          f"corr(weekend, Monday open->close)={w.weekend.corr(w.open_to_close):.3f}")  # fmt: skip
    wk = hs[hs.index.dayofweek >= 5]
    print(f"  weekend hourly candles={len(wk)}, median volume per candle=${wk.v.median():.0f}")


def timing(tx: pd.DataFrame, sol: pd.DataFrame) -> None:
    section("purchase prices vs SOL (buys with a disclosed price)")
    s = sol.assign(d=pd.to_datetime(sol.d)).set_index("d").p
    rows = []
    for t, g in tx[(tx.type == "buy") & tx.px.notna() & (tx.q > 0)].groupby("ticker"):
        d = pd.to_datetime(g.tx_date)
        vwap = float((g.q * g.px).sum() / g.q.sum())
        twap = float(s[(s.index >= d.min()) & (s.index <= d.max())].mean())
        trail = float(np.average([s[:x].tail(30).mean() for x in d], weights=g.q))
        rows.append((t, len(g), vwap, twap, trail, vwap / trail - 1))
    cols = ["ticker", "buys", "buy_vwap", "sol_twap_window", "trailing30_at_buys", "vwap_vs_trailing30"]
    print(pd.DataFrame(rows, columns=cols).round(3).to_string(index=False))
    buys = tx[tx.type == "buy"].assign(priced=lambda d: d.px.notna())
    share = {t: round(float((g.q * g.priced).sum() / g.q.sum()), 2) for t, g in buys.groupby("ticker")}
    print(f"  share of bought SOL with a disclosed price: {share}")


def flags(f: pd.DataFrame) -> None:
    section("quality flags set (rows with SOL held)")
    counts: dict[str, int] = {}
    for fl in f["flags"].dropna():
        for k, v in (fl if isinstance(fl, dict) else json.loads(fl)).items():
            if v:
                counts[k] = counts.get(k, 0) + 1
    print(" ", dict(sorted(counts.items(), key=lambda kv: -kv[1])))


def main() -> None:
    pd.set_option("display.width", 200)
    with psycopg.connect(os.environ.get("DATABASE_URL") or settings.database_url()) as conn:
        d = load(conn)
        coverage(d["f"])
        c = forward(d["f"])
        score_check(c)
        leverage(d["f"])
        issuance(c)
        dynamics(c)
        xbrl_tags(conn)
    weekend(d["eq"], d["hx"])
    timing(d["tx"], d["sol"])
    flags(d["f"])


if __name__ == "__main__":
    main()
