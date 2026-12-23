"""Stall watchdog state for an agent turn."""

from __future__ import annotations

import threading
import time
from pathlib import Path
from typing import Any

from src.kernel import events as vocabulary
from src.product.outcome import (
    end_record_lock,
    end_record_written,
    mark_end_record_written,
    prepare_end_record,
)


class StallWatchdog:
    """Watch one run's forward progress and cancel it after a hard idle limit.

    Args:
        activity: Run tracker supplying the latest activity and completion and cancellation events.
        emit: Sink for stall warnings and terminal stall events.
    """

    def __init__(self, activity, emit) -> None:
        self.activity = activity
        self.emit = emit
        self.reason: str | None = None
        prepare_end_record(activity)

    def start(self, trace: Any, run_dir: Path, state_store: Any, timeout: float) -> None:
        """Start a daemon watcher when the configured timeout is positive.

        Args:
            trace: Sink for the terminal failure trace.
            run_dir: Run directory whose state is updated if the run stalls.
            state_store: Store used to mark a stalled run as failed.
            timeout: Idle threshold in seconds. Nonpositive values disable the watcher.
        """
        prepare_end_record(self.activity)
        if timeout <= 0:
            return
        run_done = self.activity.done
        thread = threading.Thread(
            target=self.watch,
            args=(trace, run_dir, state_store, timeout, run_done),
            name="run-stall-watchdog",
            daemon=True,
        )
        thread.start()

    def watch(self, trace: Any, run_dir: Path, state_store: Any, timeout: float, run_done) -> None:
        """Fail the run after two consecutive observations beyond the idle threshold.

        Args:
            trace: Sink for the terminal failure trace.
            run_dir: Run directory whose state is updated if the run stalls.
            state_store: Store used to mark a stalled run as failed.
            timeout: Idle threshold in seconds used to derive the polling interval.
            run_done: Completion event captured when this watchdog was started.
        """
        warned = False
        while not run_done.is_set():
            wait_s = min(30.0, max(5.0, timeout / 4))
            if run_done.wait(timeout=wait_s):
                return
            if run_done.is_set():
                return
            idle = time.time() - self.activity.last_activity
            if idle < timeout:
                warned = False
                continue
            if not warned:
                warned = True
                self.emit(vocabulary.ITEM_DELTA, {"kind": vocabulary.RUN_STALL_WARNING, "idle_s": round(idle, 1), "timeout_s": timeout})
                continue
            reason = (
                "run stalled: no LLM completion or tool result for "
                + str(int(idle)) + "s (stall watchdog)"
            )
            with end_record_lock(self.activity):
                if run_done.is_set() or end_record_written(self.activity):
                    return
                self.reason = reason
                self.activity.stall_reason = reason
                try:
                    trace.write({"type": "end", "iter": self.activity.iteration, "status": "failed", "reason": reason, "stalled": True})
                except Exception:
                    pass
                else:
                    mark_end_record_written(self.activity)
                try:
                    state_store.mark_failure(run_dir, reason)
                except Exception:
                    pass
            self.emit(vocabulary.ITEM_DELTA, {"kind": vocabulary.RUN_STALLED, "reason": reason})
            self.activity.cancel.set()
            return
