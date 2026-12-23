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
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable, Optional

from fastapi import Depends, FastAPI, Query

logger = logging.getLogger(__name__)

SOURCE = "lse-data"
API_KEY_PROMPT = (
    "Add your LSE Data API key in Settings → Data Sources to load live Stocks & FX."
)
_SYMBOL_RE = re.compile(r"^[A-Z0-9.^=/_-]{1,24}$")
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
            try:
                number = float(text)
            except ValueError:
                return None
            if not math.isfinite(number):
                return None
            if number > 1e12:
                number /= 1000.0
            return int(number)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return int(parsed.timestamp())
    return None


def _to_iso(value: Optional[str]) -> Optional[str]:
    """Convert a query timestamp (ISO, epoch seconds or ms) to a UTC ISO string."""
    seconds = _to_seconds(value)
    if seconds is None:
        return None
    return datetime.fromtimestamp(seconds, tz=timezone.utc).isoformat().replace("+00:00", "Z")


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


_FALLBACK_INTERVALS = {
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
    "60": "1H",
    "1h": "1H",
    "1H": "1H",
    "240": "4H",
    "4h": "4H",
    "4H": "4H",
    "d": "1D",
    "D": "1D",
    "1d": "1D",
    "1D": "1D",
    "w": "1W",
    "W": "1W",
    "1w": "1W",
    "1W": "1W",
    "m": "1M",
    "M": "1M",
    "1M": "1M",
}
_SOURCE_LABELS = {
    "yahoo": "Yahoo Finance",
    "yfinance": "yfinance",
    "tencent": "Tencent",
    "eastmoney": "Eastmoney",
    "sina": "Sina",
    "akshare": "AKShare",
    "baostock": "BaoStock",
    "tiingo": "Tiingo",
    "fmp": "FMP",
    "finnhub": "Finnhub",
    "alphavantage": "Alpha Vantage",
    "longbridge": "Longbridge",
    "local": "Local files",
    "b3_cotahist": "B3 COTAHIST",
}
_METAL_PROXIES = {"XAUUSD": "GC=F", "XAGUSD": "SI=F"}


def _fallback_symbol(symbol: str) -> str:
    """Map a chart ticker to the project symbol a registered loader expects."""
    upper = symbol.upper()
    if upper in _METAL_PROXIES:
        return _METAL_PROXIES[upper]
    if (
        len(upper) == 6
        and upper.isalpha()
        and upper[:3] in _CURRENCIES
        and upper[3:] in _CURRENCIES
    ):
        return f"{upper}=X"
    if any(marker in upper for marker in (".", "^", "=", "/", "-")):
        return upper
    if re.fullmatch(r"[A-Z]{1,5}", upper):
        return f"{upper}.US"
    return upper


def _fallback_interval(timeframe: str) -> Optional[str]:
    raw = str(timeframe or "").strip()
    if raw in _FALLBACK_INTERVALS:
        return _FALLBACK_INTERVALS[raw]
    lowered = raw.lower()
    if lowered in {"d", "1d", "w", "1w", "1h", "4h"}:
        return _FALLBACK_INTERVALS[lowered]
    return None


def _fallback_dates(
    interval: str,
    limit: int,
    start: Optional[str],
    end: Optional[str],
) -> tuple[str, str]:
    """Choose a bounded date window covering ``limit`` bars."""
    end_day = date.fromisoformat(end[:10]) if end else date.today()
    if start:
        start_day = date.fromisoformat(start[:10])
    else:
        minutes = {"1m": 1, "3m": 3, "5m": 5, "15m": 15, "30m": 30, "1H": 60, "4H": 240}.get(interval)
        if minutes:
            days = max(5, math.ceil(limit * minutes / 390.0) * 2 + 10)
        elif interval == "1D":
            days = max(30, limit * 2 + 10)
        elif interval == "1W":
            days = max(90, limit * 10 + 30)
        else:
            days = max(365, limit * 40)
        start_day = end_day - timedelta(days=days)
    if start_day > end_day:
        start_day = end_day - timedelta(days=30)
    today = date.today()
    if end_day > today:
        end_day = today
    return start_day.isoformat(), end_day.isoformat()


def _lse_enabled() -> bool:
    try:
        from backtest.loaders import registry

        return registry.is_source_enabled("lse")
    except Exception:  # noqa: BLE001 - registry must never crash the chart route
        return True


def _fetch_lse_bars(
    symbol: str,
    timeframe: str,
    limit: int,
    start: Optional[str] = None,
    end: Optional[str] = None,
) -> dict[str, Any]:
    """Fetch and normalize OHLCV bars from LSE Data for one symbol."""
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
                "error": 'The lse-data package is not installed. Run: pip install "vibe-trading-ai[lse]"',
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
        rows = client.candles(
            vendor_symbol,
            vendor_tf,
            start=start,
            end=end,
            limit=limit,
            order="asc",
        )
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


def _fetch_fallback_bars(
    symbol: str,
    timeframe: str,
    limit: int,
    start: Optional[str] = None,
    end: Optional[str] = None,
) -> dict[str, Any]:
    """Fetch chart bars through the enabled registered data providers."""
    payload: dict[str, Any] = {
        "ok": False,
        "source": "auto",
        "symbol": symbol,
        "timeframe": timeframe,
        "bars": [],
    }
    interval = _fallback_interval(timeframe)
    if interval is None:
        payload["error"] = f"Unsupported chart timeframe {timeframe!r}."
        return payload
    fallback_symbol = _fallback_symbol(symbol)
    start_date, end_date = _fallback_dates(interval, limit, start, end)
    fetch_interval = "1H" if interval == "4H" else interval
    try:
        from src.market_data import fetch_market_data

        result = fetch_market_data(
            codes=[fallback_symbol],
            start_date=start_date,
            end_date=end_date,
            interval=fetch_interval,
            max_rows=0,
            max_fallback_attempts=10,
            as_frames=True,
            include_provenance=True,
        )
    except Exception as exc:  # noqa: BLE001 - keep chart failures structured
        logger.debug("Chart fallback fetch failed for %s: %s", fallback_symbol, exc)
        payload["error"] = f"No enabled data provider returned bars for {symbol}."
        return payload
    frame = result.get(fallback_symbol)
    provenance = (result.get("_provenance") or {}).get(fallback_symbol, {})
    if frame is None or not hasattr(frame, "empty") or frame.empty:
        payload["error"] = f"No enabled data provider returned bars for {symbol}."
        return payload
    try:
        import pandas as pd

        frame = frame.copy()
        frame.columns = [str(column).lower() for column in frame.columns]
        required = {"open", "high", "low", "close"}
        if not required.issubset(frame.columns):
            payload["error"] = f"Provider {provenance.get('source', 'auto')} returned no OHLCV bars for {symbol}."
            return payload
        if "volume" not in frame.columns:
            frame["volume"] = 0.0
        index = pd.to_datetime(frame.index, utc=True, errors="coerce")
        frame.index = index
        frame = frame[~frame.index.isna()].sort_index()
        if interval == "4H":
            frame = (
                frame.resample("4h")
                .agg({"open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum"})
                .dropna(subset=["open", "high", "low", "close"])
            )
        bars = []
        for timestamp, row in frame.iterrows():
            try:
                open_, high, low, close = (float(row[key]) for key in ("open", "high", "low", "close"))
                volume = float(row.get("volume") or 0.0)
            except (TypeError, ValueError):
                continue
            if not all(math.isfinite(value) for value in (open_, high, low, close, volume)):
                continue
            bars.append(
                {
                    "time": int(timestamp.timestamp()),
                    "open": open_,
                    "high": high,
                    "low": low,
                    "close": close,
                    "volume": volume,
                }
            )
    except Exception as exc:  # noqa: BLE001
        logger.debug("Chart fallback normalization failed for %s: %s", fallback_symbol, exc)
        payload["error"] = f"Could not normalize chart bars for {symbol}."
        return payload
    bars = bars[-limit:]
    if not bars:
        payload["error"] = f"No enabled data provider returned bars for {symbol}."
        return payload
    source = str(provenance.get("source") or "auto")
    payload.update(
        {
            "ok": True,
            "source": source,
            "sourceLabel": _SOURCE_LABELS.get(source, source),
            "vendorSymbol": fallback_symbol,
            "interval": interval,
            "count": len(bars),
            "bars": bars,
        }
    )
    return payload


def _fetch_bars(
    symbol: str,
    timeframe: str,
    limit: int,
    start: Optional[str] = None,
    end: Optional[str] = None,
) -> dict[str, Any]:
    """Fetch chart bars from LSE when enabled, else fall back automatically."""
    base: dict[str, Any] = {
        "ok": False,
        "source": SOURCE,
        "symbol": symbol,
        "timeframe": timeframe,
        "bars": [],
    }
    lse_error: Optional[dict[str, Any]] = None
    if _lse_enabled():
        lse_result = _fetch_lse_bars(symbol, timeframe, limit, start=start, end=end)
        if lse_result.get("ok") and lse_result.get("bars"):
            return lse_result
        lse_error = lse_result if not lse_result.get("ok") else {
            **lse_result,
            "ok": False,
            "error": f"No LSE Data bars for {symbol}.",
            "code": "no_data",
        }
    else:
        lse_error = {
            "sourceDisabled": True,
            "code": "source_disabled",
            "message": "LSE Data is turned off in Settings → Data & Markets.",
        }
    fallback = _fetch_fallback_bars(symbol, timeframe, limit, start=start, end=end)
    if fallback.get("ok"):
        return fallback
    if lse_error and lse_error.get("sourceDisabled"):
        return {
            **base,
            "sourceDisabled": True,
            "code": "source_disabled",
            "error": (
                f"LSE Data is turned off in Settings, and no other enabled provider "
                f"returned bars for {symbol}."
            ),
            "bars": [],
        }
    return {**base, **(lse_error or {}), "bars": []}


def _cached_bars(
    symbol: str,
    timeframe: str,
    limit: int,
    start: Optional[str] = None,
    end: Optional[str] = None,
) -> dict[str, Any]:
    cache_key = f"bars:{symbol}:{timeframe}:{limit}:{start or ''}:{end or ''}"
    hit = _cache_get(cache_key)
    if hit is not None:
        return hit
    result = _fetch_bars(symbol, timeframe, limit, start=start, end=end)
    if result.get("ok") and result.get("bars"):
        _cache_set(cache_key, result, _BARS_TTL)
    return result


def _build_quote(symbol: str) -> dict[str, Any]:
    """Build a snapshot quote (daily % change and 24-point sparkline) from bars."""
    result = _fetch_bars(symbol, "1D", _DAILY_LIMIT)
    source = str(result.get("source") or SOURCE)
    if not result.get("ok"):
        out: dict[str, Any] = {"ok": False, "source": source, "symbol": symbol}
        for key in ("needsApiKey", "needsPackage", "sourceDisabled", "message", "error", "code"):
            if key in result:
                out[key] = result[key]
        return out
    bars = result.get("bars") or []
    if not bars:
        return {
            "ok": False,
            "source": source,
            "symbol": symbol,
            "error": f"No data bars for {symbol}.",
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
        "source": source,
        "sourceLabel": result.get("sourceLabel"),
        "updatedAt": int(time.time() * 1000),
    }
    return {"ok": True, "source": source, "symbol": symbol, "quote": quote}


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
        from_: Optional[str] = Query(None, alias="from"),
        to: Optional[str] = Query(None),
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
        start = _to_iso(from_) if from_ and to else None
        end = _to_iso(to) if from_ and to else None
        return _cached_bars(clean, timeframe, safe_limit, start, end)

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
                "error": "Market data quote request failed.",
                "code": "vendor_error",
            }
        quotes: dict[str, Any] = {}
        needs_key = False
        source_disabled = False
        message = ""
        for symbol, result in zip(clean_symbols, results):
            if result.get("ok") and result.get("quote"):
                quotes[symbol] = result["quote"]
                continue
            errors[symbol] = {
                "code": result.get("code") or ("needs_api_key" if result.get("needsApiKey") else "vendor_error"),
                "message": result.get("message") or result.get("error") or "Market data request failed.",
            }
            if result.get("needsApiKey"):
                needs_key = True
                message = result.get("message") or API_KEY_PROMPT
            if result.get("sourceDisabled"):
                source_disabled = True
                message = message or result.get("error") or result.get("message") or ""
        response: dict[str, Any] = {
            "ok": bool(quotes),
            "source": SOURCE,
            "quotes": quotes,
            "errors": errors,
            "needsApiKey": needs_key,
        }
        if source_disabled:
            response["sourceDisabled"] = True
        if message:
            response["message"] = message
        return response
