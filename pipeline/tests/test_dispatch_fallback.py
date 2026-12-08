"""scripts/dispatch_fallback.py: which job the local fallback sends on a tick."""

from __future__ import annotations

import datetime as dt
import importlib.util
import re
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
UTC = dt.UTC


def _load():
    spec = importlib.util.spec_from_file_location(
        "dispatch_fallback", ROOT / "scripts" / "dispatch_fallback.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


d = _load()

# Tuesday 2026-12-08 04:30 UTC: every job's last due time is more than the head start ago
NOW = dt.datetime(2026, 12, 8, 4, 30, tzinfo=UTC)
DUE = {
    "daily-close": "2026-12-07T22:30:00+00:00",
    "crypto-refresh": "2026-12-08T01:15:00+00:00",
    "weekly": "2026-12-06T03:00:00+00:00",
    "pool-minute": "2026-12-08T04:07:00+00:00",
}
DONE = {job: {"due": due, "attempts": 1} for job, due in DUE.items()}


def run(title, at, status="completed", conclusion="success", event="schedule", rid=1):
    return {"databaseId": rid, "displayTitle": title, "createdAt": at, "status": status,
            "conclusion": conclusion, "event": event}  # fmt: skip


def test_table_mirrors_the_workflow():
    text = (ROOT / ".github" / "workflows" / "pipeline.yml").read_text()
    workflow = yaml.safe_load(text)
    triggers = workflow.get("on") or workflow[True]  # YAML 1.1 reads the key `on` as a boolean
    assert {s["cron"] for s in triggers["schedule"]} == set(d.JOBS.values())
    for job, cron in d.JOBS.items():
        # the step that picks the job, and the run name the fallback matches on
        assert re.search(rf'"{re.escape(cron)}"\)\s+job={job} ;;', text), job
        assert f"github.event.schedule == '{cron}' && '{job}'" in workflow["run-name"], job
    assert "inputs.job" in workflow["run-name"]


@pytest.mark.parametrize(
    ("job", "now", "due"),
    [
        ("daily-close", dt.datetime(2026, 12, 8, 4, 30), dt.datetime(2026, 12, 7, 22, 30)),
        # on a Sunday the last daily close was due on Friday; on a Saturday the last weekly job six days ago
        ("daily-close", dt.datetime(2026, 12, 13, 12, 0), dt.datetime(2026, 12, 11, 22, 30)),
        ("crypto-refresh", dt.datetime(2026, 12, 8, 13, 14), dt.datetime(2026, 12, 8, 1, 15)),
        ("crypto-refresh", dt.datetime(2026, 12, 8, 13, 15, 40), dt.datetime(2026, 12, 8, 13, 15)),
        ("weekly", dt.datetime(2026, 12, 12, 23, 59), dt.datetime(2026, 12, 6, 3, 0)),
        ("weekly", dt.datetime(2026, 12, 13, 3, 0), dt.datetime(2026, 12, 13, 3, 0)),
        ("pool-minute", dt.datetime(2026, 12, 8, 0, 6), dt.datetime(2026, 12, 7, 23, 7)),
    ],
)
def test_last_due(job, now, due):
    assert d.last_due(job, now.replace(tzinfo=UTC)) == due.replace(tzinfo=UTC)


def test_cron_field():
    assert d.cron_field("1,13", 0, 23) == {1, 13}
    assert d.cron_field("1-5", 0, 6) == {1, 2, 3, 4, 5}
    assert d.cron_field("*", 0, 6) == set(range(7))
    with pytest.raises(ValueError, match="outside"):
        d.cron_field("60", 0, 59)


def test_one_job_per_tick_most_important_first():
    job, state, notes = d.decide(NOW, [], {})
    assert job == "daily-close"
    assert state["daily-close"] == {"due": DUE["daily-close"], "attempts": 1}
    assert state["crypto-refresh"]["due"] is None  # still to be sent, on a later tick
    assert len(notes) == len(d.JOBS)
    assert "after daily-close" in notes[1]


def test_nothing_is_sent_while_a_run_is_queued_or_running():
    # the concurrency group keeps one pending run: a second dispatch would cancel the first
    for status in ("queued", "in_progress", "waiting", "pending", "requested"):
        runs = [
            run("backfill", "2026-12-08T04:20:00Z", status=status, conclusion="", event="workflow_dispatch")
        ]
        job, state, notes = d.decide(NOW, runs, {})
        assert job is None, status
        assert all(rec["due"] is None for rec in state.values())
        assert "waiting for run 1" in notes[0]


def test_a_run_named_after_the_job_covers_it_whoever_started_it():
    runs = [
        # GitHub's schedule 71 minutes late; a failed run, which is not retried; a run sent by hand
        run("daily-close", "2026-12-07T23:41:00Z", rid=7),
        run("crypto-refresh", "2026-12-08T02:56:13Z", conclusion="failure", rid=8),
        run("weekly", "2026-12-06T03:20:00Z", event="workflow_dispatch", rid=9),
    ]
    job, state, notes = d.decide(NOW, runs, {})
    assert job == "pool-minute"
    assert state["daily-close"] == {"due": DUE["daily-close"], "attempts": 0}
    assert "covered by run 7 (schedule)" in notes[0]


def test_a_run_from_before_the_due_time_does_not_count():
    runs = [run("pool-minute", "2026-12-08T03:40:00Z")]  # the 03:07 job, delivered late
    job, _, _ = d.decide(
        NOW, runs, {**DONE, "pool-minute": {"due": "2026-12-08T03:07:00+00:00", "attempts": 0}}
    )
    assert job == "pool-minute"


def test_head_start_for_githubs_schedule():
    now = dt.datetime(2026, 12, 8, 4, 20, tzinfo=UTC)  # 13 minutes after pool-minute was due
    job, _, notes = d.decide(
        now, [], {**DONE, "pool-minute": {"due": "2026-12-08T03:07:00+00:00", "attempts": 1}}
    )
    assert job is None
    assert "waiting 15 minutes" in notes[-1]
    job, _, _ = d.decide(
        now + dt.timedelta(minutes=2), [], DONE | {"pool-minute": {"due": None, "attempts": 0}}
    )
    assert job == "pool-minute"


def test_a_cancelled_dispatch_is_sent_again_up_to_the_limit():
    cancelled = run(
        "crypto-refresh", "2026-12-08T01:31:00Z", conclusion="cancelled", event="workflow_dispatch"
    )
    job, state, notes = d.decide(NOW, [cancelled], DONE)
    assert job == "crypto-refresh"
    assert state["crypto-refresh"]["attempts"] == 2
    assert "attempt 2" in notes[1]
    spent = {**DONE, "crypto-refresh": {"due": DUE["crypto-refresh"], "attempts": d.MAX_ATTEMPTS}}
    job, state, notes = d.decide(NOW, [cancelled], spent)
    assert job is None
    assert state == spent
    assert "gave up" in notes[1]
    # a later run that went through settles it
    job, _, _ = d.decide(NOW, [run("crypto-refresh", "2026-12-08T01:40:00Z"), cancelled], DONE)
    assert job is None


def test_recorded_dispatch_is_trusted_when_no_run_carries_the_job_name():
    # runs from before pipeline.yml had a run-name are all titled "pipeline"
    runs = [
        run("pipeline", "2026-12-08T02:56:13Z"),
        run("pipeline", "2026-12-07T22:31:40Z", event="workflow_dispatch"),
    ]
    job, state, notes = d.decide(NOW, runs, DONE)
    assert job is None
    assert state == DONE
    assert all("dispatched earlier" in n for n in notes)


def test_state_written_before_2026_12_08_is_read():
    old = dict(DUE)  # job -> bare ISO time
    job, state, _ = d.decide(NOW, [], old | {"pool-minute": "2026-12-07T23:07:00+00:00"})
    assert job == "pool-minute"
    assert state["daily-close"] == {"due": DUE["daily-close"], "attempts": 1}
    assert state["pool-minute"] == {"due": DUE["pool-minute"], "attempts": 1}
