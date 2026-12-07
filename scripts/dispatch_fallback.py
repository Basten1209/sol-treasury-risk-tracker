#!/usr/bin/env python3
"""Fallback trigger for .github/workflows/pipeline.yml when GitHub's `schedule` does not fire.

GitHub skipped every scheduled run of this repository on 2026-12-07 (see deploy/README.md),
so a launchd agent on a local Mac runs this script every five minutes. For each job it finds
the most recent time the cron table below says the job was due; if that time is newer than
the job's last dispatch, it runs `gh workflow run pipeline.yml -f job=<job>`. After sleep the
next tick catches up, once per job. As soon as GitHub's own schedule produces a run, the
script stops dispatching, so the two never double up for long.

    python3 scripts/dispatch_fallback.py            # one tick (what launchd runs)
    python3 scripts/dispatch_fallback.py --dry-run  # print what would be dispatched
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

# Same table as pipeline.yml (UTC). weekdays: Monday = 0.
JOBS = {
    "daily-close": {"minutes": {30}, "hours": {22}, "weekdays": {0, 1, 2, 3, 4}},
    "crypto-refresh": {"minutes": {15}, "hours": {1, 13}, "weekdays": set(range(7))},
    "pool-minute": {"minutes": {7}, "hours": set(range(24)), "weekdays": set(range(7))},
    "weekly": {"minutes": {0}, "hours": {3}, "weekdays": {6}},
}


def last_due(job: str, now: dt.datetime) -> dt.datetime:
    """Most recent minute at or before `now` matching the job's cron spec."""
    spec = JOBS[job]
    t = now.replace(second=0, microsecond=0)
    for _ in range(8 * 24 * 60):
        if t.minute in spec["minutes"] and t.hour in spec["hours"] and t.weekday() in spec["weekdays"]:
            return t
        t -= dt.timedelta(minutes=1)
    raise ValueError(f"no due time for {job} in the last 8 days")


def gh() -> str:
    return shutil.which("gh") or "/opt/homebrew/bin/gh"


def github_schedule_works(now: dt.datetime) -> bool:
    since = (now - dt.timedelta(hours=24)).strftime("%Y-%m-%dT%H:%M:%SZ")
    out = subprocess.run(
        [gh(), "run", "list", "--repo", REPO, "--workflow", WORKFLOW, "--event", "schedule",
         "--created", f">={since}", "--json", "databaseId", "--jq", "length"],
        capture_output=True, text=True, timeout=60, check=True,
    )  # fmt: skip
    return int(out.stdout.strip() or 0) > 0


def log(msg: str) -> None:
    LOG.parent.mkdir(parents=True, exist_ok=True)
    with LOG.open("a") as f:
        f.write(f"{dt.datetime.now(dt.timezone.utc):%Y-%m-%dT%H:%M:%SZ} {msg}\n")


def load_state() -> dict[str, str]:
    try:
        return json.loads(STATE.read_text())
    except (OSError, ValueError):
        return {}


def tick(dry_run: bool = False) -> int:
    now = dt.datetime.now(dt.timezone.utc)
    if github_schedule_works(now):
        log("skip: GitHub's schedule produced a run in the last 24 hours")
        return 0
    state = load_state()
    for job in JOBS:
        due = last_due(job, now)
        done = state.get(job)
        if done and dt.datetime.fromisoformat(done) >= due:
            continue
        if dry_run:
            print(f"would dispatch {job} (due {due:%Y-%m-%d %H:%M} UTC, last {done or 'never'})")
            continue
        r = subprocess.run(
            [gh(), "workflow", "run", WORKFLOW, "--repo", REPO, "-f", f"job={job}"],
            check=False, capture_output=True, text=True, timeout=60,
        )  # fmt: skip
        if r.returncode == 0:
            state[job] = due.isoformat()
            log(f"dispatched {job} (due {due:%Y-%m-%d %H:%M} UTC)")
        else:
            log(f"FAILED {job}: {r.stderr.strip()[:300]}")
    if not dry_run:
        STATE.parent.mkdir(parents=True, exist_ok=True)
        STATE.write_text(json.dumps(state, indent=2))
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
