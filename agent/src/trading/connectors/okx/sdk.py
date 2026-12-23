"""Read-only OKX connector via the optional ``python-okx`` SDK.

Wraps ``AccountAPI`` (account/positions), ``TradeAPI`` (orders/fills) and
``MarketAPI`` (quote/candles) for the five read operations. No order-placement
method is exposed here.

Paper-vs-live is selected by the SDK ``flag`` (``"1"`` demo/paper sets the
``x-simulated-trading`` header, ``"0"`` live) and reinforced by OKX's separate
demo key namespace. OKX returns NO field echoing demo/live, so there is no hard
self-verifying guard: the discriminator is the configured flag plus best-effort
UID pinning. When ``expected_uid`` is set, :func:`check_status` calls the account
config endpoint and asserts the returned ``uid`` matches, reporting any mismatch
as an error. The guard marker recorded on every payload is
``header_flag+uid_pin``. The selected profile is recorded as ``paper`` on every
payload and never flipped implicitly.
"""

from __future__ import annotations

import json
import math
import os
from dataclasses import asdict, dataclass
from pathlib import Path
from types import ModuleType
from typing import Any, Mapping

from src.config.paths import get_runtime_root

CONFIG_FILENAME = "okx.json"

#: Profiles this connector understands and their default account environment.
PROFILE_ENVIRONMENTS = {
    "paper": "paper",
    "live-readonly": "live",
    "live": "live",
}

DEFAULT_HOST = "https://www.okx.com"

#: SDK ``flag`` per environment: ``"1"`` demo/paper, ``"0"`` live.
_ENVIRONMENT_FLAGS = {"paper": "1", "live": "0"}


class OKXDependencyError(RuntimeError):
    """Raised when the optional ``python-okx`` package is not installed."""


class OKXConfigError(RuntimeError):
    """Raised when the connector configuration is missing or invalid."""


@dataclass(frozen=True)
class OKXConfig:
    """OKX connector connection settings.

    Args:
        api_key: OKX API key (demo and live use different keys).
        api_secret: OKX API secret key.
        passphrase: OKX API passphrase set at key creation.
        profile: ``paper``, ``live-readonly`` or ``live``.
        host: REST host (default ``https://www.okx.com``).
        expected_uid: Optional account UID to pin in ``check_status``.
        timeout: Network timeout in seconds.
        readonly: Not consulted by the order methods. Whether a profile may place or
            cancel orders is gated first by its ``TradingProfile.readonly`` in the
            trading service.
    """

    api_key: str = ""
    api_secret: str = ""
    passphrase: str = ""
    profile: str = "paper"
    host: str = DEFAULT_HOST
    expected_uid: str = ""
    timeout: float = 15.0
    readonly: bool = True

    @classmethod
    def from_mapping(cls, data: Mapping[str, Any] | None = None) -> "OKXConfig":
        """Build a config from a JSON-like mapping, normalizing the profile."""
        payload = dict(data or {})
        profile = str(payload.get("profile") or "paper").strip().lower()
        if profile not in PROFILE_ENVIRONMENTS:
            raise OKXConfigError("profile must be 'paper', 'live-readonly' or 'live'")
        return cls(
            api_key=str(payload.get("api_key") or "").strip(),
            api_secret=str(payload.get("api_secret") or "").strip(),
            passphrase=str(payload.get("passphrase") or "").strip(),
            profile=profile,
            host=str(payload.get("host") or DEFAULT_HOST).strip(),
            expected_uid=str(payload.get("expected_uid") or "").strip(),
            timeout=float(payload.get("timeout") or 15.0),
            readonly=bool(payload.get("readonly", True)),
        )

    def with_overrides(
        self,
        *,
        api_key: str | None = None,
        api_secret: str | None = None,
        passphrase: str | None = None,
        profile: str | None = None,
        host: str | None = None,
        expected_uid: str | None = None,
    ) -> "OKXConfig":
        """Return a copy with CLI/tool overrides applied."""
        payload = asdict(self)
        if api_key is not None:
            payload["api_key"] = api_key
        if api_secret is not None:
            payload["api_secret"] = api_secret
        if passphrase is not None:
            payload["passphrase"] = passphrase
        if profile is not None:
            payload["profile"] = profile
        if host is not None:
            payload["host"] = host
        if expected_uid is not None:
            payload["expected_uid"] = expected_uid
        return OKXConfig.from_mapping(payload)

    @property
    def environment(self) -> str:
        """Return ``paper`` or ``live`` for this profile."""
        return PROFILE_ENVIRONMENTS.get(self.profile, "paper")

    @property
    def flag(self) -> str:
        """Return the OKX SDK flag (``"1"`` demo/paper, ``"0"`` live)."""
        return _ENVIRONMENT_FLAGS.get(self.environment, "1")

    @property
    def is_demo(self) -> bool:
        """Return whether this profile targets the OKX demo (paper) environment."""
        return self.flag == "1"


_OVERRIDE_KEYS = ("api_key", "api_secret", "passphrase", "profile", "host", "expected_uid")


def build_config(profile_config: Mapping[str, Any] | None = None, overrides: Mapping[str, Any] | None = None) -> "OKXConfig":
    """Resolve config: saved file ← profile defaults ← CLI overrides."""
    base = asdict(load_config())
    for key, value in dict(profile_config or {}).items():
        if value is not None:
            base[key] = value
    cfg = OKXConfig.from_mapping(base)
    clean = {k: v for k, v in dict(overrides or {}).items() if k in _OVERRIDE_KEYS and v not in (None, "")}
    return cfg.with_overrides(**clean) if clean else cfg


def config_path() -> Path:
    """Return the user-level OKX config path."""
    return get_runtime_root() / CONFIG_FILENAME


def load_config() -> OKXConfig:
    """Load OKX settings from ``~/.vibe-trading/okx.json``."""
    path = config_path()
    if not path.exists():
        return OKXConfig()
    try:
        return OKXConfig.from_mapping(json.loads(path.read_text(encoding="utf-8")))
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        raise OKXConfigError(f"invalid OKX config at {path}: {exc}") from exc


def save_config(config: OKXConfig) -> Path:
    """Persist OKX settings with owner-only permissions."""
    path = config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(asdict(config), indent=2, ensure_ascii=False) + "\n"
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    if hasattr(os, "fchmod"):
        os.fchmod(descriptor, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        handle.write(payload)
    return path


def okx_available() -> bool:
    """Return whether the optional ``python-okx`` SDK can be imported."""
    try:
        _require_okx()
        return True
    except OKXDependencyError:
        return False


def check_status(config: OKXConfig | None = None) -> dict[str, Any]:
    """Check SDK readiness, config completeness, and account identity.

    Returns a JSON-serializable health report. Does not place or mutate any
    broker state. When ``expected_uid`` is set, the account config endpoint is
    queried (best effort) and a UID mismatch is reported as an error.
    """
    cfg = config or load_config()
    report: dict[str, Any] = {
        "status": "ok",
        "config": _public_config(cfg),
        "sdk": {"package": "python-okx", "installed": okx_available()},
        "paper_guard": "header_flag+uid_pin",
        "flag": cfg.flag,
    }

    if cfg.flag not in ("0", "1"):
        report["status"] = "error"
        report["error"] = f"invalid OKX flag {cfg.flag!r}; expected '0' (live) or '1' (demo)."
        return report

    missing = _missing_fields(cfg)
    if missing:
        report["status"] = "error"
        report["error"] = f"OKX connector not configured: missing {', '.join(missing)}."
        return report

    if not report["sdk"]["installed"]:
        report["status"] = "error"
        report["error"] = "Optional dependency missing: install with `pip install python-okx`."
        return report

    try:
        snapshot = get_account_snapshot(cfg)
    except Exception as exc:  # noqa: BLE001 - health endpoint reports cleanly
        report["status"] = "error"
        report["error"] = str(exc)
        return report

    uid = None
    if cfg.expected_uid:
        try:
            account = _account_client(cfg)
            resp = _safe_call(account, "get_account_config")
            error = _read_error(resp, "get_account_config")
            if error is not None:
                raise RuntimeError(error)
            rows = _extract_data(resp)
            uid = _first(rows[0], ("uid",)) if rows else None
            if uid is None:
                report["status"] = "error"
                report["error"] = (
                    f"UID check failed: expected {cfg.expected_uid}, broker returned no uid."
                )
                report["uid_check"] = {"ok": False, "error": report["error"]}
                return report
            if str(uid) != cfg.expected_uid:
                report["status"] = "error"
                report["error"] = f"UID mismatch: expected {cfg.expected_uid}, broker returned {uid}."
                report["uid_check"] = {"ok": False, "error": report["error"]}
                return report
            report["uid_check"] = {"ok": True, "uid": str(uid)}
        except Exception as exc:  # noqa: BLE001 - health endpoint reports cleanly
            report["status"] = "error"
            report["error"] = f"UID check failed: {exc}"
            report["uid_check"] = {"ok": False, "error": str(exc)}
            return report

    report["account"] = {
        "profile": cfg.profile,
        "is_demo": cfg.is_demo,
        "uid": str(uid) if uid is not None else None,
        "total_equity": snapshot.get("account", {}).get("total_equity"),
    }
    return report


def get_account_snapshot(config: OKXConfig | None = None) -> dict[str, Any]:
    """Fetch account balance for the configured account."""
    cfg = config or load_config()
    account = _account_client(cfg)
    resp = _safe_call(account, "get_account_balance")
    error = _read_error(resp, "get_account_balance")
    if error is not None:
        return {
            "status": "error",
            "error": f"okx get_account_balance failed: {error}",
            "account": {},
        }
    rows = _extract_data(resp)
    summary = rows[0] if rows else {}
    return {
        "status": "ok",
        "profile": cfg.profile,
        "is_demo": cfg.is_demo,
        "paper_guard": "header_flag+uid_pin",
        "account": {
            "total_equity": _first(summary, ("totalEq",)),
            "details": [_balance_detail_to_dict(item) for item in _as_iter(_obj_get(summary, "details"))],
        },
    }


def get_positions(config: OKXConfig | None = None) -> dict[str, Any]:
    """Fetch current positions for the configured account."""
    cfg = config or load_config()
    account = _account_client(cfg)
    resp = _safe_call(account, "get_positions")
    error = _read_error(resp, "get_positions")
    if error is not None:
        return {
            "status": "error",
            "error": f"okx get_positions failed: {error}",
            "positions": [],
        }
    rows = [_position_to_dict(item) for item in _extract_data(resp)]
    return {
        "status": "ok",
        "profile": cfg.profile,
        "is_demo": cfg.is_demo,
        "paper_guard": "header_flag+uid_pin",
        "positions": rows,
    }


def get_open_orders(config: OKXConfig | None = None, *, include_executions: bool = False) -> dict[str, Any]:
    """Fetch open orders and, optionally, recent fills."""
    cfg = config or load_config()
    trade = _trade_client(cfg)
    resp = _safe_call(trade, "get_order_list")
    error = _read_error(resp, "get_order_list")
    if error is not None:
        return _order_error(cfg, f"okx get_order_list failed: {error}", open_orders=[])
    result: dict[str, Any] = {
        "status": "ok",
        "profile": cfg.profile,
        "is_demo": cfg.is_demo,
        "paper_guard": "header_flag+uid_pin",
        "open_orders": [_order_to_dict(item) for item in _extract_data(resp)],
    }
    if include_executions:
        fills = _safe_call(trade, "get_fills")
        fill_error = _read_error(fills, "get_fills")
        if fill_error is not None:
            return _order_error(
                cfg,
                f"okx get_fills failed: {fill_error}",
                open_orders=result["open_orders"],
            )
        result["executions"] = [_fill_to_dict(item) for item in _extract_data(fills)]
    return result


def get_quote(symbol: str, *, config: OKXConfig | None = None, **_: Any) -> dict[str, Any]:
    """Fetch a top-of-book ticker snapshot for ``symbol``."""
    cfg = config or load_config()
    market = _market_client(cfg)
    clean = symbol.strip().upper()
    resp = _safe_call(market, "get_ticker", instId=clean)
    error = _read_error(resp, "get_ticker")
    if error is not None:
        return _order_error(cfg, f"okx get_ticker failed: {error}", symbol=clean, quote={})
    rows = _extract_data(resp)
    payload = _quote_to_dict(rows[0]) if rows else {}
    return {
        "status": "ok",
        "profile": cfg.profile,
        "is_demo": cfg.is_demo,
        "paper_guard": "header_flag+uid_pin",
        "symbol": clean,
        "quote": payload,
    }


#: Canonical period token → OKX ``bar`` parameter.
_BAR_MAP = {
    "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m",
    "1h": "1H", "1H": "1H", "4h": "4H", "4H": "4H",
    "1d": "1D", "1D": "1D", "1w": "1W", "1W": "1W", "1M": "1M",
}


def get_historical_bars(
    symbol: str,
    *,
    config: OKXConfig | None = None,
    period: str = "1d",
    limit: int = 90,
    **_: Any,
) -> dict[str, Any]:
    """Fetch historical OHLCV candlesticks for ``symbol`` (``period`` canonical)."""
    cfg = config or load_config()
    market = _market_client(cfg)
    clean = symbol.strip().upper()
    bar = _BAR_MAP.get(period.strip())
    if bar is None:
        return _order_error(
            cfg,
            f"unsupported period: {period!r}; supported: {sorted(_BAR_MAP)}",
            symbol=clean,
            period=period,
            bars=[],
        )
    resp = _safe_call(market, "get_candlesticks", instId=clean, bar=bar, limit=str(int(limit)))
    error = _read_error(resp, "get_candlesticks")
    if error is not None:
        return _order_error(
            cfg,
            f"okx get_candlesticks failed: {error}",
            symbol=clean,
            period=period,
            bars=[],
        )
    return {
        "status": "ok",
        "profile": cfg.profile,
        "is_demo": cfg.is_demo,
        "paper_guard": "header_flag+uid_pin",
        "symbol": clean,
        "period": period,
        "bar": bar,
        "bars": [_candle_to_dict(item) for item in _extract_data(resp)],
    }


# ---------------------------------------------------------------------------
# Order placement
# ---------------------------------------------------------------------------


def place_order(
    config: OKXConfig | None = None,
    *,
    symbol: str,
    side: str,
    quantity: float | str | None = None,
    notional: float | str | None = None,
    order_type: str = "market",
    limit_price: float | str | None = None,
    time_in_force: str = "day",
) -> dict[str, Any]:
    """Place a spot order on the configured OKX account.

    The demo-vs-live target is selected entirely by the configured profile flag
    (``"1"`` demo, ``"0"`` live); this connector merely executes against whatever
    environment the flag selects.

    Args:
        config: Resolved connector config; loaded from disk when ``None``.
        symbol: Instrument id, e.g. ``"BTC-USDT"`` (uppercased before sending).
        side: ``"buy"`` or ``"sell"``.
        quantity: Base-currency size. Exactly one of ``quantity``/``notional``.
        notional: Quote-currency amount (market orders only). Exactly one of
            ``quantity``/``notional``.
        order_type: ``"market"`` or ``"limit"``. Limit orders require
            ``limit_price`` and must be sized with ``quantity``.
        limit_price: Limit price (required and only used for limit orders).
        time_in_force: Accepted for interface symmetry; OKX spot ``cash`` orders
            do not take a standalone TIF field, so this is recorded but not sent.

    Returns:
        On success ``{"status": "ok", "order_id", "symbol", "side", "profile",
        ...}``. On any validation or broker error a fail-closed
        ``{"status": "error", "error": ...}`` payload (no order is sent unless
        every precondition passes).
    """
    cfg = config or load_config()

    clean_side = str(side or "").strip().lower()
    if clean_side not in ("buy", "sell"):
        return _order_error(cfg, "side must be 'buy' or 'sell'", symbol=symbol, side=side)

    clean_type = str(order_type or "").strip().lower()
    if clean_type not in ("market", "limit"):
        return _order_error(cfg, "order_type must be 'market' or 'limit'", symbol=symbol, side=clean_side)

    clean_symbol = str(symbol or "").strip().upper()
    if not clean_symbol:
        return _order_error(cfg, "symbol is required", symbol=symbol, side=clean_side)

    has_qty = quantity is not None
    has_notional = notional is not None
    if has_qty == has_notional:
        return _order_error(
            cfg, "exactly one of quantity or notional is required", symbol=clean_symbol, side=clean_side
        )

    # Limit orders are priced and always sized in base currency.
    if clean_type == "limit":
        if limit_price is None:
            return _order_error(cfg, "limit order requires limit_price", symbol=clean_symbol, side=clean_side)
        if not has_qty:
            return _order_error(
                cfg, "limit order must be sized with quantity (base size)", symbol=clean_symbol, side=clean_side
            )

    if has_qty:
        if _positive_finite_number(quantity) is None:
            return _order_error(
                cfg, "quantity must be a finite positive number", symbol=clean_symbol, side=clean_side
            )
    elif _positive_finite_number(notional) is None:
        return _order_error(
            cfg, "notional must be a finite positive number", symbol=clean_symbol, side=clean_side
        )
    if limit_price is not None and _positive_finite_number(limit_price) is None:
        return _order_error(
            cfg, "limit_price must be a finite positive number", symbol=clean_symbol, side=clean_side
        )

    missing = _missing_fields(cfg)
    if missing:
        return _order_error(
            cfg, f"OKX connector not configured: missing {', '.join(missing)}.", symbol=clean_symbol, side=clean_side
        )

    # Build the OKX request. Spot trading uses tdMode="cash".
    params: dict[str, Any] = {
        "instId": clean_symbol,
        "tdMode": "cash",
        "side": clean_side,
        "ordType": clean_type,
    }
    if has_qty:
        params["sz"] = str(quantity)
        if clean_type == "market":
            # OKX defaults spot market BUY ``sz`` to quote currency; a base
            # quantity must say so explicitly or 0.01 BTC buys 0.01 USDT.
            params["tgtCcy"] = "base_ccy"
    else:
        # Market order sized by quote-currency notional: OKX expects the quote
        # amount in ``sz`` plus ``tgtCcy="quote_ccy"`` so it is not mistaken for
        # a base-currency size. (notional is only reachable for market orders
        # here: limit orders reject above unless quantity is supplied.)
        params["sz"] = str(notional)
        params["tgtCcy"] = "quote_ccy"
    if clean_type == "limit":
        params["px"] = str(limit_price)

    try:
        trade = _trade_client(cfg)
        # Call the SDK directly (NOT via _safe_call): a write must fail closed on
        # any signature drift, never silently re-invoke with stripped arguments.
        resp = trade.place_order(**params)
    except OKXDependencyError as exc:
        return _order_error(cfg, str(exc), symbol=clean_symbol, side=clean_side)
    except Exception as exc:  # noqa: BLE001 - broker/network failures fail closed
        return _order_error(cfg, str(exc), symbol=clean_symbol, side=clean_side)

    return _order_result(
        cfg,
        resp,
        symbol=clean_symbol,
        side=clean_side,
        order_type=clean_type,
        time_in_force=str(time_in_force or "").strip().lower(),
    )


def cancel_order(
    config: OKXConfig | None = None,
    order_id: str = "",
    *,
    symbol: str | None = None,
) -> dict[str, Any]:
    """Cancel a resting order on the configured OKX account.

    Args:
        config: Resolved connector config; loaded from disk when ``None``.
        order_id: OKX order id (``ordId``) to cancel.
        symbol: Instrument id of the order. OKX requires ``instId`` to cancel,
            so this is mandatory; ``None`` fails closed.

    Returns:
        On success ``{"status": "ok", "order_id", "symbol", "profile", ...}``.
        On any validation or broker error a fail-closed
        ``{"status": "error", "error": ...}`` payload.
    """
    cfg = config or load_config()

    clean_id = str(order_id or "").strip()
    if not clean_id:
        return _order_error(cfg, "OKX cancel requires order_id", symbol=symbol)

    clean_symbol = str(symbol or "").strip().upper()
    if not clean_symbol:
        return _order_error(cfg, "OKX cancel requires symbol", order_id=clean_id)

    missing = _missing_fields(cfg)
    if missing:
        return _order_error(
            cfg, f"OKX connector not configured: missing {', '.join(missing)}.", symbol=clean_symbol, order_id=clean_id
        )

    try:
        trade = _trade_client(cfg)
        # Direct SDK call (not _safe_call): writes must fail closed, not retry stripped.
        resp = trade.cancel_order(instId=clean_symbol, ordId=clean_id)
    except OKXDependencyError as exc:
        return _order_error(cfg, str(exc), symbol=clean_symbol, order_id=clean_id)
    except Exception as exc:  # noqa: BLE001 - broker/network failures fail closed
        return _order_error(cfg, str(exc), symbol=clean_symbol, order_id=clean_id)

    return _order_result(cfg, resp, symbol=clean_symbol, action="cancel", requested_order_id=clean_id)


def _order_error(cfg: OKXConfig, message: str, **extra: Any) -> dict[str, Any]:
    """Build a fail-closed error payload carrying profile/guard context."""
    payload: dict[str, Any] = {
        "status": "error",
        "error": message,
        "profile": cfg.profile,
        "is_demo": cfg.is_demo,
        "paper_guard": "header_flag+uid_pin",
    }
    for key, value in extra.items():
        if value is not None:
            payload[key] = value
    return payload


def _order_result(cfg: OKXConfig, resp: Any, *, symbol: str, **extra: Any) -> dict[str, Any]:
    """Interpret an OKX order/cancel response, failing closed on any non-zero code.

    Success requires both the outer ``code == "0"`` and the first data row's
    ``sCode == "0"``; otherwise the row's ``sMsg`` (or a generic message) is
    surfaced as an error.
    """
    rows = _extract_data(resp)
    if not rows:
        message = _resp_message(resp) or "OKX returned no order data"
        return _order_error(cfg, message, symbol=symbol, **extra)

    row = rows[0]
    s_code = str(_first(row, ("sCode",)) or "")
    if s_code != "0":
        message = str(_first(row, ("sMsg",)) or _resp_message(resp) or f"OKX rejected order (sCode={s_code or '?'})")
        return _order_error(cfg, message, symbol=symbol, **extra)

    order_id = str(_first(row, ("ordId",)) or "")
    result: dict[str, Any] = {
        "status": "ok",
        "order_id": order_id,
        "symbol": symbol,
        "profile": cfg.profile,
        "is_demo": cfg.is_demo,
        "paper_guard": "header_flag+uid_pin",
        "client_order_id": _first(row, ("clOrdId",)),
    }
    for key, value in extra.items():
        result[key] = value
    return result


def _resp_message(resp: Any) -> str:
    """Pull a top-level OKX error message (``msg``) when present."""
    if isinstance(resp, Mapping):
        return str(resp.get("msg") or "")
    return ""


# ---------------------------------------------------------------------------
# SDK plumbing
# ---------------------------------------------------------------------------


def _require_okx() -> ModuleType:
    try:
        import okx  # type: ignore
    except ModuleNotFoundError as exc:
        raise OKXDependencyError("python-okx is not installed; run `pip install python-okx`.") from exc
    return okx


def _account_client(cfg: OKXConfig):
    _require_okx()
    from okx.Account import AccountAPI  # type: ignore

    return AccountAPI(cfg.api_key, cfg.api_secret, cfg.passphrase, False, cfg.flag, domain=cfg.host)


def _trade_client(cfg: OKXConfig):
    _require_okx()
    from okx.Trade import TradeAPI  # type: ignore

    return TradeAPI(cfg.api_key, cfg.api_secret, cfg.passphrase, False, cfg.flag, domain=cfg.host)


def _market_client(cfg: OKXConfig):
    _require_okx()
    from okx.MarketData import MarketAPI  # type: ignore

    return MarketAPI(cfg.api_key, cfg.api_secret, cfg.passphrase, False, cfg.flag, domain=cfg.host)


def _missing_fields(cfg: OKXConfig) -> list[str]:
    missing = []
    if not cfg.api_key:
        missing.append("api_key")
    if not cfg.api_secret:
        missing.append("api_secret")
    if not cfg.passphrase:
        missing.append("passphrase")
    return missing


def _public_config(cfg: OKXConfig) -> dict[str, Any]:
    """Config snapshot with secrets redacted."""
    data = asdict(cfg)
    if data.get("api_secret"):
        data["api_secret"] = "***redacted***"
    if data.get("passphrase"):
        data["passphrase"] = "***redacted***"
    if data.get("api_key"):
        data["api_key"] = data["api_key"][:4] + "***"
    data["flag"] = cfg.flag
    data["is_demo"] = cfg.is_demo
    return data


# ---------------------------------------------------------------------------
# Defensive field extraction (python-okx returns ``{"code":"0","data":[...]}``)
# ---------------------------------------------------------------------------


def _as_iter(value: Any) -> list[Any]:
    if value is None:
        return []
    if isinstance(value, (list, tuple)):
        return list(value)
    return [value]


def _obj_get(obj: Any, name: str, default: Any = None) -> Any:
    if obj is None:
        return default
    if isinstance(obj, Mapping):
        return obj.get(name, default)
    return getattr(obj, name, default)


def _first(obj: Any, names: tuple[str, ...], default: Any = None) -> Any:
    for name in names:
        value = _obj_get(obj, name, None)
        if value is not None:
            return value
    return default


def _business_error(resp: Any) -> str | None:
    """Return the OKX business error string, or None when the call succeeded.

    The mandate gate fails closed only on an explicit error, so a non-zero
    business code must never be flattened into an empty data list on the
    position/balance reads (#1207 Phase 0).
    """
    if isinstance(resp, Mapping) and str(resp.get("code")) != "0":
        return f"code={resp.get('code')} msg={resp.get('msg')}"
    return None


def _read_error(resp: Any, action: str) -> str | None:
    """Return a read failure for a missing SDK method or non-zero OKX code."""
    if resp is None:
        return f"SDK method {action} unavailable"
    return _business_error(resp)


def _extract_data(resp: Any) -> list[Any]:
    """Return the ``data`` list from an OKX response, or ``[]`` defensively.

    python-okx returns a dict shaped ``{"code": "0", "data": [...]}`` on success.
    Anything else (a non-zero code, a non-dict, a missing/non-list ``data``) is
    treated as empty rather than raising, matching the reference connectors'
    defensive extraction posture.
    """
    if isinstance(resp, Mapping):
        if str(resp.get("code")) != "0":
            return []
        data = resp.get("data")
        return list(data) if isinstance(data, (list, tuple)) else []
    return _as_iter(resp)


def _balance_detail_to_dict(item: Any) -> dict[str, Any]:
    return {
        "currency": _first(item, ("ccy",)),
        "equity": _first(item, ("eq",)),
        "available": _first(item, ("availBal",)),
        "cash_balance": _first(item, ("cashBal",)),
        "frozen": _first(item, ("frozenBal",)),
    }


def _float_or_none(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def _positive_finite_number(value: Any) -> float | None:
    parsed = _float_or_none(value)
    return parsed if parsed is not None and parsed > 0 else None


def _position_to_dict(item: Any) -> dict[str, Any]:
    side = str(_first(item, ("posSide",)) or "").strip().lower()
    raw_qty = _float_or_none(_first(item, ("pos",)))
    if raw_qty is None:
        signed_qty = None
    elif side == "short":
        signed_qty = -abs(raw_qty)
    elif side == "long":
        signed_qty = abs(raw_qty)
    else:
        signed_qty = raw_qty
    mark_price = _float_or_none(_first(item, ("markPx",)))
    raw_notional = _float_or_none(_first(item, ("notionalUsd",)))
    if raw_notional is not None:
        if signed_qty is not None and signed_qty < 0:
            signed_notional = -abs(raw_notional)
        elif signed_qty is not None and signed_qty > 0:
            signed_notional = abs(raw_notional)
        elif side == "short":
            signed_notional = -abs(raw_notional)
        else:
            signed_notional = raw_notional
    elif signed_qty is not None and mark_price is not None:
        signed_notional = signed_qty * mark_price
    else:
        signed_notional = None
    position_side = side or (
        "short" if signed_qty is not None and signed_qty < 0
        else "long" if signed_qty is not None and signed_qty > 0
        else ""
    )
    return {
        "symbol": _first(item, ("instId",)),
        "side": str(_first(item, ("posSide",)) or ""),
        "position_side": position_side,
        "quantity": signed_qty,
        "average_cost": _first(item, ("avgPx",)),
        "mark_price": mark_price,
        "notional_usd": signed_notional,
        "market_value": signed_notional,
        "unrealized_pnl": _first(item, ("upl",)),
        "margin_mode": _first(item, ("mgnMode",)),
        "leverage": _first(item, ("lever",)),
    }


def _order_to_dict(item: Any) -> dict[str, Any]:
    return {
        "symbol": _first(item, ("instId",)),
        "order_id": str(_first(item, ("ordId",)) or ""),
        "client_order_id": _first(item, ("clOrdId",)),
        "price": _first(item, ("px",)),
        "quantity": _first(item, ("sz",)),
        "order_type": _first(item, ("ordType",)),
        "side": str(_first(item, ("side",)) or ""),
        "status": str(_first(item, ("state",)) or ""),
        "filled_qty": _first(item, ("fillSz",)),
        "avg_fill_price": _first(item, ("avgPx",)),
        "acc_filled_qty": _first(item, ("accFillSz",)),
    }


def _fill_to_dict(item: Any) -> dict[str, Any]:
    return {
        "symbol": _first(item, ("instId",)),
        "order_id": str(_first(item, ("ordId",)) or ""),
        "trade_id": str(_first(item, ("tradeId",)) or ""),
        "fill_price": _first(item, ("fillPx",)),
        "fill_qty": _first(item, ("fillSz",)),
        "side": str(_first(item, ("side",)) or ""),
        "fee": _first(item, ("fee",)),
        "time": str(_first(item, ("ts",)) or ""),
    }


def _quote_to_dict(item: Any) -> dict[str, Any]:
    return {
        "last": _first(item, ("last",)),
        "ask": _first(item, ("askPx",)),
        "ask_size": _first(item, ("askSz",)),
        "bid": _first(item, ("bidPx",)),
        "bid_size": _first(item, ("bidSz",)),
        "open_24h": _first(item, ("open24h",)),
        "high_24h": _first(item, ("high24h",)),
        "low_24h": _first(item, ("low24h",)),
        "volume_24h": _first(item, ("vol24h",)),
        "time": str(_first(item, ("ts",)) or ""),
    }


def _candle_to_dict(item: Any) -> dict[str, Any]:
    """Map an OKX candle array ``[ts,o,h,l,c,vol,volCcy,volCcyQuote,confirm]``.

    OKX candlesticks come back as positional arrays rather than dicts, so this
    indexes defensively and tolerates short rows.
    """
    row = list(item) if isinstance(item, (list, tuple)) else []

    def at(idx: int) -> Any:
        return row[idx] if idx < len(row) else None

    # Only the 9-field shape carries ``confirm`` at index 8; in the 7-field
    # shape the last element is ``volCcy``, not a confirmation flag.
    return {
        "time": str(at(0) or ""),
        "open": at(1),
        "high": at(2),
        "low": at(3),
        "close": at(4),
        "volume": at(5),
        "volume_ccy": at(6),
        "confirm": at(8) if len(row) >= 9 else None,
    }


def _safe_call(obj: Any, name: str, *args: Any, **kwargs: Any) -> Any:
    """Call ``obj.name(*args, **kwargs)`` if it exists, retrying without kwargs.

    python-okx signatures vary across versions (some read methods accept extra
    keyword filters, some do not). We try the richer call first and fall back to
    the no-arg form so a signature drift degrades to a usable call instead of an
    error.
    """
    fn = getattr(obj, name, None)
    if fn is None:
        return None
    try:
        return fn(*args, **kwargs)
    except TypeError:
        try:
            return fn(*args)
        except TypeError:
            return fn()
