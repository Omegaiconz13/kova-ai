"""Regression tests for S3 config review findings."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from src.config.dotenv import (
    _atomic_write_secret,
    _format_env_value,
    _read_env_values,
    _strip_env_value,
    _write_env_values,
)
from src.config.env_schema import DataConfig, _parse_env_bool
from src.config.loader import (
    _read_config_file,
    load_agent_config,
    load_runtime_agent_config,
    sanitize_session_overrides,
)
from src.config.migrate import _recover_staging, migrate_legacy_state
from src.config.schema import (
    AgentConfig,
    MCPServerConfig,
    _url_host,
    is_live_broker_url,
    live_broker_key_for_entry,
    live_broker_key_for_url,
)
from src.config.writer import update_channel_section

AGENT_DIR = Path(__file__).resolve().parent.parent


def _subprocess_env() -> dict[str, str]:
    env = os.environ.copy()
    env["PYTHONPATH"] = str(AGENT_DIR) + os.pathsep + env.get("PYTHONPATH", "")
    return env


# ---------------------------------------------------------------------------
# H1: Unicode-dot host normalization
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "url",
    [
        "https://agent。robinhood。com/mcp/trading",
        "https://agent．robinhood．com/mcp/trading",
        "https://agent｡robinhood｡com/mcp/trading",
        "https://agent.robinhood.com./mcp/trading",
        "https://AGENT.ROBINHOOD.COM/mcp/trading",
    ],
)
def test_url_host_normalizes_unicode_dots_trailing_dot_and_case(url: str) -> None:
    assert _url_host(url) == "agent.robinhood.com"


@pytest.mark.parametrize(
    "url",
    [
        "https://agent。robinhood。com/mcp/trading",
        "https://agent．robinhood．com/mcp/trading",
        "https://agent｡robinhood｡com/mcp/trading",
        "https://agent.robinhood.com./mcp/trading",
        "https://AGENT.ROBINHOOD.COM/mcp/trading",
    ],
)
def test_live_broker_detection_normalizes_host_spellings(url: str) -> None:
    assert live_broker_key_for_url(url) == "robinhood"
    assert is_live_broker_url(url) is True
    assert live_broker_key_for_entry("rh", SimpleNamespace(url=url)) == "robinhood"


def test_lookalike_host_is_still_not_a_live_broker() -> None:
    assert live_broker_key_for_url("https://robinhood.com.evil.test/mcp") is None
    assert is_live_broker_url("https://robinhood.com.evil.test/mcp") is False


@pytest.mark.parametrize(
    "url",
    [
        "https://agent.robinhood.com./mcp/trading",
        "https://AGENT.ROBINHOOD.COM/mcp/trading",
    ],
)
def test_agent_config_rejects_wildcard_for_ascii_normalized_live_broker(url: str) -> None:
    with pytest.raises(ValidationError, match="wildcard"):
        AgentConfig.model_validate(
            {
                "mcpServers": {
                    "rh": {
                        "type": "streamableHttp",
                        "url": url,
                        "auth": {"type": "oauth", "scopes": ["trading.read"]},
                        "enabledTools": ["*"],
                    }
                }
            }
        )


@pytest.mark.parametrize(
    "url",
    [
        "https://agent。robinhood。com/mcp/trading",
        "https://agent．robinhood．com/mcp/trading",
        "https://agent｡robinhood｡com/mcp/trading",
    ],
)
def test_non_ascii_live_broker_host_spelling_is_rejected(url: str) -> None:
    with pytest.raises(ValidationError):
        MCPServerConfig.model_validate(
            {
                "type": "streamableHttp",
                "url": url,
                "auth": {"type": "oauth", "scopes": ["trading.read"]},
                "enabledTools": ["get_portfolio"],
            }
        )

    with pytest.raises(ValidationError):
        AgentConfig.model_validate(
            {
                "mcpServers": {
                    "rh": {
                        "type": "streamableHttp",
                        "url": url,
                        "auth": {"type": "oauth", "scopes": ["trading.read"]},
                        "enabledTools": ["*"],
                    }
                }
            }
        )


# ---------------------------------------------------------------------------
# M23: malformed YAML must not crash config loading
# ---------------------------------------------------------------------------


def test_load_agent_config_falls_back_on_malformed_yaml(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    config_path = tmp_path / "agent.yaml"
    config_path.write_text("mcpServers: [unclosed\n", encoding="utf-8")

    config = load_agent_config(config_path)

    assert config == AgentConfig()
    assert "Failed to load agent config" in caplog.text


def test_read_config_file_raises_value_error_on_malformed_yaml(tmp_path: Path) -> None:
    config_path = tmp_path / "agent.yml"
    config_path.write_text("mcpServers: [unclosed\n", encoding="utf-8")

    with pytest.raises(ValueError):
        _read_config_file(config_path)


# ---------------------------------------------------------------------------
# M24: quoted dotenv values round-trip
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "value",
    [
        'a b"c',
        '"quoted"',
        "'single'",
        "a\\b c",
        'a "b" c',
        "secret # still-part-of-value",
        'back\\slash and "quote" here',
    ],
)
def test_dotenv_quoted_values_round_trip(value: str) -> None:
    formatted = _format_env_value(value)
    assert _strip_env_value(formatted) == value


@pytest.mark.parametrize("value", ['a b"c', '"quoted"', "'single'"])
def test_write_env_values_round_trips_quoted_values(tmp_path: Path, value: str) -> None:
    env_file = tmp_path / ".env"
    _write_env_values(env_file, {"KEY": value})

    assert _read_env_values(env_file)["KEY"] == value


# ---------------------------------------------------------------------------
# M25: switching between HTTP transports preserves OAuth auth
# ---------------------------------------------------------------------------


def test_transport_switch_between_http_transports_preserves_oauth_auth(tmp_path: Path) -> None:
    config_path = tmp_path / "agent.json"
    config_path.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "robinhood": {
                        "type": "streamableHttp",
                        "url": "https://agent.robinhood.com/mcp/trading",
                        "auth": {"type": "oauth", "scopes": ["trading.read"]},
                        "enabledTools": ["get_portfolio"],
                    }
                }
            }
        ),
        encoding="utf-8",
    )

    config = load_runtime_agent_config(
        config_path,
        overrides={
            "mcpServers": {
                "robinhood": {
                    "type": "sse",
                    "url": "https://agent.robinhood.com/sse",
                }
            }
        },
    )

    server = config.mcp_servers["robinhood"]
    assert server.type == "sse"
    assert server.url == "https://agent.robinhood.com/sse"
    assert server.auth is not None
    assert server.auth.scopes == ["trading.read"]


def test_transport_switch_between_http_transports_preserves_headers(tmp_path: Path) -> None:
    config_path = tmp_path / "agent.json"
    config_path.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "demo": {
                        "type": "streamableHttp",
                        "url": "https://example.test/mcp",
                        "headers": {"Authorization": "Bearer demo"},
                        "enabledTools": ["alpha"],
                    }
                }
            }
        ),
        encoding="utf-8",
    )

    config = load_runtime_agent_config(
        config_path,
        overrides={
            "mcpServers": {
                "demo": {
                    "type": "sse",
                    "url": "https://example.test/sse",
                }
            }
        },
    )

    server = config.mcp_servers["demo"]
    assert server.type == "sse"
    assert server.headers == {"Authorization": "Bearer demo"}


def test_transport_switch_to_stdio_drops_http_auth(tmp_path: Path) -> None:
    config_path = tmp_path / "agent.json"
    config_path.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "robinhood": {
                        "type": "streamableHttp",
                        "url": "https://agent.robinhood.com/mcp/trading",
                        "auth": {"type": "oauth", "scopes": ["trading.read"]},
                        "enabledTools": ["get_portfolio"],
                    }
                }
            }
        ),
        encoding="utf-8",
    )

    config = load_runtime_agent_config(
        config_path,
        overrides={
            "mcpServers": {
                "robinhood": {
                    "type": "stdio",
                    "command": "uvx",
                    "args": ["demo-server"],
                }
            }
        },
    )

    server = config.mcp_servers["robinhood"]
    assert server.type == "stdio"
    assert server.command == "uvx"
    assert server.auth is None


# ---------------------------------------------------------------------------
# L17: sanitize_session_overrides uses the shared boolean parser
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("value", ["on", "ON", "On"])
def test_sanitize_session_overrides_accepts_on_opt_in(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    monkeypatch.setenv("ALLOW_SESSION_MCP_SERVERS", value)
    raw = {"mcpServers": {"search": {"command": "uvx", "args": ["search-mcp"]}}}

    result = sanitize_session_overrides(raw)

    assert result["mcpServers"] == raw["mcpServers"]


# ---------------------------------------------------------------------------
# L18: _parse_env_bool rejects Pydantic's extra one-letter bool tokens
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("token", ["t", "y", "f", "n", "T", "Y", "F", "N"])
def test_parse_env_bool_rejects_pydantic_extra_tokens(token: str) -> None:
    with pytest.raises(ValueError):
        _parse_env_bool(token)


@pytest.mark.parametrize("token", ["t", "y"])
def test_env_bool_field_rejects_pydantic_extra_tokens(token: str) -> None:
    with pytest.raises(ValidationError):
        DataConfig(vibe_trading_data_cache=token)


# ---------------------------------------------------------------------------
# L19: _recover_staging removes staged files as well as directories
# ---------------------------------------------------------------------------


def test_recover_staging_unlinks_staged_file_leftover(tmp_path: Path) -> None:
    source = tmp_path / "legacy" / "uploads"
    destination = tmp_path / "runtime" / "uploads"
    source.mkdir(parents=True)
    destination.mkdir(parents=True)
    (source / "orphan.txt").write_text("source", encoding="utf-8")
    staged = destination / ".migrating-99999-orphan.txt"
    staged.write_text("stale", encoding="utf-8")

    _recover_staging(source, destination)

    assert not staged.exists()


def test_recover_staging_promotes_staged_file_when_source_is_gone(tmp_path: Path) -> None:
    source = tmp_path / "legacy" / "uploads"
    destination = tmp_path / "runtime" / "uploads"
    destination.mkdir(parents=True)
    staged = destination / ".migrating-99999-orphan.txt"
    staged.write_text("complete", encoding="utf-8")

    _recover_staging(source, destination)

    assert not staged.exists()
    assert (destination / "orphan.txt").read_text(encoding="utf-8") == "complete"


def test_migrate_legacy_state_discards_staged_file_leftover(tmp_path: Path) -> None:
    legacy = tmp_path / "install"
    root = tmp_path / "runtime"
    (legacy / "uploads").mkdir(parents=True)
    (legacy / "uploads" / "orphan.txt").write_text("source", encoding="utf-8")
    (root / "uploads").mkdir(parents=True)
    staged = root / "uploads" / ".migrating-99999-orphan.txt"
    staged.write_text("stale", encoding="utf-8")

    migrate_legacy_state(legacy_root=legacy, runtime_root=root)

    assert not staged.exists()
    assert (root / "uploads" / "orphan.txt").read_text(encoding="utf-8") == "source"


# ---------------------------------------------------------------------------
# K12-M6: cross-process read-modify-write must not lose credentials
# ---------------------------------------------------------------------------


def test_two_process_settings_persist_preserves_all_keys(tmp_path: Path) -> None:
    env_file = tmp_path / ".env"
    script = """
import sys
from pathlib import Path
from src.providers.settings import SettingsStore

env_path = Path(sys.argv[1])
prefix = sys.argv[2]
store = SettingsStore(
    path=env_path,
    legacy=env_path.parent / "legacy.env",
    example=env_path.parent / "example.env",
)
for index in range(150):
    store.persist({f"{prefix}_{index}": f"value-{index}"})
"""
    processes = [
        subprocess.Popen(
            [sys.executable, "-c", script, str(env_file), prefix],
            cwd=str(AGENT_DIR),
            env=_subprocess_env(),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        for prefix in ("PROC_A", "PROC_B")
    ]
    for process in processes:
        stdout, stderr = process.communicate(timeout=120)
        assert process.returncode == 0, stderr.decode()[-2000:]

    values = _read_env_values(env_file)
    expected = {f"PROC_{name}_{index}" for name in ("A", "B") for index in range(150)}
    assert expected <= set(values)


def test_two_process_channel_updates_preserve_both_channels(tmp_path: Path) -> None:
    config_path = tmp_path / "agent.json"
    config_path.write_text(json.dumps({"channels": {}}), encoding="utf-8")
    script = """
import sys
from pathlib import Path
from src.config.writer import update_channel_section

path = Path(sys.argv[1])
prefix = sys.argv[2]
for index in range(40):
    channel = f"{prefix}_{index}"
    update_channel_section(channel, {"token": f"{channel}-token"}, config_path=path)
"""
    processes = [
        subprocess.Popen(
            [sys.executable, "-c", script, str(config_path), prefix],
            cwd=str(AGENT_DIR),
            env=_subprocess_env(),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        for prefix in ("feishu", "telegram")
    ]
    for process in processes:
        stdout, stderr = process.communicate(timeout=120)
        assert process.returncode == 0, stderr.decode()[-2000:]

    payload = json.loads(config_path.read_text(encoding="utf-8"))
    expected = {
        f"{prefix}_{index}": {"token": f"{prefix}_{index}-token"}
        for prefix in ("feishu", "telegram")
        for index in range(40)
    }
    assert payload["channels"] == expected


# ---------------------------------------------------------------------------
# K12-low: _atomic_write_secret fsyncs before replace and the directory after
# ---------------------------------------------------------------------------


def test_atomic_write_secret_fsyncs_before_replace_and_directory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[tuple[str, object]] = []
    real_fsync = os.fsync
    real_replace = os.replace

    def tracking_fsync(fd: int) -> None:
        calls.append(("fsync", fd))
        real_fsync(fd)

    def tracking_replace(src: object, dst: object) -> None:
        calls.append(("replace", (src, dst)))
        real_replace(src, dst)

    monkeypatch.setattr(os, "fsync", tracking_fsync)
    monkeypatch.setattr(os, "replace", tracking_replace)

    target = tmp_path / ".env"
    _atomic_write_secret(target, "KEY=value\n")

    assert target.read_text(encoding="utf-8") == "KEY=value\n"
    replace_index = next(index for index, call in enumerate(calls) if call[0] == "replace")
    assert any(call[0] == "fsync" for call in calls[:replace_index])
    assert any(call[0] == "fsync" for call in calls[replace_index + 1 :])
