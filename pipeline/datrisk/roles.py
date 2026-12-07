"""The dashboard's read-only role (plan 6.4).

The role name and password come from DATABASE_URL_READONLY, so no password is
ever written into a migration. The role can read published tables only: mart,
ml, the build log and the core tables the dashboard charts.
"""

from __future__ import annotations

import re

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict

READABLE_CORE = (
    "companies",
    "treasury_company_snapshots",
    "treasury_snapshots",
    "treasury_transactions",
    "equity_prices_daily",
    "coin_prices",
    "onchain_ohlcv",
    "lst_exchange_rates",
    "market_snapshots",
    "crypto_asset_facts",
    "chain_metrics_daily",
)


def grant_readonly(conn: psycopg.Connection, readonly_url: str) -> str:
    info = conninfo_to_dict(readonly_url)
    role, password = info.get("user"), info.get("password")
    if not role or not re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", role):
        raise SystemExit("DATABASE_URL_READONLY needs a plain lowercase user name")
    if not password:
        raise SystemExit("DATABASE_URL_READONLY needs a password")
    ident = sql.Identifier(role)
    with conn.transaction():
        exists = conn.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", (role,)).fetchone()
        verb = "ALTER" if exists else "CREATE"
        conn.execute(sql.SQL(verb + " ROLE {} LOGIN PASSWORD {}").format(ident, sql.Literal(password)))
        db = conn.execute("SELECT current_database()").fetchone()[0]
        conn.execute(sql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(sql.Identifier(db), ident))
        for schema in ("core", "mart", "ml", "ops"):
            conn.execute(sql.SQL("GRANT USAGE ON SCHEMA {} TO {}").format(sql.Identifier(schema), ident))
        for schema in ("mart", "ml"):
            conn.execute(
                sql.SQL("GRANT SELECT ON ALL TABLES IN SCHEMA {} TO {}").format(sql.Identifier(schema), ident)
            )
            conn.execute(
                sql.SQL("ALTER DEFAULT PRIVILEGES IN SCHEMA {} GRANT SELECT ON TABLES TO {}").format(
                    sql.Identifier(schema), ident
                )
            )
        for table in READABLE_CORE:
            conn.execute(sql.SQL("GRANT SELECT ON core.{} TO {}").format(sql.Identifier(table), ident))
        conn.execute(sql.SQL("GRANT SELECT ON ops.builds TO {}").format(ident))
    return f"{'updated' if exists else 'created'} role {role}"
