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


def test_build_restates_shares_across_a_split_and_carries_manual_items(conn):
    """Four months of DFDV with a 7-for-1 split, a second balance sheet, a hand-entered debt item
    and one company's bar arriving a day ahead of the others."""
    from datrisk import build, etl
    from datrisk.runs import Run, utcnow

    migrate.migrate(conn, settings.MIGRATIONS_DIR)
    companies.upsert(conn, companies.load_config(settings.COMPANIES_YAML))
    ms = lambda s: int(dt.datetime.fromisoformat(s).timestamp() * 1000)
    now = utcnow()
    days = [dt.date(2025, 4, 8) + dt.timedelta(days=i) for i in range(137)]
    days = [d for d in days if d.weekday() < 5]  # to 2025-08-22; exchange holidays are simply not sessions
    split_day = dt.date(2025, 5, 20)
    # provider rows are adjusted for the later split: $70 before it reads as $10
    prices = [{"date": d.isoformat(), "open": 10.0, "high": 10.0, "low": 10.0, "close": 10.0, "adj_close": 10.0,
               "volume": 1000.0, "stock_splits": 7.0 if d == split_day else 0.0} for d in days]  # fmt: skip
    sol = {"prices": [[ms(f"{d.isoformat()}T19:30:00+00:00"), 100.0] for d in days]}  # 20:00 UTC close (EDT)
    shares = [{"date": "2025-04-08", "shares": 2_000_000}, {"date": "2025-05-21", "shares": 14_000_000}]
    tx = {"transactions": [{"date": ms("2025-04-07T00:00:00+00:00"), "type": "buy", "coin_id": "solana",
                            "source_url": "https://www.globenewswire.com/news-release/2025/04/07/1/0/en/a.html",
                            "holding_net_change": 1e6, "holding_balance": 1e6, "transaction_value_usd": 1e8,
                            "average_entry_value_usd": 100.0}]}  # fmt: skip
    fact = lambda end, v, filed: {
        "end": end,
        "val": v,
        "filed": filed,
        "form": "10-Q",
        "accn": f"0001-25-{filed[5:7]}",
    }
    facts = {"facts": {"us-gaap": {
        "ConvertibleDebtNoncurrent": {"units": {"USD": [fact("2025-03-31", 2e6, "2025-04-01"),
                                                        fact("2025-06-30", 9e6, "2025-08-14")]}},
        "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents": {"units": {"USD": [
            fact("2025-03-31", 0, "2025-04-01"), fact("2025-06-30", 0, "2025-08-14")]}},
    }}}  # fmt: skip
    with Run(conn, "test") as run:
        run.record("yfinance", "history", {"ticker": "DFDV"}, 200, prices, now)
        # FWDI's feed already has the next day; the other core companies do not
        ahead = [*prices, {**prices[-1], "date": "2025-08-25", "stock_splits": 0.0}]
        run.record(
            "yfinance", "history", {"ticker": "FWDI"}, 200, [{**r, "stock_splits": 0.0} for r in ahead], now
        )
        plain = [{**r, "stock_splits": 0.0} for r in prices]
        run.record("yfinance", "history", {"ticker": "UPXI"}, 200, plain, now)
        run.record("yfinance", "history", {"ticker": "HSDT"}, 200, plain[:-3], now)  # its feed stopped
        run.record("yfinance", "shares_history", {"ticker": "DFDV"}, 200, shares, now)
        run.record("coingecko", "/coins/solana/market_chart/range", {"interval": "hourly"}, 200, sol, now)
        run.record("coingecko", "/public_treasury/defi-dev/transaction_history", {}, 200, tx, now)
        run.record("sec", "data.sec.gov/api/xbrl/companyfacts/CIK0001805526.json", {}, 200, facts, now)
    assert etl.run_etl(conn, run.run_id)["failed"] == 0
    conn.execute(
        """INSERT INTO core.manual_balance_sheet (ticker, as_of, item, label, value, currency, filed_at, source_url, entered_by)
           VALUES ('DFDV', '2025-03-31', 'debt', 'loan under a company tag', 5e6, 'USD', '2025-04-01',
                   'https://www.sec.gov/x', 'test')"""
    )
    result = build.build(conn)
    assert result["status"] == "published", result
    # the table stops at the last session every reporting core company has: not at FWDI's extra
    # bar, and not three sessions back where HSDT's feed stopped
    assert result["as_of_session"] == "2025-08-22"
    get = lambda day: conn.execute(
        """SELECT shares, debt, dilution_63, sps_change_63, flags->>'manual_carried_from', bs_as_of
           FROM mart.features_daily WHERE ticker = 'DFDV' AND session_date = %s""",
        (day,),
    ).fetchone()
    # 63 sessions back from 2025-07-15 is before the split: 2M shares then are 14M of today's
    shares_now, _, dilution, sps, _, _ = get("2025-07-15")
    assert float(shares_now) == 14e6
    assert abs(dilution) < 1e-9 and abs(sps) < 1e-9
    # the manual item belongs to the March balance sheet and stays on the June one, flagged
    _, debt, _, _, carried, bs = get("2025-04-10")
    assert (float(debt), carried, str(bs)) == (7e6, None, "2025-03-31")
    _, debt, _, _, carried, bs = get("2025-08-20")
    assert (float(debt), carried, str(bs)) == (14e6, "2025-03-31", "2025-06-30")
    stale = next(c for c in result["checks"] if c["name"] == "manual_items_current")
    assert not stale["ok"] and stale["detail"]["DFDV"]["entered_for"] == "2025-03-31"
    # replaying the filing after the parser stops producing a date removes that row
    conn.execute(
        """INSERT INTO core.balance_sheet (ticker, as_of, source, currency, debt_total, preferred, cash, filed_at, source_url)
           VALUES ('DFDV', '2025-05-31', 'sec', 'USD', 1, 0, 0, '2025-06-15', 'https://www.sec.gov/x')"""
    )
    assert etl.run_etl(conn, run.run_id)["failed"] == 0
    kept = [
        str(r[0])
        for r in conn.execute("SELECT as_of FROM core.balance_sheet WHERE ticker = 'DFDV' ORDER BY 1")
    ]
    assert kept == ["2025-03-31", "2025-06-30"]
    # loading the config again removes manual rows it does not list
    companies.upsert(conn, companies.load_config(settings.COMPANIES_YAML))
    left = conn.execute("SELECT entered_by FROM core.manual_balance_sheet WHERE ticker = 'DFDV'").fetchall()
    assert left == [("test",)]  # only rows the config itself entered are replaced


def test_a_listed_transaction_is_not_hidden_by_an_estimated_announcement_date(conn):
    from datrisk import build, etl
    from datrisk.runs import Run, utcnow

    migrate.migrate(conn, settings.MIGRATIONS_DIR)
    companies.upsert(conn, companies.load_config(settings.COMPANIES_YAML))
    build.refresh_sessions(conn)
    now = utcnow()
    bought = now.date() - dt.timedelta(days=2)
    stamp = int(dt.datetime(bought.year, bought.month, bought.day, tzinfo=dt.UTC).timestamp() * 1000)
    tx = {"transactions": [{"date": stamp, "type": "buy", "coin_id": "solana", "source_url": "https://ir.example/news",
                            "holding_net_change": 1000.0, "holding_balance": 1000.0, "transaction_value_usd": 0.0,
                            "average_entry_value_usd": 0.0}]}  # fmt: skip
    with Run(conn, "test") as run:
        run.record("coingecko", "/public_treasury/defi-dev/transaction_history", {}, 200, tx, now)
    etl.run_etl(conn, run.run_id)
    conn.execute((build.SQL_DIR / "asof.sql").read_text())
    source, announced, first_seen, available = conn.execute(
        "SELECT announced_date_source, announced_date, first_seen_at, available_at FROM core.treasury_transactions"
    ).fetchone()
    # no dated URL and no 8-K: the announcement is an estimate ten weekdays out, but CoinGecko lists
    # the purchase today, so it counts from now
    assert source == "fixed_lag" and announced > now.date()
    assert first_seen == now and available == now
    # a later fetch of the same history does not move the first sighting
    with Run(conn, "test") as later:
        later.record(
            "coingecko", "/public_treasury/defi-dev/transaction_history", {"page": 2}, 200, tx, utcnow()
        )
    etl.run_etl(conn, later.run_id)
    assert conn.execute("SELECT first_seen_at FROM core.treasury_transactions").fetchone()[0] == now


def test_conditional_scores_read_the_grid_at_the_realized_sol_move(conn):
    """A published stress grid is scored once its target has closed, at the SOL move that happened."""
    import uuid

    from datrisk import build, forecast

    migrate.migrate(conn, settings.MIGRATIONS_DIR)
    companies.upsert(conn, companies.load_config(settings.COMPANIES_YAML))
    build.refresh_sessions(conn)
    origin, target = dt.date(2026, 11, 2), dt.date(2026, 11, 9)
    holiday, eve = dt.date(2026, 11, 26), dt.date(2026, 11, 25)  # Thanksgiving and the session before it
    days = [origin - dt.timedelta(days=i) for i in range(4, 0, -1)] + [origin, target, eve]
    closes = [10.2, 9.9, 10.1, 9.8, 10.0, 8.8, 9.0]  # the stock ends 12% down, then 10%
    sols = [100.0] * 5 + [90.0, 90.0]  # SOL ends 10% down
    for i, (d, c, sol) in enumerate(zip(days, closes, sols, strict=True)):
        conn.execute(
            """INSERT INTO mart.features_daily (entity_id, session_date, ticker, close, sol_usclose, r_px)
               VALUES ('defi-dev', %s, 'DFDV', %s, %s, %s)""",
            (d, c, sol, math.log(c / closes[i - 1]) if i else None),
        )
    run_id = uuid.uuid4()
    conn.execute(
        "INSERT INTO ml.model_runs (model_run_id, origin, stage, model_ver, config) VALUES (%s, %s, 'dat_scenarios', 'test', '{}')",
        (run_id, origin),
    )
    for x in forecast.STRESS:  # a stock that moves 1.2x SOL in logs, quantiles +-5% apart per normal score
        move = forecast.stress_path(x)[4]  # five sessions into the path
        q = [10.0 * math.exp(1.2 * move + 0.05 * z) for z in forecast.Z7_LIST]
        conn.execute(
            """INSERT INTO ml.dat_forecasts (origin, ticker, horizon, scenario, model_ver, target_date, sol_price,
                   px_q05, px_q10, px_q25, px_q50, px_q75, px_q90, px_q95, model_run_id)
               VALUES (%s, 'DFDV', 5, %s, 'test', %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            (origin, f"stress_{round(x * 100):+d}", target, 100.0 * math.exp(move), *q, run_id),
        )
    # the same origin from an older model run, and a later target that falls on a market holiday
    old_run = uuid.uuid4()
    conn.execute(
        """INSERT INTO ml.model_runs (model_run_id, created_at, origin, stage, model_ver, config)
           VALUES (%s, now() - interval '1 hour', %s, 'dat_scenarios', 'older', '{}')""",
        (old_run, origin),
    )
    for x in (-0.2, 0.2):
        move = forecast.stress_path(x)[4]
        conn.execute(
            """INSERT INTO ml.dat_forecasts (origin, ticker, horizon, scenario, model_ver, target_date, sol_price,
                   px_q05, px_q10, px_q25, px_q50, px_q75, px_q90, px_q95, model_run_id)
               VALUES (%s, 'DFDV', 5, %s, 'older', %s, %s, 1, 2, 3, 4, 5, 6, 7, %s)""",
            (origin, f"stress_{round(x * 100):+d}", target, 100.0 * math.exp(move), old_run),
        )
        move = forecast.stress_path(x)[9]
        q = [10.0 * math.exp(1.2 * move + 0.05 * z) for z in forecast.Z7_LIST]
        conn.execute(
            """INSERT INTO ml.dat_forecasts (origin, ticker, horizon, scenario, model_ver, target_date, sol_price,
                   px_q05, px_q10, px_q25, px_q50, px_q75, px_q90, px_q95, model_run_id)
               VALUES (%s, 'DFDV', 10, %s, 'test', %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            (origin, f"stress_{round(x * 100):+d}", holiday, 100.0 * math.exp(move), *q, run_id),
        )
    assert forecast.score_conditional(conn) == 2  # the published run only: 5 sessions and the holiday target
    assert forecast.score_conditional(conn) == 0  # append-only: scored once
    assert (
        conn.execute("SELECT count(*) FROM ml.conditional_scores WHERE model_ver = 'older'").fetchone()[0]
        == 0
    )
    late = conn.execute(
        "SELECT target_date, actual_px FROM ml.conditional_scores WHERE horizon = 10"
    ).fetchone()
    assert late == (holiday, 9.0)  # scored at the close before the holiday
    row = conn.execute(
        """SELECT sol_move, extrapolated, px_q50, px_q10, px_q90, covered_80, wql, wql_random_walk
           FROM ml.conditional_scores WHERE horizon = 5"""
    ).fetchone()
    sol_move, outside, q50, q10, q90, covered, wql, rw = row
    assert abs(sol_move - math.log(0.9)) < 1e-12
    # at five sessions the grid spans ln(0.6)/4 = -12.8% to +8.4%: a -10.5% log move is inside it
    assert outside is False
    assert abs(q50 - 10.0 * 0.9**1.2) < 1e-9  # exactly the beta the scenarios follow
    assert q10 < 8.8 < q90 and covered is True
    assert wql > 0 and rw > 0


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


def test_sol_benchmark_is_published_once_per_origin(conn):
    from datrisk import forecast

    migrate.migrate(conn, settings.MIGRATIONS_DIR)
    start = dt.date(2024, 6, 1)
    days = [start + dt.timedelta(days=i) for i in range(900)]
    for i, d in enumerate(days):
        for coin, base in (("solana", 100.0), ("bitcoin", 50000.0)):
            conn.execute(
                """INSERT INTO core.coin_prices (coin_id, series, source_ts, price_usd, volume_24h_usd, fetched_at)
                   VALUES (%s, 'daily', %s, %s, 1e9, now())""",
                (
                    coin,
                    dt.datetime(d.year, d.month, d.day, tzinfo=dt.UTC),
                    base * math.exp(0.001 * i + 0.03 * math.sin(i)),
                ),
            )
    origin = days[-100]  # later prices exist but must not be used
    out = forecast.run_benchmark_stage(conn, origin)
    assert out["status"] == "published"
    n, ar1 = conn.execute(
        "SELECT count(*), bool_and(method = 'ar1') FROM ml.cov_forecasts WHERE model_ver = %s",
        (forecast.BENCH_VER,),
    ).fetchone()
    assert (n, ar1) == (forecast.HORIZON, True)
    metrics = conn.execute("SELECT metrics FROM ml.model_runs WHERE stage = 'sol_benchmark'").fetchone()[0]
    assert metrics["to"] == str(origin) and metrics["n"] == forecast.BENCH_WINDOW
    assert set(metrics["windows"]) == {"365", "730", "all"}
    assert forecast.run_benchmark_stage(conn, origin)["status"] == "exists (append-only)"
    # the LightGBM paths of the same origin are looked up separately
    assert forecast.load_paths(conn, origin) is None
    assert len(forecast.load_paths(conn, origin, forecast.BENCH_VER)) == forecast.HORIZON
