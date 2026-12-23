"""Regression tests for S3 runner/state fixes (H4, M82, K12-low)."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

import src.core.runner as runner_mod
import src.core.state as state_mod
from src.core.runner import Runner
from src.core.state import RunStateStore
from tests.module_os_helpers import patch_module_os


@pytest.fixture(autouse=True)
def _fast_python(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Runner, "_pick_python_interpreter", lambda self: sys.executable)
    monkeypatch.setattr(runner_mod, "_landlock_confined", lambda cmd, **kwargs: cmd)


def _probe_entry(tmp_path: Path, body: str) -> Path:
    entry = tmp_path / "probe.py"
    entry.write_text(body, encoding="utf-8")
    return entry


def test_execute_does_not_follow_symlinked_runner_log(tmp_path: Path) -> None:
    target = tmp_path / "target.txt"
    target.write_text("ORIGINAL", encoding="utf-8")
    run_dir = tmp_path / "run"
    logs = run_dir / "logs"
    logs.mkdir(parents=True)
    (logs / "runner_stdout.txt").symlink_to(target)
    entry = _probe_entry(tmp_path, "print('strategy-output')\n")

    result = Runner(timeout=60).execute(entry, run_dir, cwd=tmp_path)

    assert result.success, result.stderr
    assert target.read_text(encoding="utf-8") == "ORIGINAL"
    log_path = logs / "runner_stdout.txt"
    assert not log_path.is_symlink()
    assert "strategy-output" in log_path.read_text(encoding="utf-8")
    assert "strategy-output" in result.stdout


def test_execute_does_not_follow_symlinked_logs_directory(tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    run_dir = tmp_path / "run"
    run_dir.mkdir()
    (run_dir / "logs").symlink_to(outside, target_is_directory=True)
    entry = _probe_entry(tmp_path, "print('strategy-output')\n")

    result = Runner(timeout=60).execute(entry, run_dir, cwd=tmp_path)

    assert result.success, result.stderr
    assert not (outside / "runner_stdout.txt").exists()
    assert not (run_dir / "logs").is_symlink()
    log_path = run_dir / "logs" / "runner_stdout.txt"
    assert "strategy-output" in log_path.read_text(encoding="utf-8")


def test_execute_rejects_symlinked_artifact_file(tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    outside_file = outside / "secret.csv"
    outside_file.write_text("secret", encoding="utf-8")
    run_dir = tmp_path / "run"
    artifacts = run_dir / "artifacts"
    artifacts.mkdir(parents=True)
    (artifacts / "equity.csv").symlink_to(outside_file)
    (artifacts / "trades.csv").write_text("timestamp,code\n", encoding="utf-8")
    entry = _probe_entry(tmp_path, "print('ok')\n")

    result = Runner(timeout=60).execute(entry, run_dir, cwd=tmp_path)

    assert result.success, result.stderr
    assert "equity" not in result.artifacts
    assert result.artifacts["trades"] == artifacts / "trades.csv"


def test_execute_rejects_artifacts_through_symlinked_directory(tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "metrics.csv").write_text("final_value\n1\n", encoding="utf-8")
    run_dir = tmp_path / "run"
    run_dir.mkdir()
    (run_dir / "artifacts").symlink_to(outside, target_is_directory=True)
    entry = _probe_entry(tmp_path, "print('ok')\n")

    result = Runner(timeout=60).execute(entry, run_dir, cwd=tmp_path)

    assert result.success, result.stderr
    assert "metrics" not in result.artifacts


def test_write_json_keeps_existing_state_when_fsync_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    target = tmp_path / "state.json"
    target.write_text('{"status": "old"}', encoding="utf-8")

    def fail_fsync(fd: int) -> None:
        raise OSError("simulated crash during fsync")

    patch_module_os(monkeypatch, state_mod, fsync=fail_fsync)

    with pytest.raises(OSError):
        RunStateStore._write_json(target, {"status": "success"})

    assert json.loads(target.read_text(encoding="utf-8")) == {"status": "old"}
    assert [path.name for path in tmp_path.iterdir()] == ["state.json"]


def test_write_json_replaces_atomically(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    replaced: list[tuple[Path, Path]] = []
    real_replace = state_mod.os.replace

    def spy_replace(src: object, dst: object) -> None:
        replaced.append((Path(src), Path(dst)))
        real_replace(src, dst)

    patch_module_os(monkeypatch, state_mod, replace=spy_replace)
    target = tmp_path / "req.json"

    RunStateStore._write_json(target, {"prompt": "x"})

    assert replaced and replaced[-1][1] == target
    assert replaced[-1][0] != target
    assert json.loads(target.read_text(encoding="utf-8")) == {"prompt": "x"}


def test_execute_caps_captured_output(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    run_dir = tmp_path / "run"
    run_dir.mkdir()
    entry = _probe_entry(
        tmp_path,
        "import sys\n"
        "sys.stdout.write('HEAD-MARKER')\n"
        "sys.stdout.write('A' * (128 * 1024))\n"
        "sys.stdout.write('TAIL-MARKER')\n",
    )
    printed: list[str] = []
    monkeypatch.setattr(runner_mod.console, "print", lambda *args, **kwargs: printed.append(str(args[0])))

    result = Runner(timeout=60).execute(entry, run_dir, cwd=tmp_path)

    assert result.success, result.stderr
    assert result.stdout.startswith("\n[output truncated]\n")
    assert "HEAD-MARKER" not in result.stdout
    assert result.stdout.endswith("TAIL-MARKER")
    assert "truncated" in result.stdout
    assert len(result.stdout.encode("utf-8")) <= 64 * 1024 + len("\n[output truncated]\n")
    assert len(result.stdout.encode("utf-8")) <= 64 * 1024 + 1024
    log_text = (run_dir / "logs" / "runner_stdout.txt").read_text(encoding="utf-8")
    assert len(log_text.encode("utf-8")) <= 64 * 1024 + 1024
    assert "TAIL-MARKER" in log_text
    assert "HEAD-MARKER" not in log_text
    assert all(len(line) < 5000 for line in printed)


def test_execute_returns_failed_result_on_timeout(tmp_path: Path) -> None:
    run_dir = tmp_path / "run"
    run_dir.mkdir()
    entry = _probe_entry(
        tmp_path,
        "import sys, time\n"
        "sys.stdout.write('before-timeout\\n')\n"
        "sys.stdout.flush()\n"
        "sys.stderr.write('stderr-before-timeout\\n')\n"
        "sys.stderr.flush()\n"
        "time.sleep(30)\n",
    )

    result = Runner(timeout=1).execute(entry, run_dir, cwd=tmp_path)

    assert result.success is False
    assert result.exit_code == 124
    assert result.timed_out is True
    assert "before-timeout" in result.stdout
    assert "stderr-before-timeout" in result.stderr
    assert "before-timeout" in (run_dir / "logs" / "runner_stdout.txt").read_text(encoding="utf-8")
    assert "stderr-before-timeout" in (run_dir / "logs" / "runner_stderr.txt").read_text(encoding="utf-8")


def test_execute_redacts_credentials_in_captured_output_and_logs(tmp_path: Path) -> None:
    run_dir = tmp_path / "run"
    run_dir.mkdir()
    marker = "runner_secret_marker_12345"
    entry = _probe_entry(
        tmp_path,
        "import sys\n"
        f"print('api_key={marker}')\n"
        f"print('Authorization: Bearer {marker}', file=sys.stderr)\n",
    )

    result = Runner(timeout=60).execute(entry, run_dir, cwd=tmp_path)

    assert result.success, result.stderr
    assert marker not in result.stdout
    assert marker not in result.stderr
    assert "[redacted]" in result.stdout
    assert "[redacted]" in result.stderr
    stdout_log = (run_dir / "logs" / "runner_stdout.txt").read_text(encoding="utf-8")
    stderr_log = (run_dir / "logs" / "runner_stderr.txt").read_text(encoding="utf-8")
    assert marker not in stdout_log
    assert marker not in stderr_log
    assert "[redacted]" in stdout_log
    assert "[redacted]" in stderr_log
