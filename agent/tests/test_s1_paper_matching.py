"""Regression tests for the S1 paper matching review fixes."""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
from pathlib import Path

import pandas as pd
import pytest

from src.paper.matching import strategy_exec
from src.paper.matching.schema import AccountState
from src.paper.matching.strategy_api import StrategyExecutor


def test_signal_executor_skips_empty_history_frames() -> None:
    class SignalEngine:
        def generate(self, frames):
            assert frames["EMPTY"].empty
            return {"FULL": pd.Series([1.0], index=pd.to_datetime(["2026-01-02"]))}

    executor = StrategyExecutor(SignalEngine, orders=False)
    frames = {
        "FULL": pd.DataFrame({"close": [10.0]}, index=pd.to_datetime(["2026-01-02"])),
        "EMPTY": pd.DataFrame({"close": []}, index=pd.to_datetime([])),
    }
    assert executor.execute("2026-01-05", frames) == {"FULL": 1.0}


def test_signal_executor_rejects_signal_for_empty_history_symbol() -> None:
    class SignalEngine:
        def generate(self, frames):
            return {
                "FULL": pd.Series([1.0], index=pd.to_datetime(["2026-01-02"])),
                "EMPTY": pd.Series([0.0], index=pd.to_datetime(["2026-01-02"])),
            }

    executor = StrategyExecutor(SignalEngine, orders=False)
    frames = {
        "FULL": pd.DataFrame({"close": [10.0]}, index=pd.to_datetime(["2026-01-02"])),
        "EMPTY": pd.DataFrame({"close": []}, index=pd.to_datetime([])),
    }
    with pytest.raises(ValueError, match="series for each symbol"):
        executor.execute("2026-01-05", frames)


@pytest.mark.parametrize(
    "source",
    [
        'UNIVERSE = ("SYM-A",)\nUNIVERSE += ("SYM-B",)\n',
        'UNIVERSE = ["SYM-A"]\nUNIVERSE.append("SYM-B")\n',
        'UNIVERSE = ["SYM-A"]\nUNIVERSE.extend(["SYM-B"])\n',
        'UNIVERSE = ("SYM-A",)\ndel UNIVERSE\n',
        'UNIVERSE = ["SYM-A"]\nUNIVERSE[0] = "SYM-B"\n',
        'UNIVERSE = ["SYM-A"]\nif True:\n    UNIVERSE.append("SYM-B")\n',
    ],
)
def test_declared_universe_degrades_on_later_mutation(source: str) -> None:
    assert strategy_exec._declared_universe(source) == ()


def test_declared_universe_keeps_last_plain_literal_binding() -> None:
    source = 'UNIVERSE = ("SYM-A",)\nUNIVERSE = ("SYM-B",)\n'
    assert strategy_exec._declared_universe(source) == ("SYM-B",)


class _FakeConnection:
    def __init__(self, isolation: str | None = "isolated", *, set_on_recv: bool = False) -> None:
        self.closed = False
        self._reported = isolation
        self.isolation = None if set_on_recv else isolation
        self._set_on_recv = set_on_recv

    def poll(self, timeout: float) -> bool:
        return True

    def recv(self):
        if self._set_on_recv:
            self.isolation = self._reported
            self._set_on_recv = False
        return ("ready",)

    def close(self) -> None:
        self.closed = True


class _ExitedProcess:
    def poll(self):
        return 0

    def kill(self) -> None:
        raise AssertionError("an exited child must not be killed")

    def wait(self, timeout=None):
        return 0


class _HangingProcess:
    def __init__(self) -> None:
        self.killed = False

    def poll(self):
        return None

    def kill(self) -> None:
        self.killed = True

    def wait(self, timeout=None):
        raise subprocess.TimeoutExpired("strategy", timeout)


def test_execute_days_closes_connection_when_wait_times_out(monkeypatch) -> None:
    connection = _FakeConnection()
    process = _HangingProcess()
    monkeypatch.setattr(
        strategy_exec, "start_strategy_process", lambda payload, **kwargs: (process, connection))
    sentinel = object()
    result = strategy_exec._execute_days(
        market_data=None, days=("2026-02-05",), path=Path("strategy.py"), source="",
        day_timeout=1.0, ctx_symbols=(), run_loop=lambda **kwargs: sentinel)
    assert result is sentinel
    assert process.killed
    assert connection.closed


def test_execute_days_reads_isolation_after_ready(monkeypatch) -> None:
    connection = _FakeConnection("isolated", set_on_recv=True)
    process = _ExitedProcess()
    monkeypatch.setattr(
        strategy_exec, "start_strategy_process", lambda payload, **kwargs: (process, connection))
    sentinel = object()
    result = strategy_exec._execute_days(
        market_data=None, days=("2026-02-05",), path=Path("strategy.py"), source="",
        day_timeout=1.0, ctx_symbols=(), run_loop=lambda **kwargs: sentinel)
    assert result is sentinel
    assert connection.isolation == "isolated"
    assert connection.closed


@pytest.mark.parametrize("reported", ["none", None], ids=["none-status", "missing-status"])
def test_execute_days_fails_without_isolated_status(monkeypatch, reported) -> None:
    connection = _FakeConnection(reported)
    process = _ExitedProcess()
    monkeypatch.setattr(
        strategy_exec, "start_strategy_process", lambda payload, **kwargs: (process, connection))
    called = False

    def run_loop(**kwargs):
        nonlocal called
        called = True
        raise AssertionError("run_loop must not start without isolation")

    with pytest.raises(strategy_exec._StrategyDayFailure) as excinfo:
        strategy_exec._execute_days(
            market_data=None, days=("2026-02-05",), path=Path("strategy.py"), source="",
            day_timeout=1.0, ctx_symbols=(), run_loop=run_loop)
    assert excinfo.value.day == "2026-02-05"
    assert excinfo.value.class_name == strategy_exec.StrategyIsolationError.__name__
    assert not called
    assert connection.closed


def test_matching_strategy_child_runs_under_sandbox(tmp_path) -> None:
    from src.paper.matching.strategy_process import start_strategy_process

    witness = tmp_path / "witness.txt"
    witness.write_text("private", encoding="utf-8")
    parent_home = str(Path.home())
    parent_tmp = tempfile.gettempdir()
    source = f'''"""Sandbox probe strategy."""
import json
import os
import socket
import tempfile
from pathlib import Path


class SignalEngine:
    def generate_signals(self, ctx, trade_date):
        def denied(operation):
            try:
                operation()
            except OSError:
                return True
            return False

        def connect():
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as client:
                client.settimeout(0.2)
                client.connect(("127.0.0.1", 9))

        home = str(Path.home())
        tmp = tempfile.gettempdir()
        result = {{
            "h": home,
            "hp": home != {parent_home!r},
            "tp": tmp == home and tmp != {parent_tmp!r},
            "s": os.getsid(0) == os.getpid() if hasattr(os, "getsid") else None,
            "r": denied(lambda: Path({str(witness)!r}).read_bytes()),
            "w": denied(lambda: Path({str(witness)!r}).write_bytes(b"x")),
            "c": denied(connect),
        }}
        return [{{"symbol": "PROBE", "side": "buy", "qty": 1, "reason": json.dumps(result)}}]
'''
    payload = {
        "source": source,
        "filename": "probe.py",
        "days": ("2026-01-02",),
        "symbols": (),
    }
    process, connection = start_strategy_process(payload)
    home = None
    try:
        assert connection.poll(30), "no worker startup"
        assert connection.recv() == ("ready",)
        connection.send((AccountState(cash=1000.0, positions=()), {}))
        assert connection.poll(30)
        message = connection.recv()
        assert message[0] == "day" and message[1] == "2026-01-02"
        result = json.loads(message[2][0]["reason"])
        assert connection.poll(10)
        assert connection.recv() == ("done",)
        process.wait(timeout=10)
        assert connection.isolation in ("isolated", "none")
        assert result["hp"] is True
        assert result["tp"] is True
        if os.name == "posix":
            assert result["s"] is True
        if connection.isolation == "isolated":
            assert result["r"] is True
            assert result["w"] is True
            assert result["c"] is True
        assert witness.read_text(encoding="utf-8") == "private"
        home = Path(result["h"])
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=5)
        connection.close()
    assert home is not None and not home.exists()
