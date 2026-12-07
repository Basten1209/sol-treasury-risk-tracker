"""Repository paths and environment settings.

Values come from the process environment first, then from `.env` at the repo
root. `.env` never overrides a variable that is already set, so GitHub Actions
secrets win over a local file.
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    import psycopg

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS_DIR = ROOT / "db" / "migrations"
COMPANIES_YAML = ROOT / "config" / "companies.yaml"
POOLS_YAML = ROOT / "config" / "pools.yaml"
PLACEHOLDER_SEC_USER_AGENT = "your-app-name your-contact@example.com"


def load_dotenv(path: Path = ROOT / ".env") -> None:
    """Read KEY=VALUE lines into os.environ without overriding existing values."""
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def _required(name: str) -> str:
    load_dotenv()
    value = os.environ.get(name, "").strip()
    if not value:
        raise SystemExit(f"{name} is not set (environment or .env).")
    return value


def database_url() -> str:
    return _required("DATABASE_URL")


def coingecko() -> tuple[str, str]:
    """(api_key, plan). plan is pro (Analyst key) or demo."""
    key = _required("COINGECKO_API_KEY")
    plan = os.environ.get("COINGECKO_PLAN", "pro").strip().lower()
    if plan not in ("pro", "demo"):
        raise SystemExit("COINGECKO_PLAN must be pro or demo.")
    return key, plan


def sec_user_agent() -> str:
    ua = _required("SEC_USER_AGENT")
    if ua == PLACEHOLDER_SEC_USER_AGENT or "@" not in ua:
        raise SystemExit("SEC_USER_AGENT needs a contact email (SEC policy); set it in .env.")
    return ua


def solana_rpc_url() -> str:
    load_dotenv()
    return os.environ.get("SOLANA_RPC_URL", "").strip() or "https://api.mainnet-beta.solana.com"


@contextmanager
def alive(conn: psycopg.Connection) -> Iterator[psycopg.Connection]:
    """`conn`, or a fresh connection to DATABASE_URL if `conn` was closed while the caller was
    computing. Neon suspends a compute after a few idle minutes and ends its connections, so the
    forecast, backtest and experiment steps check before writing what they computed."""
    import psycopg

    try:
        conn.execute("SELECT 1")
    except psycopg.OperationalError:
        with psycopg.connect(database_url(), autocommit=conn.autocommit) as fresh:
            yield fresh
        return
    yield conn
