"""Row counts and time ranges of the core tables (the 12/8 completion check)."""

from __future__ import annotations

import psycopg

SECTIONS: list[tuple[str, str]] = [
    (
        "treasury",
        """
        SELECT 'treasury_company_snapshots', coin_id, count(*), min(fetched_at)::text, max(fetched_at)::text
          FROM core.treasury_company_snapshots GROUP BY coin_id
        UNION ALL
        SELECT 'treasury_snapshots', entity_id, count(*), min(fetched_at)::text, max(fetched_at)::text
          FROM core.treasury_snapshots GROUP BY entity_id
        UNION ALL
        SELECT 'treasury_transactions', entity_id, count(*), min(tx_date)::text, max(tx_date)::text
          FROM core.treasury_transactions GROUP BY entity_id
        ORDER BY 1, 2
        """,
    ),
    (
        "announcement dates",
        """
        SELECT 'treasury_transactions', coalesce(announced_date_source, '(none)'), count(*),
               min(announced_date - tx_date)::text, max(announced_date - tx_date)::text
          FROM core.treasury_transactions GROUP BY 2 ORDER BY 2
        """,
    ),
    (
        "equities, shares, balance sheet",
        """
        SELECT 'equity_prices_daily', ticker, count(*), min(session_date)::text, max(session_date)::text
          FROM core.equity_prices_daily GROUP BY ticker
        UNION ALL
        SELECT 'shares_outstanding', ticker || ' / ' || source, count(*), min(as_of)::text, max(as_of)::text
          FROM core.shares_outstanding GROUP BY ticker, source
        UNION ALL
        SELECT 'balance_sheet', ticker || ' / ' || source, count(*), min(as_of)::text, max(as_of)::text
          FROM core.balance_sheet GROUP BY ticker, source
        ORDER BY 1, 2
        """,
    ),
    (
        "prices",
        """
        SELECT 'coin_prices', coin_id || ' / ' || series, count(*), min(source_ts)::text, max(source_ts)::text
          FROM core.coin_prices GROUP BY coin_id, series
        UNION ALL
        SELECT 'coin_ohlc_daily', coin_id, count(*), min(day)::text, max(day)::text
          FROM core.coin_ohlc_daily GROUP BY coin_id
        UNION ALL
        SELECT 'onchain_ohlcv', left(pool_address, 8) || '… / ' || timeframe, count(*), min(ts)::text, max(ts)::text
          FROM core.onchain_ohlcv GROUP BY pool_address, timeframe
        UNION ALL
        SELECT 'market_snapshots', '', count(*), min(fetched_at)::text, max(fetched_at)::text
          FROM core.market_snapshots
        UNION ALL
        SELECT 'lst_exchange_rates', lst_mint, count(*), min(observed_at)::text, max(observed_at)::text
          FROM core.lst_exchange_rates GROUP BY lst_mint
        ORDER BY 1, 2
        """,
    ),
    (
        "raw and runs",
        """
        SELECT 'raw.responses', source, count(*), min(first_fetched_at)::text, max(last_fetched_at)::text
          FROM raw.responses GROUP BY source
        UNION ALL
        SELECT 'ops.runs', job || ' / ' || status, count(*), min(started_at)::text, max(started_at)::text
          FROM ops.runs GROUP BY job, status
        ORDER BY 1, 2
        """,
    ),
]


def _short(ts: str | None) -> str:
    return (ts or "")[:16]


def render(conn: psycopg.Connection) -> str:
    lines = []
    for title, sql in SECTIONS:
        rows = conn.execute(sql).fetchall()
        lines.append(f"\n## {title}")
        lines.append(f"{'table':28} {'key':52} {'rows':>9}  {'from':16}  {'to':16}")
        for table, key, n, lo, hi in rows:
            lines.append(f"{table:28} {str(key)[:52]:52} {n:>9,}  {_short(lo):16}  {_short(hi):16}")
    size = conn.execute(
        "SELECT pg_size_pretty(pg_database_size(current_database())), "
        "pg_size_pretty(pg_total_relation_size('raw.responses'))"
    ).fetchone()
    lines.append(f"\ndatabase size {size[0]} (raw.responses {size[1]})")
    return "\n".join(lines)
