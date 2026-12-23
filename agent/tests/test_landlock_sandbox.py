"""The Landlock backend: Linux's sandbox when bwrap cannot create namespaces (a Docker container).

The ruleset itself only exists on Linux; on such a host the node tests in
``test_swarm_shell_sandbox.py`` run through it for real. These tests pin what is granted, when the
backend is chosen, and that the launcher never starts a command it could not confine.
"""

from __future__ import annotations

import json
import runpy
import struct
import subprocess
import sys
import warnings
from pathlib import Path
from unittest.mock import Mock

import pytest

import src.tools.sandbox as sandbox
from src.tools.sandbox import LANDLOCK_EXEC, SandboxSettings, SandboxUnavailableError, landlock_grants


@pytest.fixture
def linux(monkeypatch):
    """A Linux host where bwrap cannot run (a container) and Landlock can."""
    monkeypatch.setattr(sandbox.platform, "system", lambda: "Linux")
    monkeypatch.setattr(sandbox, "_probe_backend", lambda backend, network: f"{backend} cannot run here (test)")
    monkeypatch.setattr(sandbox, "_probe_landlock", lambda network: None)


def _node(tmp_path: Path, **overrides) -> SandboxSettings:
    return SandboxSettings(runtime_root=tmp_path / "home", **{"swarm_mode": "auto", **overrides})


def test_discovery_reuses_source_declarations_and_refreshes_runtime_paths(tmp_path, monkeypatch):
    source = tmp_path / "src" / "connector.py"
    source.parent.mkdir()
    source.write_text('CONFIG_FILENAME = "broker.json"')
    monkeypatch.setattr(sandbox, "__file__", str(source.parent / "tools" / "sandbox.py"))
    first = tmp_path / "first"
    second = tmp_path / "second"
    first.mkdir()
    second.mkdir()

    parse = Mock(wraps=sandbox.ast.parse)
    monkeypatch.setattr(sandbox.ast, "parse", parse)
    agent_env = tmp_path / ".env"
    assert sandbox.enumerate_protected_runtime_paths(first) == (
        agent_env, first / ".env", first / "broker.json",
    )
    extra = first / "new-token.json"
    extra.touch()
    assert sandbox.enumerate_protected_runtime_paths(first) == (
        agent_env, first / ".env", first / "broker.json", extra,
    )
    assert sandbox.enumerate_protected_runtime_paths(second) == (
        agent_env, second / ".env", second / "broker.json",
    )
    assert parse.call_count == 1

    extra.unlink()
    source.write_text('CONFIG_FILENAME = "updated-broker.json"')
    assert sandbox.enumerate_protected_runtime_paths(first) == (
        agent_env, first / ".env", first / "updated-broker.json",
    )
    assert parse.call_count == 2


def test_protected_runtime_paths_include_env_files(tmp_path, monkeypatch):
    source = tmp_path / "src" / "connector.py"
    source.parent.mkdir()
    source.write_text('CONFIG_FILENAME = "broker.json"')
    monkeypatch.setattr(sandbox, "__file__", str(source.parent / "tools" / "sandbox.py"))
    root = tmp_path / "home"
    root.mkdir()
    (root / ".env").write_text("OPENAI_API_KEY=secret")
    (root / ".env.local").write_text("OTHER=secret")

    protected = sandbox.enumerate_protected_runtime_paths(root)

    assert root / ".env" in protected
    assert root / ".env.local" in protected
    assert tmp_path / ".env" in protected


def test_grants_hide_only_the_hidden_paths_and_list_the_way_to_them(tmp_path):
    root = tmp_path / "home"
    (root / "auth").mkdir(parents=True)
    (root / "auth" / "token.json").write_text("{}")
    (root / "swarm" / "runs").mkdir(parents=True)
    (root / "sessions.db").write_text("")
    (tmp_path / "other").mkdir()
    (tmp_path / "to-auth").symlink_to(root / "auth")
    (tmp_path / "to-other").symlink_to(tmp_path / "other")

    read, listed = landlock_grants({root / "auth"}, top=tmp_path)

    assert str(root / "auth") not in read and str(root / "auth" / "token.json") not in read
    assert {str(root / "swarm"), str(root / "sessions.db"), str(tmp_path / "other")} <= set(read)
    assert listed == [str(tmp_path), str(root)], "only the way down to a hidden path is list-only"
    assert str(tmp_path / "to-auth") not in read, "a grant follows a symlink, so one into a hidden path is left out"
    assert str(tmp_path / "to-other") in read


def test_a_node_uses_landlock_when_bwrap_cannot_run(tmp_path, linux):
    workspace = tmp_path / "ws"
    workspace.mkdir()
    node = _node(tmp_path).for_workspace(workspace)

    argv, profile = node.command_argv("echo hi", workspace)

    assert node.backend == "landlock" and profile is None
    assert argv[:3] == [sys.executable, "-I", str(LANDLOCK_EXEC)] and argv[-3:] == ["/bin/sh", "-c", "echo hi"]
    spec = json.loads(Path(argv[3]).read_text())
    Path(argv[3]).unlink()
    assert str(workspace.resolve()) in spec["write"] and spec["net"] is False


def test_the_spec_hides_the_runtime_roots_credentials(tmp_path, linux):
    root = tmp_path / "home"
    (root / "auth").mkdir(parents=True)
    (root / "connections.json").write_text("{}")
    (root / "swarm").mkdir()

    spec = _node(tmp_path).landlock_spec(tmp_path / "ws")

    readable = set(spec["read"])
    assert str((root / "auth").resolve()) not in readable
    assert str((root / "connections.json").resolve()) not in readable
    assert str((root / "swarm").resolve()) in readable


def test_a_named_backend_is_never_swapped_for_landlock(tmp_path, linux):
    node = _node(tmp_path, backend="bwrap").for_workspace(tmp_path / "ws")

    assert not node.enabled and node.unconfined_fallback


def test_without_either_backend_auto_reports_both_reasons(tmp_path, linux, monkeypatch):
    monkeypatch.setattr(sandbox, "_probe_landlock", lambda network: "Landlock ABI 3 cannot refuse TCP (test)")

    node = _node(tmp_path).for_workspace(tmp_path / "ws")

    assert node.unconfined_fallback
    assert "bwrap cannot run here" in node.unavailable and "Landlock ABI 3" in node.unavailable


def test_the_main_sandbox_falls_back_to_landlock_on_linux(tmp_path, linux):
    assert SandboxSettings(runtime_root=tmp_path, enabled=True).resolved_backend() == "landlock"


def test_the_main_sandbox_refuses_when_neither_linux_backend_works(tmp_path, linux, monkeypatch):
    monkeypatch.setattr(sandbox, "_probe_landlock", lambda network: "Landlock is not available (test)")

    with pytest.raises(SandboxUnavailableError, match="bwrap cannot run here.*Landlock is not available"):
        SandboxSettings(runtime_root=tmp_path, enabled=True).resolved_backend()


@pytest.mark.skipif(sys.platform.startswith("linux"), reason="checks the refusal on a non-Linux kernel")
def test_the_launcher_refuses_off_linux_before_starting_anything(tmp_path):
    marker = tmp_path / "ran"
    spec = tmp_path / "spec.json"
    spec.write_text(json.dumps({"write": [str(tmp_path)], "net": True}))

    done = subprocess.run([sys.executable, "-I", str(LANDLOCK_EXEC), str(spec), "/bin/sh", "-c", f"touch {marker}"],
                          capture_output=True, text=True, timeout=30)

    assert done.returncode == 125 and "Linux-only" in done.stderr
    assert not marker.exists()


def test_bwrap_keeps_dev_and_tmp_writable_and_covers_credential_files(tmp_path, monkeypatch):
    monkeypatch.setattr(sandbox.shutil, "which", lambda name: f"/usr/bin/{name}")
    root = tmp_path / "home"
    (root / "auth").mkdir(parents=True)
    (root / "connections.json").write_text("{}")
    workspace = tmp_path / "ws"
    workspace.mkdir()

    argv, _ = SandboxSettings(runtime_root=root, enabled=True, backend="bwrap").command_argv(":", workspace)

    pairs = list(zip(argv, argv[1:]))
    tmp = str(sandbox.SHARED_TMP.resolve())
    assert ("--dev", "/dev") in pairs and ("--bind", tmp) in pairs
    assert ("--tmpfs", str((root / "auth").resolve())) in pairs or ("--tmpfs", str(root / "auth")) in pairs
    covered = argv[argv.index("/dev/null", argv.index("--dev") + 2) + 1]
    assert Path(covered).name == "connections.json", "a credential file cannot take --tmpfs (bwrap aborts)"


def test_a_runtime_root_inside_tmp_keeps_tmp_ungranted(tmp_path, linux, monkeypatch):
    # Landlock cannot subtract the credentials from a /tmp grant, so /tmp is withheld instead.
    monkeypatch.setattr(sandbox, "SHARED_TMP", tmp_path)
    (tmp_path / "home" / "auth").mkdir(parents=True)
    workspace = tmp_path / "ws"
    workspace.mkdir()

    spec = _node(tmp_path).landlock_spec(workspace)

    assert str(tmp_path.resolve()) not in spec["write"] and str(workspace.resolve()) in spec["write"]
    assert spec["env"] == {"TMPDIR": str(workspace.resolve() / ".tmp")}


def test_a_runtime_root_outside_tmp_shares_tmp(tmp_path, linux, monkeypatch):
    shared = tmp_path / "shared"
    shared.mkdir()
    monkeypatch.setattr(sandbox, "SHARED_TMP", shared)

    spec = _node(tmp_path).landlock_spec(tmp_path)

    assert str(shared.resolve()) in spec["write"] and spec["env"] == {}


def test_landlock_dev_grants_are_literal_device_files_only(tmp_path, linux):
    spec = _node(tmp_path).landlock_spec(tmp_path / "ws")

    assert "/dev" not in spec["dev"]
    assert "/dev/null" in spec["dev"]
    assert "/dev/ptmx" in spec["dev"]
    assert "/dev/pts" in spec["dev"]
    assert Path("/dev/pts").is_dir()
    assert all(not Path(path).is_dir() for path in spec["dev"] if path != "/dev/pts")


def test_launcher_refuses_to_grant_write_beneath_a_dev_directory(tmp_path):
    module = runpy.run_path(str(LANDLOCK_EXEC))
    calls: list[tuple] = []

    class _FakeLibc:
        def syscall(self, *args):
            calls.append(args)
            return 0

    for path in (str(tmp_path), "/dev"):
        module["_add"](_FakeLibc(), 1, path, 0xFFFF, required=False, files_only=True)
    assert calls == [], "a directory in dev must never receive recursive write rights"

    target = tmp_path / "device"
    target.write_text("")
    module["_add"](_FakeLibc(), 1, str(target), 0xFFFF, required=False, files_only=True)
    assert len(calls) == 1, "a literal device file is still granted"


@pytest.mark.skipif(not Path("/dev/pts").is_dir(), reason="/dev/pts is not present")
def test_launcher_allows_only_dev_pts_as_a_device_directory():
    module = runpy.run_path(str(LANDLOCK_EXEC))
    calls: list[tuple] = []

    class _FakeLibc:
        def syscall(self, *args):
            calls.append(args)
            return 0

    module["_add"](_FakeLibc(), 1, "/dev", 0xFFFF, required=False, files_only=True)
    assert calls == [], "/dev itself stays refused"
    module["_add"](_FakeLibc(), 1, "/dev/pts", 0xFFFF, required=False, files_only=True)
    assert len(calls) == 1, "/dev/pts is the one directory allowed for pty allocation"


def test_landlock_path_rule_is_packed_without_launcher_warnings():
    with warnings.catch_warnings():
        warnings.simplefilter("error", DeprecationWarning)
        rule = runpy.run_path(str(LANDLOCK_EXEC))["_PathBeneath"]

    access, fd = 0x0102030405060708, 42
    assert bytes(rule(access, fd)) == struct.pack("=Qi", access, fd)


def test_a_large_spec_travels_in_a_file_not_an_argument():
    # Linux refuses any single argument over 128 KiB; a readable-tree spec on a busy host exceeds it.
    spec = {"read": [f"/data/{i:06d}" for i in range(20000)], "write": ["/tmp"], "net": True}

    argv = sandbox.landlock_command(["/bin/sh", "-c", ":"], spec)

    assert max(len(arg) for arg in argv) < 4096
    try:
        assert json.loads(Path(argv[3]).read_text()) == spec
    finally:
        Path(argv[3]).unlink()
