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

SQL_DIR = Path(__file__).parent / "sql"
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
    diverge = conn.execute(
        """WITH s AS (
               SELECT DISTINCT ON (ticker, source) ticker, source, shares
               FROM core.shares_outstanding WHERE source IN ('sec', 'yfinance')
               ORDER BY ticker, source, as_of DESC)
           SELECT a.ticker, a.shares, b.shares FROM s a JOIN s b USING (ticker)
           WHERE a.source = 'sec' AND b.source = 'yfinance' AND abs(a.shares / b.shares - 1) > 0.10"""
    ).fetchall()
    add("share_sources_agree", "warn", not diverge, {t: [float(a), float(b)] for t, a, b in diverge})
    cg_gap = conn.execute(
        """SELECT ticker, round(mnav, 2), (flags->>'cg_m_nav')::numeric FROM mart.features_daily
           WHERE session_date = %s AND flags ? 'cg_m_nav'""",
        (latest,),
    ).fetchall()
    add("coingecko_mnav_reference", "info", True, {t: [float(a or 0), float(b)] for t, a, b in cg_gap})
    return checks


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
            conn.execute("TRUNCATE mart.features_daily, mart.risk_daily")
            conn.execute((SQL_DIR / "features.sql").read_text())
            conn.execute((SQL_DIR / "risk.sql").read_text())
            checks = run_checks(conn)
            if any(c["severity"] == "fatal" and not c["ok"] for c in checks):
                raise GateFailed(checks)
            counts = {
                t: _scalar(conn, f"SELECT count(*) FROM {t}")
                for t in ("mart.features_daily", "mart.risk_daily")
            }
            latest = _scalar(conn, "SELECT max(session_date) FROM mart.features_daily")
            conn.execute(
                """UPDATE ops.builds SET status = 'published', finished_at = now(), as_of_session = %s,
                       checks = %s, freshness = %s, row_counts = %s WHERE build_id = %s""",
                (latest, Jsonb(checks), Jsonb(freshness(conn)), Jsonb(counts), build_id),
            )
    except GateFailed as e:
        conn.execute(
            "UPDATE ops.builds SET status = 'failed', finished_at = now(), checks = %s, error = %s WHERE build_id = %s",
            (Jsonb(e.checks), str(e), build_id),
        )
        return {"build_id": str(build_id), "status": "failed", "error": str(e), "checks": e.checks}
    except Exception as e:
        conn.execute(
            "UPDATE ops.builds SET status = 'failed', finished_at = now(), error = %s WHERE build_id = %s",
            (f"{type(e).__name__}: {e}"[:2000], build_id),
        )
        raise
    return {
        "build_id": str(build_id),
        "status": "published",
        "as_of_session": str(latest),
        "sessions": sessions,
        "row_counts": counts,
        "checks": checks,
    }
