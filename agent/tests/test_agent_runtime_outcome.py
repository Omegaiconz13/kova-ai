"""Regression tests for turn-scoped output and stalled-run end records."""

from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from types import SimpleNamespace

from src.agent.loop_watchdog import StallWatchdog
from src.config.accessor import get_env_config
from src.product.outcome import finish_outcome
from src.product.tool_results import ARCHIVE_MANIFEST, _archive_backtest_result
from src.tools.path_utils import FileRoots


class _Trace:
    def __init__(self) -> None:
        self.events: list[dict] = []

    def write(self, event: dict) -> None:
        self.events.append(event)


class _StateStore:
    def __init__(self) -> None:
        self.marks: list[tuple] = []

    def mark_failure(self, run_dir: Path, reason: str) -> None:
        self.marks.append(("failure", reason))

    def mark_success(self, run_dir: Path) -> None:
        self.marks.append(("success",))

    def mark_cancelled(self, run_dir: Path, reason: str) -> None:
        self.marks.append(("cancelled", reason))


def _runtime() -> SimpleNamespace:
    return SimpleNamespace(
        provider="openai",
        configured_model="gpt-test",
        reasoning_effort="low",
        selection="configured",
    )


def _activity(**overrides) -> SimpleNamespace:
    base = dict(stall_reason=None, cancel=threading.Event(), iteration=1)
    base.update(overrides)
    return SimpleNamespace(**base)


def _state(
    run_dir: Path,
    trace: _Trace,
    *,
    run_started_wall: float,
    final_content: str = "",
    empty_model_response_iter: int | None = None,
) -> SimpleNamespace:
    return SimpleNamespace(
        run_dir=run_dir,
        state_store=_StateStore(),
        no_progress_reason=None,
        content_filter_circuit_breaker=False,
        final_content=final_content,
        released_fallback=False,
        released_fallback_reason=None,
        user_message="anything",
        run_started_wall=run_started_wall,
        empty_model_response_iter=empty_model_response_iter,
        truncation_reason=None,
        context=SimpleNamespace(),
        trace=trace,
        session_id="",
        last_response_model=None,
        content_filter_count=0,
    )


def _finish(state, activity, *, iterations=1, max_iterations=3):
    return finish_outcome(
        state,
        iterations=iterations,
        activity=activity,
        runtime=_runtime(),
        max_iterations=max_iterations,
        budget_reason=None,
        waiting_user=False,
        pending_write=lambda *_: None,
    )


def test_stale_metrics_from_earlier_turn_do_not_count_as_output(tmp_path: Path) -> None:
    """A reused run dir must not turn an empty turn into success."""
    run_dir = tmp_path / "run"
    artifacts = run_dir / "artifacts"
    artifacts.mkdir(parents=True)
    metrics = artifacts / "metrics.csv"
    metrics.write_text("return\n0.1\n", encoding="utf-8")
    started = time.time()
    os.utime(metrics, (started - 10, started - 10))
    trace = _Trace()
    state = _state(
        run_dir, trace, run_started_wall=started, empty_model_response_iter=2
    )

    result = _finish(state, _activity(), iterations=2)

    assert result["status"] == "failed"
    assert result["reason"].startswith("empty_model_response")


def test_metrics_written_during_turn_count_as_output(tmp_path: Path) -> None:
    """A metrics file written after turn start still counts as output."""
    run_dir = tmp_path / "run"
    artifacts = run_dir / "artifacts"
    artifacts.mkdir(parents=True)
    started = time.time() - 10
    (artifacts / "metrics.csv").write_text("return\n0.1\n", encoding="utf-8")
    trace = _Trace()
    state = _state(run_dir, trace, run_started_wall=started)

    result = _finish(state, _activity())

    assert result["status"] == "success"


def test_stalled_run_writes_only_the_watchdog_end_event(tmp_path: Path) -> None:
    """finish_outcome must not add a second terminal end record after a stall."""
    run_dir = tmp_path / "run"
    run_dir.mkdir()
    trace = _Trace()
    reason = "run stalled: no LLM completion or tool result for 10s (stall watchdog)"
    trace.write(
        {"type": "end", "iter": 1, "status": "failed", "reason": reason, "stalled": True}
    )
    state = _state(run_dir, trace, run_started_wall=time.time())

    result = _finish(state, _activity(stall_reason=reason))

    assert result["status"] == "failed"
    ends = [event for event in trace.events if event.get("type") == "end"]
    assert len(ends) == 1
    assert ends[0]["stalled"] is True


def test_archived_backtest_with_preserved_mtime_counts_as_output(
    tmp_path: Path, monkeypatch
) -> None:
    """A fresh archive manifest proves a preserved-mtime archive belongs to this turn."""
    monkeypatch.setenv("VIBE_TRADING_ALLOWED_RUN_ROOTS", str(tmp_path))
    source = tmp_path / "source-run"
    (source / "artifacts").mkdir(parents=True)
    old = time.time() - 600
    metrics = source / "artifacts" / "metrics.csv"
    metrics.write_text("return\n0.1\n", encoding="utf-8")
    os.utime(metrics, (old, old))
    run_dir = tmp_path / "run"
    run_dir.mkdir()
    started = time.time() - 1

    assert _archive_backtest_result(
        json.dumps({"status": "ok", "run_dir": str(source)}),
        str(run_dir),
        roots=FileRoots.from_config(get_env_config().api),
    )

    copied = run_dir / "artifacts" / "metrics.csv"
    assert copied.stat().st_mtime < started
    assert (run_dir / ARCHIVE_MANIFEST).stat().st_mtime >= started

    result = _finish(_state(run_dir, _Trace(), run_started_wall=started), _activity())

    assert result["status"] == "success"


def test_fresh_non_metrics_artifact_counts_as_output(tmp_path: Path) -> None:
    """Any fresh task artifact in the run can establish this turn's output."""
    run_dir = tmp_path / "run"
    artifacts = run_dir / "artifacts"
    artifacts.mkdir(parents=True)
    metrics = artifacts / "metrics.csv"
    metrics.write_text("return\n0.1\n", encoding="utf-8")
    started = time.time() - 5
    os.utime(metrics, (started - 10, started - 10))
    (artifacts / "equity.csv").write_text("equity\n1\n", encoding="utf-8")

    result = _finish(_state(run_dir, _Trace(), run_started_wall=started), _activity())

    assert result["status"] == "success"


def test_fresh_runtime_artifact_does_not_count_as_output(tmp_path: Path) -> None:
    """A turn-written runtime record is not task output; a stale empty turn still fails."""
    run_dir = tmp_path / "run"
    artifacts = run_dir / "artifacts"
    artifacts.mkdir(parents=True)
    metrics = artifacts / "metrics.csv"
    metrics.write_text("return\n0.1\n", encoding="utf-8")
    started = time.time() - 10
    os.utime(metrics, (started - 10, started - 10))
    (artifacts / "identity_evidence.json").write_text("{}", encoding="utf-8")

    result = _finish(
        _state(
            run_dir, _Trace(), run_started_wall=started, empty_model_response_iter=2
        ),
        _activity(),
    )

    assert result["status"] == "failed"
    assert result["reason"].startswith("empty_model_response")


class _FastEvent(threading.Event):
    def wait(self, timeout: float | None = None) -> bool:
        return super().wait(0.01)


class _FailingEndTrace(_Trace):
    def __init__(self) -> None:
        super().__init__()
        self.fail_end = True

    def write(self, event: dict) -> None:
        if event.get("type") == "end" and self.fail_end:
            self.fail_end = False
            raise OSError("recorder closed")
        super().write(event)


def test_watchdog_write_failure_leaves_end_record_for_finish_outcome(
    tmp_path: Path,
) -> None:
    """A failed watchdog trace write must not suppress finish_outcome's own end event."""
    run_dir = tmp_path / "run"
    run_dir.mkdir()
    trace = _FailingEndTrace()
    state = _state(run_dir, trace, run_started_wall=time.time())
    activity = _activity(done=_FastEvent(), last_activity=time.time() - 100)
    watchdog = StallWatchdog(activity, lambda *_: None)

    watchdog.watch(
        trace, run_dir, state.state_store, timeout=1.0, run_done=activity.done
    )

    assert activity.stall_reason is not None
    assert not [event for event in trace.events if event.get("type") == "end"]

    result = _finish(state, activity)

    assert result["status"] == "failed"
    assert "stall watchdog" in result["reason"]
    ends = [event for event in trace.events if event.get("type") == "end"]
    assert len(ends) == 1
    assert ends[0]["status"] == "failed"


def test_watchdog_skips_end_after_finish_outcome_wrote_one(tmp_path: Path) -> None:
    """A watchdog trip after the turn wrote its end record must not add a second one."""
    run_dir = tmp_path / "run"
    run_dir.mkdir()
    trace = _Trace()
    state = _state(
        run_dir, trace, run_started_wall=time.time() - 10, final_content="done"
    )
    activity = _activity(done=_FastEvent(), last_activity=time.time() - 100)
    watchdog = StallWatchdog(activity, lambda *_: None)

    first = _finish(state, activity)
    assert first["status"] == "success"

    watchdog.watch(
        trace, run_dir, state.state_store, timeout=1.0, run_done=activity.done
    )

    ends = [event for event in trace.events if event.get("type") == "end"]
    assert len(ends) == 1
    assert ends[0]["status"] == "success"
    assert activity.stall_reason is None
    assert not activity.cancel.is_set()
    assert state.state_store.marks == [("success",)]
