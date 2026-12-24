"""LLM and data-source settings HTTP routes.

Mounted by ``agent/api_server.py`` via ``register_settings_routes(app, ...)``.
"""

from __future__ import annotations

import asyncio
import importlib.util
import logging
import os
import sys as _sys
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional

from fastapi import Depends, FastAPI, HTTPException, status
from pydantic import BaseModel, Field

from src.config.accessor import get_env_value, reset_env_config
from src.config.gildata_features import FEATURES_ENV, GildataFeature, selected_features
from src.providers.settings import ModelOptions, SettingsStore

logger = logging.getLogger(__name__)

# Agent root (agent/) — resolved from this file's location (agent/src/api/).
_AGENT_DIR = Path(__file__).resolve().parent.parent.parent


# ---------------------------------------------------------------------------
# HTTP request/response models; provider metadata and discovery are shared
# ---------------------------------------------------------------------------


# "none" is an explicit value direct OpenAI needs to allow function tools on
# gpt-5.6-* models; a provider with its own levels lists them in llm_providers.json.
from src.providers.discovery import (
    LLMModelsResponse as LLMModelsResponse,
)
from src.providers.discovery import (
    LLMProviderOption as LLMProviderOption,
)
from src.providers.discovery import (
    _extract_model_ids as _extract_model_ids,
)
from src.providers.discovery import (
    _list_claude_cli_models,
    _list_openai_codex_models,
    _list_provider_models,
    _validate_model_base_url,
    provider_allows_local_base_url,
)
from src.providers.registry import CATALOG_PATH
from src.providers.selection import (
    LLM_API_KEY_PLACEHOLDERS as LLM_API_KEY_PLACEHOLDERS,
    LLM_PROVIDER_BY_NAME as LLM_PROVIDER_BY_NAME,
    LLM_PROVIDERS as LLM_PROVIDERS,
    ModelSelectionError,
    check_provider_choice,
    credential_status,
    custom_provider_option,
)


class LLMSettingsResponse(BaseModel):
    """Current LLM runtime settings."""

    provider: str
    model_name: str
    base_url: str
    api_key_env: Optional[str] = None
    api_key_configured: bool
    api_key_hint: Optional[str] = None
    api_key_required: bool
    temperature: float
    timeout_seconds: int
    max_retries: int
    reasoning_effort: str
    sse_timeout_seconds: int
    env_path: str
    providers: List[LLMProviderOption]


class UpdateLLMSettingsRequest(BaseModel):
    """Update LLM settings persisted to agent/.env."""

    provider: str = Field(..., min_length=1)
    model_name: str = Field(..., min_length=1)
    base_url: Optional[str] = None
    api_key: Optional[str] = None
    clear_api_key: bool = False
    temperature: float = 0.0
    timeout_seconds: int = Field(120, ge=1, le=3600)
    max_retries: int = Field(2, ge=0, le=20)
    reasoning_effort: Optional[str] = None


class ListLLMModelsRequest(BaseModel):
    """Resolve live model choices without persisting credentials or settings."""

    provider: str = Field(..., min_length=1)
    base_url: Optional[str] = None
    api_key: Optional[str] = None
    refresh: bool = False


class SourceOrderEntry(BaseModel):
    """One market's fallback-chain order (default + override state)."""

    market: str
    env_var: str
    default_order: List[str]
    effective_order: List[str]
    override: Optional[List[str]] = None
    override_invalid: bool = False


class SourceOrderUpdate(BaseModel):
    """Reorder one market's fallback chain (null/empty order = reset)."""

    market: str
    order: Optional[List[str]] = None


class DataSourceProvider(BaseModel):
    """One market-data provider and its current availability."""

    id: str
    label: str
    description: str
    group: str
    enabled: bool = True
    configured: bool = False
    requires_key: bool = False
    credential_env: Optional[str] = None
    credential_label: Optional[str] = None
    credential_configured: bool = False
    status: str = "ready"
    status_detail: Optional[str] = None


class DataSourceSettingsResponse(BaseModel):
    """Current data source credential settings."""

    tushare_token_configured: bool
    tushare_token_hint: Optional[str] = None
    gildata_features: list[GildataFeature] = Field(default_factory=list)
    gildata_token_configured: bool
    gildata_token_hint: Optional[str] = None
    lse_api_key_configured: bool = False
    lse_api_key_hint: Optional[str] = None
    lse_sdk_installed: bool = False
    baostock_supported: bool
    baostock_installed: bool
    baostock_message: str
    env_path: str
    source_orders: List[SourceOrderEntry] = Field(default_factory=list)
    disabled_sources: List[str] = Field(default_factory=list)
    providers: List[DataSourceProvider] = Field(default_factory=list)


class UpdateDataSourceSettingsRequest(BaseModel):
    """Update project-local data source credentials and provider switches."""

    tushare_token: Optional[str] = None
    clear_tushare_token: bool = False
    gildata_token: Optional[str] = None
    gildata_features: list[GildataFeature] | None = None
    clear_gildata_token: bool = False
    lse_api_key: Optional[str] = None
    clear_lse_api_key: bool = False
    fmp_api_key: Optional[str] = None
    clear_fmp_api_key: bool = False
    finnhub_api_key: Optional[str] = None
    clear_finnhub_api_key: bool = False
    alphavantage_api_key: Optional[str] = None
    clear_alphavantage_api_key: bool = False
    tiingo_api_key: Optional[str] = None
    clear_tiingo_api_key: bool = False
    twelve_data_api_key: Optional[str] = None
    clear_twelve_data_api_key: bool = False
    oanda_api_key: Optional[str] = None
    clear_oanda_api_key: bool = False
    disabled_sources: Optional[List[str]] = None
    source_orders: Optional[List[SourceOrderUpdate]] = None


# ---------------------------------------------------------------------------
# Provider metadata (settings-exclusive)
# ---------------------------------------------------------------------------

LLM_PROVIDER_CONFIG_PATH = CATALOG_PATH
TUSHARE_TOKEN_PLACEHOLDERS = {"", "your-tushare-token"}
GILDATA_TOKEN_PLACEHOLDERS = {"", "your-gildata-token"}
LSE_API_KEY_PLACEHOLDERS = {"", "your-lse-api-key"}
FMP_API_KEY_PLACEHOLDERS = {"", "your-fmp-api-key"}
FINNHUB_API_KEY_PLACEHOLDERS = {"", "your-finnhub-api-key"}
ALPHAVANTAGE_API_KEY_PLACEHOLDERS = {"", "your-alphavantage-api-key"}
TIINGO_API_KEY_PLACEHOLDERS = {"", "your-tiingo-api-key"}
TWELVE_DATA_API_KEY_PLACEHOLDERS = {"", "your-twelve-data-api-key"}
OANDA_API_KEY_PLACEHOLDERS = {"", "your-oanda-api-key"}

_DATA_PROVIDER_DEFS: tuple[dict[str, Any], ...] = (
    {
        "id": "lse", "label": "LSE Data", "group": "keyed",
        "description": "Stocks and FX charts, macro series, and option chains from London Strategic Edge Data 3.0.",
        "credential_env": "LSE_API_KEY", "credential_label": "London Strategic Edge API key",
        "package": "lse", "package_hint": 'pip install "vibe-trading-ai[lse]"',
    },
    {
        "id": "tushare", "label": "Tushare", "group": "keyed",
        "description": "China A-share, futures, fund, and macro history.",
        "credential_env": "TUSHARE_TOKEN", "credential_label": "Tushare token",
        "package": "tushare", "package_hint": "pip install tushare",
    },
    {
        "id": "gildata", "label": "Gildata", "group": "keyed",
        "description": "Opt-in China filings, research, macro, fund NAV, and quote tools.",
        "credential_env": "GILDATA_TOKEN", "credential_label": "Gildata token",
    },
    {
        "id": "fmp", "label": "FMP", "group": "keyed",
        "description": "US and global equity fallback history.",
        "credential_env": "FMP_API_KEY", "credential_label": "FMP API key",
    },
    {
        "id": "finnhub", "label": "Finnhub", "group": "keyed",
        "description": "US equity fallback quotes.",
        "credential_env": "FINNHUB_API_KEY", "credential_label": "Finnhub API key",
    },
    {
        "id": "alphavantage", "label": "Alpha Vantage", "group": "keyed",
        "description": "US equity and FX fallback history.",
        "credential_env": "ALPHAVANTAGE_API_KEY", "credential_label": "Alpha Vantage API key",
    },
    {
        "id": "tiingo", "label": "Tiingo", "group": "keyed",
        "description": "US equity fallback history.",
        "credential_env": "TIINGO_API_KEY", "credential_label": "Tiingo API key",
    },
    {
        "id": "twelve_data", "label": "Twelve Data", "group": "keyed",
        "description": "Optional BYO key for global equities, FX, and crypto quotes. Free tier is delayed; real-time LSE data needs a paid plan.",
        "credential_env": "TWELVE_DATA_API_KEY", "credential_label": "Twelve Data API key",
    },
    {
        "id": "oanda", "label": "OANDA", "group": "keyed",
        "description": "Optional BYO key for OANDA FX and metals pricing.",
        "credential_env": "OANDA_API_KEY", "credential_label": "OANDA API key",
    },
    {
        "id": "longbridge", "label": "Longbridge", "group": "keyed",
        "description": "LongPort broker quotes. Configure credentials in the environment.",
        "requires_key": True, "package": "longbridge",
        "package_hint": 'pip install "vibe-trading-ai[longbridge]"',
    },
    {
        "id": "yahoo", "label": "Yahoo Finance", "group": "builtin",
        "description": "US, European, and Asia-Pacific equities, FX, and indices.",
    },
    {
        "id": "yfinance", "label": "yfinance", "group": "builtin",
        "description": "Python Yahoo Finance fallback.",
    },
    {
        "id": "eastmoney", "label": "Eastmoney", "group": "builtin",
        "description": "China A-share and HK history.",
    },
    {
        "id": "tencent", "label": "Tencent", "group": "builtin",
        "description": "China A-share and HK history.",
    },
    {
        "id": "sina", "label": "Sina", "group": "builtin",
        "description": "China and US history fallback.",
    },
    {
        "id": "akshare", "label": "AKShare", "group": "builtin",
        "description": "China and global datasets via the akshare package.",
        "package": "akshare", "package_hint": "pip install akshare",
    },
    {
        "id": "baostock", "label": "BaoStock", "group": "builtin",
        "description": "Alternative A-share history via the baostock package.",
        "package": "baostock", "package_hint": "pip install baostock",
    },
    {
        "id": "okx", "label": "OKX", "group": "builtin",
        "description": "Crypto spot history.",
    },
    {
        "id": "binance", "label": "Binance", "group": "builtin",
        "description": "Crypto spot history fallback.",
    },
    {
        "id": "ccxt", "label": "CCXT", "group": "builtin",
        "description": "Crypto exchange history via ccxt.",
        "package": "ccxt", "package_hint": "pip install ccxt",
    },
    {
        "id": "pykrx", "label": "PyKRX", "group": "builtin",
        "description": "Korea exchange history via pykrx.",
        "package": "pykrx", "package_hint": "pip install pykrx",
    },
    {
        "id": "futu", "label": "Futu", "group": "builtin",
        "description": "HK and US quotes via a local FutuOpenD gateway.",
        "package": "futu", "package_hint": "pip install futu-api",
    },
    {
        "id": "mt5", "label": "MetaTrader 5", "group": "builtin",
        "description": "Forex and metals history from a local MetaTrader 5 terminal, including Exness accounts.",
        "package": "MetaTrader5", "package_hint": "pip install MetaTrader5",
    },
    {
        "id": "tqsdk", "label": "TqSdk", "group": "builtin",
        "description": "Optional China futures quotes through TqSdk with your own account.",
        "package": "tqsdk", "package_hint": "pip install tqsdk",
    },
    {
        "id": "india_broker", "label": "India broker", "group": "builtin",
        "description": "Zerodha, Shoonya, or Dhan history when configured.",
    },
    {
        "id": "b3_cotahist", "label": "B3 COTAHIST", "group": "builtin",
        "description": "Offline Brazil B3 daily bars.",
    },
    {
        "id": "local", "label": "Local files", "group": "builtin",
        "description": "CSV, Parquet, and DuckDB files from the Data Bridge config.",
    },
    {
        "id": "nobitex", "label": "Nobitex", "group": "builtin",
        "description": "Iranian Toman crypto quotes.",
    },
    {
        "id": "wallex", "label": "Wallex", "group": "builtin",
        "description": "Iranian Toman crypto quotes.",
    },
)

_CREDENTIAL_PLACEHOLDERS: dict[str, set[str]] = {
    "TUSHARE_TOKEN": TUSHARE_TOKEN_PLACEHOLDERS,
    "GILDATA_TOKEN": GILDATA_TOKEN_PLACEHOLDERS,
    "LSE_API_KEY": LSE_API_KEY_PLACEHOLDERS,
    "FMP_API_KEY": FMP_API_KEY_PLACEHOLDERS,
    "FINNHUB_API_KEY": FINNHUB_API_KEY_PLACEHOLDERS,
    "ALPHAVANTAGE_API_KEY": ALPHAVANTAGE_API_KEY_PLACEHOLDERS,
    "TIINGO_API_KEY": TIINGO_API_KEY_PLACEHOLDERS,
    "TWELVE_DATA_API_KEY": TWELVE_DATA_API_KEY_PLACEHOLDERS,
    "OANDA_API_KEY": OANDA_API_KEY_PLACEHOLDERS,
}


# ---------------------------------------------------------------------------
# Host access helpers (late-binding for test monkeypatch compat)
# ---------------------------------------------------------------------------


def _host():
    """Return the ``api_server`` module for late-access attribute reads.

    Tests monkeypatch ``ENV_PATH``, ``ENV_EXAMPLE_PATH``, ``_baostock_supported``
    and ``_baostock_installed`` directly on the ``api_server`` module; every
    function that reads these symbols goes through ``_host()`` so monkeypatched
    values take effect.
    """
    return _sys.modules.get("api_server") or _sys.modules.get("agent.api_server")


# ---------------------------------------------------------------------------
# Settings-exclusive helpers
# ---------------------------------------------------------------------------


def _baostock_supported() -> bool:
    """Check whether the project has a BaoStock loader implementation."""
    host = _host()
    agent_dir = host.AGENT_DIR if host is not None else _AGENT_DIR
    loader_dir = agent_dir / "backtest" / "loaders"
    return any((loader_dir / name).exists() for name in ("baostock.py", "baostock_loader.py"))


def _baostock_installed() -> bool:
    """Check whether the optional BaoStock package is importable."""
    return importlib.util.find_spec("baostock") is not None


def _settings_store() -> SettingsStore:
    host = _host()
    return SettingsStore(host.ENV_PATH, getattr(host, "LEGACY_ENV_PATH", _AGENT_DIR / ".env"), host.ENV_EXAMPLE_PATH)


# ---------------------------------------------------------------------------
# Response builders
# ---------------------------------------------------------------------------


def _build_llm_settings_response(
    values: Optional[Dict[str, str]] = None,
) -> LLMSettingsResponse:
    """Build the public settings payload from dotenv values."""
    host = _host()
    env_values = values if values is not None else _settings_store().read()
    provider_name = env_values.get("LANGCHAIN_PROVIDER", "openai").strip().lower()
    provider = LLM_PROVIDER_BY_NAME.get(provider_name, LLM_PROVIDER_BY_NAME["openai"])
    api_key = env_values.get(provider.api_key_env or "", "") if provider.api_key_env else ""
    api_key_configured, api_key_hint = credential_status(provider, api_key)
    options = LLM_PROVIDERS
    if provider_name == "custom":
        from src.providers.custom_profiles import CustomProviderStore

        active = next((p for p in CustomProviderStore().list_public() if p["active"]), None)
        active_model = active["model"] if active else env_values.get("LANGCHAIN_MODEL_NAME", "")
        active_url = active["base_url"] if active else ""
        provider = custom_provider_option({"model": active_model, "base_url": active_url})
        env_values = {**env_values, "LANGCHAIN_MODEL_NAME": active_model, "OPENAI_BASE_URL": active_url}
        api_key_configured, api_key_hint = bool(active and active["api_key_configured"]), None
        options = [*LLM_PROVIDERS, provider]
    return LLMSettingsResponse(
        provider=provider.name,
        model_name=env_values.get("LANGCHAIN_MODEL_NAME", provider.default_model),
        base_url=env_values.get(provider.base_url_env, provider.default_base_url),
        api_key_env=provider.api_key_env,
        api_key_configured=api_key_configured,
        api_key_hint=api_key_hint,
        api_key_required=provider.api_key_required,
        temperature=host._coerce_float(env_values.get("LANGCHAIN_TEMPERATURE", "0.0"), 0.0),
        timeout_seconds=host._coerce_int(env_values.get("TIMEOUT_SECONDS", "120"), 120),
        max_retries=host._coerce_int(env_values.get("MAX_RETRIES", "2"), 2),
        reasoning_effort=env_values.get("LANGCHAIN_REASONING_EFFORT", "").strip().lower(),
        sse_timeout_seconds=host._coerce_int(env_values.get("VIBE_TRADING_SSE_TIMEOUT", "90"), 90),
        env_path=host._project_relative_path(host.ENV_PATH),
        providers=options,
    )




def _build_source_orders(env_values: Dict[str, str]) -> List[SourceOrderEntry]:
    """Build per-market source-order entries for the settings payload.

    ``effective_order`` reflects the running process (registry state after a
    refresh); ``override`` reflects the persisted dotenv value, with
    ``override_invalid`` flagging values that failed validation (kept in the
    file for transparency, but not applied).
    """
    from backtest.loaders import registry

    registry.refresh_source_order_overrides(env_values)
    entries: List[SourceOrderEntry] = []
    for market in sorted(registry._DEFAULT_CHAINS):
        env_var = registry.source_order_env_var(market)
        default_order = registry.get_default_source_order(market)
        parsed = registry.parse_source_order(env_values.get(env_var, ""))
        entries.append(
            SourceOrderEntry(
                market=market,
                env_var=env_var,
                default_order=default_order,
                effective_order=list(registry.FALLBACK_CHAINS.get(market, default_order)),
                override=parsed or None,
                override_invalid=bool(parsed)
                and not registry.is_valid_source_order(market, parsed),
            )
        )
    return entries


def _validate_source_order_update(entry: SourceOrderUpdate) -> tuple[str, str]:
    """Validate one market reorder; return ``(env_var, dotenv value)``.

    A null/empty order — or one equal to the default — maps to an empty
    string, which clears any persisted override for that market.
    """
    from backtest.loaders import registry

    market = entry.market.strip()
    default_order = registry.get_default_source_order(market)
    if not default_order:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unknown market: {market!r}",
        )
    order = (
        [name.strip().lower() for name in entry.order if name.strip()]
        if entry.order
        else []
    )
    if order and not registry.is_valid_source_order(market, order):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Invalid source order for {market}: must be a permutation of "
                f"the default chain {default_order}"
            ),
        )
    return (
        registry.source_order_env_var(market),
        "" if not order or order == default_order else ",".join(order),
    )


def _package_installed(name: Optional[str]) -> bool:
    if not name:
        return True
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ValueError):
        return False


def _build_data_providers(
    env_values: Dict[str, str], disabled: set[str]
) -> List[DataSourceProvider]:
    """Describe every data provider with its enabled/configured state."""
    host = _host()
    providers: List[DataSourceProvider] = []
    for definition in _DATA_PROVIDER_DEFS:
        provider_id = definition["id"]
        credential_env = definition.get("credential_env")
        requires_key = bool(definition.get("requires_key") or credential_env)
        credential_configured = False
        if credential_env:
            placeholders = _CREDENTIAL_PLACEHOLDERS.get(credential_env, {""})
            credential_configured = host._is_configured_secret(
                env_values.get(credential_env, ""), placeholders
            )
        elif provider_id == "longbridge":
            credential_configured = all(
                host._is_configured_secret(env_values.get(key, ""), {""})
                for key in (
                    "LONGBRIDGE_APP_KEY",
                    "LONGBRIDGE_APP_SECRET",
                    "LONGBRIDGE_ACCESS_TOKEN",
                )
            )
        package_ok = _package_installed(definition.get("package"))
        configured = credential_configured if requires_key else package_ok
        status = "ready"
        detail: Optional[str] = None
        if provider_id == "gildata":
            features = [
                item.strip()
                for item in env_values.get(FEATURES_ENV, "").split(",")
                if item.strip()
            ]
            configured = credential_configured and bool(features)
            if not credential_configured:
                status = "needs_key"
                detail = "Add a Gildata token to use this provider."
            elif not features:
                status = "not_configured"
                detail = "Token saved. Select at least one Gildata feature below."
            else:
                detail = "Limited to the Gildata features selected below."
        elif provider_id == "longbridge":
            if not credential_configured:
                status = "needs_key"
                detail = (
                    "Set LONGBRIDGE_APP_KEY, LONGBRIDGE_APP_SECRET, and "
                    "LONGBRIDGE_ACCESS_TOKEN in the environment."
                )
            elif not package_ok:
                status = "missing_package"
                detail = definition.get("package_hint")
            else:
                detail = "Credentials are configured in the environment."
        elif provider_id == "futu":
            configured = package_ok
            if not package_ok:
                status = "missing_package"
                detail = definition.get("package_hint")
            else:
                detail = "FutuOpenD is checked when requested."
        elif provider_id == "mt5":
            configured = package_ok
            if not package_ok:
                status = "missing_package"
                detail = definition.get("package_hint")
            else:
                detail = "Terminal attach is checked when requested."
        elif provider_id == "india_broker":
            try:
                from backtest.loaders.india_broker_loader import _resolve_broker

                broker, _ = _resolve_broker()
                configured = broker is not None
            except Exception:
                configured = False
            if not configured:
                status = "not_configured"
                detail = "Configure a supported India broker connector."
            else:
                detail = "Broker connector is configured."
        elif provider_id == "b3_cotahist":
            try:
                from src.br_data.store import db_path

                configured = db_path().exists()
            except Exception:
                configured = False
            if not configured:
                status = "not_configured"
                detail = "Run the B3 data sync to create the local store."
            else:
                detail = "Local B3 store is available."
        elif provider_id == "local":
            try:
                from backtest.loaders import local_loader

                configured = local_loader.DataLoader().is_available()
            except Exception:
                configured = False
            if not configured:
                status = "not_configured"
                detail = "Add sources to ~/.vibe-trading/data-bridge/config.yaml."
            else:
                detail = "Local Data Bridge sources are configured."
        elif requires_key:
            if not credential_configured:
                status = "needs_key"
                detail = (
                    f"Add {definition.get('credential_label') or 'a key'} to use this provider."
                )
            elif not package_ok:
                status = "missing_package"
                detail = definition.get("package_hint")
            else:
                detail = "Credentials are configured."
        elif not package_ok:
            status = "missing_package"
            detail = definition.get("package_hint")
        else:
            detail = "Network availability is checked when requested."
        if provider_id in disabled:
            status = "disabled"
            detail = "Turned off in Settings."
        providers.append(
            DataSourceProvider(
                id=provider_id,
                label=definition["label"],
                description=definition["description"],
                group=definition["group"],
                enabled=provider_id not in disabled,
                configured=configured,
                requires_key=requires_key,
                credential_env=credential_env,
                credential_label=definition.get("credential_label"),
                credential_configured=credential_configured,
                status=status,
                status_detail=detail,
            )
        )
    return providers


def _build_data_source_settings_response(
    values: Optional[Dict[str, str]] = None,
) -> DataSourceSettingsResponse:
    """Build the public data source settings payload."""
    host = _host()
    env_values = values if values is not None else _settings_store().read()
    token = env_values.get("TUSHARE_TOKEN", "")
    token_configured = host._is_configured_secret(token, TUSHARE_TOKEN_PLACEHOLDERS)
    gildata = env_values.get("GILDATA_TOKEN", "")
    gildata_configured = host._is_configured_secret(gildata, GILDATA_TOKEN_PLACEHOLDERS)
    lse_key = env_values.get("LSE_API_KEY", "")
    lse_configured = host._is_configured_secret(lse_key, LSE_API_KEY_PLACEHOLDERS)
    from backtest.loaders import registry

    disabled = sorted(registry.parse_disabled_sources(
        env_values.get(registry.DISABLED_SOURCES_ENV, "")
    ))
    # Late-access baostock helpers for monkeypatch compat.
    baostock_sup = getattr(host, "_baostock_supported", _baostock_supported)
    baostock_ins = getattr(host, "_baostock_installed", _baostock_installed)
    supported = baostock_sup()
    installed = baostock_ins()
    if supported:
        baostock_message = "BaoStock loader is available."
    elif installed:
        baostock_message = "BaoStock package is installed, but this project has no BaoStock loader."
    else:
        baostock_message = "No BaoStock loader is registered in this project."
    return DataSourceSettingsResponse(
        tushare_token_configured=token_configured,
        tushare_token_hint=None,
        gildata_token_configured=gildata_configured,
        gildata_token_hint=None,
        gildata_features=selected_features(),
        lse_api_key_configured=lse_configured,
        lse_api_key_hint=None,
        lse_sdk_installed=importlib.util.find_spec("lse") is not None,
        baostock_supported=supported,
        baostock_installed=installed,
        baostock_message=baostock_message,
        env_path=host._project_relative_path(host.ENV_PATH),
        source_orders=_build_source_orders(env_values),
        disabled_sources=disabled,
        providers=_build_data_providers(env_values, set(disabled)),
    )


def _persist_settings_updates(updates: Dict[str, str], *, apply: bool = False) -> Dict[str, str]:
    try:
        return _settings_store().persist(updates, apply=apply)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(status_code=503, detail="Unable to save settings; check ownership and permissions for ~/.vibe-trading/.env") from exc


# ---------------------------------------------------------------------------
# Registration
# ---------------------------------------------------------------------------

AuthDep = Callable[..., Awaitable[Any] | Any]


def register_settings_routes(
    app: FastAPI,
    require_local_or_auth: AuthDep | None = None,
    require_settings_write_auth: AuthDep | None = None,
) -> None:
    """Mount the settings routes onto ``app``."""
    host = _sys.modules.get("api_server") or _sys.modules.get("agent.api_server")

    if host is None:
        raise RuntimeError(
            "register_settings_routes: api_server module not in sys.modules; "
            "ensure api_server is imported before calling this function"
        )

    if require_local_or_auth is None:
        require_local_or_auth = host.require_local_or_auth
    if require_settings_write_auth is None:
        require_settings_write_auth = host.require_settings_write_auth

    # --- Routes ---

    @app.get(
        "/settings/llm",
        response_model=LLMSettingsResponse,
        dependencies=[Depends(require_local_or_auth)],
    )
    async def get_llm_settings():
        """Return project-local LLM settings for the Web UI."""
        # gh_cli / claude_cli providers shell out for their login status; keep
        # that off the event loop so open SSE streams are not stalled.
        return await asyncio.to_thread(_build_llm_settings_response)

    @app.put(
        "/settings/llm",
        response_model=LLMSettingsResponse,
        dependencies=[Depends(require_settings_write_auth)],
    )
    async def update_llm_settings(payload: UpdateLLMSettingsRequest):
        """Persist project-local LLM settings and update the running process."""
        host_ref = _host()
        try:
            provider, model_name, reasoning_effort = check_provider_choice(
                payload.provider, payload.model_name, payload.reasoning_effort
            )
        except ModelSelectionError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        if provider.name == "custom" and (
            payload.base_url not in (None, provider.default_base_url)
            or payload.api_key or payload.clear_api_key
        ):
            raise HTTPException(status_code=400, detail="Edit and test a custom provider in the provider manager before activating it")

        if payload.temperature < 0 or payload.temperature > 2:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Temperature must be between 0 and 2",
            )

        current_values = _settings_store().read()
        base_url = (
            payload.base_url if payload.base_url is not None else provider.default_base_url
        ).strip()
        if provider.auth_type == "oauth":
            try:
                from src.providers.openai_codex import validate_codex_base_url

                base_url = validate_codex_base_url(base_url)
            except ValueError as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
                ) from exc
        elif provider.auth_type != "claude_cli" or base_url:
            validation_url = base_url or provider.default_base_url
            try:
                _validate_model_base_url(
                    validation_url,
                    allow_local=bool(not base_url)
                    or provider_allows_local_base_url(
                        provider,
                        validation_url,
                        saved_base_url=current_values.get(provider.base_url_env, ""),
                    ),
                )
            except ValueError as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
                ) from exc
        updates: Dict[str, str] = {
            "LANGCHAIN_PROVIDER": provider.name,
            "LANGCHAIN_MODEL_NAME": model_name,
            provider.base_url_env: base_url,
            "LANGCHAIN_TEMPERATURE": str(payload.temperature),
            "TIMEOUT_SECONDS": str(payload.timeout_seconds),
            "MAX_RETRIES": str(payload.max_retries),
        }
        if reasoning_effort or "LANGCHAIN_REASONING_EFFORT" in current_values:
            updates["LANGCHAIN_REASONING_EFFORT"] = reasoning_effort

        if provider.api_key_env:
            if payload.clear_api_key:
                updates[provider.api_key_env] = ""
            elif payload.api_key is not None and payload.api_key.strip():
                api_key = payload.api_key.strip()
                updates[provider.api_key_env] = (
                    api_key
                    if host_ref._is_configured_secret(api_key, LLM_API_KEY_PLACEHOLDERS)
                    else ""
                )
            elif provider.api_key_env in current_values and host_ref._is_configured_secret(
                current_values[provider.api_key_env],
                LLM_API_KEY_PLACEHOLDERS,
            ):
                updates[provider.api_key_env] = current_values[provider.api_key_env]

        saved_values = _persist_settings_updates(updates, apply=True)
        return await asyncio.to_thread(_build_llm_settings_response, saved_values)

    @app.post(
        "/settings/llm/models",
        response_model=LLMModelsResponse,
        dependencies=[Depends(require_settings_write_auth)],
    )
    async def list_llm_models(payload: ListLLMModelsRequest):
        """Load provider model IDs for an editable UI combobox."""
        provider_name = payload.provider.strip().lower()
        if provider_name == "custom":
            from src.providers.custom_profiles import _reject_private_dns_targets, _validate_custom_base_url

            try:
                custom_base_url = _validate_custom_base_url(payload.base_url or "")
                if not (payload.api_key or "").strip():
                    raise ValueError("API key is required to load models for a custom provider")
                await asyncio.to_thread(_reject_private_dns_targets, custom_base_url)
            except ValueError as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
                ) from exc
            custom_provider = LLMProviderOption(
                name="custom",
                label="Custom OpenAI-compatible",
                api_key_env=None,
                base_url_env="OPENAI_BASE_URL",
                default_model="",
                default_base_url=custom_base_url,
                auth_type="credential_vault",
                reasoning_efforts=[],
            )
            return await _list_provider_models(
                custom_provider,
                base_url=custom_base_url,
                api_key=payload.api_key.strip(),
                allow_local=False,
            )
        provider = LLM_PROVIDER_BY_NAME.get(provider_name)
        if provider is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="Unsupported LLM provider"
            )
        if provider.auth_type == "claude_cli":
            # No HTTP endpoint: the base URL checks below would reject it outright.
            return await _list_claude_cli_models(provider, refresh=payload.refresh)
        if provider.backend == "openai_codex":
            # OAuth credentials only go to our fixed Codex catalog endpoint.
            # Do not use base_url or api_key values supplied by the settings form.
            return await _list_openai_codex_models(provider)

        current_values = _settings_store().read()
        requested_base_url = (payload.base_url or "").strip()
        saved_env_base_url = (current_values.get(provider.base_url_env) or "").strip()
        saved_base_url = (saved_env_base_url or provider.default_base_url).strip()
        candidate_base_url = requested_base_url or saved_base_url
        allow_local = provider_allows_local_base_url(
            provider, candidate_base_url, saved_base_url=saved_env_base_url
        )
        try:
            base_url = _validate_model_base_url(candidate_base_url, allow_local=allow_local)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
            ) from exc
        api_key = (payload.api_key or "").strip()
        if not api_key and provider.api_key_env:
            trusted_base_urls: set[str] = set()
            for candidate in (
                saved_base_url,
                provider.default_base_url,
                *provider.base_url_options,
            ):
                if not candidate.strip():
                    continue
                try:
                    trusted_base_urls.add(_validate_model_base_url(candidate, allow_local=True))
                except ValueError:
                    continue
            if not requested_base_url or base_url in trusted_base_urls:
                saved_key = current_values.get(provider.api_key_env, "").strip()
                if _host()._is_configured_secret(saved_key, LLM_API_KEY_PLACEHOLDERS):
                    api_key = saved_key
        discovery_values = dict(current_values)
        exported_disable_proxy = get_env_value("VIBE_TRADING_DISABLE_HTTP_PROXY")
        if exported_disable_proxy:
            discovery_values["VIBE_TRADING_DISABLE_HTTP_PROXY"] = exported_disable_proxy
        discovery_options = ModelOptions(**discovery_values)
        return await _list_provider_models(
            provider,
            base_url=base_url,
            api_key=api_key,
            disable_proxy=discovery_options.vibe_trading_disable_http_proxy,
            allow_local=allow_local,
        )

    @app.get(
        "/settings/data-sources",
        response_model=DataSourceSettingsResponse,
        dependencies=[Depends(require_local_or_auth)],
    )
    async def get_data_source_settings():
        """Return project-local data source credentials for the Web UI."""
        return _build_data_source_settings_response()

    @app.put(
        "/settings/data-sources",
        response_model=DataSourceSettingsResponse,
        dependencies=[Depends(require_settings_write_auth)],
    )
    async def update_data_source_settings(payload: UpdateDataSourceSettingsRequest):
        """Persist project-local data source credentials and update the running process."""
        host_ref = _host()
        current_values = _settings_store().read()
        updates: Dict[str, str] = {}

        credential_fields = (
            ("TUSHARE_TOKEN", payload.tushare_token, payload.clear_tushare_token),
            ("GILDATA_TOKEN", payload.gildata_token, payload.clear_gildata_token),
            ("LSE_API_KEY", payload.lse_api_key, payload.clear_lse_api_key),
            ("FMP_API_KEY", payload.fmp_api_key, payload.clear_fmp_api_key),
            ("FINNHUB_API_KEY", payload.finnhub_api_key, payload.clear_finnhub_api_key),
            ("ALPHAVANTAGE_API_KEY", payload.alphavantage_api_key, payload.clear_alphavantage_api_key),
            ("TIINGO_API_KEY", payload.tiingo_api_key, payload.clear_tiingo_api_key),
            ("TWELVE_DATA_API_KEY", payload.twelve_data_api_key, payload.clear_twelve_data_api_key),
            ("OANDA_API_KEY", payload.oanda_api_key, payload.clear_oanda_api_key),
        )
        for env_key, value, clear in credential_fields:
            if clear:
                updates[env_key] = ""
            elif value is not None and value.strip():
                updates[env_key] = value.strip()
            elif env_key in current_values:
                updates[env_key] = current_values[env_key]

        # Provider toggles. Reject unknown names before persisting anything.
        from backtest.loaders import registry

        disabled_env = registry.DISABLED_SOURCES_ENV
        if payload.disabled_sources is not None:
            valid_sources = (registry.VALID_SOURCES - {"auto"}) | {definition["id"] for definition in _DATA_PROVIDER_DEFS}
            cleaned = sorted({
                source.strip().lower()
                for source in payload.disabled_sources
                if source.strip()
            })
            invalid = [source for source in cleaned if source not in valid_sources]
            if invalid:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Unknown data sources: {', '.join(invalid)}",
                )
            disabled_value = ",".join(cleaned)
            if disabled_value != current_values.get(disabled_env, "") or disabled_env in current_values:
                updates[disabled_env] = disabled_value

        # Per-market source-order overrides: validate first (400 on a bad
        # permutation *before* anything is persisted), then merge only the
        # entries that actually change the dotenv (no-op saves don't grow
        # the file with 12 identical lines).
        order_updates: Dict[str, str] = {}
        if payload.source_orders is not None:
            for order_entry in payload.source_orders:
                env_var, value = _validate_source_order_update(order_entry)
                order_updates[env_var] = value
            for env_var, value in order_updates.items():
                if value != current_values.get(env_var, ""):
                    updates[env_var] = value

        if payload.gildata_features is not None:
            updates[FEATURES_ENV] = ",".join(dict.fromkeys(payload.gildata_features))

        if updates:
            saved_values = _persist_settings_updates(updates)
            for key, placeholders in _CREDENTIAL_PLACEHOLDERS.items():
                if key in updates:
                    token = updates[key].strip()
                    if host_ref._is_configured_secret(token, placeholders):
                        os.environ[key] = token
                    else:
                        os.environ.pop(key, None)
            if FEATURES_ENV in updates:
                os.environ[FEATURES_ENV] = updates[FEATURES_ENV]
            # Hot-apply source-order overrides in this process.
            for env_var, value in order_updates.items():
                if value:
                    os.environ[env_var] = value
                else:
                    os.environ.pop(env_var, None)
            disabled_changed = disabled_env in updates
            if disabled_changed:
                disabled_value = updates[disabled_env]
                if disabled_value:
                    os.environ[disabled_env] = disabled_value
                else:
                    os.environ.pop(disabled_env, None)
            if order_updates or disabled_changed:
                registry.refresh_source_order_overrides()
            reset_env_config()

        return _build_data_source_settings_response(
            saved_values if updates else _settings_store().read()
        )
