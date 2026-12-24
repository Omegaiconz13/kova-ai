"""Safety regression tests for host shell execution."""

from __future__ import annotations

from src.product.tool_policy import ToolPolicy
from src.config.accessor import get_env_config


from tests.module_os_helpers import patch_module_os

import json
from pathlib import Path
import subprocess
from unittest.mock import MagicMock

import pytest

from src.tools import bash_tool
from src.tools.bash_tool import BashTool


class _FakePopen:
    """Minimal Popen stand-in for the allowed-command path."""

    def __init__(self, returncode: int = 0, stdout: str = "ok", stderr: str = "") -> None:
        self.returncode = returncode
        self._stdout = stdout
        self._stderr = stderr
        self.killed = False

    def communicate(self, timeout: float | None = None):
        del timeout
        return self._stdout, self._stderr

    def kill(self) -> None:
        self.killed = True

    def poll(self):
        return self.returncode


class _HangingPopen:
    """Popen stand-in that always times out on communicate."""

    def __init__(self) -> None:
        self.returncode = None
        self.killed = False

    def communicate(self, timeout: float | None = None):
        raise subprocess.TimeoutExpired(cmd="hang", timeout=timeout)

    def kill(self) -> None:
        self.killed = True

    def poll(self):
        return None


def _install_fake_popen(monkeypatch: pytest.MonkeyPatch, popen: _FakePopen) -> None:
    monkeypatch.setattr(bash_tool.subprocess, "Popen", lambda *a, **k: popen)


@pytest.mark.parametrize(
    "command",
    [
        'taskkill /F /IM python.exe 2>nul & echo "killed any python"',
        (
            "taskkill /F /PID (Get-Process python | "
            "Where-Object {$_.MainWindowTitle -eq ''} | "
            "Select-Object -First 1 -ExpandProperty Id)"
        ),
        'powershell -Command "taskkill /F /IM python.exe"',
        'start "" taskkill /F /IM python.exe',
        "powershell -NoProfile -Command \"Stop-Process -Name python -Force\"",
        "powershell -Command \"Get-Process python | Stop-Process -Force\"",
        "powershell.exe -NoProfile -Command \"Stop-Process -Name python -Force\"",
        "pwsh.exe -Command \"Get-Process python | Stop-Process -Force\"",
        "pkill -9 -f python",
        "killall python3",
        "echo hi | pkill python",
        "sh -c 'pkill python'",
        "env pkill python",
        "pkill -f '[p]ython'",
        "kill $(pgrep python)",
        "xargs pkill python",
        "pgrep -f python | xargs kill -9",
        "pkill -f 'py''thon'",
        "for p in $(pgrep python); do kill -9 $p; done",
        "kill $(pidof python)",
        "kill -9 $(pidof -s python3)",
        "ps -o pid= -C python3 | xargs kill",
        "pkill -f pyth",
        'pkill -f "pyth.*"',
        'pkill -f "[p]yth.."',
        "find . -name '*.py' -exec pkill -f python {} \\;",
        "ssh localhost pkill -f python",
        "ssh omega@host 'killall python3'",
        "docker exec -it box pkill -f python",
        "watch -n1 pkill -f python",
        "watch 'killall python3'",
        "nsenter -t 1 -p pkill -f python",
        "parallel pkill -f python ::: a b",
        "ionice -c3 pkill -f python",
        "fakeroot pkill -f python",
        "systemd-run --scope pkill -f python",
        "ps aux | grep python | xargs kill",
        "(ps aux | grep python) | xargs kill",
    ],
)
def test_rejects_broad_python_process_termination(
    command: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    popen = MagicMock(side_effect=AssertionError("unsafe command reached subprocess"))
    monkeypatch.setattr(bash_tool.subprocess, "Popen", popen)

    result = json.loads(BashTool(sandbox=ToolPolicy.from_config(get_env_config()).sandbox).execute(command=command))

    assert result["status"] == "error"
    assert "cancel_background" in result["error"]
    popen.assert_not_called()


@pytest.mark.parametrize(
    "command",
    [
        "python --version",
        "taskkill /PID 4321 /T /F",
        "echo python.exe",
        'rg -n "pkill -f python" agent/src',
        'grep -rn "killall python3" docs/',
        'echo "killall python is blocked" > notes.md',
        "ps aux | grep python; kill 4242",
        "grep python README.md; kill 1",
        "ps aux | grep python",
        "kill 4242",
        "kill 1234",
        "grep python README.md",
        "pkill -f myapp",
        "sh -c 'pkill -f myapp'",
        "rg -n 'def run_loop' agent/src",
        "pkill -f pytest",
        "pgrep -f pytest | xargs kill",
        "kill -9 $(pgrep -f pytest)",
        "journalctl -u x | grep python",
        "grep python README.md",
        "find . -name 'notes.md'",
        "pgrep -f python; docker kill app",
        "ps -C python3 -o pid=; docker kill app",
        "docker kill app",
        "kubectl delete pod app",
    ],
)
def test_allows_non_broad_process_commands(
    command: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = _FakePopen()
    _install_fake_popen(monkeypatch, fake)

    result = json.loads(BashTool(sandbox=ToolPolicy.from_config(get_env_config()).sandbox).execute(command=command))

    assert result["status"] == "ok"
    assert result["exit_code"] == 0


def test_deeply_nested_command_substitution_is_blocked_without_recursion_error() -> None:
    from src.tools._shell_safety import broad_python_kill_error

    command = "$(" * 1200 + "pkill -f python" + ")" * 1200

    assert broad_python_kill_error(command) is not None


def test_timeout_kills_process_tree(monkeypatch: pytest.MonkeyPatch) -> None:
    """A timed-out command must kill the tree and report tool_timeout.

    Regression for the 2026-08-20 hang: on Windows, killing only cmd.exe
    leaves grandchildren (e.g. piped findstr) holding the stdout/stderr
    pipe handles, so a bare subprocess.run timeout never returns. The tool
    must spawn a dedicated process group and kill the WHOLE tree, then
    return a bounded tool_timeout error.
    """
    hanging = _HangingPopen()
    _install_fake_popen(monkeypatch, hanging)
    kills: list[int] = []

    def _fake_kill(proc) -> None:
        kills.append(proc.pid if hasattr(proc, "pid") else 0)

    monkeypatch.setattr(bash_tool, "_kill_process_tree", _fake_kill)

    result = json.loads(BashTool(sandbox=ToolPolicy.from_config(get_env_config()).sandbox).execute(command="echo hang"))

    assert result["status"] == "error"
    assert result["error_code"] == "tool_timeout"
    assert "timed out" in result["error"]
    assert len(kills) == 1


def test_heredoc_unsupported_on_windows(monkeypatch: pytest.MonkeyPatch) -> None:
    patch_module_os(monkeypatch, bash_tool, name="nt")
    popen = MagicMock(side_effect=AssertionError("heredoc reached subprocess"))
    monkeypatch.setattr(bash_tool.subprocess, "Popen", popen)

    result = json.loads(BashTool(sandbox=ToolPolicy.from_config(get_env_config()).sandbox).execute(command="cat <<EOF\nhello\nEOF"))

    assert result["status"] == "error"
    assert result["error_code"] == "heredoc_unsupported"
    popen.assert_not_called()


def test_heredoc_allowed_on_posix(monkeypatch: pytest.MonkeyPatch) -> None:
    """POSIX shells support heredocs natively; the command must reach the
    real shell instead of being rejected with a Windows-only error.
    """
    patch_module_os(monkeypatch, bash_tool, name="posix")
    fake = _FakePopen()
    _install_fake_popen(monkeypatch, fake)

    result = json.loads(BashTool(sandbox=ToolPolicy.from_config(get_env_config()).sandbox).execute(command="cat <<EOF\nhello\nEOF"))

    assert result["status"] == "ok"


@pytest.mark.skipif(bash_tool.os.name == "nt", reason="POSIX shell contract")
def test_posix_description_names_the_shell_that_runs(tmp_path: Path) -> None:
    """The POSIX description matches the shell that executes the heredoc.

    Args:
        tmp_path: Working directory for the shell command.
    """
    tool = BashTool(sandbox=ToolPolicy.from_config(get_env_config()).sandbox)

    assert "cmd.exe" not in tool.description
    assert "/bin/sh" in tool.description
    assert "heredocs are supported" in tool.description
    result = json.loads(tool.execute(command="cat <<'END'\nscript output\nEND", run_dir=str(tmp_path)))
    assert result["status"] == "ok"
    assert result["stdout"] == "script output\n"


def test_windows_description_keeps_the_cmd_exe_heredoc_rule() -> None:
    """The cmd.exe wording, and its heredoc refusal, remain for a Windows host."""
    windows = bash_tool._shell_description("nt")

    assert "cmd.exe" in windows and "Heredocs (<<) are not supported" in windows
    assert "/bin/sh" not in windows
    assert BashTool.description.startswith(bash_tool._shell_description(bash_tool.os.name))


def test_sandbox_workspace_restricts_to_workspace_or_run_dirs(tmp_path: Path) -> None:
    from src.tools.sandbox import SandboxSettings

    runtime = tmp_path / "runtime"
    runs = runtime / "runs"
    run_dir = runs / "run1"
    workspace = runtime / "workspace"
    run_dir.mkdir(parents=True)
    workspace.mkdir()
    settings = SandboxSettings(runtime_root=runtime, enabled=True)

    assert bash_tool._sandbox_workspace(None, settings) == workspace.resolve()
    assert bash_tool._sandbox_workspace(runs, settings) == workspace.resolve()
    assert bash_tool._sandbox_workspace(run_dir, settings) == run_dir.resolve()
    assert bash_tool._sandbox_workspace(run_dir / "code", settings) == (run_dir / "code").resolve()
    assert bash_tool._sandbox_workspace(workspace / "sub", settings) == (workspace / "sub").resolve()
    assert bash_tool._sandbox_workspace(tmp_path / "elsewhere", settings) == workspace.resolve()


def test_filter_registry_copies_sandbox(tmp_path: Path) -> None:
    from src.agent.tools import ToolRegistry
    from src.tools import _filter_registry
    from src.tools.sandbox import SandboxSettings

    policy = ToolPolicy.from_config(get_env_config())
    full = ToolRegistry(policy=policy)
    sentinel = SandboxSettings(runtime_root=tmp_path / "runtime", enabled=True)
    full.sandbox = sentinel
    full.hooks = object()
    full.background = object()

    filtered = _filter_registry(full, [], include_shell_tools=False)

    assert filtered.sandbox is sentinel
