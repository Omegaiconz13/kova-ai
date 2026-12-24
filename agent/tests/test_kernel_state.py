"""Regression tests for kernel run activity state."""

from __future__ import annotations

from threading import Event

from src.kernel.state import RunActivity


def test_start_resets_iteration_for_a_reused_runtime() -> None:
    """A new turn must start counting iterations from zero."""
    activity = RunActivity(Event())
    activity.iteration = 7
    activity.stall_reason = "stalled"
    activity.done.set()

    activity.start()

    assert activity.iteration == 0
    assert activity.stall_reason is None
    assert not activity.done.is_set()
