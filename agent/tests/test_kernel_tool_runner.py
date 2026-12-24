"""Regression tests for kernel tool timeout error payloads."""

from __future__ import annotations

import contextlib
import json
import time

from src.kernel.tool_runner import wait_for_tool


def _run_tool(**overrides):
    kwargs = dict(
        tool_name="write_tool",
        call_id="call-1",
        invoke=lambda: (time.sleep(0.2), '{"status":"ok"}')[1],
        readonly=False,
        detachable=True,
        timeout=0.02,
        cancelled=lambda: False,
        heartbeat=lambda callback: contextlib.nullcontext(),
        set_emitter=lambda callback: None,
        progress=lambda *args, **kwargs: None,
        post_result=None,
    )
    kwargs.update(overrides)
    return wait_for_tool(**kwargs)


def test_side_effecting_timeout_keeps_timeout_seconds() -> None:
    """A timed-out write must report both unknown outcome and the timeout."""
    result, _ = _run_tool()

    payload = json.loads(result)
    assert payload["status"] == "error"
    assert payload["error_code"] == "tool_outcome_unknown"
    assert payload["outcome"] == "unknown"
    assert payload["timeout_seconds"] == 0.02


def test_side_effecting_cancel_does_not_report_timeout_seconds() -> None:
    """Cancellation is not a timeout and must not carry timeout_seconds."""
    result, _ = _run_tool(cancelled=lambda: True, timeout=5.0)

    payload = json.loads(result)
    assert payload["error_code"] == "tool_outcome_unknown"
    assert "timeout_seconds" not in payload


def test_readonly_timeout_reports_timeout_seconds() -> None:
    """Read-only timeouts keep their retryable error code and timeout value."""
    result, _ = _run_tool(readonly=True)

    payload = json.loads(result)
    assert payload["error_code"] == "tool_timeout"
    assert payload["timeout_seconds"] == 0.02
