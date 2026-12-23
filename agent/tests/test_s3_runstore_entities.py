"""Regression tests for S3 run-store, entity-ingest and utility findings."""

from __future__ import annotations

import json
import os
from datetime import datetime, timedelta, timezone

import pytest

import src.run_store.store as store_mod
from src.run_store.models import (
    RunStatus,
    SwarmAgentSpec,
    SwarmRun,
    SwarmTask,
)
from src.run_store.store import SwarmStore
from tests.module_os_helpers import patch_module_os


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat()


def _base_run(
    run_id: str = "r",
    *,
    created_at: str | None = None,
    kind: str | None = None,
    status: RunStatus = RunStatus.pending,
) -> SwarmRun:
    agent = SwarmAgentSpec(id="analyst", role="Analyst", system_prompt="x")
    task = SwarmTask(id="t1", agent_id="analyst", prompt_template="do x")
    return SwarmRun(
        id=run_id,
        preset_name="demo",
        created_at=created_at or _iso(datetime.now(timezone.utc)),
        agents=[agent],
        tasks=[task],
        kind=kind,
        status=status,
    )


# ---------------------------------------------------------------------------
# M79 / M80 / L59 / L60 — run store
# ---------------------------------------------------------------------------


def test_reap_stale_running_runs_skips_corrupt_run_record(tmp_path, monkeypatch):
    monkeypatch.setattr(store_mod, "_REPLACE_BACKOFF", (0, 0, 0, 0, 0))
    store = SwarmStore(tmp_path)
    stale = _base_run(
        "r-stale",
        created_at=_iso(datetime.now(timezone.utc) - timedelta(hours=2)),
        status=RunStatus.running,
    )
    store.create_run(stale)
    bad = tmp_path / "r-bad"
    bad.mkdir()
    (bad / "run.json").write_text("{not valid json", encoding="utf-8")

    reaped = store.reap_stale_running_runs()

    assert reaped == ["r-stale"]
    assert store.load_run("r-stale").status is RunStatus.failed


def test_reap_stale_running_runs_recovers_stale_desk_run_without_lease(tmp_path):
    store = SwarmStore(tmp_path)
    run = _base_run(
        "r-desk",
        created_at=_iso(datetime.now(timezone.utc) - timedelta(hours=2)),
        kind="desk",
        status=RunStatus.running,
    )
    store.create_run(run)
    rd = store.run_dir(run.id)
    (rd / "lead.json").write_text(
        json.dumps({"title": "Desk", "as_of": None, "required": []}), encoding="utf-8"
    )
    (rd / "lead-usage.json").write_text(
        json.dumps(
            {
                "input_tokens": 10,
                "output_tokens": 5,
                "total_tokens": 15,
                "requests": 1,
            }
        ),
        encoding="utf-8",
    )
    staged = {
        "report_markdown": "Verified report.",
        "completed_at": _iso(datetime.now(timezone.utc)),
        "status": "complete",
        "summary": "Verified report.",
        "missing_steps": [],
        "unverified_count": 0,
        "proposed_count": 0,
        "derived_count": 0,
        "error": None,
        "citations": [],
    }
    (rd / "lead-result.json").write_text(json.dumps(staged), encoding="utf-8")

    reaped = store.reap_stale_running_runs()

    assert reaped == ["r-desk"]
    reloaded = store.load_run("r-desk")
    assert reloaded.status is RunStatus.completed
    assert reloaded.total_input_tokens == 10
    assert reloaded.total_output_tokens == 5
    assert reloaded.token_source == "provider"
    assert (rd / "lead-report.md").read_text(encoding="utf-8") == "Verified report."
    assert any(event.type == "desk.finished" for event in store.read_events("r-desk"))


def test_list_runs_skips_unreadable_run_json(tmp_path):
    store = SwarmStore(tmp_path)
    store.create_run(_base_run("r-good"))
    bad = tmp_path / "r-bad"
    bad.mkdir()
    (bad / "run.json").mkdir()

    runs = store.list_runs()

    assert [run.id for run in runs] == ["r-good"]


def test_atomic_write_fsyncs_before_replace(tmp_path, monkeypatch):
    store = SwarmStore(tmp_path)
    target = tmp_path / "state.json"
    events: list[str] = []
    real_fsync = os.fsync
    real_replace = os.replace

    def recording_fsync(fd):
        events.append("fsync")
        return real_fsync(fd)

    def recording_replace(src, dst, *args, **kwargs):
        events.append("replace")
        return real_replace(src, dst, *args, **kwargs)

    patch_module_os(
        monkeypatch, store_mod, fsync=recording_fsync, replace=recording_replace
    )
    store._atomic_write(target, "payload")

    assert target.read_text(encoding="utf-8") == "payload"
    assert "fsync" in events and "replace" in events
    assert events.index("fsync") < events.index("replace")
    if os.name != "nt":
        assert events.count("fsync") >= 2
