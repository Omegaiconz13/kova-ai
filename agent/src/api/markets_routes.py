"""Market bars and quote routes for the Kova Markets chart.

Stocks and FX symbols load real OHLCV from the optional ``lse-data`` vendor
SDK. Crypto stays on the frontend's Binance provider. Missing credentials or
vendor refusals return structured JSON with HTTP 200 (``needsApiKey`` or
``error``) so the chart can show a clean prompt instead of failed requests.
"""

from __future__ import annotations

import importlib.util
import logging
import math
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any, Callable, Optional

from fastapi import Depends, FastAPI, Query

logger = logging.getLogger(__name__)

SOURCE = "lse-data"
API_KEY_PROMPT = (
    "Add your LSE Data API key in Settings → Data Sources to load live Stocks & FX."
)
_SYMBOL_RE = re.compile(r"^[A-Z0-9./_-]{1,24}$")
_DAILY_LIMIT = 32
_QUOTE_TTL = 20.0
_BARS_TTL = 5.0
_MAX_BATCH = 20

# Vela timeframe codes and readable aliases -> lse-data vendor timeframes.
_TIMEFRAMES = {
    "1": "1m",
    "1m": "1m",
    "3": "3m",
    "3m": "3m",
    "5": "5m",
    "5m": "5m",
    "15": "15m",
    "15m": "15m",
    "30": "30m",
    "30m": "30m",
    "60": "1h",
    "1h": "1h",
    "240": "4h",
    "4h": "4h",
    "d": "1d",
    "1d": "1d",
    "w": "1w",
    "1w": "1w",
}
_CURRENCIES = frozenset(
    {
        "AUD", "CAD", "CHF", "CNY", "EUR", "GBP", "HKD", "JPY",
        "MXN", "NOK", "NZD", "SEK", "SGD", "USD", "ZAR",
    }
)

_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_CACHE_LOCK = threading.Lock()


def _clean_symbol(raw: str) -> Optional[str]:
    """Strip any provider prefix, uppercase, and validate the ticker."""
    value = str(raw or "").strip().upper()
    if ":" in value:
        value = value.split(":", 1)[1]
    value = value.replace(" ", "")
    if not value or not _SYMBOL_RE.fullmatch(value):
        return None
    return value


def _vendor_symbol(symbol: str) -> str:
    """Map a project ticker to the vendor's symbol spelling.

    FX pairs use a slash on lse-data (``EUR/USD``); stocks stay bare (``NVDA``).
    """
    if "/" in symbol:
        return symbol
    if (
        len(symbol) == 6
        and symbol.isalpha()
        and symbol[:3] in _CURRENCIES
        and symbol[3:] in _CURRENCIES
    ):
        return f"{symbol[:3]}/{symbol[3:]}"
    return symbol


def _vendor_timeframe(raw: str) -> Optional[str]:
    """Map a Vela timeframe to an lse-data timeframe, or None if unsupported."""
    key = str(raw or "").strip()
    if not key:
        return None
    # Upper-case M is a month in the project/Vela convention; lowercase m is minutes.
    if key == "M" or key in {"1M", "1Mo", "1mo", "1MO"}:
        return "1mo"
    lowered = key.lower()
    if lowered in _TIMEFRAMES:
        return _TIMEFRAMES[lowered]
    return None


def _api_key() -> str:
    """Return the configured LSE key from the process env or the settings store."""
    try:
        from backtest.loaders import lse_loader

        key = (lse_loader._api_key() or "").strip()
    except Exception:  # noqa: BLE001 - settings env must never crash the route
        key = ""
    if key:
        return key
    try:
        from src.providers.settings import SettingsStore

        key = (SettingsStore().read().get("LSE_API_KEY") or "").strip()
    except Exception:  # noqa: BLE001 - missing settings file is just "no key"
        key = ""
    return key


def _sdk_installed() -> bool:
    try:
        return importlib.util.find_spec("lse") is not None
    except Exception:  # noqa: BLE001
        return False


def _cache_get(key: str) -> Optional[dict[str, Any]]:
    with _CACHE_LOCK:
        entry = _CACHE.get(key)
        if not entry:
            return None
        expires_at, value = entry
        if time.monotonic() >= expires_at:
            _CACHE.pop(key, None)
            return None
        return value


def _cache_set(key: str, value: dict[str, Any], ttl: float) -> None:
    with _CACHE_LOCK:
        _CACHE[key] = (time.monotonic() + ttl, value)


def _to_seconds(value: Any) -> Optional[int]:
    """Normalize vendor timestamps (ISO 8601, epoch seconds or ms) to Unix seconds."""
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        number = float(value)
        if not math.isfinite(number):
            return None
        if number > 1e12:
            number /= 1000.0
        return int(number)
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        try:
            parsed = datetime.fromisoformat(text)
        except ValueError:
            return None
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return int(parsed.timestamp())
    return None


def _normalise_rows(rows: Any, limit: int) -> list[dict[str, Any]]:
    """Turn vendor candle rows into ascending ``{time, open, high, low, close, volume}``."""
    if not isinstance(rows, list):
        return []
    by_time: dict[int, dict[str, Any]] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        seconds = _to_seconds(row.get("timestamp") or row.get("date") or row.get("time"))
        if seconds is None:
            continue
        try:
            open_ = float(row.get("open"))
            high = float(row.get("high"))
            low = float(row.get("low"))
            close = float(row.get("close"))
        except (TypeError, ValueError):
            continue
        if not all(math.isfinite(v) for v in (open_, high, low, close)):
            continue
        try:
            volume = float(row.get("volume") or 0.0)
            if not math.isfinite(volume):
                volume = 0.0
        except (TypeError, ValueError):
            volume = 0.0
        by_time[seconds] = {
            "time": seconds,
            "open": open_,
            "high": high,
            "low": low,
            "close": close,
            "volume": volume,
        }
    bars = [by_time[key] for key in sorted(by_time)]
    return bars[-limit:]


def _fetch_bars(symbol: str, timeframe: str, limit: int) -> dict[str, Any]:
    """Fetch and normalize OHLCV bars for one stock or FX symbol."""
    payload: dict[str, Any] = {
        "ok": False,
        "source": SOURCE,
        "symbol": symbol,
        "timeframe": timeframe,
    }
    key = _api_key()
    if not key:
        payload.update({"needsApiKey": True, "message": API_KEY_PROMPT, "bars": []})
        return payload
    if not _sdk_installed():
        payload.update(
            {
                "needsPackage": True,
                "error": 'The lse-data package is not installed. Run: pip install "lse-data[frames]"',
                "bars": [],
            }
        )
        return payload
    vendor_tf = _vendor_timeframe(timeframe)
    if vendor_tf is None:
        payload.update(
            {
                "error": f"LSE Data does not serve timeframe {timeframe!r}.",
                "code": "unsupported_timeframe",
                "bars": [],
            }
        )
        return payload
    vendor_symbol = _vendor_symbol(symbol)
    from backtest.loaders import lse_loader

    client = None
    try:
        client = lse_loader._client(key)
        rows = client.candles(vendor_symbol, vendor_tf, limit=limit, order="asc")
    except Exception as exc:  # noqa: BLE001 - translate every vendor refusal to JSON
        try:
            translated = lse_loader._translate(exc, vendor_symbol)
        except Exception:  # noqa: BLE001
            translated = exc
        if isinstance(translated, lse_loader.LSEAuthError):
            payload.update(
                {
                    "needsApiKey": True,
                    "message": API_KEY_PROMPT,
                    "error": str(translated),
                    "bars": [],
                }
            )
            return payload
        logger.info("lse-data bars failed for %s: %s", vendor_symbol, translated)
        payload.update(
            {
                "vendorSymbol": vendor_symbol,
                "interval": vendor_tf,
                "error": str(translated) or "LSE Data request failed.",
                "code": str(getattr(translated, "code", "") or "vendor_error"),
                "bars": [],
            }
        )
        return payload
    finally:
        lse_loader._close(client)

    bars = _normalise_rows(rows, limit)
    payload.update(
        {
            "ok": True,
            "vendorSymbol": vendor_symbol,
            "interval": vendor_tf,
            "count": len(bars),
            "bars": bars,
        }
    )
    return payload


def _cached_bars(symbol: str, timeframe: str, limit: int) -> dict[str, Any]:
    cache_key = f"bars:{symbol}:{timeframe}:{limit}"
    hit = _cache_get(cache_key)
    if hit is not None:
        return hit
    result = _fetch_bars(symbol, timeframe, limit)
    if result.get("ok") and result.get("bars"):
        _cache_set(cache_key, result, _BARS_TTL)
    return result


def _build_quote(symbol: str) -> dict[str, Any]:
    """Build a snapshot quote (daily % change and 24-point sparkline) from bars."""
    result = _fetch_bars(symbol, "1D", _DAILY_LIMIT)
    if not result.get("ok"):
        out: dict[str, Any] = {"ok": False, "source": SOURCE, "symbol": symbol}
        for key in ("needsApiKey", "needsPackage", "message", "error", "code"):
            if key in result:
                out[key] = result[key]
        return out
    bars = result.get("bars") or []
    if not bars:
        return {
            "ok": False,
            "source": SOURCE,
            "symbol": symbol,
            "error": f"No LSE Data bars for {symbol}.",
            "code": "no_data",
        }
    last = bars[-1]
    previous = bars[-2] if len(bars) > 1 else last
    price = float(last["close"])
    prev_close = float(previous["close"])
    pct = ((price - prev_close) / prev_close * 100.0) if prev_close > 0 else 0.0
    quote = {
        "symbol": symbol,
        "price": price,
        "pct": pct,
        "open": float(last["open"]),
        "high": float(last["high"]),
        "low": float(last["low"]),
        "volume": float(last.get("volume") or 0.0),
        "spark": [float(bar["close"]) for bar in bars[-24:]],
        "live": True,
        "source": SOURCE,
        "updatedAt": int(time.time() * 1000),
    }
    return {"ok": True, "source": SOURCE, "symbol": symbol, "quote": quote}


def _quote_for(symbol_raw: str) -> dict[str, Any]:
    symbol = _clean_symbol(symbol_raw)
    if symbol is None:
        return {
            "ok": False,
            "source": SOURCE,
            "symbol": str(symbol_raw),
            "error": "Invalid symbol.",
            "code": "invalid_symbol",
        }
    cache_key = f"quote:{symbol}"
    hit = _cache_get(cache_key)
    if hit is not None:
        return hit
    result = _build_quote(symbol)
    if result.get("ok"):
        _cache_set(cache_key, result, _QUOTE_TTL)
    return result


def register_markets_routes(app: FastAPI, require_auth: Callable) -> None:
    """Register the Markets chart bars and quote routes."""

    @app.get("/api/markets/bars", dependencies=[Depends(require_auth)])
    def market_bars(
        symbol: str = Query(""),
        timeframe: str = Query("1D"),
        limit: int = Query(500),
    ):
        clean = _clean_symbol(symbol)
        if clean is None:
            return {
                "ok": False,
                "source": SOURCE,
                "symbol": symbol,
                "error": "Invalid symbol.",
                "code": "invalid_symbol",
                "bars": [],
            }
        safe_limit = max(1, min(5000, int(limit or 500)))
        return _cached_bars(clean, timeframe, safe_limit)

    @app.get("/api/markets/quote", dependencies=[Depends(require_auth)])
    def market_quote(symbol: str = Query("")):
        return _quote_for(symbol)

    @app.get("/api/markets/quotes", dependencies=[Depends(require_auth)])
    def market_quotes(symbols: str = Query("")):
        raw_items = [item.strip() for item in symbols.split(",") if item.strip()]
        clean_symbols: list[str] = []
        errors: dict[str, dict[str, Any]] = {}
        for raw in raw_items:
            clean = _clean_symbol(raw)
            if clean is None:
                errors[raw] = {"code": "invalid_symbol", "message": "Invalid symbol."}
            elif clean not in clean_symbols:
                clean_symbols.append(clean)
        clean_symbols = clean_symbols[:_MAX_BATCH]
        if not clean_symbols:
            return {
                "ok": False,
                "source": SOURCE,
                "quotes": {},
                "errors": errors,
                "message": "No valid symbols requested.",
            }
        try:
            if len(clean_symbols) == 1:
                results = [_quote_for(clean_symbols[0])]
            else:
                with ThreadPoolExecutor(max_workers=min(4, len(clean_symbols))) as pool:
                    results = list(pool.map(_quote_for, clean_symbols))
        except Exception as exc:  # noqa: BLE001 - never an unhandled 500
            logger.warning("lse-data batch quote failed: %s", exc)
            return {
                "ok": False,
                "source": SOURCE,
                "quotes": {},
                "errors": errors,
                "error": "LSE Data quote request failed.",
                "code": "vendor_error",
            }
        quotes: dict[str, Any] = {}
        needs_key = False
        message = ""
        for symbol, result in zip(clean_symbols, results):
            if result.get("ok") and result.get("quote"):
                quotes[symbol] = result["quote"]
                continue
            errors[symbol] = {
                "code": result.get("code") or ("needs_api_key" if result.get("needsApiKey") else "vendor_error"),
                "message": result.get("message") or result.get("error") or "LSE Data request failed.",
            }
            if result.get("needsApiKey"):
                needs_key = True
                message = result.get("message") or API_KEY_PROMPT
        response: dict[str, Any] = {
            "ok": bool(quotes),
            "source": SOURCE,
            "quotes": quotes,
            "errors": errors,
            "needsApiKey": needs_key,
        }
        if message:
            response["message"] = message
        return response
