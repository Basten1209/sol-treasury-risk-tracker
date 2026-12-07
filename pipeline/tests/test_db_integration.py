"""Runs migrations and the company loader against a throwaway database.

Skipped unless DATRISK_TEST_DATABASE_URL points at a PostgreSQL server where
the user may create databases (the local docker compose container works):

    DATRISK_TEST_DATABASE_URL=postgresql://pipeline_rw:change-me@localhost:5432/datrisk uv run pytest
"""

import datetime as dt
import math
import os
import uuid

import pytest

from datrisk import companies, migrate, settings

psycopg = pytest.importorskip("psycopg")
from psycopg.conninfo import conninfo_to_dict, make_conninfo

ADMIN_URL = os.environ.get("DATRISK_TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not ADMIN_URL, reason="DATRISK_TEST_DATABASE_URL not set")


@pytest.fixture()
def db_url():
    """URL of a fresh, empty database that is dropped after the test."""
    name = f"datrisk_test_{uuid.uuid4().hex[:8]}"
    with psycopg.connect(ADMIN_URL, autocommit=True) as admin:
        admin.execute(f'CREATE DATABASE "{name}"')
    params = conninfo_to_dict(ADMIN_URL)
    params["dbname"] = name
    try:
        yield make_conninfo(**params)
    finally:
        with psycopg.connect(ADMIN_URL, autocommit=True) as admin:
            admin.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


@pytest.fixture()
def conn(db_url):
    with psycopg.connect(db_url, autocommit=True) as c:
        yield c


def test_migrate_is_idempotent(conn):
    first = migrate.migrate(conn, settings.MIGRATIONS_DIR)
    second = migrate.migrate(conn, settings.MIGRATIONS_DIR)
    assert first == [m.version for m in migrate.discover(settings.MIGRATIONS_DIR)]
    assert second == []
    tables = conn.execute(
        "SELECT count(*) FROM information_schema.tables WHERE table_schema IN ('raw', 'ops', 'core')"
    ).fetchone()[0]
    assert tables >= 20


def test_changed_migration_is_rejected(conn, tmp_path):
    (tmp_path / "001_x.sql").write_text("CREATE TABLE core_probe (id int);")
    migrate.migrate(conn, tmp_path)
    (tmp_path / "001_x.sql").write_text("CREATE TABLE core_probe (id bigint);")
    with pytest.raises(RuntimeError, match="changed after it was applied"):
        migrate.migrate(conn, tmp_path)


def test_load_companies_upserts(conn):
    migrate.migrate(conn, settings.MIGRATIONS_DIR)
    rows = companies.load_config(settings.COMPANIES_YAML)
    counts = companies.upsert(conn, rows)
    again = companies.upsert(conn, rows)
    assert counts == again
    n = conn.execute("SELECT count(*) FROM core.companies").fetchone()[0]
    assert n == len(rows)
    fwdi = conn.execute(
        "SELECT value FROM core.manual_balance_sheet WHERE ticker = 'FWDI' AND item = 'debt'"
    ).fetchone()[0]
    assert fwdi == 105_000_000
    row = conn.execute("SELECT config->>'pivot_date' FROM core.companies WHERE ticker = 'DFDV'").fetchone()
    assert row[0] == "2025-04-08"


def _tx(date_ms, net, balance, url=""):
    return {"date": date_ms, "source_url": url, "coin_id": "solana", "type": "buy", "holding_net_change": net,
            "transaction_value_usd": 0.0, "holding_balance": balance, "average_entry_value_usd": 0.0}  # fmt: skip


def test_raw_to_core_etl(conn):
    from datrisk import etl
    from datrisk.runs import Run, utcnow

    migrate.migrate(conn, settings.MIGRATIONS_DIR)
    companies.upsert(conn, companies.load_config(settings.COMPANIES_YAML))
    day = 86_400_000
    t0 = 1_756_944_000_000  # 2025-09-04
    txs = {
        "transactions": [
            _tx(t0, 100.0, 100.0, "https://www.globenewswire.com/news-release/2025/09/05/1/0/en/a.html"),
            _tx(t0 + 7 * day, 50.0, 160.0),  # 10 more than the net change: unattributed
            _tx(t0 + 30 * day, 5.0, 165.0),  # no filing within 14 days: fixed lag
        ]
    }
    submissions = {
        "filings": {"recent": {"form": ["8-K", "10-Q"], "filingDate": ["2025-09-12", "2025-09-12"]}}
    }
    spot = {"solana": {"usd": 61.25, "last_updated_at": 1796604235}}
    now = utcnow()
    with Run(conn, "test") as run:
        run.record("coingecko", "/public_treasury/defi-dev/transaction_history", {"page": 1}, 200, txs, now)
        run.record("sec", "data.sec.gov/submissions/CIK0001805526.json", {}, 200, submissions, now)
        run.record("coingecko", "/simple/price", {}, 200, spot, now)
        run.record("coingecko", "/simple/price", {}, 200, spot, now)  # same payload: one raw row
        run.record("coingecko", "/global", {}, 500, None, now, error="HTTP 500")
    assert (
        conn.execute("SELECT status FROM ops.runs WHERE run_id = %s", (run.run_id,)).fetchone()[0]
        == "partial"
    )
    assert conn.execute("SELECT count(*) FROM raw.responses").fetchone()[0] == 3

    counts = etl.run_etl(conn, run.run_id)
    assert counts["core.treasury_transactions"] == 3
    assert counts["raw_only"] == 1  # submissions
    rows = conn.execute(
        """SELECT tx_date, unattributed_change, announced_date, announced_date_source
           FROM core.treasury_transactions ORDER BY tx_date"""
    ).fetchall()
    assert [r[3] for r in rows] == ["source_url", "sec_filing", "fixed_lag"]
    assert str(rows[0][2]) == "2025-09-05" and str(rows[1][2]) == "2025-09-12"
    assert [float(r[1]) for r in rows] == [0.0, 10.0, 0.0]
    assert conn.execute("SELECT count(*) FROM core.coin_prices WHERE series = 'spot'").fetchone()[0] == 1

    again = etl.run_etl(conn)  # replaying every run changes nothing
    assert again["core.treasury_transactions"] == 3
    assert conn.execute("SELECT count(*) FROM core.treasury_transactions").fetchone()[0] == 3


def test_collector_flushes_spool_in_one_run(conn, db_url, tmp_path):
    import json

    from datrisk import collector

    migrate.migrate(conn, settings.MIGRATIONS_DIR)
    spool = tmp_path / "spot.jsonl"

    def rec(ts, price, status=200):
        payload = {"solana": {"usd": price, "last_updated_at": ts}} if status == 200 else None
        return {"fetched_at": "2026-12-07T01:00:00+00:00", "status": status, "payload": payload,
                "elapsed_ms": 120, "error": None if status == 200 else "HTTP 503"}  # fmt: skip

    # a leftover from a failed flush is written first, then the current spool
    leftover = spool.with_name("spot.jsonl.flushing")
    leftover.write_text(json.dumps(rec(1796604000, 60.5)) + "\n")
    for r in (rec(1796604060, 60.6), rec(0, 0, status=503), rec(1796604060, 60.6)):
        collector.append(spool, r)

    assert collector.flush(db_url, spool) == 4
    assert not spool.exists() and not leftover.exists()
    prices = conn.execute("SELECT count(*) FROM core.coin_prices WHERE series = 'spot'").fetchone()[0]
    assert prices == 2  # duplicate provider timestamp collapses to one row
    statuses = conn.execute(
        "SELECT r.status, count(q.*) FROM ops.runs r JOIN ops.requests q USING (run_id) GROUP BY r.run_id, r.status"
    ).fetchall()
    assert sorted(statuses) == [("partial", 3), ("succeeded", 1)]
    assert collector.flush(db_url, spool) == 0  # nothing left


def test_build_computes_asof_metrics(conn):
    from datrisk import build, etl
    from datrisk.runs import Run, utcnow

    migrate.migrate(conn, settings.MIGRATIONS_DIR)
    companies.upsert(conn, companies.load_config(settings.COMPANIES_YAML))
    ms = lambda s: int(dt.datetime.fromisoformat(s).timestamp() * 1000)
    now = utcnow()
    prices = [
        {
            "date": d,
            "open": c,
            "high": c,
            "low": c,
            "close": c,
            "adj_close": c,
            "volume": 1000.0,
            "stock_splits": 0.0,
        }
        for d, c in (("2025-04-08", 10.0), ("2025-04-09", 11.0), ("2025-04-10", 12.0))
    ]
    # US close is 20:00 UTC in April (EDT)
    sol = {"prices": [[ms(f"{d}T19:30:00+00:00"), p] for d, p in (("2025-04-08", 100.0), ("2025-04-09", 110.0),
                                                                  ("2025-04-10", 120.0))]}  # fmt: skip
    tx = {"transactions": [{"date": ms("2025-04-07T00:00:00+00:00"), "type": "buy", "coin_id": "solana",
                            "source_url": "https://www.globenewswire.com/news-release/2025/04/07/1/0/en/a.html",
                            "holding_net_change": 1e6, "holding_balance": 1e6, "transaction_value_usd": 1e8,
                            "average_entry_value_usd": 100.0}]}  # fmt: skip
    fact = lambda v: {
        "end": "2025-03-31",
        "val": v,
        "filed": "2025-04-01",
        "form": "10-Q",
        "accn": "0001-25-1",
    }
    facts = {"facts": {"us-gaap": {"ConvertibleDebtNoncurrent": {"units": {"USD": [fact(2e6)]}},
                                   "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents":
                                       {"units": {"USD": [fact(1e6)]}}}}}  # fmt: skip
    with Run(conn, "test") as run:
        run.record("yfinance", "history", {"ticker": "DFDV"}, 200, prices, now)
        run.record(
            "yfinance",
            "shares_history",
            {"ticker": "DFDV"},
            200,
            [{"date": "2025-04-08", "shares": 2000000}],
            now,
        )
        run.record("coingecko", "/coins/solana/market_chart/range", {"interval": "hourly"}, 200, sol, now)
        run.record("coingecko", "/public_treasury/defi-dev/transaction_history", {}, 200, tx, now)
        run.record("sec", "data.sec.gov/api/xbrl/companyfacts/CIK0001805526.json", {}, 200, facts, now)
    etl.run_etl(conn, run.run_id)
    result = build.build(conn)
    assert result["status"] == "published", result
    row = conn.execute(
        """SELECT close, shares, sol_usclose, holdings, nav, ev, mnav, mnav_mcap, avg_cost, cost_cushion, r_px
           FROM mart.features_daily WHERE ticker = 'DFDV' AND session_date = '2025-04-10'"""
    ).fetchone()
    close, shares, s, h, nav, ev, mnav, mnav_mcap, cost, cushion, r_px = row
    assert (float(close), float(shares), float(s), float(h)) == (12.0, 2e6, 120.0, 1e6)
    # the $1M of cash was spent on the 2025-04-07 purchase (after the balance sheet): cash counts as 0
    assert float(nav) == 120e6 and float(ev) == 24e6 + 2e6 - 0
    assert abs(float(mnav) - 26e6 / 120e6) < 1e-12 and abs(float(mnav_mcap) - 0.2) < 1e-12
    assert float(cost) == 100.0 and abs(float(cushion) - (1 - 100 / 120)) < 1e-12
    assert abs(r_px - math.log(12 / 11)) < 1e-12
    # leverage: net claims = $2M debt - $0 cash; SOL covers them at $2
    q, ltv, cover_px, margin, elasticity = conn.execute(
        """SELECT net_claims, ltv, cover_px, cover_margin, equity_elasticity
           FROM mart.features_daily WHERE ticker = 'DFDV' AND session_date = '2025-04-10'"""
    ).fetchone()
    assert float(q) == 2e6 and abs(ltv - 2e6 / 120e6) < 1e-12 and float(cover_px) == 2.0
    assert abs(margin - (1 - 2 / 120)) < 1e-12 and abs(elasticity - 26 / 24) < 1e-12
    versions = {r[0] for r in conn.execute("SELECT DISTINCT weights_version FROM mart.risk_daily")}
    assert versions == {"v1", "v2a", "v2b"}
    # three sessions are far too few to validate anything: no composite score is adopted
    assert result["risk_version"] is None
    assert conn.execute("SELECT count(*) FROM mart.score_validation WHERE passes").fetchone()[0] == 0
    # the purchase announced 2025-04-07 is not visible before the next session opens
    first = conn.execute(
        "SELECT holdings FROM mart.features_daily WHERE ticker = 'DFDV' AND session_date = '2025-04-08'"
    ).fetchone()[0]
    assert float(first) == 1e6
    assert conn.execute("SELECT status FROM ops.builds").fetchone()[0] == "published"


def test_alive_reconnects_after_the_server_ends_the_connection(db_url, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", db_url)
    with (
        psycopg.connect(db_url, autocommit=True) as victim,
        psycopg.connect(db_url, autocommit=True) as admin,
    ):
        pid = victim.info.backend_pid
        admin.execute("SELECT pg_terminate_backend(%s)", (pid,))  # what a suspended Neon compute does
        with settings.alive(victim) as db:
            assert db is not victim
            assert db.execute("SELECT 1").fetchone()[0] == 1
        with settings.alive(admin) as db:
            assert db is admin
