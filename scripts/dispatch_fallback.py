#!/usr/bin/env python3
"""Fallback trigger for .github/workflows/pipeline.yml when GitHub's `schedule` does not fire.

GitHub skipped every scheduled run of this repository on 2026-12-07 and has delivered only
some of them since (see deploy/README.md), so a launchd agent on a local Mac runs this script
every five minutes. Each tick lists the workflow's recent runs and decides job by job:

- a job is covered when a run named after it was created since its last due time and was
  not cancelled, whoever started it (pipeline.yml names each run after its job);
- GitHub's own schedule gets a 15-minute head start after each due time;
- at most one job is dispatched per tick, and none while a run is queued or in progress,
  because the workflow's concurrency group keeps one pending run and cancels the others;
- a dispatched run that was cancelled anyway is sent again, up to three times per due time.

After sleep the next ticks catch up, one job at a time, most important first.

    python3 scripts/dispatch_fallback.py            # one tick (what launchd runs)
    python3 scripts/dispatch_fallback.py --dry-run  # print each job's state and the next dispatch
    python3 scripts/dispatch_fallback.py --install  # write and load the launchd agent
    python3 scripts/dispatch_fallback.py --uninstall

Standard library only (macOS system Python works). Uses the gh CLI's existing login.
"""

# ruff: noqa: UP017 - runs on macOS system Python 3.9, which has no datetime.UTC
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

REPO = os.environ.get("DATRISK_REPO", "Basten1209/sol-treasury-risk-tracker")
WORKFLOW = "pipeline.yml"
LABEL = "com.datrisk.dispatch-fallback"
STATE = Path.home() / "Library" / "Application Support" / "datrisk" / "dispatch-state.json"
LOG = Path.home() / "Library" / "Logs" / "datrisk-dispatch.log"
PLIST = Path.home() / "Library" / "LaunchAgents" / f"{LABEL}.plist"

# Job -> cron line, copied from pipeline.yml (UTC; day of week: Sunday = 0). The order is the
# dispatch priority when several jobs are due. tests/test_dispatch_fallback.py compares this
# table with the workflow file.
JOBS = {
    "daily-close": "30 22 * * 1-5",
    "crypto-refresh": "15 1,13 * * *",
    "weekly": "0 3 * * 0",
    "pool-minute": "7 * * * *",
}
GRACE = dt.timedelta(minutes=15)  # head start for GitHub's own schedule
MAX_ATTEMPTS = 3  # dispatches per due time, counting those whose run was cancelled
RUN_LIMIT = 100  # recent runs read per tick: one API request, about four days
NOT_A_RUN = {"cancelled", "skipped"}


def cron_field(spec: str, lo: int, hi: int) -> set[int]:
    """Values of one cron field made of `*`, `a`, `a-b` and comma lists of those."""
    out: set[int] = set()
    for part in spec.split(","):
        if part == "*":
            out |= set(range(lo, hi + 1))
        elif "-" in part:
            a, b = part.split("-")
            out |= set(range(int(a), int(b) + 1))
        else:
            out.add(int(part))
    if not out or min(out) < lo or max(out) > hi:
        raise ValueError(f"cron field {spec!r} outside {lo}-{hi}")
    return out


def last_due(job: str, now: dt.datetime) -> dt.datetime:
    """Most recent minute at or before `now` matching the job's cron line."""
    minute, hour, day, month, weekday = JOBS[job].split()
    if day != "*" or month != "*":
        raise ValueError(f"{job}: day-of-month and month fields are not supported")
    minutes, hours = cron_field(minute, 0, 59), cron_field(hour, 0, 23)
    weekdays = {(d - 1) % 7 for d in cron_field(weekday, 0, 6)}  # datetime.weekday(): Monday = 0
    t = now.replace(second=0, microsecond=0)
    for _ in range(8 * 24 * 60):
        if t.minute in minutes and t.hour in hours and t.weekday() in weekdays:
            return t
        t -= dt.timedelta(minutes=1)
    raise ValueError(f"no due time for {job} in the last 8 days")


def created(run: dict) -> dt.datetime:
    return dt.datetime.strptime(run["createdAt"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc)


def record(value: object) -> dict:
    """A state entry as {"due": ISO time, "attempts": n}. Entries written before 2026-12-08 are a bare time."""
    if isinstance(value, dict):
        return {"due": value.get("due"), "attempts": int(value.get("attempts") or 0)}
    if isinstance(value, str):
        return {"due": value, "attempts": 1}
    return {"due": None, "attempts": 0}


def decide(now: dt.datetime, runs: list[dict], state: dict) -> tuple[str | None, dict, list[str]]:
    """The one job to dispatch on this tick (or None), the state to store, and a line per job.

    `runs` are the workflow's recent runs as `gh run list --json` returns them. The returned
    state already counts the dispatch, so store it only if the dispatch succeeds.
    """
    state = {job: record(state.get(job)) for job in JOBS}
    busy = [r for r in runs if r.get("status") != "completed"]
    chosen: str | None = None
    notes: list[str] = []
    for job in JOBS:
        due = last_due(job, now)
        rec = state[job]
        same = rec["due"] == due.isoformat()
        seen = [r for r in runs if r.get("displayTitle") == job and created(r) >= due]
        alive = [r for r in seen if r.get("conclusion") not in NOT_A_RUN]
        attempts = rec["attempts"] if same else 0
        if alive:
            if not same:
                state[job] = {"due": due.isoformat(), "attempts": 0}
            note = f"covered by run {alive[0].get('databaseId')} ({alive[0].get('event')})"
        elif same and not seen:
            # sent before runs were named after their job, or already beyond the listing
            note = "dispatched earlier"
        elif attempts >= MAX_ATTEMPTS:
            note = f"gave up: {attempts} dispatched runs were cancelled"
        elif now - due < GRACE:
            note = f"waiting {GRACE.seconds // 60} minutes for GitHub's schedule"
        elif busy:
            note = f"waiting for run {busy[0].get('databaseId')} ({busy[0].get('status')})"
        elif chosen:
            note = f"due, after {chosen}"
        else:
            chosen = job
            state[job] = {"due": due.isoformat(), "attempts": attempts + 1}
            why = f"attempt {attempts + 1}, the earlier run was cancelled" if attempts else "no run since"
            note = f"dispatch ({why})"
        notes.append(f"{job} (due {due:%Y-%m-%d %H:%M} UTC): {note}")
    return chosen, state, notes


def gh() -> str:
    return shutil.which("gh") or "/opt/homebrew/bin/gh"


def list_runs() -> list[dict]:
    out = subprocess.run(
        [gh(), "run", "list", "--repo", REPO, "--workflow", WORKFLOW, "--limit", str(RUN_LIMIT),
         "--json", "databaseId,event,status,conclusion,createdAt,displayTitle"],
        capture_output=True, text=True, timeout=60, check=True,
    )  # fmt: skip
    return json.loads(out.stdout or "[]")


def log(msg: str) -> None:
    LOG.parent.mkdir(parents=True, exist_ok=True)
    with LOG.open("a") as f:
        f.write(f"{dt.datetime.now(dt.timezone.utc):%Y-%m-%dT%H:%M:%SZ} {msg}\n")


def load_state() -> dict:
    try:
        state = json.loads(STATE.read_text())
    except (OSError, ValueError):
        return {}
    return state if isinstance(state, dict) else {}


def save_state(state: dict) -> None:
    STATE.parent.mkdir(parents=True, exist_ok=True)
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=2))
    tmp.replace(STATE)


def tick(dry_run: bool = False) -> int:
    now = dt.datetime.now(dt.timezone.utc)
    try:
        runs = list_runs()
    except (subprocess.SubprocessError, OSError, ValueError) as e:  # offline after wake-up, gh logged out
        detail = str(getattr(e, "stderr", None) or e).strip()[:300]
        if dry_run:
            print(f"cannot list runs: {detail}")
        else:
            log(f"skip: cannot list runs: {detail}")
        return 1
    before = {job: record(v) for job, v in load_state().items() if job in JOBS}
    job, state, notes = decide(now, runs, before)
    if dry_run:
        print("\n".join(notes))
        return 0
    if job:
        r = subprocess.run(
            [gh(), "workflow", "run", WORKFLOW, "--repo", REPO, "-f", f"job={job}"],
            check=False, capture_output=True, text=True, timeout=60,
        )  # fmt: skip
        if r.returncode:
            log(f"FAILED {job}: {r.stderr.strip()[:300]}")
            state[job] = before.get(job) or record(None)  # not sent: the next tick tries again
        else:
            log("dispatched " + next(n for n in notes if n.startswith(f"{job} ")))
    else:
        waiting = [n for n in notes if ": waiting for run" in n or ": gave up" in n]
        if waiting:
            log(waiting[0])
    if state != before:
        save_state(state)
    return 0


def install() -> int:
    script = Path(__file__).resolve()
    PLIST.parent.mkdir(parents=True, exist_ok=True)
    path = ":".join(dict.fromkeys([str(Path(gh()).parent), "/usr/bin", "/bin"]))
    PLIST.write_text(f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>{LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>/usr/bin/python3</string><string>-I</string><string>{script}</string></array>
  <key>StartInterval</key><integer>300</integer>
  <key>RunAtLoad</key><true/>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>{path}</string></dict>
  <key>StandardErrorPath</key><string>{LOG}</string>
</dict>
</plist>
""")
    uid = os.getuid()
    subprocess.run(["launchctl", "bootout", f"gui/{uid}", str(PLIST)], check=False, capture_output=True)
    subprocess.run(["launchctl", "bootstrap", f"gui/{uid}", str(PLIST)], check=True)
    print(f"installed {PLIST}; log: {LOG}")
    return 0


def uninstall() -> int:
    subprocess.run(
        ["launchctl", "bootout", f"gui/{os.getuid()}", str(PLIST)], check=False, capture_output=True
    )
    PLIST.unlink(missing_ok=True)
    print(f"removed {PLIST}")
    return 0


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--install", action="store_true")
    p.add_argument("--uninstall", action="store_true")
    a = p.parse_args()
    if a.install:
        return install()
    if a.uninstall:
        return uninstall()
    return tick(a.dry_run)


if __name__ == "__main__":
    sys.exit(main())
