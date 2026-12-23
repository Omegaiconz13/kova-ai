"""Tests for the redesigned Settings data-provider and chart fallback behavior."""

from __future__ import annotations

import os
from pathlib import Path

import pandas as pd
import pytest
from fastapi.testclient import TestClient

import api_server
from src.api import markets_routes, settings_routes
from src.providers import custom_profiles
from src.providers.discovery import LLMModelsResponse


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    env_example = tmp_path / ".env.example"
    env_path = tmp_path / ".env"
    env_example.write_text(
        "\n".join(
            [
                "LANGCHAIN_PROVIDER=openrouter",
                "LANGCHAIN_MODEL_NAME=deepseek/deepseek-v4-pro",
                "OPENROUTER_BASE_URL=https://openrouter.ai/api/v1",
                "OPENROUTER_API_KEY=sk-or-v1-your-key-here",
                "TUSHARE_TOKEN=your-tushare-token",
            ]
        )
        + "\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(api_server, "ENV_PATH", env_path)
    monkeypatch.setattr(api_server, "LEGACY_ENV_PATH", tmp_path / "legacy" / ".env", raising=False)
    monkeypatch.setattr(api_server, "ENV_EXAMPLE_PATH", env_example)
    monkeypatch.setattr(api_server, "_baostock_supported", lambda: False)
    monkeypatch.setattr(api_server, "_baostock_installed", lambda: False)
    monkeypatch.delenv("API_AUTH_KEY", raising=False)
    monkeypatch.delenv("VIBE_TRADING_DESKTOP_SECURE_CREDENTIALS", raising=False)
    return TestClient(api_server.app, client=("127.0.0.1", 50000))


@pytest.fixture(autouse=True)
def _clean_provider_env():
    from backtest.loaders import registry

    saved_disabled = os.environ.get(registry.DISABLED_SOURCES_ENV)
    saved_orders = {
        key: value
        for key, value in os.environ.items()
        if key.startswith("MARKET_DATA_ORDER_")
    }
    for key in list(os.environ):
        if key.startswith("MARKET_DATA_ORDER_") or key == registry.DISABLED_SOURCES_ENV:
            os.environ.pop(key, None)
    registry.refresh_source_order_overrides()
    try:
        yield
    finally:
        for key in list(os.environ):
            if key.startswith("MARKET_DATA_ORDER_") or key == registry.DISABLED_SOURCES_ENV:
                os.environ.pop(key, None)
        if saved_disabled is not None:
            os.environ[registry.DISABLED_SOURCES_ENV] = saved_disabled
        for key, value in saved_orders.items():
            os.environ[key] = value
        registry.refresh_source_order_overrides()


def _provider(body: dict, provider_id: str) -> dict:
    return next(provider for provider in body["providers"] if provider["id"] == provider_id)


def test_data_source_settings_expose_provider_metadata_and_toggles(
    client: TestClient, tmp_path: Path,
) -> None:
    response = client.get("/settings/data-sources")

    assert response.status_code == 200
    body = response.json()
    assert body["disabled_sources"] == []
    lse = _provider(body, "lse")
    assert lse["group"] == "keyed"
    assert lse["credential_env"] == "LSE_API_KEY"
    assert lse["requires_key"] is True
    assert lse["enabled"] is True
    assert _provider(body, "yahoo")["group"] == "builtin"
    assert _provider(body, "gildata")["status"] == "needs_key"

    saved = client.put(
        "/settings/data-sources",
        json={
            "fmp_api_key": "fmp-secret",
            "finnhub_api_key": "finnhub-secret",
            "alphavantage_api_key": "alpha-secret",
            "tiingo_api_key": "tiingo-secret",
        },
    )
    assert saved.status_code == 200
    saved_body = saved.json()
    for provider_id in ("fmp", "finnhub", "alphavantage", "tiingo"):
        provider = _provider(saved_body, provider_id)
        assert provider["credential_configured"] is True
        assert provider["status"] in {"ready", "missing_package"}
    assert "fmp-secret" not in saved.text
    env_text = (tmp_path / ".env").read_text(encoding="utf-8")
    for line in (
        "FMP_API_KEY=fmp-secret",
        "FINNHUB_API_KEY=finnhub-secret",
        "ALPHAVANTAGE_API_KEY=alpha-secret",
        "TIINGO_API_KEY=tiingo-secret",
    ):
        assert line in env_text

    cleared = client.put("/settings/data-sources", json={"clear_fmp_api_key": True})
    assert cleared.status_code == 200
    assert _provider(cleared.json(), "fmp")["credential_configured"] is False
    assert "FMP_API_KEY=\n" in (tmp_path / ".env").read_text(encoding="utf-8")

    toggled = client.put(
        "/settings/data-sources",
        json={"disabled_sources": ["lse", "yfinance"]},
    )
    assert toggled.status_code == 200
    toggled_body = toggled.json()
    assert toggled_body["disabled_sources"] == ["lse", "yfinance"]
    assert _provider(toggled_body, "lse")["enabled"] is False
    assert _provider(toggled_body, "lse")["status"] == "disabled"
    assert _provider(toggled_body, "yahoo")["enabled"] is True
    assert "VIBE_TRADING_DISABLED_DATA_SOURCES=lse,yfinance" in (
        tmp_path / ".env"
    ).read_text(encoding="utf-8")
    assert os.environ.get("VIBE_TRADING_DISABLED_DATA_SOURCES") == "lse,yfinance"

    from backtest.loaders import registry

    assert "yfinance" not in registry.FALLBACK_CHAINS["us_equity"]
    us_equity = next(
        entry for entry in toggled_body["source_orders"] if entry["market"] == "us_equity"
    )
    assert "yfinance" not in us_equity["effective_order"]


def test_gildata_provider_status_tracks_token_and_features(client: TestClient) -> None:
    token_only = client.put(
        "/settings/data-sources",
        json={"gildata_token": "gd-secret-token"},
    )
    assert token_only.status_code == 200
    gildata = _provider(token_only.json(), "gildata")
    assert gildata["credential_configured"] is True
    assert gildata["status"] == "not_configured"

    enabled = client.put(
        "/settings/data-sources",
        json={"gildata_features": ["fin_query"]},
    )
    assert enabled.status_code == 200
    gildata = _provider(enabled.json(), "gildata")
    assert gildata["configured"] is True
    assert gildata["status"] == "ready"

    cleared = client.put(
        "/settings/data-sources",
        json={"clear_gildata_token": True},
    )
    assert cleared.status_code == 200
    assert _provider(cleared.json(), "gildata")["status"] == "needs_key"


def test_update_data_sources_rejects_unknown_disabled_sources(
    client: TestClient, tmp_path: Path,
) -> None:
    response = client.put(
        "/settings/data-sources",
        json={"disabled_sources": ["not_a_source"]},
    )

    assert response.status_code == 400
    assert "Unknown data sources" in response.json()["detail"]
    assert not (tmp_path / ".env").exists()


def test_update_data_sources_accepts_provider_inventory_sources(
    client: TestClient, tmp_path: Path,
) -> None:
    response = client.put(
        "/settings/data-sources",
        json={"disabled_sources": ["twelve_data", "oanda", "tqsdk"]},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["disabled_sources"] == ["oanda", "tqsdk", "twelve_data"]
    assert _provider(body, "twelve_data")["enabled"] is False
    assert _provider(body, "oanda")["enabled"] is False
    assert _provider(body, "tqsdk")["enabled"] is False
    assert "VIBE_TRADING_DISABLED_DATA_SOURCES=oanda,tqsdk,twelve_data" in (
        tmp_path / ".env"
    ).read_text(encoding="utf-8")


def test_disabled_sources_filter_registry_and_history_candidates() -> None:
    from backtest.loaders import registry
    from src.data_gateway import history_router

    os.environ[registry.DISABLED_SOURCES_ENV] = "tushare,yahoo"
    registry.refresh_source_order_overrides()

    assert "tushare" not in registry.FALLBACK_CHAINS["a_share"]
    assert "yahoo" not in registry.FALLBACK_CHAINS["us_equity"]
    assert registry.is_source_enabled("tencent") is True
    assert registry.is_source_enabled("tushare") is False
    assert registry.filter_enabled_sources(["yahoo", "tencent", "tushare"]) == ["tencent"]

    with pytest.raises(ValueError, match="turned off"):
        history_router.candidates("AAPL.US", "1D", source="yahoo")
    candidates = history_router.candidates("AAPL.US", "1D", source="auto")
    assert "yahoo" not in candidates
    assert "yfinance" in candidates


@pytest.mark.parametrize(
    ("timeframe", "expected"),
    [
        ("1", "1m"),
        ("5", "5m"),
        ("60", "1H"),
        ("240", "4H"),
        ("D", "1D"),
        ("W", "1W"),
        ("M", "1M"),
        ("1M", "1M"),
        ("1m", "1m"),
    ],
)
def test_fallback_interval_maps_chart_timeframes(timeframe: str, expected: str) -> None:
    assert markets_routes._fallback_interval(timeframe) == expected


def test_fetch_bars_falls_back_when_lse_is_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    lse_calls: list[str] = []
    monkeypatch.setattr(markets_routes, "_lse_enabled", lambda: False)
    monkeypatch.setattr(
        markets_routes,
        "_fetch_lse_bars",
        lambda *args, **kwargs: lse_calls.append("lse") or {},
    )
    monkeypatch.setattr(
        markets_routes,
        "_fetch_fallback_bars",
        lambda *args, **kwargs: {
            "ok": True,
            "source": "yahoo",
            "sourceLabel": "Yahoo Finance",
            "bars": [{"time": 1, "open": 1, "high": 2, "low": 0.5, "close": 1.5, "volume": 10}],
        },
    )

    result = markets_routes._fetch_bars("AAPL", "1D", 10)

    assert lse_calls == []
    assert result["ok"] is True
    assert result["source"] == "yahoo"
    assert result["sourceLabel"] == "Yahoo Finance"


def test_fetch_bars_falls_back_when_lse_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(markets_routes, "_lse_enabled", lambda: True)
    monkeypatch.setattr(
        markets_routes,
        "_fetch_lse_bars",
        lambda *args, **kwargs: {
            "ok": False,
            "source": "lse",
            "error": "LSE Data API key is not configured.",
            "bars": [],
        },
    )
    monkeypatch.setattr(
        markets_routes,
        "_fetch_fallback_bars",
        lambda *args, **kwargs: {
            "ok": True,
            "source": "tencent",
            "sourceLabel": "Tencent",
            "bars": [{"time": 1, "open": 1, "high": 2, "low": 0.5, "close": 1.5, "volume": 10}],
        },
    )

    result = markets_routes._fetch_bars("AAPL", "1D", 10)

    assert result["ok"] is True
    assert result["source"] == "tencent"


def test_fetch_bars_reports_disabled_source_when_no_fallback_works(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(markets_routes, "_lse_enabled", lambda: False)
    monkeypatch.setattr(
        markets_routes,
        "_fetch_fallback_bars",
        lambda *args, **kwargs: {"ok": False, "error": "no bars"},
    )

    result = markets_routes._fetch_bars("AAPL", "1D", 10)

    assert result["ok"] is False
    assert result["sourceDisabled"] is True
    assert result["code"] == "source_disabled"
    assert "no other enabled provider" in result["error"]


def test_fetch_fallback_bars_normalizes_enabled_provider_frame(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src import market_data

    frame = pd.DataFrame(
        {
            "open": [10.0, 11.0, 12.0],
            "high": [11.0, 12.0, 13.0],
            "low": [9.0, 10.0, 11.0],
            "close": [10.5, 11.5, 12.5],
            "volume": [100.0, 200.0, 300.0],
        },
        index=pd.to_datetime(["2025-01-02", "2025-01-03", "2025-01-06"], utc=True),
    )
    captured: dict = {}

    def fake_fetch_market_data(**kwargs):
        captured.update(kwargs)
        return {
            "AAPL.US": frame,
            "_provenance": {"AAPL.US": {"source": "yahoo"}},
        }

    monkeypatch.setattr(market_data, "fetch_market_data", fake_fetch_market_data)

    result = markets_routes._fetch_fallback_bars(
        "AAPL", "D", 2, start="2025-01-01", end="2025-01-31"
    )

    assert result["ok"] is True
    assert result["source"] == "yahoo"
    assert result["sourceLabel"] == "Yahoo Finance"
    assert result["vendorSymbol"] == "AAPL.US"
    assert result["count"] == 2
    assert [bar["close"] for bar in result["bars"]] == [11.5, 12.5]
    assert captured["codes"] == ["AAPL.US"]
    assert captured["start_date"] == "2025-01-01"
    assert captured["end_date"] == "2025-01-31"
    assert captured["interval"] == "1D"
    assert captured["include_provenance"] is True


def test_custom_model_discovery_uses_public_only_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import asyncio

    import httpx

    from src.providers import discovery, endpoint_guard

    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["auth"] = request.headers.get("Authorization")
        return httpx.Response(
            200,
            json={"data": [{"id": "gpt-a"}, {"id": "gpt-b"}]},
        )

    def fake_public_client(**kwargs):
        captured["public_client"] = True
        return httpx.AsyncClient(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(endpoint_guard, "proxy_applies", lambda url: False)
    monkeypatch.setattr(endpoint_guard, "public_only_async_client", fake_public_client)
    provider = discovery.LLMProviderOption(
        name="custom",
        label="Custom OpenAI-compatible",
        base_url_env="OPENAI_BASE_URL",
        default_model="",
        default_base_url="",
        auth_type="credential_vault",
        reasoning_efforts=[],
    )

    result = asyncio.run(
        discovery._list_provider_models(
            provider,
            base_url="https://api.example.com/v1",
            api_key="sk-test",
            strict_public=True,
        )
    )

    assert captured["public_client"] is True
    assert captured["url"] == "https://api.example.com/v1/models"
    assert captured["auth"] == "Bearer sk-test"
    assert result.models == ["gpt-a", "gpt-b"]
    assert result.source == "provider"


def test_custom_provider_model_discovery_validates_public_target_and_is_strict(
    client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict = {}

    async def fake_list_provider_models(
        provider,
        *,
        base_url,
        api_key,
        strict_public=False,
        disable_proxy=False,
    ):
        captured.update(
            provider=provider.name,
            base_url=base_url,
            api_key=api_key,
            strict_public=strict_public,
        )
        return LLMModelsResponse(provider=provider.name, models=["model-a"], source="provider")

    monkeypatch.setattr(settings_routes, "_list_provider_models", fake_list_provider_models)
    monkeypatch.setattr(custom_profiles, "_reject_private_dns_targets", lambda url: None)

    missing_key = client.post(
        "/settings/llm/models",
        json={"provider": "custom", "base_url": "https://api.example.com/v1", "api_key": ""},
    )
    assert missing_key.status_code == 400
    assert "API key" in missing_key.json()["detail"]
    assert captured == {}

    private_target = client.post(
        "/settings/llm/models",
        json={"provider": "custom", "base_url": "http://127.0.0.1:8000/v1", "api_key": "sk-test"},
    )
    assert private_target.status_code == 400
    assert captured == {}

    ok = client.post(
        "/settings/llm/models",
        json={"provider": "custom", "base_url": "https://api.example.com/v1", "api_key": "sk-test"},
    )
    assert ok.status_code == 200
    assert ok.json()["models"] == ["model-a"]
    assert captured == {
        "provider": "custom",
        "base_url": "https://api.example.com/v1",
        "api_key": "sk-test",
        "strict_public": True,
    }
    assert "sk-test" not in ok.text
