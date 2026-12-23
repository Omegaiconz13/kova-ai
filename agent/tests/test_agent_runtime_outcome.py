"""Regression tests for turn-scoped output and stalled-run end records."""

from __future__ import annotations

import os
import threading
import time
from pathlib import Path
from types import SimpleNamespace

from src.product.outcome import finish_outcome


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
