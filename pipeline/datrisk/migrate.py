"""Apply SQL migrations in db/migrations in order.

Files are named `NNN_description.sql`. Each pending file runs in its own
transaction and is recorded in ops.schema_migrations with its SHA-256. A file
that was already applied but has changed on disk is an error: add a new
migration instead of editing an applied one. A session advisory lock keeps two
runs (for example two GitHub Actions jobs) from migrating at the same time.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from pathlib import Path

import psycopg

FILENAME_RE = re.compile(r"^(?P<version>\d{3})_(?P<name>[a-z0-9_]+)\.sql$")
LOCK_KEY = 7_315_002_001  # arbitrary constant for pg_advisory_lock

BOOTSTRAP_SQL = """
CREATE SCHEMA IF NOT EXISTS ops;
CREATE TABLE IF NOT EXISTS ops.schema_migrations (
    version    text PRIMARY KEY,
    name       text NOT NULL,
    checksum   text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
);
"""


@dataclass(frozen=True)
class Migration:
    version: str
    name: str
    path: Path
    sql: str

    @property
    def checksum(self) -> str:
        return hashlib.sha256(self.sql.encode()).hexdigest()


def discover(directory: Path) -> list[Migration]:
    """Migrations sorted by version. Versions must start at 001 with no gaps."""
    found = []
    for path in sorted(directory.glob("*.sql")):
        m = FILENAME_RE.match(path.name)
        if not m:
            raise ValueError(f"bad migration file name: {path.name} (want NNN_name.sql)")
        found.append(Migration(m["version"], m["name"], path, path.read_text()))
    versions = [m.version for m in found]
    expected = [f"{i:03d}" for i in range(1, len(found) + 1)]
    if versions != expected:
        raise ValueError(f"migration versions must be contiguous from 001, got {versions}")
    return found


def migrate(conn: psycopg.Connection, directory: Path, dry_run: bool = False) -> list[str]:
    """Apply pending migrations. Returns the versions applied (or pending, for dry runs).

    `conn` must be in autocommit mode so that each migration gets its own transaction.
    """
    if not conn.autocommit:
        raise ValueError("migrate() needs an autocommit connection")
    migrations = discover(directory)
    applied_now: list[str] = []
    conn.execute("SELECT pg_advisory_lock(%s)", (LOCK_KEY,))
    try:
        with conn.transaction():
            conn.execute(BOOTSTRAP_SQL)
        applied = dict(conn.execute("SELECT version, checksum FROM ops.schema_migrations").fetchall())
        for m in migrations:
            if m.version in applied:
                if applied[m.version] != m.checksum:
                    raise RuntimeError(
                        f"{m.path.name} changed after it was applied; add a new migration instead"
                    )
                continue
            applied_now.append(m.version)
            if dry_run:
                continue
            with conn.transaction():
                conn.execute(m.sql)
                conn.execute(
                    "INSERT INTO ops.schema_migrations (version, name, checksum) VALUES (%s, %s, %s)",
                    (m.version, m.name, m.checksum),
                )
    finally:
        conn.execute("SELECT pg_advisory_unlock(%s)", (LOCK_KEY,))
    return applied_now
