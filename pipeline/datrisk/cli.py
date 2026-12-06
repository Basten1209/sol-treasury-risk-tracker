"""`datrisk` command line.

uv run datrisk migrate [--dry-run]
uv run datrisk load-companies
uv run datrisk check-config
"""

from __future__ import annotations

import argparse
import sys

from datrisk import companies, migrate, settings


def _connect(autocommit: bool):
    import psycopg

    return psycopg.connect(settings.database_url(), autocommit=autocommit)


def cmd_migrate(args: argparse.Namespace) -> int:
    with _connect(autocommit=True) as conn:
        versions = migrate.migrate(conn, settings.MIGRATIONS_DIR, dry_run=args.dry_run)
    verb = "pending" if args.dry_run else "applied"
    print(f"{verb}: {', '.join(versions) if versions else 'none (up to date)'}")
    return 0


def cmd_load_companies(args: argparse.Namespace) -> int:
    rows = companies.load_config(settings.COMPANIES_YAML)
    with _connect(autocommit=True) as conn:
        counts = companies.upsert(conn, rows)
    print(
        f"upserted {counts['companies']} companies, {counts['manual_balance_sheet']} manual balance-sheet rows"
    )
    return 0


def cmd_check_config(args: argparse.Namespace) -> int:
    rows = companies.load_config(settings.COMPANIES_YAML)
    migrations = migrate.discover(settings.MIGRATIONS_DIR)
    print(f"companies.yaml: {len(rows)} companies OK; migrations: {[m.path.name for m in migrations]}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="datrisk", description=__doc__.split("\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("migrate", help="apply pending SQL migrations in db/migrations")
    p.add_argument("--dry-run", action="store_true", help="list pending migrations without applying them")
    p.set_defaults(func=cmd_migrate)
    sub.add_parser("load-companies", help="load config/companies.yaml into core tables").set_defaults(
        func=cmd_load_companies
    )
    sub.add_parser("check-config", help="validate companies.yaml and migration files (no DB)").set_defaults(
        func=cmd_check_config
    )
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
