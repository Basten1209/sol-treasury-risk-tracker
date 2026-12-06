"""Runs migrations and the company loader against a throwaway database.

Skipped unless DATRISK_TEST_DATABASE_URL points at a PostgreSQL server where
the user may create databases (the local docker compose container works):

    DATRISK_TEST_DATABASE_URL=postgresql://pipeline_rw:change-me@localhost:5432/datrisk uv run pytest
"""

import os
import uuid

import pytest

from datrisk import companies, migrate, settings

psycopg = pytest.importorskip("psycopg")
from psycopg.conninfo import conninfo_to_dict, make_conninfo

ADMIN_URL = os.environ.get("DATRISK_TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not ADMIN_URL, reason="DATRISK_TEST_DATABASE_URL not set")


@pytest.fixture()
def conn():
    name = f"datrisk_test_{uuid.uuid4().hex[:8]}"
    with psycopg.connect(ADMIN_URL, autocommit=True) as admin:
        admin.execute(f'CREATE DATABASE "{name}"')
    params = conninfo_to_dict(ADMIN_URL)
    params["dbname"] = name
    try:
        with psycopg.connect(make_conninfo(**params), autocommit=True) as c:
            yield c
    finally:
        with psycopg.connect(ADMIN_URL, autocommit=True) as admin:
            admin.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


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
