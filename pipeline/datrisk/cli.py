"""`datrisk` command line.

uv run datrisk migrate [--dry-run]
uv run datrisk load-companies
uv run datrisk check-config
uv run datrisk ingest [--backfill] [--only treasury,market,onchain,sec,equities,lst] [--no-etl]
uv run datrisk etl [--run-id RUN_ID]
uv run datrisk collect-spot [--interval 60] [--flush-every 0] [--spool-dir DIR] [--iterations N]
uv run datrisk build
uv run datrisk forecast [--origin YYYY-MM-DD]
uv run datrisk backtest [--origins 26] [--step 5]
uv run datrisk experiment [--kind all|sol|dat] [--origins 26] [--step 5]
uv run datrisk grant-readonly
uv run datrisk report
"""

from __future__ import annotations

import argparse
import sys

from datrisk import companies, migrate, settings


def _connect(autocommit: bool = True):
    import psycopg

    return psycopg.connect(settings.database_url(), autocommit=autocommit)


def cmd_migrate(args: argparse.Namespace) -> int:
    with _connect() as conn:
        versions = migrate.migrate(conn, settings.MIGRATIONS_DIR, dry_run=args.dry_run)
    verb = "pending" if args.dry_run else "applied"
    print(f"{verb}: {', '.join(versions) if versions else 'none (up to date)'}")
    return 0


def cmd_load_companies(args: argparse.Namespace) -> int:
    rows = companies.load_config(settings.COMPANIES_YAML)
    with _connect() as conn:
        counts = companies.upsert(conn, rows)
    print(
        f"upserted {counts['companies']} companies, {counts['manual_balance_sheet']} manual balance-sheet rows, "
        f"{counts['manual_crypto']} manual crypto-asset facts"
    )
    return 0


def cmd_check_config(args: argparse.Namespace) -> int:
    from datrisk import ingest

    rows = companies.load_config(settings.COMPANIES_YAML)
    pools = ingest.load_pools(settings.POOLS_YAML)
    migrations = migrate.discover(settings.MIGRATIONS_DIR)
    print(
        f"companies.yaml: {len(rows)} companies OK; pools.yaml: {len(pools)} pools OK; "
        f"migrations: {[m.path.name for m in migrations]}"
    )
    return 0


def cmd_ingest(args: argparse.Namespace) -> int:
    from datrisk import etl, ingest
    from datrisk.runs import Run
    from datrisk.sources import CoinGecko, DefiLlama, Sec, SolanaRpc, Yahoo

    groups = [g for g in (args.only.split(",") if args.only else ingest.GROUPS) if g]
    unknown = set(groups) - set(ingest.GROUPS)
    if unknown:
        raise SystemExit(f"unknown groups: {sorted(unknown)}; choose from {list(ingest.GROUPS)}")
    rows = companies.load_config(settings.COMPANIES_YAML)
    pools = ingest.load_pools(settings.POOLS_YAML)
    with _connect() as conn:
        companies.upsert(conn, rows)  # FK targets for treasury rows
        with Run(conn, "backfill" if args.backfill else "ingest") as run:
            cg = (
                CoinGecko(run, *settings.coingecko())
                if {"treasury", "market", "onchain"} & set(groups)
                else None
            )
            jobs = {
                "treasury": lambda: ingest.treasury(cg, rows, args.backfill),
                "market": lambda: ingest.market(cg, args.backfill),
                "onchain": lambda: ingest.onchain(cg, conn, pools, args.backfill),
                "sec": lambda: ingest.sec(Sec(run, settings.sec_user_agent()), rows),
                "equities": lambda: ingest.equities(Yahoo(run), rows, args.backfill),
                "lst": lambda: ingest.lst(SolanaRpc(run, settings.solana_rpc_url()), rows),
                "chain": lambda: ingest.chain(DefiLlama(run)),
            }
            for g in groups:
                before = run.request_no
                try:
                    jobs[g]()
                except Exception as e:  # noqa: BLE001 - one source failing must not block the others
                    run.errors.append(f"{g}: {type(e).__name__}: {e}")
                    print(f"[{g}] ERROR {type(e).__name__}: {e}", file=sys.stderr)
                print(f"[{g}] {run.request_no - before} requests", flush=True)
        print(f"run {run.run_id}: {run.request_no} requests, {run.failed} failed")
        etl_failed = 0
        if not args.no_etl:
            counts = etl.run_etl(conn, run.run_id)
            etl_failed = counts["failed"]
            _print_counts(counts)
    return 0 if not run.failed and not run.errors and not etl_failed else 1


def cmd_etl(args: argparse.Namespace) -> int:
    from datrisk import etl

    with _connect() as conn:
        counts = etl.run_etl(conn, args.run_id)
    _print_counts(counts)
    return 1 if counts["failed"] else 0


def cmd_collect_spot(args: argparse.Namespace) -> int:
    from datrisk import collector

    n = collector.collect_spot(
        interval=args.interval,
        flush_every=args.flush_every,
        spool_dir=args.spool_dir or collector.DEFAULT_SPOOL_DIR,
        max_iterations=args.iterations,
    )
    print(f"stopped after {n} polls")
    return 0


def cmd_build(args: argparse.Namespace) -> int:
    from datrisk import build

    with _connect() as conn:
        result = build.build(conn)
    print(f"build {result['build_id']}: {result['status']}", end="")
    if result["status"] == "published":
        mart = {k: v for k, v in result["row_counts"].items() if k.startswith("mart.")}
        print(f", as of {result['as_of_session']}, rows {mart}")
    else:
        print(f" ({result.get('error')})")
    for c in result.get("checks", []):
        mark = "ok " if c["ok"] else ("FAIL" if c["severity"] == "fatal" else c["severity"].upper())
        print(f"  [{mark}] {c['name']}: {c['detail']}")
    return 0 if result["status"] == "published" else 1


def cmd_forecast(args: argparse.Namespace) -> int:
    import datetime as dt
    import json
    import subprocess

    if args.stage == "all":  # separate processes: LightGBM and torch OpenMP runtimes clash on macOS
        base = [sys.executable, "-m", "datrisk.cli", "forecast"] + (
            ["--origin", args.origin] if args.origin else []
        )
        for stage in ("sol", "dat"):
            code = subprocess.run([*base, "--stage", stage], check=False).returncode
            if code:
                return code
        return 0
    from datrisk import forecast

    origin = dt.date.fromisoformat(args.origin) if args.origin else None
    with _connect() as conn:
        result = forecast.forecast(conn, origin, stage=args.stage)
    print(json.dumps(result, indent=2, default=str), flush=True)
    return 0


def cmd_backtest(args: argparse.Namespace) -> int:
    import json

    from datrisk import backtest

    with _connect() as conn:
        result = backtest.backtest(conn, n_origins=args.origins, step=args.step)
    print(json.dumps(result, indent=2, default=str))
    return 0


def cmd_experiment(args: argparse.Namespace) -> int:
    import json
    import subprocess

    if args.kind == "all":  # separate processes, as in forecast
        for kind in ("sol", "dat"):
            cmd = [sys.executable, "-m", "datrisk.cli", "experiment", "--kind", kind,
                   "--origins", str(args.origins), "--step", str(args.step)]  # fmt: skip
            code = subprocess.run(cmd, check=False).returncode
            if code:
                return code
        return 0
    from datrisk import experiments

    with _connect() as conn:
        if args.kind == "sol":
            result = experiments.sol_experiment(conn)
        else:
            result = experiments.dat_experiment(conn, n_origins=args.origins, step=args.step)
    print(json.dumps(result, indent=2, default=str), flush=True)
    return 0


def cmd_grant_readonly(args: argparse.Namespace) -> int:
    import os

    from datrisk import roles

    settings.load_dotenv()
    url = os.environ.get("DATABASE_URL_READONLY", "").strip()
    if not url:
        raise SystemExit("DATABASE_URL_READONLY is not set (environment or .env).")
    with _connect() as conn:
        print(roles.grant_readonly(conn, url))
    return 0


def cmd_report(args: argparse.Namespace) -> int:
    from datrisk import report

    with _connect() as conn:
        print(report.render(conn))
    return 0


def _print_counts(counts: dict[str, int]) -> None:
    print("etl: " + ", ".join(f"{k}={v:,}" for k, v in counts.items()))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="datrisk", description="SOL treasury risk tracker pipeline")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("migrate", help="apply pending SQL migrations in db/migrations")
    p.add_argument("--dry-run", action="store_true", help="list pending migrations without applying them")
    p.set_defaults(func=cmd_migrate)

    sub.add_parser("load-companies", help="load config/companies.yaml into core tables").set_defaults(
        func=cmd_load_companies
    )
    sub.add_parser("check-config", help="validate config files and migrations (no DB)").set_defaults(
        func=cmd_check_config
    )

    p = sub.add_parser("ingest", help="fetch sources into raw.responses, then run ETL for that run")
    p.add_argument("--backfill", action="store_true", help="fetch full history instead of recent windows")
    p.add_argument("--only", default="", help="comma list: treasury,market,onchain,sec,equities,lst")
    p.add_argument("--no-etl", action="store_true", help="skip ETL after fetching")
    p.set_defaults(func=cmd_ingest)

    p = sub.add_parser("etl", help="rebuild core rows from stored raw payloads")
    p.add_argument("--run-id", help="only this run (default: every run, oldest first)")
    p.set_defaults(func=cmd_etl)

    p = sub.add_parser("collect-spot", help="poll the SOL spot price until stopped")
    p.add_argument("--interval", type=float, default=60.0, help="seconds between polls")
    p.add_argument(
        "--flush-every",
        type=float,
        default=0.0,
        help="seconds between database writes (0 = after every poll; 3600 on Neon free)",
    )
    p.add_argument("--spool-dir", help="where polls wait for the next flush (default: data/local/spool)")
    p.add_argument("--iterations", type=int, help="stop after N polls (default: run until SIGTERM)")
    p.set_defaults(func=cmd_collect_spot)

    sub.add_parser(
        "build", help="as-of timestamps, mart metrics and risk; publish if the gate passes"
    ).set_defaults(func=cmd_build)
    p = sub.add_parser(
        "forecast", help="SOL quantile paths (LightGBM) and DAT scenarios (Chronos-2); needs --extra ml"
    )
    p.add_argument("--origin", help="session date to forecast from (default: latest published session)")
    p.add_argument(
        "--stage", choices=["all", "sol", "dat"], default="all", help="sol = LightGBM, dat = Chronos-2"
    )
    p.set_defaults(func=cmd_forecast)
    p = sub.add_parser("backtest", help="rolling-origin evaluation of 5 forecast variants; needs --extra ml")
    p.add_argument("--origins", type=int, default=26, help="number of origins")
    p.add_argument("--step", type=int, default=5, help="sessions between origins")
    p.set_defaults(func=cmd_backtest)
    p = sub.add_parser(
        "experiment",
        help="covariate, transform and target ablations for both forecast stages; needs --extra ml",
    )
    p.add_argument(
        "--kind", choices=["all", "sol", "dat"], default="all", help="sol = LightGBM, dat = Chronos-2"
    )
    p.add_argument("--origins", type=int, default=26, help="dat: number of origins")
    p.add_argument("--step", type=int, default=5, help="dat: sessions between origins")
    p.set_defaults(func=cmd_experiment)
    sub.add_parser(
        "grant-readonly", help="create or update the dashboard role from DATABASE_URL_READONLY"
    ).set_defaults(func=cmd_grant_readonly)
    sub.add_parser("report", help="row counts and time ranges of core tables").set_defaults(func=cmd_report)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
