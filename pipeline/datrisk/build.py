"""`datrisk build`: as-of timestamps, mart metrics and risk scores, quality gate, publish.

Everything from the as-of updates to the ops.builds 'published' row commits in one
transaction (plan 10.2). If a fatal check fails the transaction rolls back, so the
dashboard keeps showing the previous build, and the failure is logged on its own.
"""

from __future__ import annotations

import datetime as dt
import uuid
from pathlib import Path
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

from datrisk import analysis

SQL_DIR = Path(__file__).parent / "sql"
MART_TABLES = (
    "mart.crypto_quarters",
    "mart.features_daily",
    "mart.risk_daily",
    "mart.score_validation",
    "mart.analysis_stats",
    "mart.weekend_signal",
)
# Counted at each build for the pipeline diagram on the methodology page (ops.builds.row_counts).
COUNTED_TABLES = (
    "raw.responses",
    "core.coin_prices",
    "core.coin_ohlc_daily",
    "core.onchain_ohlcv",
    "core.equity_prices_daily",
    "core.shares_outstanding",
    "core.balance_sheet",
    "core.crypto_asset_facts",
    "core.treasury_transactions",
    "core.chain_metrics_daily",
    "core.lst_exchange_rates",
    "ml.cov_forecasts",
    "ml.dat_forecasts",
    "ml.backtest_metrics",
    "ml.experiments",
    "ml.conditional_scores",
)
CALENDAR_START = dt.date(2020, 1, 1)


class GateFailed(Exception):
    def __init__(self, checks: list[dict[str, Any]]):
        super().__init__("; ".join(c["name"] for c in checks if c["severity"] == "fatal" and not c["ok"]))
        self.checks = checks


def refresh_sessions(conn: psycopg.Connection, end: dt.date | None = None) -> int:
    """NYSE (XNYS) sessions with open/close times in UTC, including early closes."""
    import exchange_calendars as xcals  # imported lazily: pulls in pandas

    end = end or dt.date.today() + dt.timedelta(days=400)
    cal = xcals.get_calendar("XNYS", start=CALENDAR_START.isoformat(), end=end.isoformat())
    sched = cal.schedule
    regular = sched["close"].dt.tz_convert("America/New_York").dt.hour >= 16
    rows = [
        (idx.date(), r.open.to_pydatetime(), r.close.to_pydatetime(), not bool(regular.loc[idx]))
        for idx, r in sched.iterrows()
    ]
    with conn.cursor() as cur:
        cur.executemany(
            """INSERT INTO mart.sessions (session_date, open_utc, close_utc, early_close)
               VALUES (%s, %s, %s, %s)
               ON CONFLICT (session_date) DO UPDATE SET open_utc = EXCLUDED.open_utc,
                   close_utc = EXCLUDED.close_utc, early_close = EXCLUDED.early_close""",
            rows,
        )
    return len(rows)


def _scalar(conn: psycopg.Connection, sql: str, params: tuple = ()) -> Any:
    row = conn.execute(sql, params).fetchone()
    return row[0] if row else None


def run_checks(conn: psycopg.Connection) -> list[dict[str, Any]]:
    """Quality gate (plan 10.3). `fatal` failures stop publishing; `warn` and `info` are recorded."""
    latest = _scalar(conn, "SELECT max(session_date) FROM mart.features_daily")
    checks: list[dict[str, Any]] = []

    def add(name: str, severity: str, ok: bool, detail: Any = None) -> None:
        checks.append({"name": name, "severity": severity, "ok": bool(ok), "detail": detail})

    n = _scalar(conn, "SELECT count(*) FROM mart.features_daily")
    add("features_rows", "fatal", n and n > 0, n)
    missing_sol = _scalar(
        conn,
        "SELECT count(*) FROM mart.features_daily WHERE session_date = %s AND sol_usclose IS NULL",
        (latest,),
    )
    add("sol_at_latest_close", "fatal", missing_sol == 0, {"session": str(latest), "missing": missing_sol})
    # The session the table ends on against the latest session that closed at least 90 minutes ago.
    # A failed equity fetch leaves the previous session in place and every other check green.
    expected = _scalar(
        conn, "SELECT max(session_date) FROM mart.sessions WHERE close_utc <= now() - interval '90 minutes'"
    )
    add(
        "latest_session_is_current",
        "warn",
        latest is not None and expected is not None and latest >= expected,
        {"published": str(latest), "latest_closed": str(expected)},
    )
    no_price = [
        r[0]
        for r in conn.execute(
            """SELECT f.ticker FROM mart.features_daily f JOIN core.companies c USING (entity_id)
               WHERE f.session_date = %s AND f.close IS NULL AND c.cohort = 'core'""",
            (latest,),
        ).fetchall()
    ]
    add("core_price_at_latest_session", "warn", not no_price, no_price)
    out_of_range = conn.execute(
        """SELECT ticker, flags->'mnav_out_of_range' FROM mart.features_daily
           WHERE session_date = %s AND flags ? 'mnav_out_of_range'""",
        (latest,),
    ).fetchall()
    add("mnav_in_range", "warn", not out_of_range, {t: float(v) for t, v in out_of_range})
    no_ev = [
        r[0]
        for r in conn.execute(
            "SELECT ticker FROM mart.features_daily WHERE session_date = %s AND ev IS NULL", (latest,)
        ).fetchall()
    ]
    add("ev_available", "warn", not no_ev, no_ev)
    unattributed = conn.execute(
        """SELECT entity_id, tx_date::text, unattributed_change FROM core.treasury_transactions
           WHERE abs(unattributed_change) > 100 ORDER BY entity_id, tx_date"""
    ).fetchall()
    add(
        "unattributed_balance_changes",
        "warn",
        not unattributed,
        [[e, d, float(u)] for e, d, u in unattributed],
    )
    pending = conn.execute(
        """SELECT ticker, shares, (flags->>'shares_jump_pending')::numeric FROM mart.features_daily
           WHERE session_date = %s AND flags ? 'shares_jump_pending'""",
        (latest,),
    ).fetchall()
    # a share count that jumped more than 1.5x and is held until confirmed (features.sql, share_obs)
    add("share_count_jump_pending", "info", not pending, {t: [float(a), float(b)] for t, a, b in pending})
    # Transactions that CoinGecko's latest history for the company no longer lists: a correction
    # upstream leaves the old row behind, and it still moves holdings. Reported, not deleted: a
    # partial fetch would look the same.
    gone = conn.execute(
        """WITH latest AS (
               SELECT DISTINCT ON (endpoint) endpoint, run_id FROM ops.requests
               WHERE endpoint LIKE '/public_treasury/%/transaction_history' AND raw_id IS NOT NULL
               ORDER BY endpoint, fetched_at DESC),
           ids AS (
               SELECT split_part(r.endpoint, '/', 3) AS entity_id, r.raw_id
               FROM ops.requests r JOIN latest l USING (endpoint, run_id) WHERE r.raw_id IS NOT NULL)
           SELECT t.entity_id, t.tx_date::text, t.holding_balance
           FROM core.treasury_transactions t
           WHERE EXISTS (SELECT 1 FROM ids WHERE ids.entity_id = t.entity_id)
             AND NOT EXISTS (SELECT 1 FROM ids WHERE ids.entity_id = t.entity_id AND ids.raw_id = t.raw_id)
           ORDER BY 1, 2"""
    ).fetchall()
    add("transactions_in_latest_history", "warn", not gone, [[e, d, float(b)] for e, d, b in gone])
    # Latest SEC cover-page count vs Yahoo's count on the same date (within a week). Comparing
    # the two latest values flagged real changes in between, e.g. SKYA's 2026-11 tender offer.
    diverge = conn.execute(
        """WITH s AS (
               SELECT DISTINCT ON (ticker) ticker, as_of, shares
               FROM core.shares_outstanding WHERE source = 'sec' ORDER BY ticker, as_of DESC)
           SELECT s.ticker, s.as_of::text, s.shares, y.shares
           FROM s
           JOIN LATERAL (
               SELECT shares FROM core.shares_outstanding o
               WHERE o.ticker = s.ticker AND o.source = 'yfinance'
                 AND o.as_of BETWEEN s.as_of - 7 AND s.as_of
               ORDER BY o.as_of DESC LIMIT 1
           ) y ON true
           WHERE abs(s.shares / y.shares - 1) > 0.10"""
    ).fetchall()
    add("share_sources_agree", "warn", not diverge, {t: [d, float(a), float(b)] for t, d, a, b in diverge})
    # Debt-like XBRL facts that the config neither sums nor ignores (etl.CLAIM_TAGS), in every
    # balance sheet since shortly before the company's first SOL purchase. A tag is fine when its
    # value equals a configured line or their total (the same amount under a broader tag); anything
    # else material may be a claim missing from EV. The latest balance sheet drives today's numbers
    # (warn); earlier ones only shaped history (info).
    latest_gap: dict[str, Any] = {}
    past_gaps: dict[str, Any] = {}
    rows = conn.execute(
        """SELECT b.ticker, b.as_of::text, b.debt_total, b.preferred, b.cash, b.xbrl_tags,
                  b.as_of = max(b.as_of) OVER (PARTITION BY b.ticker) AS is_latest
           FROM core.balance_sheet b JOIN core.companies c USING (ticker)
           WHERE b.source = 'sec' AND b.as_of >= c.pivot_date - 100 ORDER BY b.ticker, b.as_of"""
    ).fetchall()
    for ticker, as_of, debt, pref, cash, tags, is_latest in rows:
        miss = unsummed_claims(tags or {}, float(debt or 0), float(pref or 0), float(cash or 0))
        if miss and is_latest:
            latest_gap[ticker] = {"as_of": as_of, **miss}
        elif miss:
            past_gaps.setdefault(ticker, {})[as_of] = miss
    add("debt_tags_complete", "warn", not latest_gap, latest_gap)
    add("debt_tags_complete_history", "info", not past_gaps, past_gaps)
    carried = conn.execute(
        """SELECT ticker, flags->>'manual_carried_from', bs_as_of::text FROM mart.features_daily
           WHERE session_date = %s AND flags ? 'manual_carried_from'""",
        (latest,),
    ).fetchall()
    # a manual balance-sheet item older than the filing it is added to: re-read the new filing
    add(
        "manual_items_current",
        "warn",
        not carried,
        {t: {"entered_for": d, "balance_sheet": b} for t, d, b in carried},
    )
    # SOL count in the latest filing vs CoinGecko's balance on the same date (plan K)
    holdings_gap = conn.execute(
        """SELECT DISTINCT ON (q.ticker) q.ticker, q.period_end::text, q.sol_units, q.cg_holdings
           FROM mart.crypto_quarters q
           WHERE q.units_source = 'xbrl' AND q.cg_holdings > 0
           ORDER BY q.ticker, q.period_end DESC"""
    ).fetchall()
    gaps = {t: [d, float(u), float(c)] for t, d, u, c in holdings_gap if abs(float(u) / float(c) - 1) > 0.05}
    # handled: companies with crypto_xbrl.units_are_sol take the filing count (features.sql)
    add("holdings_match_filings", "info", not gaps, gaps)
    cg_gap = conn.execute(
        """SELECT ticker, round(mnav, 2), (flags->>'cg_m_nav')::numeric FROM mart.features_daily
           WHERE session_date = %s AND flags ? 'cg_m_nav'""",
        (latest,),
    ).fetchall()
    add("coingecko_mnav_reference", "info", True, {t: [float(a or 0), float(b)] for t, a, b in cg_gap})
    return checks


def unsummed_claims(
    tags: dict[str, Any], debt: float, preferred: float, cash: float = 0.0
) -> dict[str, float]:
    """Debt-like facts on a balance-sheet row (xbrl_tags._other) that no configured line explains:
    not within 2% of a configured debt or preferred line or their total. Reported when together
    they exceed 5% of the configured claims (at least $1M). The cash line is not an explanation:
    a loan the size of the cash balance is still a loan. Only us-gaap names are known
    (etl.CLAIM_TAGS), so an IFRS filer is not covered."""
    other = tags.get("_other") or {}
    claims = debt + preferred
    lines = [float(v) for k, v in tags.items() if k != "_other" and v and abs(float(v) - cash) > 0.5]
    known = [k for k in (*lines, debt, preferred, claims) if k > 0]
    loose = {t: float(v) for t, v in other.items() if not any(abs(float(v) - k) <= 0.02 * k for k in known)}
    return loose if sum(loose.values()) > max(1e6, 0.05 * claims) else {}


def freshness(conn: psycopg.Connection) -> dict[str, str | None]:
    queries = {
        "sol_spot": "SELECT max(source_ts) FROM core.coin_prices WHERE coin_id='solana' AND series='spot'",
        "sol_hourly": "SELECT max(source_ts) FROM core.coin_prices WHERE coin_id='solana' AND series='hourly'",
        "equity_session": "SELECT max(session_date) FROM core.equity_prices_daily",
        "treasury_snapshot": "SELECT max(fetched_at) FROM core.treasury_snapshots",
        "treasury_transaction": "SELECT max(tx_date) FROM core.treasury_transactions",
        "sec_filing": "SELECT max(filed_at) FROM core.balance_sheet WHERE source = 'sec'",
        "onchain_candle": "SELECT max(ts) FROM core.onchain_ohlcv",
        "lst_rate": "SELECT max(observed_at) FROM core.lst_exchange_rates",
    }
    out = {}
    for key, sql in queries.items():
        v = _scalar(conn, sql)
        out[key] = v.isoformat() if v is not None else None
    return out


def build(conn: psycopg.Connection) -> dict[str, Any]:
    """Rebuild mart tables and publish them if the gate passes. `conn` must be autocommit."""
    build_id = uuid.uuid4()
    conn.execute("INSERT INTO ops.builds (build_id) VALUES (%s)", (build_id,))
    sessions = refresh_sessions(conn)
    try:
        with conn.transaction():
            conn.execute((SQL_DIR / "asof.sql").read_text())
            conn.execute("TRUNCATE " + ", ".join(MART_TABLES))
            conn.execute((SQL_DIR / "crypto.sql").read_text())
            conn.execute((SQL_DIR / "features.sql").read_text())
            conn.execute((SQL_DIR / "risk.sql").read_text())
            summary = analysis.run(conn)
            checks = run_checks(conn)
            if any(c["severity"] == "fatal" and not c["ok"] for c in checks):
                raise GateFailed(checks)
            counts = {t: _scalar(conn, f"SELECT count(*) FROM {t}") for t in (*MART_TABLES, *COUNTED_TABLES)}
            for source, n in conn.execute("SELECT source, count(*) FROM raw.responses GROUP BY 1").fetchall():
                counts[f"raw.responses/{source}"] = n
            latest = _scalar(conn, "SELECT max(session_date) FROM mart.features_daily")
            conn.execute(
                """UPDATE ops.builds SET status = 'published', finished_at = clock_timestamp(), as_of_session = %s,
                       checks = %s, freshness = %s, row_counts = %s, risk_version = %s WHERE build_id = %s""",
                (
                    latest,
                    Jsonb(checks),
                    Jsonb(freshness(conn)),
                    Jsonb(counts),
                    summary["risk_version"],
                    build_id,
                ),
            )
    except GateFailed as e:
        conn.execute(
            "UPDATE ops.builds SET status = 'failed', finished_at = clock_timestamp(), checks = %s, error = %s WHERE build_id = %s",
            (Jsonb(e.checks), str(e), build_id),
        )
        return {"build_id": str(build_id), "status": "failed", "error": str(e), "checks": e.checks}
    except Exception as e:
        conn.execute(
            "UPDATE ops.builds SET status = 'failed', finished_at = clock_timestamp(), error = %s WHERE build_id = %s",
            (f"{type(e).__name__}: {e}"[:2000], build_id),
        )
        raise
    return {
        "build_id": str(build_id),
        "status": "published",
        "as_of_session": str(latest),
        "sessions": sessions,
        "row_counts": counts,
        "risk_version": summary["risk_version"],
        "checks": checks,
    }
