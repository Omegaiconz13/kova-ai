"""Regression tests for S3 run-store, entity-ingest and utility findings."""

from __future__ import annotations

import base64
import gc
import json
import os
import threading
import time
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

import src.run_store.store as store_mod
import src.run_store.task_store as task_store_mod
import src.utils.media_decode as media_decode
from src.entities.ingest import (
    CashFlowIngestError,
    PanelIngestError,
    load_cashflows,
    load_panel,
)
from src.entities.models import Bond, Fund
from src.run_store.models import (
    RunStatus,
    SwarmAgentSpec,
    SwarmRun,
    SwarmTask,
    TaskStatus,
)
from src.run_store.store import SwarmStore
from src.run_store.task_store import TaskStore, resolve_dependencies
from src.utils.process import pid_is_running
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


# ---------------------------------------------------------------------------
# M81 / K12-M9 — task store read-modify-write locking
# ---------------------------------------------------------------------------


def test_update_status_serializes_read_modify_write(tmp_path, monkeypatch):
    store = TaskStore(tmp_path)
    store.save_task(
        SwarmTask(id="t1", agent_id="a", prompt_template="p", summary="init")
    )
    real_load = store.load_task
    first_loaded = threading.Event()
    release_first = threading.Event()
    calls = 0

    def hooked_load(task_id):
        nonlocal calls
        task = real_load(task_id)
        calls += 1
        if calls == 1:
            first_loaded.set()
            assert release_first.wait(timeout=5)
        return task

    monkeypatch.setattr(store, "load_task", hooked_load)
    errors: list[Exception] = []

    def run_update(**kwargs):
        try:
            store.update_status("t1", TaskStatus.in_progress, **kwargs)
        except Exception as exc:  # noqa: BLE001 - captured for the assertion below
            errors.append(exc)

    first = threading.Thread(target=run_update, kwargs={"summary": "first"})
    first.start()
    assert first_loaded.wait(timeout=5)
    second = threading.Thread(target=run_update, kwargs={"error": "second"})
    second.start()
    time.sleep(0.05)
    release_first.set()
    first.join(timeout=5)
    second.join(timeout=5)

    assert not errors, f"update_status raised: {errors!r}"
    final = store.load_task("t1")
    assert final.status is TaskStatus.in_progress
    assert final.summary == "first"
    assert final.error == "second"


def test_resolve_dependencies_serializes_with_task_store(tmp_path, monkeypatch):
    store = TaskStore(tmp_path)
    store.save_task(
        SwarmTask(
            id="t1", agent_id="a", prompt_template="p", status=TaskStatus.completed
        )
    )
    store.save_task(
        SwarmTask(
            id="t2",
            agent_id="a",
            prompt_template="p",
            status=TaskStatus.blocked,
            blocked_by=["t1"],
            summary="init",
        )
    )
    real_validate = SwarmTask.model_validate_json
    paused = False
    first_read = threading.Event()
    release_first = threading.Event()

    def hooked_validate(data, *args, **kwargs):
        nonlocal paused
        task = real_validate(data, *args, **kwargs)
        if task.id == "t2" and not paused:
            paused = True
            first_read.set()
            assert release_first.wait(timeout=5)
        return task

    monkeypatch.setattr(
        SwarmTask, "model_validate_json", staticmethod(hooked_validate)
    )
    errors: list[Exception] = []
    result: dict[str, list[str]] = {}

    def resolve():
        try:
            result["unblocked"] = resolve_dependencies(tmp_path / "tasks", "t1")
        except Exception as exc:  # noqa: BLE001 - captured for the assertion below
            errors.append(exc)

    def update():
        try:
            store.update_status("t2", TaskStatus.in_progress, summary="worker")
        except Exception as exc:  # noqa: BLE001 - captured for the assertion below
            errors.append(exc)

    resolver = threading.Thread(target=resolve)
    resolver.start()
    assert first_read.wait(timeout=5)
    updater = threading.Thread(target=update)
    updater.start()
    time.sleep(0.05)
    release_first.set()
    resolver.join(timeout=5)
    updater.join(timeout=5)

    assert not errors, f"task update raised: {errors!r}"
    final = store.load_task("t2")
    assert final.status is TaskStatus.in_progress
    assert final.summary == "worker"
    assert final.blocked_by == []
    assert result["unblocked"] == ["t2"]


def test_resolve_dependencies_unblocks_and_preserves_fields(tmp_path):
    store = TaskStore(tmp_path)
    store.save_task(
        SwarmTask(
            id="t1", agent_id="a", prompt_template="p", status=TaskStatus.completed
        )
    )
    store.save_task(
        SwarmTask(
            id="t2",
            agent_id="a",
            prompt_template="p",
            status=TaskStatus.blocked,
            blocked_by=["t1", "t3"],
            summary="keep",
        )
    )
    store.save_task(
        SwarmTask(
            id="t3",
            agent_id="a",
            prompt_template="p",
            status=TaskStatus.blocked,
            blocked_by=["t1"],
        )
    )

    unblocked = resolve_dependencies(tmp_path / "tasks", "t1")

    assert unblocked == ["t3"]
    t2 = store.load_task("t2")
    assert t2.blocked_by == ["t3"]
    assert t2.status is TaskStatus.blocked
    assert t2.summary == "keep"
    t3 = store.load_task("t3")
    assert t3.blocked_by == []
    assert t3.status is TaskStatus.pending


# ---------------------------------------------------------------------------
# L61 — input_from validator
# ---------------------------------------------------------------------------


def test_input_from_validator_rejects_non_mapping_bindings_with_value_error():
    with pytest.raises(ValueError):
        SwarmTask._validate_inputs({"data": 42})
    with pytest.raises(ValueError):
        SwarmTask._validate_inputs({"data": None})
    with pytest.raises(ValueError):
        SwarmTask._validate_inputs({"data": ["task", "s"]})
    with pytest.raises(ValueError):
        SwarmTask._validate_inputs(None)
    with pytest.raises(ValueError):
        SwarmTask(id="t", agent_id="a", prompt_template="", input_from={"data": 42})


# ---------------------------------------------------------------------------
# M83 / L63 / L64 — entity ingest
# ---------------------------------------------------------------------------


def test_load_cashflows_rejects_rows_with_extra_fields(tmp_path):
    path = tmp_path / "flows.csv"
    path.write_text(
        "date,amount,kind,currency\n2024-03-31,10,coupon,USD,EXTRA\n",
        encoding="utf-8",
    )

    with pytest.raises(CashFlowIngestError, match="more fields|columns"):
        load_cashflows(path)


def test_load_cashflows_extra_fields_on_blank_row_raise_ingest_error(tmp_path):
    path = tmp_path / "flows.csv"
    path.write_text(
        "date,amount,kind,currency\n,,,,EXTRA\n",
        encoding="utf-8",
    )

    with pytest.raises(CashFlowIngestError, match="more fields|columns"):
        load_cashflows(path)


def test_load_panel_rejects_rows_with_extra_fields(tmp_path):
    long_path = tmp_path / "panel_long.csv"
    long_path.write_text(
        "entity,date,metric,value,currency,unit\n,,,,,,EXTRA\n",
        encoding="utf-8",
    )
    with pytest.raises(PanelIngestError, match="more fields|columns"):
        load_panel(long_path)

    wide_path = tmp_path / "panel_wide.csv"
    wide_path.write_text("entity,2024-01-01\n,,EXTRA\n", encoding="utf-8")
    with pytest.raises(PanelIngestError, match="more fields|columns"):
        load_panel(
            wide_path,
            layout="wide_entities_rows",
            metric="nav",
            currency="USD",
            unit="USD",
        )


@pytest.mark.parametrize(
    ("amount", "expected"),
    [
        ("1234.567", 1234.567),
        ("0.125", 0.125),
        (".125", 0.125),
        ("-0.125", -0.125),
    ],
)
def test_load_cashflows_accepts_unambiguous_three_digit_decimals(
    tmp_path, amount, expected
):
    path = tmp_path / "flows.csv"
    kind = "capital_call" if expected < 0 else "coupon"
    path.write_text(
        f'date,amount,kind,currency\n2024-03-31,"{amount}",{kind},USD\n',
        encoding="utf-8",
    )

    assert load_cashflows(path)[0].amount == pytest.approx(expected)


@pytest.mark.parametrize("amount", ["12.000", "12.345", "123.456"])
def test_load_cashflows_still_refuses_ambiguous_three_digit_dots(tmp_path, amount):
    path = tmp_path / "flows.csv"
    path.write_text(
        f'date,amount,kind,currency\n2024-03-31,"{amount}",coupon,USD\n',
        encoding="utf-8",
    )

    with pytest.raises(CashFlowIngestError, match="decimal_separator"):
        load_cashflows(path)


@pytest.mark.parametrize("delimiter", ["||", "", 1])
def test_load_cashflows_rejects_invalid_delimiter(tmp_path, delimiter):
    path = tmp_path / "flows.csv"
    path.write_text(
        "date,amount,kind,currency\n2024-03-31,10,coupon,USD\n", encoding="utf-8"
    )

    with pytest.raises(CashFlowIngestError, match="delimiter"):
        load_cashflows(path, delimiter=delimiter)


def test_load_panel_rejects_invalid_delimiter(tmp_path):
    path = tmp_path / "panel.csv"
    path.write_text(
        "entity,date,metric,value,currency,unit\n"
        "FUNDA,2024-01-01,nav,10,USD,USD\n",
        encoding="utf-8",
    )

    with pytest.raises(PanelIngestError, match="delimiter"):
        load_panel(path, delimiter="||")


# ---------------------------------------------------------------------------
# M84 — non-finite Fund / Bond values
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf")])
def test_fund_rejects_non_finite_commitment(value):
    with pytest.raises(ValueError, match="non-negative"):
        Fund(instrument_id="F", currency="USD", commitment=value)


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf")])
def test_fund_rejects_non_finite_management_fee_rate(value):
    with pytest.raises(ValueError, match="decimal fraction"):
        Fund(instrument_id="F", currency="USD", management_fee_rate=value)


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf")])
def test_bond_rejects_non_finite_face_value(value):
    with pytest.raises(ValueError, match="face_value must be positive"):
        Bond(instrument_id="B", currency="USD", face_value=value)


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf")])
def test_bond_rejects_non_finite_coupon_rate(value):
    with pytest.raises(ValueError, match="coupon_rate"):
        Bond(instrument_id="B", currency="USD", coupon_rate=value)


# ---------------------------------------------------------------------------
# L62 — process liveness
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("pid", [0, -1, -123, 2**31, 2**63, 1.5, True])
def test_pid_is_running_rejects_invalid_pids(pid):
    assert pid_is_running(pid) is False


# ---------------------------------------------------------------------------
# K12-low — media decode size limit
# ---------------------------------------------------------------------------


def test_save_base64_data_url_rejects_oversized_payload_before_decoding(
    tmp_path, monkeypatch
):
    def fail_decode(*args, **kwargs):
        raise AssertionError("b64decode must not run for an oversized payload")

    monkeypatch.setattr(
        media_decode, "base64", SimpleNamespace(b64decode=fail_decode)
    )
    payload = base64.b64encode(b"x" * 64).decode("ascii")

    with pytest.raises(media_decode.FileSizeExceeded):
        media_decode.save_base64_data_url(
            f"data:image/png;base64,{payload}", tmp_path, max_bytes=16
        )


def test_save_base64_data_url_enforces_exact_limit(tmp_path):
    payload = base64.b64encode(b"x" * 16).decode("ascii")
    path = media_decode.save_base64_data_url(
        f"data:image/png;base64,{payload}", tmp_path, max_bytes=16
    )
    assert path.read_bytes() == b"x" * 16

    over = base64.b64encode(b"x" * 17).decode("ascii")
    with pytest.raises(media_decode.FileSizeExceeded):
        media_decode.save_base64_data_url(
            f"data:image/png;base64,{over}", tmp_path, max_bytes=16
        )


def test_task_store_locks_are_shared_while_alive_and_reclaimed_when_idle(tmp_path):
    first = TaskStore(tmp_path / "run-a")
    second = TaskStore(tmp_path / "run-a")
    assert first._lock is second._lock
    del first
    third = TaskStore(tmp_path / "run-a")
    assert third._lock is second._lock

    keys = []
    for index in range(25):
        TaskStore(tmp_path / f"run-{index}")
        keys.append((tmp_path / f"run-{index}" / "tasks").resolve())
    del second, third
    gc.collect()

    assert not any(key in task_store_mod._LOCKS for key in keys)
