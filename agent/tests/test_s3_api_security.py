"""Regression tests for the S3 API security review findings."""

from __future__ import annotations

import subprocess

import pytest
import uvicorn
from fastapi.testclient import TestClient

import api_server
from src.api import security, server_cli, settings_routes, system_routes
from src.config.accessor import reset_env_config


@pytest.fixture(autouse=True)
def _clean_auth_env(monkeypatch: pytest.MonkeyPatch):
    """Start every test from keyless dev-mode auth with clean origin config."""
    for name in (
        "API_AUTH_KEY",
        "VIBE_TRADING_API_KEY",
        "API_ALLOWED_HOSTS",
        "CORS_ORIGINS",
        "VIBE_TRADING_EXTRA_CORS_ORIGINS",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(api_server, "_API_KEY", "")
    reset_env_config()
    yield
    reset_env_config()


@pytest.fixture
def settings_client(tmp_path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    env_path = tmp_path / ".env"
    monkeypatch.setattr(api_server, "ENV_PATH", env_path)
    monkeypatch.setattr(api_server, "LEGACY_ENV_PATH", tmp_path / "legacy" / ".env", raising=False)
    monkeypatch.setattr(api_server, "ENV_EXAMPLE_PATH", tmp_path / ".env.example")
    return TestClient(api_server.app, client=("127.0.0.1", 50000), raise_server_exceptions=False)


@pytest.fixture
def provider_env(monkeypatch: pytest.MonkeyPatch):
    """Isolate readiness checks from any machine-local .env or provider keys."""
    from src.providers import settings as provider_settings

    monkeypatch.setattr(provider_settings, "_ensure_dotenv", lambda: None)
    for name in (
        "LANGCHAIN_PROVIDER",
        "LANGCHAIN_MODEL_NAME",
        "OPENAI_API_KEY",
        "DEEPSEEK_API_KEY",
        "COPILOT_GITHUB_TOKEN",
        "ANTHROPIC_API_KEY",
        "OPENROUTER_API_KEY",
    ):
        monkeypatch.delenv(name, raising=False)
    reset_env_config()
    yield
    reset_env_config()


def _llm_payload(base_url: str = "https://api.openai.com/v1") -> dict[str, object]:
    return {
        "provider": "openai",
        "model_name": "gpt-4o-mini",
        "base_url": base_url,
        "temperature": 0,
        "timeout_seconds": 120,
        "max_retries": 2,
    }


# ============================================================================
# H3 — serve --dev must not expose the keyless backend through Vite on 0.0.0.0
# ============================================================================


def test_serve_dev_binds_vite_to_loopback(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    frontend = tmp_path / "frontend"
    frontend.mkdir()
    calls: dict[str, object] = {}

    class FakeProc:
        pid = 4321

        def terminate(self) -> None:
            calls["terminated"] = True

    def fake_popen(args, **kwargs):
        calls["popen_args"] = args
        return FakeProc()

    monkeypatch.setattr(subprocess, "Popen", fake_popen)
    monkeypatch.setattr(uvicorn, "run", lambda *args, **kwargs: calls.setdefault("uvicorn", True))

    rc = server_cli.serve(api_server.app, ["--dev"], repo_root=tmp_path)

    assert rc == 0
    args = calls["popen_args"]
    assert isinstance(args, list)
    host_index = args.index("--host")
    assert args[host_index + 1] in {"127.0.0.1", "::1", "localhost"}
    assert calls.get("terminated") is True


def test_serve_dev_refuses_non_loopback_without_api_key(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:
    frontend = tmp_path / "frontend"
    frontend.mkdir()
    called = {"popen": False, "uvicorn": False}

    class FakeProc:
        pid = 4321

        def terminate(self) -> None:
            pass

    def fake_popen(args, **kwargs):
        called["popen"] = True
        return FakeProc()

    monkeypatch.setattr(subprocess, "Popen", fake_popen)
    monkeypatch.setattr(uvicorn, "run", lambda *args, **kwargs: called.__setitem__("uvicorn", True))

    rc = server_cli.serve(
        api_server.app, ["--dev", "--host", "0.0.0.0"], repo_root=tmp_path
    )

    assert rc != 0
    assert called == {"popen": False, "uvicorn": False}


def test_serve_dev_allows_non_loopback_with_api_key(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:
    frontend = tmp_path / "frontend"
    frontend.mkdir()
    monkeypatch.setenv("API_AUTH_KEY", "secret")
    reset_env_config()
    called = {"popen": False}

    class FakeProc:
        pid = 4321

        def terminate(self) -> None:
            pass

    def fake_popen(args, **kwargs):
        called["popen"] = True
        return FakeProc()

    monkeypatch.setattr(subprocess, "Popen", fake_popen)
    monkeypatch.setattr(uvicorn, "run", lambda *args, **kwargs: None)

    rc = server_cli.serve(
        api_server.app, ["--dev", "--host", "0.0.0.0"], repo_root=tmp_path
    )

    assert rc == 0
    assert called["popen"] is True


# ============================================================================
# K12-M1 — a revoked API_AUTH_KEY must not keep authenticating from the boot snapshot
# ============================================================================


def test_revoked_api_key_no_longer_authenticates(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("API_AUTH_KEY", "revoked-secret")
    monkeypatch.setattr(api_server, "_API_KEY", "revoked-secret")
    monkeypatch.setattr(security, "_BOOT_API_KEY", "revoked-secret", raising=False)
    reset_env_config()

    monkeypatch.delenv("API_AUTH_KEY", raising=False)
    reset_env_config()

    assert security._configured_api_key() == ""

    remote = TestClient(
        api_server.app, client=("203.0.113.10", 50000), raise_server_exceptions=False
    )
    response = remote.get("/runs", headers={"Authorization": "Bearer revoked-secret"})
    assert response.status_code == 403


# ============================================================================
# K12-M2 — non-ASCII credentials must be 401, never 500
# ============================================================================


def test_non_ascii_bearer_on_normal_route_returns_401(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("API_AUTH_KEY", "secret")
    monkeypatch.setattr(api_server, "_API_KEY", "secret")
    reset_env_config()
    client = TestClient(
        api_server.app, client=("203.0.113.10", 50000), raise_server_exceptions=False
    )

    response = client.get("/runs", headers={"Authorization": b"Bearer caf\xe9"})

    assert response.status_code == 401


def test_non_ascii_bearer_on_sse_route_returns_401(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("API_AUTH_KEY", "secret")
    monkeypatch.setattr(api_server, "_API_KEY", "secret")
    reset_env_config()
    client = TestClient(
        api_server.app, client=("203.0.113.10", 50000), raise_server_exceptions=False
    )

    response = client.get(
        "/sessions/missing/events", headers={"Authorization": b"Bearer caf\xe9"}
    )

    assert response.status_code == 401


def test_non_ascii_bearer_on_settings_write_returns_401(
    settings_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("API_AUTH_KEY", "secret")
    monkeypatch.setattr(api_server, "_API_KEY", "secret")
    reset_env_config()

    response = settings_client.put(
        "/settings/llm",
        headers={"Authorization": b"Bearer caf\xe9"},
        json=_llm_payload(),
    )

    assert response.status_code == 401


def test_non_ascii_bearer_on_shutdown_returns_401(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("API_AUTH_KEY", "secret")
    monkeypatch.setattr(api_server, "_API_KEY", "secret")
    reset_env_config()
    client = TestClient(
        api_server.app, client=("127.0.0.1", 50000), raise_server_exceptions=False
    )

    response = client.post(
        "/system/shutdown", headers={"Authorization": b"Bearer caf\xe9"}
    )

    assert response.status_code == 401


# ============================================================================
# K12-M3 + M5 — IPv6 same-origin and malformed Origin ports
# ============================================================================


@pytest.mark.parametrize(
    ("host_header", "origin"),
    [
        ("[fd00::5]:8899", "http://[fd00::5]:8899"),
        ("[fd00:0::5]:8899", "http://[fd00::5]:8899"),
    ],
)
def test_ipv6_same_origin_write_is_allowed(
    settings_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    host_header: str,
    origin: str,
) -> None:
    monkeypatch.setenv("API_AUTH_KEY", "secret")
    monkeypatch.setattr(api_server, "_API_KEY", "secret")
    reset_env_config()
    client = TestClient(
        api_server.app,
        base_url="http://[fd00::5]:8899",
        client=("fd00::10", 50000),
        raise_server_exceptions=False,
    )

    response = client.put(
        "/settings/llm",
        headers={
            "Host": host_header,
            "Origin": origin,
            "Sec-Fetch-Site": "same-origin",
            "Authorization": "Bearer secret",
        },
        json=_llm_payload(),
    )

    assert response.status_code == 200


@pytest.mark.parametrize(
    "origin",
    [
        "http://attacker.example:notaport",
        "http://127.0.0.1:notaport",
        "http://127.0.0.1:99999",
    ],
)
def test_malformed_origin_port_returns_403(
    settings_client: TestClient, tmp_path, origin: str
) -> None:
    response = settings_client.put(
        "/settings/llm",
        headers={"Host": "127.0.0.1:8899", "Origin": origin},
        json=_llm_payload(),
    )

    assert response.status_code == 403
    assert response.json()["detail"] == "Cross-site request denied"
    assert not (tmp_path / ".env").exists()


# ============================================================================
# M6 — loopback reverse proxy with a public Host and a valid API key
# ============================================================================


def test_loopback_reverse_proxy_public_host_with_valid_bearer_allowed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("API_AUTH_KEY", "secret")
    monkeypatch.setattr(api_server, "_API_KEY", "secret")
    reset_env_config()
    client = TestClient(
        api_server.app, client=("127.0.0.1", 50000), raise_server_exceptions=False
    )

    response = client.get(
        "/runs",
        headers={"Host": "kova.example.com", "Authorization": "Bearer secret"},
    )

    assert response.status_code == 200


def test_loopback_reverse_proxy_public_host_without_bearer_still_rejected(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("API_AUTH_KEY", "secret")
    monkeypatch.setattr(api_server, "_API_KEY", "secret")
    reset_env_config()
    client = TestClient(
        api_server.app, client=("127.0.0.1", 50000), raise_server_exceptions=False
    )

    response = client.get("/runs", headers={"Host": "kova.example.com"})

    assert response.status_code == 403
    assert response.json()["detail"] == "Untrusted local API host"


def test_keyless_loopback_untrusted_host_still_rejected() -> None:
    client = TestClient(
        api_server.app, client=("127.0.0.1", 50000), raise_server_exceptions=False
    )

    response = client.get("/runs", headers={"Host": "attacker.example:8899"})

    assert response.status_code == 403
    assert response.json()["detail"] == "Untrusted local API host"


def test_configured_allowed_host_permits_loopback_reverse_proxy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("API_ALLOWED_HOSTS", "kova.example.com")
    reset_env_config()
    client = TestClient(
        api_server.app, client=("127.0.0.1", 50000), raise_server_exceptions=False
    )

    response = client.get("/runs", headers={"Host": "kova.example.com"})

    assert response.status_code == 200


# ============================================================================
# K12-low — only same-origin or configured origins are trusted
# ============================================================================


def test_other_loopback_port_origin_is_rejected(
    settings_client: TestClient, tmp_path
) -> None:
    response = settings_client.put(
        "/settings/llm",
        headers={"Host": "127.0.0.1:8899", "Origin": "http://127.0.0.1:9999"},
        json=_llm_payload(),
    )

    assert response.status_code == 403
    assert response.json()["detail"] == "Cross-site request denied"
    assert not (tmp_path / ".env").exists()


def test_configured_cors_origin_is_trusted(
    settings_client: TestClient, tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("CORS_ORIGINS", "http://127.0.0.1:9999")
    reset_env_config()

    response = settings_client.put(
        "/settings/llm",
        headers={"Host": "127.0.0.1:8899", "Origin": "http://127.0.0.1:9999"},
        json=_llm_payload(),
    )

    assert response.status_code == 200
    assert "OPENAI_BASE_URL=https://api.openai.com/v1" in (tmp_path / ".env").read_text(
        encoding="utf-8"
    )


def test_vite_dev_origin_is_trusted_by_default(
    settings_client: TestClient, tmp_path
) -> None:
    response = settings_client.put(
        "/settings/llm",
        headers={"Host": "127.0.0.1:8899", "Origin": "http://localhost:5899"},
        json=_llm_payload(),
    )

    assert response.status_code == 200
    assert (tmp_path / ".env").exists()


# ============================================================================
# M2 — model discovery must not 500 on an invalid saved base URL
# ============================================================================


@pytest.mark.parametrize(
    "saved_base_url",
    [
        "ftp://bad.example/v1",
        "https://user:pass@api.deepseek.com/v1",
    ],
)
def test_model_list_skips_invalid_saved_base_url(
    settings_client: TestClient,
    tmp_path,
    monkeypatch: pytest.MonkeyPatch,
    saved_base_url: str,
) -> None:
    (tmp_path / ".env").write_text(
        "\n".join(
            [
                "LANGCHAIN_PROVIDER=deepseek",
                "LANGCHAIN_MODEL_NAME=deepseek-v4-pro",
                f"DEEPSEEK_BASE_URL={saved_base_url}",
                "DEEPSEEK_API_KEY=stored-secret-key",
            ]
        )
        + "\n",
        encoding="utf-8",
    )
    observed: dict[str, str] = {}

    async def fake_list(provider, *, base_url: str, api_key: str, disable_proxy: bool, allow_local: bool = False):
        del disable_proxy
        observed.update(base_url=base_url, api_key=api_key)
        return settings_routes.LLMModelsResponse(
            provider=provider.name,
            models=["deepseek-v4-pro"],
            source="provider",
        )

    monkeypatch.setattr(settings_routes, "_list_provider_models", fake_list)

    response = settings_client.post(
        "/settings/llm/models",
        json={"provider": "deepseek", "base_url": "https://models.example.test/v1"},
    )

    assert response.status_code == 200
    assert observed == {
        "base_url": "https://models.example.test/v1",
        "api_key": "",
    }


# ============================================================================
# M3 — PUT /settings/llm must validate base_url before persisting
# ============================================================================


@pytest.mark.parametrize(
    "bad_url",
    [
        "ftp://api.openai.com/v1",
        "https://user:pass@api.openai.com/v1",
        "not-a-url",
    ],
)
def test_put_llm_settings_rejects_invalid_base_url(
    settings_client: TestClient, tmp_path, bad_url: str
) -> None:
    response = settings_client.put(
        "/settings/llm",
        json=_llm_payload(bad_url),
    )

    assert response.status_code == 400
    assert not (tmp_path / ".env").exists()


# ============================================================================
# M4 + K12-low — /ready must check provider-specific credentials
# ============================================================================


def test_readiness_custom_provider_without_vault_key_not_ready(
    provider_env, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LANGCHAIN_PROVIDER", "custom")
    monkeypatch.setenv("LANGCHAIN_MODEL_NAME", "custom-model")
    reset_env_config()

    def no_active():
        raise RuntimeError("No custom provider is active")

    monkeypatch.setattr(
        "src.providers.custom_profiles.active_provider_credentials", no_active
    )

    ready, reason = system_routes._provider_readiness()

    assert ready is False
    assert "credential" in reason.lower()


def test_readiness_custom_provider_with_vault_key_ready(
    provider_env, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LANGCHAIN_PROVIDER", "custom")
    monkeypatch.setenv("LANGCHAIN_MODEL_NAME", "custom-model")
    reset_env_config()
    monkeypatch.setattr(
        "src.providers.custom_profiles.active_provider_credentials",
        lambda: {
            "base_url": "https://provider.example/v1",
            "model": "custom-model",
            "api_key": "vault-key",
        },
    )

    ready, reason = system_routes._provider_readiness()

    assert ready is True
    assert reason == "ready"


def test_readiness_claude_cli_requires_login(
    provider_env, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LANGCHAIN_PROVIDER", "claude-cli")
    monkeypatch.setenv("LANGCHAIN_MODEL_NAME", "claude-opus-5-5")
    reset_env_config()
    monkeypatch.setattr(
        "src.providers.claude_cli.get_claude_cli_auth_status",
        lambda: (False, "not logged in"),
    )

    ready, reason = system_routes._provider_readiness()

    assert ready is False
    assert "login" in reason.lower()


def test_readiness_claude_cli_logged_in_ready(
    provider_env, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LANGCHAIN_PROVIDER", "claude-cli")
    monkeypatch.setenv("LANGCHAIN_MODEL_NAME", "claude-opus-5-5")
    reset_env_config()
    monkeypatch.setattr(
        "src.providers.claude_cli.get_claude_cli_auth_status",
        lambda: (True, "claude.ai"),
    )

    ready, reason = system_routes._provider_readiness()

    assert ready is True
    assert reason == "ready"


def test_readiness_copilot_logged_in_without_env_token_ready(
    provider_env, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LANGCHAIN_PROVIDER", "copilot")
    monkeypatch.setenv("LANGCHAIN_MODEL_NAME", "claude-sonnet-5")
    reset_env_config()
    monkeypatch.setattr(
        "src.providers.copilot_auth.get_copilot_auth_status",
        lambda: (True, "logged in"),
    )

    ready, reason = system_routes._provider_readiness()

    assert ready is True
    assert reason == "ready"


def test_readiness_copilot_logged_out_with_env_token_not_ready(
    provider_env, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LANGCHAIN_PROVIDER", "copilot")
    monkeypatch.setenv("LANGCHAIN_MODEL_NAME", "claude-sonnet-5")
    monkeypatch.setenv("COPILOT_GITHUB_TOKEN", "ghp_fake")
    reset_env_config()
    monkeypatch.setattr(
        "src.providers.copilot_auth.get_copilot_auth_status",
        lambda: (False, "not authenticated"),
    )

    ready, reason = system_routes._provider_readiness()

    assert ready is False
    assert "login" in reason.lower()


def test_readiness_deepseek_accepts_openai_fallback_key(
    provider_env, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LANGCHAIN_PROVIDER", "deepseek")
    monkeypatch.setenv("LANGCHAIN_MODEL_NAME", "deepseek-v4-pro")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-openai-only")
    reset_env_config()

    ready, reason = system_routes._provider_readiness()

    assert ready is True
    assert reason == "ready"


def test_readiness_anthropic_does_not_accept_openai_key(
    provider_env, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LANGCHAIN_PROVIDER", "anthropic")
    monkeypatch.setenv("LANGCHAIN_MODEL_NAME", "claude-sonnet-4-6")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-openai-only")
    reset_env_config()

    ready, reason = system_routes._provider_readiness()

    assert ready is False
    assert "credential" in reason.lower()


def test_readiness_deepseek_with_own_key_ready(
    provider_env, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LANGCHAIN_PROVIDER", "deepseek")
    monkeypatch.setenv("LANGCHAIN_MODEL_NAME", "deepseek-v4-pro")
    monkeypatch.setenv("DEEPSEEK_API_KEY", "sk-deepseek")
    reset_env_config()

    ready, reason = system_routes._provider_readiness()

    assert ready is True
    assert reason == "ready"


def test_readiness_ollama_keyless_ready(
    provider_env, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LANGCHAIN_PROVIDER", "ollama")
    monkeypatch.setenv("LANGCHAIN_MODEL_NAME", "qwen2.5:32b")
    reset_env_config()

    ready, reason = system_routes._provider_readiness()

    assert ready is True
    assert reason == "ready"
