"""Regression tests for the S3 provider review findings."""

from __future__ import annotations

import asyncio
import ipaddress
import os
import re
import sys
import threading
import time
from pathlib import Path
from typing import Any
from unittest.mock import patch

import httpx
import pytest

from src.config.accessor import get_env_config, reset_env_config
from src.product.tool_policy import ToolPolicy
from src.providers import custom_profiles, discovery, endpoint_guard
from src.providers import settings as provider_settings
from src.providers.diagnostics import provider_diagnostics
from src.providers.selection import (
    ModelSelectionError,
    check_provider_choice,
    validate_model_selection,
)
from src.providers.settings import SettingsStore, get_llm_credentials, secret_names


class _MemoryCredentials:
    def __init__(self) -> None:
        self.values: dict[tuple[str, str], str] = {}

    def get_password(self, service_name: str, username: str) -> str | None:
        return self.values.get((service_name, username))

    def set_password(self, service_name: str, username: str, password: str) -> None:
        self.values[(service_name, username)] = password

    def delete_password(self, service_name: str, username: str) -> None:
        self.values.pop((service_name, username), None)


def _provider_option(name: str) -> discovery.LLMProviderOption:
    return discovery.LLMProviderOption(
        **next(item for item in discovery.provider_catalog() if item["name"] == name)
    )


def _no_proxy_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "http_proxy",
        "https_proxy",
        "all_proxy",
        "NO_PROXY",
        "no_proxy",
    ):
        monkeypatch.delenv(name, raising=False)


def _diagnostics(env: dict[str, str]) -> dict[str, Any]:
    with patch.object(provider_settings, "_dotenv_loaded", True):
        with patch.dict(os.environ, env, clear=True):
            reset_env_config()
            try:
                return provider_diagnostics(policy=ToolPolicy.from_config(get_env_config()))
            finally:
                reset_env_config()


# H7: keyless providers must not inherit OPENAI_API_KEY.


def test_ollama_does_not_inherit_openai_api_key() -> None:
    environment = {
        "LANGCHAIN_PROVIDER": "ollama",
        "OLLAMA_BASE_URL": "http://remote.example:11434",
        "OPENAI_API_KEY": "sk-secret",
    }
    creds = get_llm_credentials("ollama", "llama3", environment=environment)
    assert creds["api_key"] == "ollama"
    assert creds["base_url"] == "http://remote.example:11434/v1"

    config = provider_settings.resolve_config(environment=environment)
    assert config.api_key == "ollama"


def test_openai_still_uses_openai_api_key() -> None:
    creds = get_llm_credentials("openai", "gpt-4", environment={"OPENAI_API_KEY": "sk-secret"})
    assert creds["api_key"] == "sk-secret"


def test_keyed_provider_still_falls_back_to_openai_api_key() -> None:
    creds = get_llm_credentials("deepseek", "deepseek-chat", environment={"OPENAI_API_KEY": "sk-shared"})
    assert creds["api_key"] == "sk-shared"


def test_claude_cli_does_not_inherit_openai_api_key() -> None:
    creds = get_llm_credentials(
        "claude-cli", "claude-sonnet-4-6", environment={"OPENAI_API_KEY": "sk-secret"}
    )
    assert creds["api_key"] == ""


# K12-M13: secure credential mode must blank every credential env var.


def test_secret_names_include_auth_token_and_copilot_fallbacks() -> None:
    names = secret_names()
    assert {"ANTHROPIC_AUTH_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"} <= names


def test_secure_mode_persist_blanks_auth_token_and_copilot_fallbacks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("VIBE_TRADING_DESKTOP_SECURE_CREDENTIALS", "1")
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "anthropic-secret")
    monkeypatch.setenv("GH_TOKEN", "gh-secret")
    monkeypatch.setenv("GITHUB_TOKEN", "github-secret")
    store = SettingsStore(
        path=tmp_path / ".env",
        legacy=tmp_path / "legacy.env",
        example=tmp_path / "example.env",
    )

    store.persist({}, apply=False)

    text = (tmp_path / ".env").read_text(encoding="utf-8")
    assert "anthropic-secret" not in text
    assert "gh-secret" not in text
    assert "github-secret" not in text
    assert "ANTHROPIC_AUTH_TOKEN=" in text
    assert "GH_TOKEN=" in text
    assert "GITHUB_TOKEN=" in text


# M61: reserved IPv6 transition addresses embedding private IPv4 are refused.


@pytest.mark.parametrize(
    "address",
    [
        "64:ff9b::127.0.0.1",
        "::ffff:0:127.0.0.1",
        "::127.0.0.1",
        "::ffff:127.0.0.1",
        "::ffff:169.254.169.254",
    ],
)
def test_public_only_guard_rejects_transition_addresses_embedding_private_ipv4(address: str) -> None:
    assert endpoint_guard.is_non_public_address(ipaddress.ip_address(address))


@pytest.mark.parametrize(
    "address", ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111", "2001:4860:4860::8888"]
)
def test_public_only_guard_allows_public_addresses(address: str) -> None:
    assert not endpoint_guard.is_non_public_address(ipaddress.ip_address(address))


# M62 + L40: model discovery validates hosts, guards connections, and catches InvalidURL.


@pytest.mark.parametrize(
    "base_url",
    [
        "http://127.0.0.1/v1",
        "http://localhost/v1",
        "http://localhost.localdomain/v1",
        "http://metadata.google.internal/v1",
        "http://169.254.169.254/v1",
        "http://10.0.0.5/v1",
        "http://[::1]/v1",
        "http://[::ffff:127.0.0.1]/v1",
        "http://[64:ff9b::127.0.0.1]/v1",
    ],
)
def test_model_discovery_base_url_rejects_local_and_private_targets(base_url: str) -> None:
    with pytest.raises(ValueError):
        discovery._validate_model_base_url(base_url)


def test_model_discovery_base_url_accepts_public_endpoint() -> None:
    assert discovery._validate_model_base_url("https://93.184.216.34/v1/") == "https://93.184.216.34/v1"


def test_model_discovery_uses_public_only_client_for_direct_connections(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _no_proxy_env(monkeypatch)
    calls: list[dict[str, Any]] = []
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(200, json={"data": [{"id": "discovered-model"}]})

    def fake_client(**kwargs: Any) -> httpx.AsyncClient:
        calls.append(kwargs)
        return httpx.AsyncClient(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(discovery, "public_only_async_client", fake_client)
    result = asyncio.run(
        discovery._list_provider_models(
            _provider_option("openrouter"),
            base_url="https://93.184.216.34/v1",
            api_key="synthetic-key",
        )
    )

    assert calls
    assert seen == ["https://93.184.216.34/v1/models"]
    assert "discovered-model" in result.models
    assert result.source == "provider"


def test_model_discovery_catches_invalid_url(monkeypatch: pytest.MonkeyPatch) -> None:
    _no_proxy_env(monkeypatch)

    def fake_client(**kwargs: Any) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            transport=httpx.MockTransport(lambda request: pytest.fail("no request expected")),
            **kwargs,
        )

    monkeypatch.setattr(discovery, "public_only_async_client", fake_client)
    result = asyncio.run(
        discovery._list_provider_models(
            _provider_option("openrouter"),
            base_url="https://93.184.216.34:abc/v1",
            api_key="synthetic-key",
        )
    )

    assert result.warning_code == "model_list_unavailable"


def test_custom_provider_test_catches_invalid_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(custom_profiles, "_reject_private_dns_targets", lambda _: None)
    monkeypatch.setattr(custom_profiles, "proxy_applies", lambda _: False)
    monkeypatch.setattr(
        custom_profiles,
        "public_only_async_client",
        lambda **kwargs: httpx.AsyncClient(
            transport=httpx.MockTransport(lambda request: pytest.fail("no request expected")),
            **kwargs,
        ),
    )

    with pytest.raises(ValueError, match="Provider test failed"):
        asyncio.run(
            custom_profiles._perform_completion_test(
                base_url="https://93.184.216.34:abc/v1",
                model="demo",
                api_key="synthetic-secret",
            )
        )


# M68: activate() serializes its read-modify-write with STORE_LOCK.


def test_custom_provider_activate_waits_for_store_lock(tmp_path: Path) -> None:
    store = custom_profiles.CustomProviderStore(tmp_path / "providers.json", _MemoryCredentials())
    store.save(
        profile_id="alpha",
        label="Alpha",
        base_url="https://alpha.example/v1",
        model="alpha-model",
        api_key="alpha-key",
    )
    started = threading.Event()
    finished = threading.Event()

    def activate() -> None:
        started.set()
        store.activate("alpha")
        finished.set()

    thread = threading.Thread(target=activate)
    with custom_profiles.STORE_LOCK:
        thread.start()
        assert started.wait(2)
        assert not finished.wait(0.2)
    thread.join(2)
    assert finished.is_set()
    assert store._read()["active_id"] == "alpha"


# L38: malformed provider responses are reported as ValueError, not AttributeError.


@pytest.mark.parametrize(
    "payload",
    [
        {"choices": [{"message": ["not", "an", "object"]}]},
        {"choices": [{"message": "text"}]},
        {"choices": [{"message": None}]},
    ],
)
def test_custom_provider_test_rejects_malformed_message_shape(
    monkeypatch: pytest.MonkeyPatch, payload: dict[str, Any]
) -> None:
    monkeypatch.setattr(custom_profiles, "_reject_private_dns_targets", lambda _: None)
    monkeypatch.setattr(custom_profiles, "proxy_applies", lambda _: False)
    monkeypatch.setattr(
        custom_profiles,
        "public_only_async_client",
        lambda **kwargs: httpx.AsyncClient(
            transport=httpx.MockTransport(lambda request: httpx.Response(200, json=payload)),
            **kwargs,
        ),
    )

    with pytest.raises(ValueError, match="response had no chat completion"):
        asyncio.run(
            custom_profiles._perform_completion_test(
                base_url="https://93.184.216.34/v1",
                model="demo",
                api_key="synthetic-secret",
            )
        )


# L39: active_provider_credentials ValueError becomes ModelSelectionError.


def test_custom_selection_wraps_missing_profile_value_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def fail() -> dict[str, str]:
        raise ValueError("Custom provider profile has no API key: alpha")

    monkeypatch.setattr(custom_profiles, "active_provider_credentials", fail)

    with pytest.raises(ModelSelectionError, match="no API key"):
        check_provider_choice("custom", "alpha-model", "")


# L41: catalog aliases resolve before selection validation.


@pytest.mark.parametrize(
    ("alias", "canonical"),
    [("kimi", "moonshot"), ("nvidia-nim", "nvidia"), ("github-copilot", "copilot")],
)
def test_selection_resolves_catalog_aliases(alias: str, canonical: str) -> None:
    option, model, effort = check_provider_choice(alias, "test-model", "")
    assert option.name == canonical
    assert model == "test-model"
    assert effort == ""


def test_validate_model_selection_accepts_alias() -> None:
    selection, config = validate_model_selection(
        {"provider": "kimi", "model": "kimi-k2.6"},
        settings={
            "LANGCHAIN_PROVIDER": "openrouter",
            "OPENROUTER_API_KEY": "sk-or",
            "MOONSHOT_API_KEY": "mk-test",
        },
    )
    assert selection.provider == "moonshot"
    assert config.provider == "moonshot"
    assert config.api_key == "mk-test"


# L42: diagnostics report the env var that actually supplied the credential.


def test_diagnostics_reports_no_env_source_for_ollama_placeholder() -> None:
    diagnostics = _diagnostics(
        {
            "LANGCHAIN_PROVIDER": "ollama",
            "LANGCHAIN_MODEL_NAME": "llama3",
            "OLLAMA_BASE_URL": "http://remote.example:11434",
            "OPENAI_API_KEY": "sk-secret",
        }
    )
    authorization = diagnostics["http_header_env"]["authorization"]
    assert authorization["source"] is None
    assert authorization["set"] is True
    assert authorization["length"] == len("ollama")


def test_diagnostics_reports_openai_fallback_source_for_keyed_provider() -> None:
    diagnostics = _diagnostics(
        {
            "LANGCHAIN_PROVIDER": "deepseek",
            "LANGCHAIN_MODEL_NAME": "deepseek-chat",
            "OPENAI_API_KEY": "sk-shared",
        }
    )
    assert diagnostics["http_header_env"]["authorization"]["source"] == "OPENAI_API_KEY"


def test_diagnostics_reports_anthropic_auth_token_source() -> None:
    diagnostics = _diagnostics(
        {
            "LANGCHAIN_PROVIDER": "anthropic",
            "LANGCHAIN_MODEL_NAME": "claude-sonnet-4-6",
            "ANTHROPIC_AUTH_TOKEN": "token-secret",
        }
    )
    assert diagnostics["http_header_env"]["authorization"]["source"] == "ANTHROPIC_AUTH_TOKEN"


# KOVA-12 P1: the SSRF guard must not reject the legitimate local provider workflow.


def test_validate_model_base_url_allows_local_only_when_opted_in() -> None:
    assert discovery._validate_model_base_url("http://localhost:11434", allow_local=True) == (
        "http://localhost:11434"
    )
    assert discovery._validate_model_base_url("http://192.168.1.50:11434/v1/", allow_local=True) == (
        "http://192.168.1.50:11434/v1"
    )
    for forbidden in (
        "http://metadata.google.internal/v1",
        "http://169.254.169.254/v1",
        "http://[fe80::1]/v1",
        "http://0.0.0.0/v1",
    ):
        with pytest.raises(ValueError):
            discovery._validate_model_base_url(forbidden, allow_local=True)


def test_validate_model_base_url_keeps_public_ip_allowed_with_local_opt_in() -> None:
    assert discovery._validate_model_base_url(
        "https://93.184.216.34/v1/", allow_local=True
    ) == "https://93.184.216.34/v1"


def test_provider_allows_local_for_local_provider_or_configured_endpoints() -> None:
    ollama = _provider_option("ollama")
    openai = _provider_option("openai")
    assert discovery.provider_allows_local_base_url(ollama, "http://192.168.1.50:11434")
    assert discovery.provider_allows_local_base_url(ollama, "http://localhost:11434")
    assert discovery.provider_allows_local_base_url(openai, "https://api.openai.com/v1")
    assert not discovery.provider_allows_local_base_url(openai, "http://127.0.0.1:1234/v1")
    assert discovery.provider_allows_local_base_url(
        openai, "http://127.0.0.1:1234/v1", saved_base_url="http://127.0.0.1:1234/v1"
    )


def test_model_discovery_for_local_provider_skips_public_only_guard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _no_proxy_env(monkeypatch)
    real_client = httpx.AsyncClient
    calls: list[dict[str, Any]] = []
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(200, json={"data": [{"id": "qwen2.5:32b"}]})

    def fake_client(**kwargs: Any) -> httpx.AsyncClient:
        calls.append(kwargs)
        return real_client(
            transport=httpx.MockTransport(handler),
            timeout=kwargs.get("timeout"),
            follow_redirects=kwargs.get("follow_redirects", False),
        )

    def fail_guard(**kwargs: Any) -> httpx.AsyncClient:
        raise AssertionError("public-only guard must not be used for an allowed local endpoint")

    monkeypatch.setattr(discovery, "public_only_async_client", fail_guard)
    monkeypatch.setattr(discovery.httpx, "AsyncClient", fake_client)
    result = asyncio.run(
        discovery._list_provider_models(
            _provider_option("ollama"),
            base_url="http://localhost:11434",
            api_key="ollama",
            allow_local=True,
        )
    )

    assert result.source == "provider"
    assert "qwen2.5:32b" in result.models
    assert seen == ["http://localhost:11434/v1/models"]
    assert calls and "transport" in calls[0]


def test_desktop_credential_allowlist_covers_secret_names() -> None:
    source = (
        Path(__file__).resolve().parents[2]
        / "desktop"
        / "electron"
        / "src"
        / "secure-credentials.ts"
    ).read_text(encoding="utf-8")
    block = re.search(r"const ENV_CREDENTIALS = new Set\(\[(.*?)\]\);", source, re.S)
    assert block is not None, "ENV_CREDENTIALS allowlist not found"
    explicit = set(re.findall(r'"([A-Z][A-Z0-9_]+)"', block.group(1)))
    catalog_keys = {
        item["api_key_env"]
        for item in discovery.provider_catalog()
        if item.get("api_key_env")
    }
    assert explicit | catalog_keys == secret_names()


def test_copilot_auth_status_times_out_instead_of_hanging(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from types import SimpleNamespace

    from src.providers import copilot_auth

    class SlowCopilotClient:
        def __init__(self, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "SlowCopilotClient":
            return self

        async def __aexit__(self, *args: Any) -> bool:
            return False

        async def get_auth_status(self) -> Any:
            await asyncio.sleep(1.0)
            return SimpleNamespace(isAuthenticated=True, statusMessage="ok", login="octocat")

    monkeypatch.setitem(sys.modules, "copilot", SimpleNamespace(CopilotClient=SlowCopilotClient))
    monkeypatch.setattr(copilot_auth, "_AUTH_STATUS_TIMEOUT_S", 0.05)
    monkeypatch.setattr(copilot_auth, "_auth_status_probe", None)
    started = time.monotonic()
    authenticated, status = copilot_auth.get_copilot_auth_status()

    assert authenticated is False
    assert "timed out" in status
    assert time.monotonic() - started < 2.0


def test_copilot_auth_status_reuses_in_flight_probe_after_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from types import SimpleNamespace

    from src.providers import copilot_auth

    release = threading.Event()

    class HangingCopilotClient:
        def __init__(self, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "HangingCopilotClient":
            return self

        async def __aexit__(self, *args: Any) -> bool:
            return False

        async def get_auth_status(self) -> Any:
            while not release.is_set():
                await asyncio.sleep(0.01)
            return SimpleNamespace(isAuthenticated=True, statusMessage="ok", login="octocat")

    monkeypatch.setitem(sys.modules, "copilot", SimpleNamespace(CopilotClient=HangingCopilotClient))
    monkeypatch.setattr(copilot_auth, "_AUTH_STATUS_TIMEOUT_S", 0.05)
    monkeypatch.setattr(copilot_auth, "_auth_status_probe", None)
    try:
        authenticated, status = copilot_auth.get_copilot_auth_status()
        assert authenticated is False
        assert "timed out" in status
        probe = copilot_auth._auth_status_probe
        assert probe is not None
        for _ in range(2):
            authenticated, status = copilot_auth.get_copilot_auth_status()
            assert authenticated is False
            assert "timed out" in status
            assert copilot_auth._auth_status_probe is probe
    finally:
        probe = copilot_auth._auth_status_probe
        release.set()
        if probe is not None:
            probe.thread.join(timeout=2.0)


def test_copilot_auth_status_shares_result_with_concurrent_callers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from types import SimpleNamespace

    from src.providers import copilot_auth

    entered = threading.Event()
    release = threading.Event()

    class BlockingCopilotClient:
        def __init__(self, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "BlockingCopilotClient":
            return self

        async def __aexit__(self, *args: Any) -> bool:
            return False

        async def get_auth_status(self) -> Any:
            entered.set()
            while not release.is_set():
                await asyncio.sleep(0.01)
            return SimpleNamespace(isAuthenticated=True, statusMessage="ok", login="octocat")

    monkeypatch.setitem(sys.modules, "copilot", SimpleNamespace(CopilotClient=BlockingCopilotClient))
    monkeypatch.setattr(copilot_auth, "_AUTH_STATUS_TIMEOUT_S", 2.0)
    monkeypatch.setattr(copilot_auth, "_auth_status_probe", None)
    results: list[tuple[bool, str]] = []

    def call() -> None:
        results.append(copilot_auth.get_copilot_auth_status())

    first = threading.Thread(target=call)
    first.start()
    assert entered.wait(timeout=2.0)
    second = threading.Thread(target=call)
    second.start()
    time.sleep(0.1)
    release.set()
    first.join(timeout=3.0)
    second.join(timeout=3.0)

    assert results == [(True, "ok"), (True, "ok")]
    assert copilot_auth._auth_status_probe is None
