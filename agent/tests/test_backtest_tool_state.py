"""The backtest tool must record state.json so evidence ingestion can tell run status.

refresh_strategy_evidence fail-closes on runs without state.json, which used to
be written only by the runtime loop — so every tool-driven run was rejected as
unknown-provenance despite complete artifacts (#1412). These tests pin the
tool-side lifecycle recording: success and failure after an engine execution,
and no state file when validation rejects the run before the engine starts.
"""

from __future__ import annotations

from src.tools.path_utils import FileRoots
from src.config.accessor import get_env_config


import json
from dataclasses import dataclass, field
from pathlib import Path
from unittest.mock import patch

import pytest

from src.tools.backtest_tool import run_backtest


@dataclass
class _FakeRunResult:
    success: bool
    exit_code: int
    stdout: str = ""
    stderr: str = ""
    artifacts: dict = field(default_factory=dict)
    timed_out: bool = False


@pytest.fixture()
def tool_run_dir(tmp_path, monkeypatch) -> Path:
    monkeypatch.setenv("VIBE_TRADING_ALLOWED_RUN_ROOTS", str(tmp_path))
    run_dir = tmp_path / "run"
    (run_dir / "code").mkdir(parents=True)
    (run_dir / "config.json").write_text(json.dumps({"source": "yfinance"}), encoding="utf-8")
    (run_dir / "code" / "signal_engine.py").write_text("", encoding="utf-8")
    return run_dir


def _run_with_result(run_dir: Path, result: _FakeRunResult) -> dict:
    with patch("src.tools.backtest_tool.emit_progress"), patch("src.tools.backtest_tool.Runner") as runner_cls:
        runner_cls.return_value.execute.return_value = result
        return json.loads(run_backtest(str(run_dir), roots=FileRoots.from_config(get_env_config().api)))


def test_successful_run_records_state_success(tool_run_dir):
    envelope = _run_with_result(tool_run_dir, _FakeRunResult(
        success=True, exit_code=0, stdout="ordinary result\n", stderr="ordinary diagnostic\n",
    ))

    assert envelope["status"] == "ok"
    assert envelope["stdout"] == "ordinary result\n"
    assert envelope["stderr"] == "ordinary diagnostic\n"
    state = json.loads((tool_run_dir / "state.json").read_text(encoding="utf-8"))
    assert state == {"status": "success"}


def test_failed_run_records_state_failed_with_exit_code(tool_run_dir):
    envelope = _run_with_result(tool_run_dir, _FakeRunResult(success=False, exit_code=3, stderr="boom"))

    assert envelope["status"] == "error"
    state = json.loads((tool_run_dir / "state.json").read_text(encoding="utf-8"))
    assert state == {"status": "failed", "reason": "backtest engine exited with code 3"}


def test_validation_error_records_no_state(tool_run_dir):
    (tool_run_dir / "config.json").unlink()

    envelope = json.loads(run_backtest(str(tool_run_dir), roots=FileRoots.from_config(get_env_config().api)))

    assert envelope["status"] == "error"
    assert not (tool_run_dir / "state.json").exists()


@pytest.mark.parametrize(
    "content, expected",
    [
        ('["source"]', "JSON object"),
        ('"source"', "JSON object"),
        ("5", "JSON object"),
        ('{"source": []}', "source must be one of"),
        (None, "parse error"),
    ],
)
def test_malformed_config_returns_error_envelope(tool_run_dir, content, expected):
    config_path = tool_run_dir / "config.json"
    if content is None:
        config_path.write_bytes(b"\xff\xfe")
    else:
        config_path.write_text(content, encoding="utf-8")

    envelope = json.loads(run_backtest(str(tool_run_dir), roots=FileRoots.from_config(get_env_config().api)))

    assert envelope["status"] == "error"
    assert expected in envelope["error"]
    assert not (tool_run_dir / "state.json").exists()


def test_unreadable_config_directory_returns_error_envelope(tool_run_dir):
    config_path = tool_run_dir / "config.json"
    config_path.unlink()
    config_path.mkdir()

    envelope = json.loads(run_backtest(str(tool_run_dir), roots=FileRoots.from_config(get_env_config().api)))

    assert envelope["status"] == "error"
    assert "config.json read error" in envelope["error"]
    assert not (tool_run_dir / "state.json").exists()


def test_validation_error_names_the_directory_it_checked(tool_run_dir):
    """The path matters: a caller whose run_dir was supplied by someone else
    (e.g. a swarm worker injecting the agent workspace) has no way to tell that
    the tool looked somewhere other than the path it passed."""
    (tool_run_dir / "config.json").unlink()

    envelope = json.loads(run_backtest(str(tool_run_dir), roots=FileRoots.from_config(get_env_config().api)))

    assert str(tool_run_dir) in envelope["error"]
    assert "hint" in envelope, "a missing artifact names what to do next"


def test_missing_signal_engine_names_the_directory_it_checked(tool_run_dir):
    (tool_run_dir / "code" / "signal_engine.py").unlink()

    envelope = json.loads(run_backtest(str(tool_run_dir), roots=FileRoots.from_config(get_env_config().api)))

    assert envelope["status"] == "error"
    assert str(tool_run_dir) in envelope["error"]
    assert "hint" in envelope


def test_timeout_records_state_failed_and_returns_error_envelope(tool_run_dir):
    with patch("src.tools.backtest_tool.emit_progress"), patch("src.tools.backtest_tool.Runner") as runner_cls:
        runner_cls.return_value.timeout = 300
        runner_cls.return_value.execute.return_value = _FakeRunResult(
            success=False, exit_code=124, timed_out=True
        )
        envelope = json.loads(run_backtest(str(tool_run_dir), roots=FileRoots.from_config(get_env_config().api)))

    assert envelope["status"] == "error"
    assert envelope["error"] == "backtest engine timed out after 300s"
    assert envelope["exit_code"] == 124
    state = json.loads((tool_run_dir / "state.json").read_text(encoding="utf-8"))
    assert state == {"status": "failed", "reason": "backtest engine timed out after 300s"}


def test_backtest_uses_configured_tool_timeout(tool_run_dir, monkeypatch):
    monkeypatch.setenv("VIBE_TRADING_TOOL_TIMEOUT_SECONDS", "42")
    with patch("src.tools.backtest_tool.emit_progress"), patch("src.tools.backtest_tool.Runner") as runner_cls:
        runner_cls.return_value.execute.return_value = _FakeRunResult(success=True, exit_code=0)
        run_backtest(str(tool_run_dir), roots=FileRoots.from_config(get_env_config().api))

    assert runner_cls.call_args.kwargs == {"timeout": 42.0}


def test_timeout_includes_partial_runner_output_preview(tool_run_dir):
    with patch("src.tools.backtest_tool.emit_progress"), patch("src.tools.backtest_tool.Runner") as runner_cls:
        runner_cls.return_value.timeout = 300
        runner_cls.return_value.execute.return_value = _FakeRunResult(
            success=False,
            exit_code=124,
            stdout="partial stdout",
            stderr="partial stderr",
            timed_out=True,
        )
        envelope = json.loads(run_backtest(str(tool_run_dir), roots=FileRoots.from_config(get_env_config().api)))

    assert envelope["stdout"] == "partial stdout"
    assert envelope["stderr"] == "partial stderr"


def test_timeout_with_real_runner_records_failure_and_keeps_logs(
    tool_run_dir, tmp_path, monkeypatch: pytest.MonkeyPatch
):
    from src.core import runner as runner_mod
    from src.core.runner import Runner

    marker = "fixture_backtest_timeout_credential"
    slow_python = tmp_path / "slow-python"
    slow_python.write_text(
        "#!/bin/sh\n"
        "echo 'loading data'\n"
        f"echo 'api_key={marker}'\n"
        f"echo 'Authorization: Bearer {marker}' >&2\n"
        "exec sleep 30\n",
        encoding="utf-8",
    )
    slow_python.chmod(0o755)
    monkeypatch.setattr(Runner, "_pick_python_interpreter", lambda self: str(slow_python))
    monkeypatch.setattr(runner_mod, "_landlock_confined", lambda cmd, **kwargs: cmd)
    monkeypatch.setenv("VIBE_TRADING_TOOL_TIMEOUT_SECONDS", "1")

    response = run_backtest(str(tool_run_dir), roots=FileRoots.from_config(get_env_config().api))
    envelope = json.loads(response)

    assert envelope["status"] == "error"
    assert envelope["error"] == "backtest engine timed out after 1.0s"
    assert envelope["exit_code"] == 124
    state = json.loads((tool_run_dir / "state.json").read_text(encoding="utf-8"))
    assert state == {"status": "failed", "reason": "backtest engine timed out after 1.0s"}
    stdout = (tool_run_dir / "logs" / "runner_stdout.txt").read_text(encoding="utf-8")
    stderr = (tool_run_dir / "logs" / "runner_stderr.txt").read_text(encoding="utf-8")
    assert "loading data" in stdout
    assert marker not in stdout + stderr + response
    assert "api_key=[redacted]" in stdout
    assert "Authorization: Bearer [redacted]" in stderr
