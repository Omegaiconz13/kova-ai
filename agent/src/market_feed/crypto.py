"""Public crypto venue adapters for the unified market feed.

Every adapter normalizes venue payloads into millisecond OHLCV rows and exposes
quotes, depth, trades, derivatives, and instrument lists through one interface.
No API keys are required; failures raise ``FeedError`` so the service can fail
over to another public venue.
"""

from __future__ import annotations

import math
import time
from datetime import datetime, timezone
from typing import Any, Iterable

from . import http
from .http import FeedError
from .schema import Instrument, normalize_bars, to_float, to_ms
from .timeframes import (
    STANDARD_TIMEFRAMES,
    aggregate_bars,
    base_timeframe_for,
    normalize_timeframe,
    parse_timeframe,
    timeframe_ms,
    timeframe_seconds,
)


class UnsupportedTimeframe(FeedError):
    def __init__(self, timeframe: str, *, source: str = ""):
        super().__init__(f"timeframe {timeframe!r} is not served by {source or 'this venue'}", source=source, code="unsupported_timeframe")


def _now_ms() -> int:
    return int(time.time() * 1000)


def _interval_ms(base_tf: str) -> int:
    ms = timeframe_ms(base_tf)
    if ms is not None:
        return ms
    count, unit = parse_timeframe(base_tf)
    if unit == "M":
        return count * 30 * 86400_000
    return 60_000


def _bar_closed(ts: int, base_tf: str, now_ms: int) -> bool:
    ms = timeframe_ms(base_tf)
    if ms is not None:
        return ts + ms <= now_ms
    count, unit = parse_timeframe(base_tf)
    if unit == "M":
        dt = datetime.fromtimestamp(ts / 1000.0, tz=timezone.utc)
        month_index = dt.year * 12 + (dt.month - 1) + count
        year, month0 = divmod(month_index, 12)
        next_ms = int(datetime(year, month0 + 1, 1, tzinfo=timezone.utc).timestamp() * 1000)
        return next_ms <= now_ms
    return ts + 60_000 <= now_ms


def _first(data: Any, *keys: str) -> Any:
    if not isinstance(data, dict):
        return None
    for key in keys:
        if key in data and data[key] is not None:
            return data[key]
    return None


def _rows_from_list(payload: Any, key: str | None = None) -> list[Any]:
    if isinstance(payload, list):
        return payload
    if isinstance(payload, dict):
        if key and isinstance(payload.get(key), list):
            return payload[key]
        for candidate in ("data", "result", "list", "items"):
            value = payload.get(candidate)
            if isinstance(value, list):
                return value
            if isinstance(value, dict) and key and isinstance(value.get(key), list):
                return value[key]
    return []


def _quote_payload(
    *,
    symbol: str,
    price: float | None,
    open_: float | None = None,
    high: float | None = None,
    low: float | None = None,
    volume: float | None = None,
    quote_volume: float | None = None,
    bid: float | None = None,
    ask: float | None = None,
    timestamp: int | None = None,
    source: str,
    source_label: str,
    delay_minutes: int = 0,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    change = None
    change_percent = None
    if price is not None and open_ not in (None, 0):
        change = price - open_
        change_percent = (change / open_) * 100.0
    payload: dict[str, Any] = {
        "symbol": symbol,
        "price": price,
        "open": open_,
        "high": high,
        "low": low,
        "volume": volume,
        "quoteVolume": quote_volume,
        "bid": bid,
        "ask": ask,
        "change": change,
        "changePercent": change_percent,
        "timestamp": timestamp or _now_ms(),
        "source": source,
        "sourceLabel": source_label,
        "delayMinutes": delay_minutes,
    }
    if extra:
        payload.update(extra)
    return payload


class CryptoVenue:
    name = ""
    display_name = ""
    asset_class = "crypto"
    quote_currency = "USDT"
    default_quote = "USDT"
    timezone = "UTC"
    session = "24x7"
    delay_minutes = 0
    contract_unit = 1.0
    price_type = "last"
    market = "spot"
    native_timeframes: dict[str, str] = {}
    max_limit = 1000
    pricescale = 10000
    mintick = 0.0001

    def __init__(self, *, quote_currency: str | None = None, market: str | None = None, contract_unit: float | None = None, price_type: str | None = None):
        if quote_currency:
            self.quote_currency = quote_currency
            self.default_quote = quote_currency
        if market:
            self.market = market
        if contract_unit is not None:
            self.contract_unit = contract_unit
        if price_type:
            self.price_type = price_type

    # -- symbol mapping -------------------------------------------------
    def venue_symbol(self, raw: str) -> str:
        raise NotImplementedError

    def canonical_symbol(self, venue_symbol: str) -> str:
        raise NotImplementedError

    def base_quote(self, venue_symbol: str) -> tuple[str, str]:
        text = venue_symbol.upper()
        for quote in ("USDT", "USDC", "USD", "BTC", "ETH", "EUR", "GBP"):
            if text.endswith(quote) and len(text) > len(quote):
                return text[: -len(quote)], quote
        return text, self.quote_currency

    def instrument(self, raw: str) -> Instrument:
        vs = self.venue_symbol(raw)
        base, quote = self.base_quote(vs)
        symbol = self.canonical_symbol(vs)
        description = f"{base} / {quote}"
        if self.market == "perp":
            description += " Perpetual"
        elif self.market == "futures":
            description += " Futures"
        return Instrument(
            symbol=symbol,
            venue=self.name,
            venue_symbol=vs,
            asset_class="crypto",
            quote_currency=quote,
            contract_unit=self.contract_unit,
            price_type=self.price_type,
            timezone=self.timezone,
            session=self.session,
            delay_minutes=self.delay_minutes,
            timeframes=STANDARD_TIMEFRAMES,
            volume=True,
            ohlc=True,
            description=description,
            market=self.market,
            logo_key=base,
            exchange=self.display_name,
            currency=quote,
            pricescale=self.pricescale,
            mintick=self.mintick,
        )

    def supports_timeframe(self, timeframe: str) -> bool:
        try:
            target = normalize_timeframe(timeframe)
        except ValueError:
            return False
        return base_timeframe_for(target, self.native_timeframes.keys()) is not None

    def fetch_bars(
        self,
        raw: str,
        timeframe: str,
        *,
        limit: int = 500,
        start_ms: int | None = None,
        end_ms: int | None = None,
    ) -> list[dict[str, Any]]:
        target = normalize_timeframe(timeframe)
        base = base_timeframe_for(target, self.native_timeframes.keys())
        if base is None:
            raise UnsupportedTimeframe(timeframe, source=self.name)
        vs = self.venue_symbol(raw)
        target_ms = timeframe_ms(target)
        base_ms = timeframe_ms(base)
        ratio = 1
        if target_ms and base_ms:
            ratio = max(1, math.ceil(target_ms / base_ms))
        base_limit = min(max(self.max_limit * 8, 1000), max(limit * ratio + 4, 20)) if limit else None
        rows = self._fetch_native(vs, base, base_limit, start_ms, end_ms)
        bars = normalize_bars(rows, interval_ms=base_ms, now_ms=_now_ms())
        if base != target:
            bars = aggregate_bars(bars, target, timezone_name=self.timezone, session=self.session, now_ms=_now_ms())
        if start_ms is not None:
            bars = [bar for bar in bars if bar["time"] >= start_ms]
        if end_ms is not None:
            bars = [bar for bar in bars if bar["time"] <= end_ms]
        if limit and limit > 0:
            bars = bars[-limit:]
        return bars

    def _fetch_native(self, venue_symbol: str, base_tf: str, limit: int | None, start_ms: int | None, end_ms: int | None) -> list[dict[str, Any]]:
        raise NotImplementedError

    # -- optional surfaces ---------------------------------------------
    def fetch_quote(self, raw: str) -> dict[str, Any]:
        bars = self.fetch_bars(raw, "D", limit=2)
        if not bars:
            raise FeedError(f"no quote data for {raw}", source=self.name)
        last = bars[-1]
        prev = bars[-2] if len(bars) > 1 else last
        return _quote_payload(
            symbol=self.canonical_symbol(self.venue_symbol(raw)),
            price=last["close"],
            open_=prev["open"],
            high=last["high"],
            low=last["low"],
            volume=last["volume"],
            source=self.name,
            source_label=self.display_name,
            delay_minutes=self.delay_minutes,
        )

    def fetch_depth(self, raw: str, limit: int = 50) -> dict[str, Any]:
        raise FeedError(f"depth is not wired for {self.name}", source=self.name, code="unsupported")

    def fetch_trades(self, raw: str, limit: int = 100) -> list[dict[str, Any]]:
        raise FeedError(f"trades are not wired for {self.name}", source=self.name, code="unsupported")

    def fetch_funding(self, raw: str) -> dict[str, Any] | None:
        return None

    def fetch_open_interest(self, raw: str) -> dict[str, Any] | None:
        return None

    def fetch_mark(self, raw: str) -> dict[str, Any] | None:
        return None

    def fetch_volatility(self, raw: str) -> dict[str, Any] | None:
        return None

    def fetch_contracts(self, raw: str) -> list[dict[str, Any]]:
        return []

    def fetch_instruments(self) -> list[Instrument]:
        return []


class BinanceSpotVenue(CryptoVenue):
    name = "binance"
    display_name = "Binance"
    quote_currency = "USDT"
    default_quote = "USDT"
    native_timeframes = {
        "1": "1m", "3": "3m", "5": "5m", "15": "15m", "30": "30m",
        "60": "1h", "120": "2h", "240": "4h", "360": "6h", "480": "8h",
        "720": "12h", "D": "1d", "3D": "3d", "W": "1w", "M": "1M",
    }
    max_limit = 1000
    bases = ("https://data-api.binance.vision/api/v3", "https://api.binance.com/api/v3")

    def venue_symbol(self, raw: str) -> str:
        text = str(raw or "").strip().upper()
        if ":" in text:
            text = text.split(":", 1)[1]
        for suffix in (".BINANCE", ".SPOT"):
            if text.endswith(suffix):
                text = text[: -len(suffix)]
        text = text.replace("/", "").replace("-", "").replace("_", "")
        return text

    def canonical_symbol(self, venue_symbol: str) -> str:
        return venue_symbol.upper()

    def base_quote(self, venue_symbol: str) -> tuple[str, str]:
        text = venue_symbol.upper()
        for quote in ("USDT", "USDC", "FDUSD", "TUSD", "BUSD", "BTC", "ETH", "BNB", "EUR", "TRY"):
            if text.endswith(quote) and len(text) > len(quote):
                return text[: -len(quote)], quote
        return text, self.quote_currency

    def _get(self, path: str, params: dict[str, Any] | None = None) -> Any:
        last_error: Exception | None = None
        for base in self.bases:
            try:
                return http.get_json(f"{base}{path}", params=params)
            except Exception as exc:  # noqa: BLE001
                last_error = exc
        raise FeedError(f"Binance request failed: {last_error}", source=self.name)

    def _fetch_native(self, venue_symbol: str, base_tf: str, limit: int | None, start_ms: int | None, end_ms: int | None) -> list[dict[str, Any]]:
        interval = self.native_timeframes[base_tf]
        interval_ms = _interval_ms(base_tf)
        want = limit or 500
        now = _now_ms()
        rows: list[dict[str, Any]] = []
        if start_ms is not None:
            cursor = start_ms
            end = end_ms if end_ms is not None else now
            while len(rows) < want and cursor <= end:
                batch = self._get("/klines", {"symbol": venue_symbol, "interval": interval, "startTime": int(cursor), "endTime": int(end), "limit": min(1000, want - len(rows))})
                if not isinstance(batch, list) or not batch:
                    break
                rows.extend(self._parse_klines(batch, interval_ms=interval_ms, now_ms=now, base_tf=base_tf))
                last_time = int(batch[-1][0])
                if last_time <= cursor:
                    break
                cursor = last_time + interval_ms
                if len(batch) < 1000:
                    break
        else:
            end = end_ms if end_ms is not None else now
            remaining = want
            while remaining > 0:
                batch = self._get("/klines", {"symbol": venue_symbol, "interval": interval, "endTime": int(end), "limit": min(1000, remaining)})
                if not isinstance(batch, list) or not batch:
                    break
                parsed = self._parse_klines(batch, interval_ms=interval_ms, now_ms=now, base_tf=base_tf)
                rows = parsed + rows
                remaining -= len(parsed)
                oldest = int(batch[0][0])
                if len(batch) < 1000:
                    break
                end = oldest - 1
        return rows

    @staticmethod
    def _parse_klines(
        batch: Iterable[Any],
        interval_ms: int | None = None,
        now_ms: int | None = None,
        base_tf: str | None = None,
    ) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        now = now_ms if now_ms is not None else _now_ms()
        for item in batch:
            if not isinstance(item, (list, tuple)) or len(item) < 6:
                continue
            ts = int(item[0])
            closed = _bar_closed(ts, base_tf, now) if base_tf else (True if interval_ms is None else ts + interval_ms <= now)
            out.append({
                "time": ts,
                "open": item[1],
                "high": item[2],
                "low": item[3],
                "close": item[4],
                "volume": item[5],
                "closed": closed,
            })
        return out

    def fetch_quote(self, raw: str) -> dict[str, Any]:
        vs = self.venue_symbol(raw)
        data = self._get("/ticker/24hr", {"symbol": vs})
        if not isinstance(data, dict):
            raise FeedError("Binance ticker returned no data", source=self.name)
        return _quote_payload(
            symbol=self.canonical_symbol(vs),
            price=to_float(_first(data, "lastPrice")),
            open_=to_float(_first(data, "openPrice")),
            high=to_float(_first(data, "highPrice")),
            low=to_float(_first(data, "lowPrice")),
            volume=to_float(_first(data, "volume")),
            quote_volume=to_float(_first(data, "quoteVolume")),
            bid=to_float(_first(data, "bidPrice")),
            ask=to_float(_first(data, "askPrice")),
            timestamp=to_ms(_first(data, "closeTime")),
            source=self.name,
            source_label=self.display_name,
        )

    def fetch_depth(self, raw: str, limit: int = 50) -> dict[str, Any]:
        data = self._get("/depth", {"symbol": self.venue_symbol(raw), "limit": max(5, min(5000, limit))})
        return {
            "symbol": self.canonical_symbol(self.venue_symbol(raw)),
            "bids": [[to_float(level[0]), to_float(level[1])] for level in (data.get("bids") or []) if isinstance(level, list) and len(level) >= 2],
            "asks": [[to_float(level[0]), to_float(level[1])] for level in (data.get("asks") or []) if isinstance(level, list) and len(level) >= 2],
            "source": self.name,
            "timestamp": _now_ms(),
        }

    def fetch_trades(self, raw: str, limit: int = 100) -> list[dict[str, Any]]:
        data = self._get("/trades", {"symbol": self.venue_symbol(raw), "limit": max(1, min(1000, limit))})
        out: list[dict[str, Any]] = []
        for item in data if isinstance(data, list) else []:
            if not isinstance(item, dict):
                continue
            out.append({
                "price": to_float(item.get("price")),
                "size": to_float(item.get("qty")),
                "side": "sell" if item.get("isBuyerMaker") else "buy",
                "time": to_ms(item.get("time")),
            })
        return out

    def fetch_instruments(self) -> list[Instrument]:
        data = self._get("/exchangeInfo")
        out: list[Instrument] = []
        for item in (data.get("symbols") if isinstance(data, dict) else []) or []:
            if not isinstance(item, dict) or item.get("status") != "TRADING":
                continue
            quote = str(item.get("quoteAsset") or "")
            if quote not in {"USDT", "USDC", "BTC", "ETH", "EUR", "TRY"}:
                continue
            symbol = str(item.get("symbol") or "")
            if not symbol:
                continue
            inst = self.instrument(symbol)
            out.append(inst)
        return out


class BinanceFuturesVenue(BinanceSpotVenue):
    name = "binance_futures"
    display_name = "Binance Futures"
    market = "perp"
    price_type = "mark"
    native_timeframes = {
        "1": "1m", "3": "3m", "5": "5m", "15": "15m", "30": "30m",
        "60": "1h", "120": "2h", "240": "4h", "360": "6h", "480": "8h",
        "720": "12h", "D": "1d", "3D": "3d", "W": "1w", "M": "1M",
    }
    bases = ("https://fapi.binance.com/fapi/v1",)

    def venue_symbol(self, raw: str) -> str:
        text = str(raw or "").strip().upper()
        if ":" in text:
            text = text.split(":", 1)[1]
        for suffix in (".P", ".PERP", ".BINANCEFUTURES", ".BINANCE_FUTURES"):
            if text.endswith(suffix):
                text = text[: -len(suffix)]
        return text.replace("/", "").replace("-", "").replace("_", "")

    def canonical_symbol(self, venue_symbol: str) -> str:
        return f"{venue_symbol.upper()}.P"

    def fetch_funding(self, raw: str) -> dict[str, Any] | None:
        vs = self.venue_symbol(raw)
        try:
            data = self._get("/premiumIndex", {"symbol": vs})
        except FeedError:
            return None
        if not isinstance(data, dict):
            return None
        return {
            "symbol": self.canonical_symbol(vs),
            "fundingRate": to_float(data.get("lastFundingRate")),
            "markPrice": to_float(data.get("markPrice")),
            "indexPrice": to_float(data.get("indexPrice")),
            "nextFundingTime": to_ms(data.get("nextFundingTime")),
            "timestamp": to_ms(data.get("time")),
            "source": self.name,
        }

    def fetch_open_interest(self, raw: str) -> dict[str, Any] | None:
        vs = self.venue_symbol(raw)
        try:
            data = self._get("/openInterest", {"symbol": vs})
        except FeedError:
            return None
        if not isinstance(data, dict):
            return None
        return {
            "symbol": self.canonical_symbol(vs),
            "openInterest": to_float(data.get("openInterest")),
            "timestamp": to_ms(data.get("time")),
            "source": self.name,
        }

    def fetch_mark(self, raw: str) -> dict[str, Any] | None:
        return self.fetch_funding(raw)

    def fetch_volatility(self, raw: str) -> dict[str, Any] | None:
        return None

    def fetch_instruments(self) -> list[Instrument]:
        data = self._get("/exchangeInfo")
        out: list[Instrument] = []
        for item in (data.get("symbols") if isinstance(data, dict) else []) or []:
            if not isinstance(item, dict) or item.get("contractType") != "PERPETUAL":
                continue
            if item.get("status") not in {"TRADING", None}:
                continue
            symbol = str(item.get("symbol") or "")
            if not symbol:
                continue
            out.append(self.instrument(symbol))
        return out


class BybitVenue(CryptoVenue):
    name = "bybit"
    display_name = "Bybit"
    quote_currency = "USDT"
    default_quote = "USDT"
    native_timeframes = {
        "1": "1", "3": "3", "5": "5", "15": "15", "30": "30",
        "60": "60", "120": "120", "240": "240", "360": "360",
        "720": "720", "D": "D", "W": "W", "M": "M",
    }
    max_limit = 1000
    base_url = "https://api.bybit.com"

    def __init__(self, *, category: str = "spot", **kwargs: Any):
        super().__init__(market="perp" if category == "linear" else "spot", price_type="mark" if category == "linear" else "last", **kwargs)
        self.category = category

    def venue_symbol(self, raw: str) -> str:
        text = str(raw or "").strip().upper()
        if ":" in text:
            text = text.split(":", 1)[1]
        for suffix in (".BYBIT", ".BYBIT.P", ".P"):
            if text.endswith(suffix):
                text = text[: -len(suffix)]
        return text.replace("/", "").replace("-", "").replace("_", "")

    def canonical_symbol(self, venue_symbol: str) -> str:
        suffix = ".BYBIT.P" if self.category == "linear" else ".BYBIT"
        return f"{venue_symbol.upper()}{suffix}"

    def _get(self, path: str, params: dict[str, Any] | None = None) -> Any:
        payload = http.get_json(f"{self.base_url}{path}", params=params)
        if isinstance(payload, dict) and payload.get("retCode") not in (0, None):
            raise FeedError(f"Bybit error: {payload.get('retMsg')}", source=self.name)
        return payload

    def _fetch_native(self, venue_symbol: str, base_tf: str, limit: int | None, start_ms: int | None, end_ms: int | None) -> list[dict[str, Any]]:
        interval = self.native_timeframes[base_tf]
        interval_ms = _interval_ms(base_tf)
        want = limit or 500
        now = _now_ms()
        rows: list[dict[str, Any]] = []
        end = end_ms if end_ms is not None else now
        while len(rows) < want:
            params = {"category": self.category, "symbol": venue_symbol, "interval": interval, "limit": min(1000, want - len(rows)), "end": int(end)}
            payload = self._get("/v5/market/kline", params)
            batch = ((payload or {}).get("result") or {}).get("list") or []
            if not batch:
                break
            parsed = []
            for item in batch:
                if not isinstance(item, list) or len(item) < 6:
                    continue
                ts = int(item[0])
                parsed.append({
                    "time": ts,
                    "open": item[1],
                    "high": item[2],
                    "low": item[3],
                    "close": item[4],
                    "volume": item[5],
                    "closed": _bar_closed(ts, base_tf, now),
                })
            rows = parsed + rows
            oldest = min(int(item[0]) for item in batch if isinstance(item, list) and item)
            if start_ms is not None and oldest <= start_ms:
                break
            if len(batch) < 1000:
                break
            end = oldest - 1
        return rows

    def fetch_quote(self, raw: str) -> dict[str, Any]:
        vs = self.venue_symbol(raw)
        payload = self._get("/v5/market/tickers", {"category": self.category, "symbol": vs})
        items = ((payload or {}).get("result") or {}).get("list") or []
        if not items:
            raise FeedError("Bybit ticker returned no data", source=self.name)
        data = items[0]
        price = to_float(_first(data, "lastPrice"))
        prev = to_float(_first(data, "prevPrice24h"))
        pct = to_float(_first(data, "price24hPcnt"))
        if pct is not None and prev is not None and price is not None:
            change = price - prev
            change_percent = pct * 100.0
        else:
            change = None
            change_percent = None
        return _quote_payload(
            symbol=self.canonical_symbol(vs),
            price=price,
            open_=prev,
            high=to_float(_first(data, "highPrice24h")),
            low=to_float(_first(data, "lowPrice24h")),
            volume=to_float(_first(data, "volume24h")),
            quote_volume=to_float(_first(data, "turnover24h")),
            bid=to_float(_first(data, "bid1Price")),
            ask=to_float(_first(data, "ask1Price")),
            source=self.name,
            source_label=self.display_name,
            extra={"change": change, "changePercent": change_percent},
        )

    def fetch_depth(self, raw: str, limit: int = 50) -> dict[str, Any]:
        payload = self._get("/v5/market/orderbook", {"category": self.category, "symbol": self.venue_symbol(raw), "limit": max(1, min(500, limit))})
        result = (payload or {}).get("result") or {}
        return {
            "symbol": self.canonical_symbol(self.venue_symbol(raw)),
            "bids": [[to_float(level[0]), to_float(level[1])] for level in (result.get("b") or []) if isinstance(level, list) and len(level) >= 2],
            "asks": [[to_float(level[0]), to_float(level[1])] for level in (result.get("a") or []) if isinstance(level, list) and len(level) >= 2],
            "source": self.name,
            "timestamp": to_ms(result.get("ts")) or _now_ms(),
        }

    def fetch_trades(self, raw: str, limit: int = 100) -> list[dict[str, Any]]:
        payload = self._get("/v5/market/recent-trade", {"category": self.category, "symbol": self.venue_symbol(raw), "limit": max(1, min(1000, limit))})
        items = ((payload or {}).get("result") or {}).get("list") or []
        return [
            {"price": to_float(item.get("price")), "size": to_float(item.get("size")), "side": str(item.get("side") or "").lower(), "time": to_ms(item.get("time"))}
            for item in items if isinstance(item, dict)
        ]

    def fetch_funding(self, raw: str) -> dict[str, Any] | None:
        if self.category != "linear":
            return None
        vs = self.venue_symbol(raw)
        try:
            payload = self._get("/v5/market/tickers", {"category": "linear", "symbol": vs})
            items = ((payload or {}).get("result") or {}).get("list") or []
            if not items:
                return None
            data = items[0]
            return {
                "symbol": self.canonical_symbol(vs),
                "fundingRate": to_float(data.get("fundingRate")),
                "markPrice": to_float(data.get("markPrice")),
                "indexPrice": to_float(data.get("indexPrice")),
                "nextFundingTime": to_ms(data.get("nextFundingTime")),
                "openInterest": to_float(data.get("openInterest")),
                "openInterestValue": to_float(data.get("openInterestValue")),
                "timestamp": _now_ms(),
                "source": self.name,
            }
        except FeedError:
            return None

    def fetch_open_interest(self, raw: str) -> dict[str, Any] | None:
        data = self.fetch_funding(raw)
        if not data:
            return None
        return {"symbol": data["symbol"], "openInterest": data.get("openInterest"), "openInterestValue": data.get("openInterestValue"), "timestamp": data.get("timestamp"), "source": self.name}

    def fetch_mark(self, raw: str) -> dict[str, Any] | None:
        return self.fetch_funding(raw)

    def fetch_instruments(self) -> list[Instrument]:
        payload = self._get("/v5/market/instruments-info", {"category": self.category, "limit": 1000})
        items = ((payload or {}).get("result") or {}).get("list") or []
        out: list[Instrument] = []
        for item in items:
            if not isinstance(item, dict):
                continue
            symbol = str(item.get("symbol") or "")
            if not symbol:
                continue
            if self.category == "linear" and item.get("contractType") not in {"LinearPerpetual", None}:
                continue
            out.append(self.instrument(symbol))
        return out


class MexcVenue(CryptoVenue):
    name = "mexc"
    display_name = "MEXC"
    quote_currency = "USDT"
    default_quote = "USDT"
    native_timeframes = {
        "1": "1m", "5": "5m", "15": "15m", "30": "30m",
        "60": "60m", "240": "4h", "D": "1d", "W": "1w", "M": "1M",
    }
    max_limit = 1000
    base_url = "https://api.mexc.com/api/v3"

    def venue_symbol(self, raw: str) -> str:
        text = str(raw or "").strip().upper()
        if ":" in text:
            text = text.split(":", 1)[1]
        for suffix in (".MEXC", ".MEXC.P"):
            if text.endswith(suffix):
                text = text[: -len(suffix)]
        return text.replace("/", "").replace("-", "").replace("_", "")

    def canonical_symbol(self, venue_symbol: str) -> str:
        return f"{venue_symbol.upper()}.MEXC"

    def _get(self, path: str, params: dict[str, Any] | None = None) -> Any:
        return http.get_json(f"{self.base_url}{path}", params=params)

    def _fetch_native(self, venue_symbol: str, base_tf: str, limit: int | None, start_ms: int | None, end_ms: int | None) -> list[dict[str, Any]]:
        interval = self.native_timeframes[base_tf]
        interval_ms = _interval_ms(base_tf)
        want = limit or 500
        now = _now_ms()
        rows: list[dict[str, Any]] = []
        if start_ms is not None:
            cursor = start_ms
            end = end_ms if end_ms is not None else now
            while len(rows) < want and cursor <= end:
                batch = self._get("/klines", {"symbol": venue_symbol, "interval": interval, "startTime": int(cursor), "endTime": int(end), "limit": min(1000, want - len(rows))})
                if not isinstance(batch, list) or not batch:
                    break
                rows.extend(BinanceSpotVenue._parse_klines(batch, interval_ms=interval_ms, now_ms=now, base_tf=base_tf))
                last_time = int(batch[-1][0])
                if last_time <= cursor:
                    break
                cursor = last_time + interval_ms
                if len(batch) < 1000:
                    break
        else:
            end = end_ms if end_ms is not None else now
            remaining = want
            while remaining > 0:
                batch = self._get("/klines", {"symbol": venue_symbol, "interval": interval, "endTime": int(end), "limit": min(1000, remaining)})
                if not isinstance(batch, list) or not batch:
                    break
                parsed = BinanceSpotVenue._parse_klines(batch, interval_ms=interval_ms, now_ms=now, base_tf=base_tf)
                rows = parsed + rows
                remaining -= len(parsed)
                if len(batch) < 1000:
                    break
                end = int(batch[0][0]) - 1
        return rows

    def fetch_quote(self, raw: str) -> dict[str, Any]:
        vs = self.venue_symbol(raw)
        data = self._get("/ticker/24hr", {"symbol": vs})
        if not isinstance(data, dict):
            raise FeedError("MEXC ticker returned no data", source=self.name)
        return _quote_payload(
            symbol=self.canonical_symbol(vs),
            price=to_float(_first(data, "lastPrice")),
            open_=to_float(_first(data, "openPrice")),
            high=to_float(_first(data, "highPrice")),
            low=to_float(_first(data, "lowPrice")),
            volume=to_float(_first(data, "volume")),
            quote_volume=to_float(_first(data, "quoteVolume")),
            bid=to_float(_first(data, "bidPrice")),
            ask=to_float(_first(data, "askPrice")),
            timestamp=to_ms(_first(data, "closeTime")),
            source=self.name,
            source_label=self.display_name,
        )

    def fetch_depth(self, raw: str, limit: int = 50) -> dict[str, Any]:
        data = self._get("/depth", {"symbol": self.venue_symbol(raw), "limit": max(5, min(5000, limit))})
        return {
            "symbol": self.canonical_symbol(self.venue_symbol(raw)),
            "bids": [[to_float(level[0]), to_float(level[1])] for level in (data.get("bids") or []) if isinstance(level, list) and len(level) >= 2],
            "asks": [[to_float(level[0]), to_float(level[1])] for level in (data.get("asks") or []) if isinstance(level, list) and len(level) >= 2],
            "source": self.name,
            "timestamp": _now_ms(),
        }

    def fetch_trades(self, raw: str, limit: int = 100) -> list[dict[str, Any]]:
        data = self._get("/trades", {"symbol": self.venue_symbol(raw), "limit": max(1, min(1000, limit))})
        return [
            {"price": to_float(item.get("price")), "size": to_float(item.get("qty")), "side": "sell" if item.get("isBuyerMaker") else "buy", "time": to_ms(item.get("time"))}
            for item in (data if isinstance(data, list) else []) if isinstance(item, dict)
        ]

    def fetch_instruments(self) -> list[Instrument]:
        data = self._get("/exchangeInfo")
        out: list[Instrument] = []
        for item in (data.get("symbols") if isinstance(data, dict) else []) or []:
            if not isinstance(item, dict) or item.get("status") not in {"1", "ENABLED", "TRADING", None}:
                continue
            quote = str(item.get("quoteAsset") or "")
            if quote not in {"USDT", "USDC", "BTC", "ETH"}:
                continue
            symbol = str(item.get("symbol") or "")
            if symbol:
                out.append(self.instrument(symbol))
        return out


class OkxVenue(CryptoVenue):
    name = "okx"
    display_name = "OKX"
    quote_currency = "USDT"
    default_quote = "USDT"
    native_timeframes = {
        "1": "1m", "3": "3m", "5": "5m", "15": "15m", "30": "30m",
        "60": "1H", "120": "2H", "240": "4H", "720": "12H",
        "D": "1D", "W": "1W", "M": "1M",
    }
    max_limit = 300
    base_url = "https://www.okx.com"

    def __init__(self, *, inst_type: str = "SPOT", **kwargs: Any):
        super().__init__(market="perp" if inst_type == "SWAP" else "spot", price_type="mark" if inst_type == "SWAP" else "last", **kwargs)
        self.inst_type = inst_type

    def venue_symbol(self, raw: str) -> str:
        text = str(raw or "").strip().upper()
        if ":" in text:
            text = text.split(":", 1)[1]
        for suffix in (".OKX", ".OKX.P", ".P"):
            if text.endswith(suffix):
                text = text[: -len(suffix)]
        if "-" in text:
            return text
        for quote in ("USDT", "USDC", "USD", "BTC", "ETH"):
            if text.endswith(quote) and len(text) > len(quote):
                base = text[: -len(quote)]
                return f"{base}-{quote}" + ("-SWAP" if self.inst_type == "SWAP" else "")
        return text

    def canonical_symbol(self, venue_symbol: str) -> str:
        return f"{venue_symbol.upper()}.OKX"

    def base_quote(self, venue_symbol: str) -> tuple[str, str]:
        parts = venue_symbol.upper().split("-")
        if len(parts) >= 2:
            return parts[0], parts[1]
        return venue_symbol.upper(), self.quote_currency

    def _get(self, path: str, params: dict[str, Any] | None = None) -> Any:
        payload = http.get_json(f"{self.base_url}{path}", params=params)
        if isinstance(payload, dict) and payload.get("code") not in ("0", 0, None):
            raise FeedError(f"OKX error: {payload.get('msg')}", source=self.name)
        return payload

    def _fetch_native(self, venue_symbol: str, base_tf: str, limit: int | None, start_ms: int | None, end_ms: int | None) -> list[dict[str, Any]]:
        bar = self.native_timeframes[base_tf]
        interval_ms = _interval_ms(base_tf)
        want = limit or 500
        now = _now_ms()
        rows: list[dict[str, Any]] = []
        after: int | None = None
        if end_ms is not None:
            after = int(end_ms) + 1
        while len(rows) < want:
            params: dict[str, Any] = {"instId": venue_symbol, "bar": bar, "limit": min(300, want - len(rows))}
            if after is not None:
                params["after"] = str(after)
            path = "/api/v5/market/history-candles" if after is not None else "/api/v5/market/candles"
            payload = self._get(path, params)
            batch = payload.get("data") if isinstance(payload, dict) else []
            if not isinstance(batch, list) or not batch:
                break
            parsed = []
            for item in batch:
                if not isinstance(item, list) or len(item) < 6:
                    continue
                ts = int(item[0])
                parsed.append({
                    "time": ts,
                    "open": item[1],
                    "high": item[2],
                    "low": item[3],
                    "close": item[4],
                    "volume": item[5],
                    "closed": str(item[8]) == "1" if len(item) > 8 else _bar_closed(ts, base_tf, now),
                })
            rows = parsed + rows
            oldest = min(int(item[0]) for item in batch if isinstance(item, list) and item)
            if start_ms is not None and oldest <= start_ms:
                break
            if len(batch) < 300:
                break
            after = oldest
        return rows

    def fetch_quote(self, raw: str) -> dict[str, Any]:
        vs = self.venue_symbol(raw)
        payload = self._get("/api/v5/market/ticker", {"instId": vs})
        items = payload.get("data") if isinstance(payload, dict) else []
        if not items:
            raise FeedError("OKX ticker returned no data", source=self.name)
        data = items[0]
        return _quote_payload(
            symbol=self.canonical_symbol(vs),
            price=to_float(_first(data, "last")),
            open_=to_float(_first(data, "open24h")),
            high=to_float(_first(data, "high24h")),
            low=to_float(_first(data, "low24h")),
            volume=to_float(_first(data, "vol24h")),
            quote_volume=to_float(_first(data, "volCcy24h")),
            bid=to_float(_first(data, "bidPx")),
            ask=to_float(_first(data, "askPx")),
            timestamp=to_ms(_first(data, "ts")),
            source=self.name,
            source_label=self.display_name,
        )

    def fetch_depth(self, raw: str, limit: int = 50) -> dict[str, Any]:
        payload = self._get("/api/v5/market/books", {"instId": self.venue_symbol(raw), "sz": max(1, min(400, limit))})
        items = payload.get("data") if isinstance(payload, dict) else []
        data = items[0] if items else {}
        return {
            "symbol": self.canonical_symbol(self.venue_symbol(raw)),
            "bids": [[to_float(level[0]), to_float(level[1])] for level in (data.get("bids") or []) if isinstance(level, list) and len(level) >= 2],
            "asks": [[to_float(level[0]), to_float(level[1])] for level in (data.get("asks") or []) if isinstance(level, list) and len(level) >= 2],
            "source": self.name,
            "timestamp": to_ms(data.get("ts")) or _now_ms(),
        }

    def fetch_trades(self, raw: str, limit: int = 100) -> list[dict[str, Any]]:
        payload = self._get("/api/v5/market/trades", {"instId": self.venue_symbol(raw), "limit": max(1, min(500, limit))})
        items = payload.get("data") if isinstance(payload, dict) else []
        return [
            {"price": to_float(item.get("px")), "size": to_float(item.get("sz")), "side": str(item.get("side") or "").lower(), "time": to_ms(item.get("ts"))}
            for item in (items or []) if isinstance(item, dict)
        ]

    def fetch_funding(self, raw: str) -> dict[str, Any] | None:
        if self.inst_type != "SWAP":
            return None
        vs = self.venue_symbol(raw)
        try:
            payload = self._get("/api/v5/public/funding-rate", {"instId": vs})
            items = payload.get("data") if isinstance(payload, dict) else []
            if not items:
                return None
            data = items[0]
            return {
                "symbol": self.canonical_symbol(vs),
                "fundingRate": to_float(data.get("fundingRate")),
                "nextFundingTime": to_ms(data.get("fundingTime")),
                "timestamp": to_ms(data.get("ts")),
                "source": self.name,
            }
        except FeedError:
            return None

    def fetch_open_interest(self, raw: str) -> dict[str, Any] | None:
        if self.inst_type != "SWAP":
            return None
        vs = self.venue_symbol(raw)
        try:
            payload = self._get("/api/v5/public/open-interest", {"instId": vs})
            items = payload.get("data") if isinstance(payload, dict) else []
            if not items:
                return None
            data = items[0]
            return {"symbol": self.canonical_symbol(vs), "openInterest": to_float(data.get("oi")), "openInterestCcy": to_float(data.get("oiCcy")), "timestamp": to_ms(data.get("ts")), "source": self.name}
        except FeedError:
            return None

    def fetch_mark(self, raw: str) -> dict[str, Any] | None:
        if self.inst_type != "SWAP":
            return None
        vs = self.venue_symbol(raw)
        try:
            payload = self._get("/api/v5/public/mark-price", {"instId": vs})
            items = payload.get("data") if isinstance(payload, dict) else []
            if not items:
                return None
            data = items[0]
            return {"symbol": self.canonical_symbol(vs), "markPrice": to_float(data.get("markPx")), "timestamp": to_ms(data.get("ts")), "source": self.name}
        except FeedError:
            return None

    def fetch_instruments(self) -> list[Instrument]:
        payload = self._get("/api/v5/public/instruments", {"instType": self.inst_type})
        items = payload.get("data") if isinstance(payload, dict) else []
        out: list[Instrument] = []
        for item in items or []:
            if not isinstance(item, dict):
                continue
            symbol = str(item.get("instId") or "")
            if not symbol:
                continue
            if self.inst_type == "SWAP" and item.get("state") not in {"live", None}:
                continue
            out.append(self.instrument(symbol))
        return out


class CoinbaseVenue(CryptoVenue):
    name = "coinbase"
    display_name = "Coinbase"
    quote_currency = "USD"
    default_quote = "USD"
    native_timeframes = {"1": "60", "5": "300", "15": "900", "60": "3600", "360": "21600", "D": "86400"}
    max_limit = 300
    base_url = "https://api.exchange.coinbase.com"

    def venue_symbol(self, raw: str) -> str:
        text = str(raw or "").strip().upper()
        if ":" in text:
            text = text.split(":", 1)[1]
        for suffix in (".COINBASE", ".COINBASE.P"):
            if text.endswith(suffix):
                text = text[: -len(suffix)]
        if "-" in text:
            return text
        for quote in ("USDT", "USDC", "USD", "EUR", "GBP", "BTC", "ETH"):
            if text.endswith(quote) and len(text) > len(quote):
                return f"{text[:-len(quote)]}-{quote}"
        return text

    def canonical_symbol(self, venue_symbol: str) -> str:
        return f"{venue_symbol.upper()}.COINBASE"

    def base_quote(self, venue_symbol: str) -> tuple[str, str]:
        parts = venue_symbol.upper().split("-")
        if len(parts) >= 2:
            return parts[0], parts[1]
        return venue_symbol.upper(), self.quote_currency

    def _get(self, path: str, params: dict[str, Any] | None = None) -> Any:
        return http.get_json(f"{self.base_url}{path}", params=params)

    def _fetch_native(self, venue_symbol: str, base_tf: str, limit: int | None, start_ms: int | None, end_ms: int | None) -> list[dict[str, Any]]:
        granularity = int(self.native_timeframes[base_tf])
        interval_ms = granularity * 1000
        want = limit or 300
        now = _now_ms()
        rows: list[dict[str, Any]] = []
        end = end_ms if end_ms is not None else now
        while len(rows) < want:
            window_start = max(start_ms or 0, end - granularity * 300 * 1000)
            params = {
                "granularity": granularity,
                "start": datetime.fromtimestamp(window_start / 1000.0, tz=timezone.utc).isoformat().replace("+00:00", "Z"),
                "end": datetime.fromtimestamp(end / 1000.0, tz=timezone.utc).isoformat().replace("+00:00", "Z"),
            }
            batch = self._get(f"/products/{venue_symbol}/candles", params)
            if not isinstance(batch, list) or not batch:
                break
            parsed = []
            for item in batch:
                if not isinstance(item, list) or len(item) < 6:
                    continue
                ts = int(item[0]) * 1000
                parsed.append({
                    "time": ts,
                    "low": item[1],
                    "high": item[2],
                    "open": item[3],
                    "close": item[4],
                    "volume": item[5],
                    "closed": ts + interval_ms <= now,
                })
            rows = parsed + rows
            oldest = min(int(item[0]) * 1000 for item in batch if isinstance(item, list) and item)
            if start_ms is not None and oldest <= start_ms:
                break
            if len(batch) < 300:
                break
            end = oldest - interval_ms
        return rows

    def fetch_quote(self, raw: str) -> dict[str, Any]:
        vs = self.venue_symbol(raw)
        ticker = self._get(f"/products/{vs}/ticker")
        stats: dict[str, Any] = {}
        try:
            stats = self._get(f"/products/{vs}/stats") or {}
        except FeedError:
            stats = {}
        return _quote_payload(
            symbol=self.canonical_symbol(vs),
            price=to_float(_first(ticker, "price")),
            open_=to_float(_first(stats, "open")),
            high=to_float(_first(stats, "high")),
            low=to_float(_first(stats, "low")),
            volume=to_float(_first(ticker, "volume") or _first(stats, "volume")),
            bid=to_float(_first(ticker, "bid")),
            ask=to_float(_first(ticker, "ask")),
            timestamp=to_ms(_first(ticker, "time")),
            source=self.name,
            source_label=self.display_name,
        )

    def fetch_depth(self, raw: str, limit: int = 50) -> dict[str, Any]:
        data = self._get(f"/products/{self.venue_symbol(raw)}/book", {"level": 2})
        return {
            "symbol": self.canonical_symbol(self.venue_symbol(raw)),
            "bids": [[to_float(level[0]), to_float(level[1])] for level in (data.get("bids") or [])[:limit] if isinstance(level, list) and len(level) >= 2],
            "asks": [[to_float(level[0]), to_float(level[1])] for level in (data.get("asks") or [])[:limit] if isinstance(level, list) and len(level) >= 2],
            "source": self.name,
            "timestamp": _now_ms(),
        }

    def fetch_trades(self, raw: str, limit: int = 100) -> list[dict[str, Any]]:
        data = self._get(f"/products/{self.venue_symbol(raw)}/trades", {"limit": max(1, min(1000, limit))})
        return [
            {"price": to_float(item.get("price")), "size": to_float(item.get("size")), "side": str(item.get("side") or "").lower(), "time": to_ms(item.get("time"))}
            for item in (data if isinstance(data, list) else []) if isinstance(item, dict)
        ]

    def fetch_instruments(self) -> list[Instrument]:
        data = self._get("/products")
        out: list[Instrument] = []
        for item in data if isinstance(data, list) else []:
            if not isinstance(item, dict) or item.get("status") not in {"online", None}:
                continue
            symbol = str(item.get("id") or "")
            if not symbol:
                continue
            out.append(self.instrument(symbol))
        return out


class KrakenVenue(CryptoVenue):
    name = "kraken"
    display_name = "Kraken"
    quote_currency = "USD"
    default_quote = "USD"
    native_timeframes = {"1": "1", "5": "5", "15": "15", "30": "30", "60": "60", "240": "240", "D": "1440", "W": "10080", "M": "21600"}
    max_limit = 720
    base_url = "https://api.kraken.com/0/public"

    def venue_symbol(self, raw: str) -> str:
        text = str(raw or "").strip().upper()
        if ":" in text:
            text = text.split(":", 1)[1]
        for suffix in (".KRAKEN", ".KRAKEN.P"):
            if text.endswith(suffix):
                text = text[: -len(suffix)]
        text = text.replace("/", "").replace("-", "").replace("_", "")
        if text.startswith("BTC"):
            text = "XBT" + text[3:]
        if text.startswith("DOGE"):
            text = "XDG" + text[4:]
        return text

    def canonical_symbol(self, venue_symbol: str) -> str:
        return f"{venue_symbol.upper()}.KRAKEN"

    def base_quote(self, venue_symbol: str) -> tuple[str, str]:
        text = venue_symbol.upper()
        for quote in ("USDT", "USDC", "USD", "EUR", "GBP", "XBT", "ETH"):
            if text.endswith(quote) and len(text) > len(quote):
                base = text[: -len(quote)]
                if base == "XBT":
                    base = "BTC"
                return base, "BTC" if quote == "XBT" else quote
        return text, self.quote_currency

    def _get(self, path: str, params: dict[str, Any] | None = None) -> Any:
        payload = http.get_json(f"{self.base_url}{path}", params=params)
        if isinstance(payload, dict) and payload.get("error"):
            raise FeedError(f"Kraken error: {payload.get('error')}", source=self.name)
        return payload

    def _fetch_native(self, venue_symbol: str, base_tf: str, limit: int | None, start_ms: int | None, end_ms: int | None) -> list[dict[str, Any]]:
        interval = int(self.native_timeframes[base_tf])
        interval_ms = interval * 60_000
        want = limit or 500
        now = _now_ms()
        rows: list[dict[str, Any]] = []
        since = int(start_ms / 1000) if start_ms is not None else int((now - want * interval_ms) / 1000)
        end_sec = int(end_ms / 1000) if end_ms is not None else int(now / 1000)
        for _ in range(20):
            payload = self._get("/OHLC", {"pair": venue_symbol, "interval": interval, "since": since})
            result = payload.get("result") if isinstance(payload, dict) else {}
            if not isinstance(result, dict):
                break
            batch: list[Any] = []
            for key, value in result.items():
                if key != "last" and isinstance(value, list):
                    batch = value
                    break
            if not batch:
                break
            parsed = []
            for item in batch:
                if not isinstance(item, list) or len(item) < 7:
                    continue
                ts = int(item[0]) * 1000
                if ts > end_sec * 1000:
                    continue
                parsed.append({"time": ts, "open": item[1], "high": item[2], "low": item[3], "close": item[4], "volume": item[6], "closed": ts + interval_ms <= now})
            rows.extend(parsed)
            if len(rows) >= want or len(batch) < 720:
                break
            last_since = int(result.get("last") or 0)
            if last_since <= since:
                break
            since = last_since
        return rows

    def fetch_quote(self, raw: str) -> dict[str, Any]:
        vs = self.venue_symbol(raw)
        payload = self._get("/Ticker", {"pair": vs})
        result = payload.get("result") if isinstance(payload, dict) else {}
        if not isinstance(result, dict) or not result:
            raise FeedError("Kraken ticker returned no data", source=self.name)
        data = next(iter(result.values()))
        last = to_float((data.get("c") or [None])[0])
        open_ = to_float((data.get("o") or [None])[0])
        return _quote_payload(
            symbol=self.canonical_symbol(vs),
            price=last,
            open_=open_,
            high=to_float((data.get("h") or [None])[0]),
            low=to_float((data.get("l") or [None])[0]),
            volume=to_float((data.get("v") or [None, None])[1] if len(data.get("v") or []) > 1 else None),
            bid=to_float((data.get("b") or [None])[0]),
            ask=to_float((data.get("a") or [None])[0]),
            source=self.name,
            source_label=self.display_name,
        )

    def fetch_depth(self, raw: str, limit: int = 50) -> dict[str, Any]:
        payload = self._get("/Depth", {"pair": self.venue_symbol(raw), "count": max(1, min(500, limit))})
        result = payload.get("result") if isinstance(payload, dict) else {}
        data = next(iter(result.values())) if isinstance(result, dict) and result else {}
        return {
            "symbol": self.canonical_symbol(self.venue_symbol(raw)),
            "bids": [[to_float(level[0]), to_float(level[1])] for level in (data.get("bids") or []) if isinstance(level, list) and len(level) >= 2],
            "asks": [[to_float(level[0]), to_float(level[1])] for level in (data.get("asks") or []) if isinstance(level, list) and len(level) >= 2],
            "source": self.name,
            "timestamp": _now_ms(),
        }

    def fetch_trades(self, raw: str, limit: int = 100) -> list[dict[str, Any]]:
        payload = self._get("/Trades", {"pair": self.venue_symbol(raw), "count": max(1, min(1000, limit))})
        result = payload.get("result") if isinstance(payload, dict) else {}
        batch: list[Any] = []
        for key, value in (result or {}).items():
            if key != "last" and isinstance(value, list):
                batch = value
                break
        return [
            {"price": to_float(item[0]), "size": to_float(item[1]), "time": to_ms(item[2]), "side": "buy" if str(item[3]).lower() == "b" else "sell"}
            for item in batch if isinstance(item, list) and len(item) >= 4
        ]

    def fetch_instruments(self) -> list[Instrument]:
        payload = self._get("/AssetPairs")
        result = payload.get("result") if isinstance(payload, dict) else {}
        out: list[Instrument] = []
        for key, item in (result or {}).items():
            if not isinstance(item, dict) or item.get("status") not in {"online", None}:
                continue
            symbol = str(item.get("altname") or key)
            out.append(self.instrument(symbol))
        return out


class BitstampVenue(CryptoVenue):
    name = "bitstamp"
    display_name = "Bitstamp"
    quote_currency = "USD"
    default_quote = "USD"
    native_timeframes = {"1": "60", "3": "180", "5": "300", "15": "900", "30": "1800", "60": "3600", "120": "7200", "240": "14400", "360": "21600", "720": "43200", "D": "86400", "3D": "259200"}
    max_limit = 1000
    base_url = "https://www.bitstamp.net/api/v2"

    def venue_symbol(self, raw: str) -> str:
        text = str(raw or "").strip().upper()
        if ":" in text:
            text = text.split(":", 1)[1]
        for suffix in (".BITSTAMP", ".BITSTAMP.P"):
            if text.endswith(suffix):
                text = text[: -len(suffix)]
        return text.replace("/", "").replace("-", "").replace("_", "").lower()

    def canonical_symbol(self, venue_symbol: str) -> str:
        return f"{venue_symbol.upper()}.BITSTAMP"

    def _get(self, path: str, params: dict[str, Any] | None = None) -> Any:
        return http.get_json(f"{self.base_url}{path}", params=params)

    def _fetch_native(self, venue_symbol: str, base_tf: str, limit: int | None, start_ms: int | None, end_ms: int | None) -> list[dict[str, Any]]:
        step = int(self.native_timeframes[base_tf])
        interval_ms = step * 1000
        want = limit or 500
        now = _now_ms()
        rows: list[dict[str, Any]] = []
        end = end_ms if end_ms is not None else now
        while len(rows) < want:
            params: dict[str, Any] = {"step": step, "limit": min(1000, want - len(rows)), "end": int(end / 1000)}
            if start_ms is not None:
                params["start"] = int(start_ms / 1000)
            payload = self._get(f"/ohlc/{venue_symbol}/", params)
            batch = payload.get("data") if isinstance(payload, dict) else payload
            if not isinstance(batch, list) or not batch:
                break
            parsed = []
            for item in batch:
                if not isinstance(item, dict):
                    continue
                ts = int(item.get("timestamp")) * 1000
                parsed.append({
                    "time": ts,
                    "open": item.get("open"),
                    "high": item.get("high"),
                    "low": item.get("low"),
                    "close": item.get("close"),
                    "volume": item.get("volume"),
                    "closed": ts + interval_ms <= now,
                })
            rows = parsed + rows
            oldest = min(int(item.get("timestamp")) * 1000 for item in batch if isinstance(item, dict) and item.get("timestamp"))
            if start_ms is not None and oldest <= start_ms:
                break
            if len(batch) < 1000:
                break
            end = oldest - interval_ms
        return rows

    def fetch_quote(self, raw: str) -> dict[str, Any]:
        vs = self.venue_symbol(raw)
        data = self._get(f"/ticker/{vs}/")
        if not isinstance(data, dict):
            raise FeedError("Bitstamp ticker returned no data", source=self.name)
        return _quote_payload(
            symbol=self.canonical_symbol(vs),
            price=to_float(_first(data, "last")),
            open_=to_float(_first(data, "open")),
            high=to_float(_first(data, "high")),
            low=to_float(_first(data, "low")),
            volume=to_float(_first(data, "volume")),
            bid=to_float(_first(data, "bid")),
            ask=to_float(_first(data, "ask")),
            timestamp=to_ms(_first(data, "timestamp")),
            source=self.name,
            source_label=self.display_name,
        )

    def fetch_depth(self, raw: str, limit: int = 50) -> dict[str, Any]:
        data = self._get(f"/order_book/{self.venue_symbol(raw)}/", {"group": 1})
        return {
            "symbol": self.canonical_symbol(self.venue_symbol(raw)),
            "bids": [[to_float(level[0]), to_float(level[1])] for level in (data.get("bids") or [])[:limit] if isinstance(level, list) and len(level) >= 2],
            "asks": [[to_float(level[0]), to_float(level[1])] for level in (data.get("asks") or [])[:limit] if isinstance(level, list) and len(level) >= 2],
            "source": self.name,
            "timestamp": to_ms(data.get("timestamp")) or _now_ms(),
        }

    def fetch_trades(self, raw: str, limit: int = 100) -> list[dict[str, Any]]:
        data = self._get(f"/transactions/{self.venue_symbol(raw)}/", {"time": "minute"})
        return [
            {"price": to_float(item.get("price")), "size": to_float(item.get("amount")), "side": "buy" if str(item.get("type")) == "0" else "sell", "time": to_ms(item.get("date"))}
            for item in (data if isinstance(data, list) else [])[:limit] if isinstance(item, dict)
        ]

    def fetch_instruments(self) -> list[Instrument]:
        data = self._get("/trading-pairs-info/")
        out: list[Instrument] = []
        for item in data if isinstance(data, list) else []:
            if not isinstance(item, dict) or item.get("trading") not in {"Enabled", None}:
                continue
            symbol = str(item.get("url_symbol") or item.get("name") or "")
            if symbol:
                out.append(self.instrument(symbol))
        return out


class DeribitVenue(CryptoVenue):
    name = "deribit"
    display_name = "Deribit"
    quote_currency = "USD"
    default_quote = "USD"
    market = "perp"
    price_type = "mark"
    native_timeframes = {"1": "1", "3": "3", "5": "5", "15": "15", "30": "30", "60": "60", "120": "120", "180": "180", "240": "240", "360": "360", "720": "720", "D": "1D"}
    max_limit = 1000
    base_url = "https://www.deribit.com/api/v2/public"

    def venue_symbol(self, raw: str) -> str:
        text = str(raw or "").strip().upper()
        if ":" in text:
            text = text.split(":", 1)[1]
        for suffix in (".DERIBIT", ".DERIBIT.P"):
            if text.endswith(suffix):
                text = text[: -len(suffix)]
        if "-" in text:
            return text
        for quote in ("USDT", "USDC", "USD", "BTC", "ETH"):
            if text.endswith(quote) and len(text) > len(quote):
                return f"{text[:-len(quote)]}-PERPETUAL"
        return f"{text}-PERPETUAL"

    def canonical_symbol(self, venue_symbol: str) -> str:
        return f"{venue_symbol.upper()}.DERIBIT"

    def base_quote(self, venue_symbol: str) -> tuple[str, str]:
        base = venue_symbol.upper().split("-")[0]
        return base, "USD"

    def _get(self, path: str, params: dict[str, Any] | None = None) -> Any:
        payload = http.get_json(f"{self.base_url}{path}", params=params)
        if isinstance(payload, dict) and payload.get("error"):
            raise FeedError(f"Deribit error: {payload.get('error')}", source=self.name)
        return payload

    def _fetch_native(self, venue_symbol: str, base_tf: str, limit: int | None, start_ms: int | None, end_ms: int | None) -> list[dict[str, Any]]:
        resolution = self.native_timeframes[base_tf]
        interval_ms = _interval_ms(base_tf)
        want = limit or 500
        now = _now_ms()
        end = end_ms if end_ms is not None else now
        start = start_ms if start_ms is not None else end - want * interval_ms
        payload = self._get("/get_tradingview_chart_data", {
            "instrument_name": venue_symbol,
            "start_timestamp": int(start),
            "end_timestamp": int(end),
            "resolution": resolution,
        })
        result = payload.get("result") if isinstance(payload, dict) else {}
        if not isinstance(result, dict):
            return []
        ticks = result.get("ticks") or []
        opens = result.get("open") or []
        highs = result.get("high") or []
        lows = result.get("low") or []
        closes = result.get("close") or []
        volumes = result.get("volume") or []
        rows: list[dict[str, Any]] = []
        for index, ts in enumerate(ticks):
            if index >= len(opens) or index >= len(highs) or index >= len(lows) or index >= len(closes):
                continue
            rows.append({
                "time": int(ts),
                "open": opens[index],
                "high": highs[index],
                "low": lows[index],
                "close": closes[index],
                "volume": volumes[index] if index < len(volumes) else 0,
                "closed": _bar_closed(int(ts), base_tf, now),
            })
        return rows

    def fetch_quote(self, raw: str) -> dict[str, Any]:
        vs = self.venue_symbol(raw)
        payload = self._get("/ticker", {"instrument_name": vs})
        data = payload.get("result") if isinstance(payload, dict) else {}
        if not isinstance(data, dict) or not data:
            raise FeedError("Deribit ticker returned no data", source=self.name)
        stats = data.get("stats") or {}
        return _quote_payload(
            symbol=self.canonical_symbol(vs),
            price=to_float(_first(data, "last_price")),
            open_=to_float(_first(stats, "open")),
            high=to_float(_first(stats, "high")),
            low=to_float(_first(stats, "low")),
            volume=to_float(_first(stats, "volume")),
            bid=to_float(_first(data, "best_bid_price")),
            ask=to_float(_first(data, "best_ask_price")),
            timestamp=to_ms(_first(data, "timestamp")),
            source=self.name,
            source_label=self.display_name,
            extra={"markPrice": to_float(data.get("mark_price")), "indexPrice": to_float(data.get("index_price")), "fundingRate": to_float(data.get("funding_8h")), "openInterest": to_float(data.get("open_interest"))},
        )

    def fetch_depth(self, raw: str, limit: int = 50) -> dict[str, Any]:
        payload = self._get("/get_order_book", {"instrument_name": self.venue_symbol(raw), "depth": max(1, min(1000, limit))})
        data = payload.get("result") if isinstance(payload, dict) else {}
        return {
            "symbol": self.canonical_symbol(self.venue_symbol(raw)),
            "bids": [[to_float(level[0]), to_float(level[1])] for level in (data.get("bids") or []) if isinstance(level, list) and len(level) >= 2],
            "asks": [[to_float(level[0]), to_float(level[1])] for level in (data.get("asks") or []) if isinstance(level, list) and len(level) >= 2],
            "source": self.name,
            "timestamp": to_ms(data.get("timestamp")) or _now_ms(),
        }

    def fetch_trades(self, raw: str, limit: int = 100) -> list[dict[str, Any]]:
        payload = self._get("/get_last_trades_by_instrument", {"instrument_name": self.venue_symbol(raw), "count": max(1, min(1000, limit))})
        result = payload.get("result") if isinstance(payload, dict) else {}
        return [
            {"price": to_float(item.get("price")), "size": to_float(item.get("amount")), "side": str(item.get("direction") or "").lower(), "time": to_ms(item.get("timestamp"))}
            for item in (result.get("trades") or []) if isinstance(item, dict)
        ]

    def fetch_funding(self, raw: str) -> dict[str, Any] | None:
        quote = self.fetch_quote(raw)
        return {"symbol": quote["symbol"], "fundingRate": quote.get("fundingRate"), "markPrice": quote.get("markPrice"), "indexPrice": quote.get("indexPrice"), "timestamp": quote.get("timestamp"), "source": self.name}

    def fetch_open_interest(self, raw: str) -> dict[str, Any] | None:
        quote = self.fetch_quote(raw)
        return {"symbol": quote["symbol"], "openInterest": quote.get("openInterest"), "timestamp": quote.get("timestamp"), "source": self.name}

    def fetch_mark(self, raw: str) -> dict[str, Any] | None:
        return self.fetch_funding(raw)

    def fetch_volatility(self, raw: str) -> dict[str, Any] | None:
        currency = self.base_quote(self.venue_symbol(raw))[0]
        try:
            payload = self._get("/get_historical_volatility", {"currency": currency})
            data = payload.get("result") if isinstance(payload, dict) else []
            if not isinstance(data, list) or not data:
                return None
            return {"symbol": self.canonical_symbol(self.venue_symbol(raw)), "currency": currency, "points": [{"time": int(item[0]), "volatility": to_float(item[1])} for item in data if isinstance(item, list) and len(item) >= 2], "source": self.name}
        except FeedError:
            return None

    def fetch_instruments(self) -> list[Instrument]:
        out: list[Instrument] = []
        for currency in ("BTC", "ETH", "SOL", "XRP", "AVAX", "LTC", "DOGE"):
            try:
                payload = self._get("/get_instruments", {"currency": currency, "kind": "future", "expired": "false"})
            except FeedError:
                continue
            for item in (payload.get("result") if isinstance(payload, dict) else []) or []:
                if not isinstance(item, dict):
                    continue
                symbol = str(item.get("instrument_name") or "")
                if symbol.endswith("-PERPETUAL"):
                    out.append(self.instrument(symbol))
        return out


class HyperliquidVenue(CryptoVenue):
    name = "hyperliquid"
    display_name = "Hyperliquid"
    quote_currency = "USD"
    default_quote = "USD"
    market = "perp"
    price_type = "mark"
    native_timeframes = {"1": "1m", "3": "3m", "5": "5m", "15": "15m", "30": "30m", "60": "1h", "120": "2h", "240": "4h", "480": "8h", "720": "12h", "D": "1d", "3D": "3d", "W": "1w", "M": "1M"}
    max_limit = 5000
    base_url = "https://api.hyperliquid.xyz/info"

    def venue_symbol(self, raw: str) -> str:
        text = str(raw or "").strip().upper()
        if ":" in text:
            text = text.split(":", 1)[1]
        for suffix in (".HYPERLIQUID", ".HYPERLIQUID.P"):
            if text.endswith(suffix):
                text = text[: -len(suffix)]
        for quote in ("USDT", "USDC", "USD"):
            if text.endswith(quote) and len(text) > len(quote):
                text = text[: -len(quote)]
        return text

    def canonical_symbol(self, venue_symbol: str) -> str:
        return f"{venue_symbol.upper()}.HYPERLIQUID"

    def base_quote(self, venue_symbol: str) -> tuple[str, str]:
        return venue_symbol.upper(), "USD"

    def _post(self, payload: dict[str, Any]) -> Any:
        return http.post_json(self.base_url, payload=payload)

    def _fetch_native(self, venue_symbol: str, base_tf: str, limit: int | None, start_ms: int | None, end_ms: int | None) -> list[dict[str, Any]]:
        interval = self.native_timeframes[base_tf]
        interval_ms = _interval_ms(base_tf)
        want = limit or 500
        now = _now_ms()
        end = end_ms if end_ms is not None else now
        start = start_ms if start_ms is not None else end - want * interval_ms
        payload = self._post({"type": "candleSnapshot", "req": {"coin": venue_symbol, "interval": interval, "startTime": int(start), "endTime": int(end)}})
        rows: list[dict[str, Any]] = []
        for item in payload if isinstance(payload, list) else []:
            if not isinstance(item, dict):
                continue
            ts = int(item.get("t") or 0)
            rows.append({
                "time": ts,
                "open": item.get("o"),
                "high": item.get("h"),
                "low": item.get("l"),
                "close": item.get("c"),
                "volume": item.get("v"),
                "closed": _bar_closed(ts, base_tf, now),
            })
        return rows

    def fetch_quote(self, raw: str) -> dict[str, Any]:
        vs = self.venue_symbol(raw)
        payload = self._post({"type": "metaAndAssetCtxs"})
        if not isinstance(payload, list) or len(payload) < 2:
            raise FeedError("Hyperliquid meta returned no data", source=self.name)
        meta, contexts = payload[0], payload[1]
        universe = (meta or {}).get("universe") or []
        index = next((i for i, item in enumerate(universe) if isinstance(item, dict) and str(item.get("name") or "").upper() == vs), None)
        if index is None or index >= len(contexts):
            raise FeedError(f"Hyperliquid market not found: {vs}", source=self.name)
        data = contexts[index] or {}
        price = to_float(_first(data, "markPx") or _first(data, "midPx"))
        prev = to_float(_first(data, "prevDayPx"))
        return _quote_payload(
            symbol=self.canonical_symbol(vs),
            price=price,
            open_=prev,
            volume=to_float(_first(data, "dayNtlVlm")),
            source=self.name,
            source_label=self.display_name,
            extra={"markPrice": price, "oraclePrice": to_float(_first(data, "oraclePx")), "fundingRate": to_float(_first(data, "funding")), "openInterest": to_float(_first(data, "openInterest"))},
        )

    def fetch_depth(self, raw: str, limit: int = 50) -> dict[str, Any]:
        payload = self._post({"type": "l2Book", "coin": self.venue_symbol(raw)})
        levels = payload.get("levels") if isinstance(payload, dict) else []
        bids = levels[0] if isinstance(levels, list) and len(levels) > 0 else []
        asks = levels[1] if isinstance(levels, list) and len(levels) > 1 else []
        return {
            "symbol": self.canonical_symbol(self.venue_symbol(raw)),
            "bids": [[to_float(level.get("px")), to_float(level.get("sz"))] for level in bids[:limit] if isinstance(level, dict)],
            "asks": [[to_float(level.get("px")), to_float(level.get("sz"))] for level in asks[:limit] if isinstance(level, dict)],
            "source": self.name,
            "timestamp": to_ms(payload.get("time")) if isinstance(payload, dict) else _now_ms(),
        }

    def fetch_trades(self, raw: str, limit: int = 100) -> list[dict[str, Any]]:
        payload = self._post({"type": "trades", "coin": self.venue_symbol(raw)})
        return [
            {"price": to_float(item.get("price")), "size": to_float(item.get("sz")), "side": str(item.get("side") or "").lower(), "time": to_ms(item.get("time"))}
            for item in (payload if isinstance(payload, list) else [])[:limit] if isinstance(item, dict)
        ]

    def fetch_funding(self, raw: str) -> dict[str, Any] | None:
        quote = self.fetch_quote(raw)
        return {"symbol": quote["symbol"], "fundingRate": quote.get("fundingRate"), "markPrice": quote.get("markPrice"), "oraclePrice": quote.get("oraclePrice"), "timestamp": quote.get("timestamp"), "source": self.name}

    def fetch_open_interest(self, raw: str) -> dict[str, Any] | None:
        quote = self.fetch_quote(raw)
        return {"symbol": quote["symbol"], "openInterest": quote.get("openInterest"), "timestamp": quote.get("timestamp"), "source": self.name}

    def fetch_mark(self, raw: str) -> dict[str, Any] | None:
        return self.fetch_funding(raw)

    def fetch_instruments(self) -> list[Instrument]:
        payload = self._post({"type": "meta"})
        universe = (payload or {}).get("universe") if isinstance(payload, dict) else []
        out: list[Instrument] = []
        for item in universe or []:
            if not isinstance(item, dict) or item.get("isDelisted"):
                continue
            symbol = str(item.get("name") or "")
            if symbol:
                out.append(self.instrument(symbol))
        return out


class KucoinVenue(CryptoVenue):
    name = "kucoin"
    display_name = "KuCoin"
    quote_currency = "USDT"
    default_quote = "USDT"
    native_timeframes = {"1": "1min", "3": "3min", "5": "5min", "15": "15min", "30": "30min", "60": "1hour", "120": "2hour", "240": "4hour", "360": "6hour", "480": "8hour", "720": "12hour", "D": "1day", "W": "1week", "M": "1month"}
    max_limit = 1500
    base_url = "https://api.kucoin.com"

    def venue_symbol(self, raw: str) -> str:
        text = str(raw or "").strip().upper()
        if ":" in text:
            text = text.split(":", 1)[1]
        for suffix in (".KUCOIN", ".KUCOIN.P"):
            if text.endswith(suffix):
                text = text[: -len(suffix)]
        if "-" in text:
            return text
        for quote in ("USDT", "USDC", "USD", "BTC", "ETH"):
            if text.endswith(quote) and len(text) > len(quote):
                return f"{text[:-len(quote)]}-{quote}"
        return text

    def canonical_symbol(self, venue_symbol: str) -> str:
        return f"{venue_symbol.upper()}.KUCOIN"

    def base_quote(self, venue_symbol: str) -> tuple[str, str]:
        parts = venue_symbol.upper().split("-")
        if len(parts) >= 2:
            return parts[0], parts[1]
        return venue_symbol.upper(), self.quote_currency

    def _get(self, path: str, params: dict[str, Any] | None = None) -> Any:
        payload = http.get_json(f"{self.base_url}{path}", params=params)
        if isinstance(payload, dict) and payload.get("code") not in ("200000", 200000, None):
            raise FeedError(f"KuCoin error: {payload.get('msg')}", source=self.name)
        return payload

    def _fetch_native(self, venue_symbol: str, base_tf: str, limit: int | None, start_ms: int | None, end_ms: int | None) -> list[dict[str, Any]]:
        interval = self.native_timeframes[base_tf]
        interval_ms = _interval_ms(base_tf)
        want = limit or 500
        now = _now_ms()
        rows: list[dict[str, Any]] = []
        end = end_ms if end_ms is not None else now
        while len(rows) < want:
            params: dict[str, Any] = {"type": interval, "symbol": venue_symbol, "endAt": int(end / 1000), "startAt": int((start_ms if start_ms is not None else end - want * interval_ms) / 1000)}
            payload = self._get("/api/v1/market/candles", params)
            batch = payload.get("data") if isinstance(payload, dict) else []
            if not isinstance(batch, list) or not batch:
                break
            parsed = []
            for item in batch:
                if not isinstance(item, list) or len(item) < 6:
                    continue
                ts = int(item[0]) * 1000
                parsed.append({
                    "time": ts,
                    "open": item[1],
                    "close": item[2],
                    "high": item[3],
                    "low": item[4],
                    "volume": item[5],
                    "closed": _bar_closed(ts, base_tf, now),
                })
            rows = parsed + rows
            oldest = min(int(item[0]) * 1000 for item in batch if isinstance(item, list) and item)
            if start_ms is not None and oldest <= start_ms:
                break
            if len(batch) < 1500:
                break
            end = oldest - interval_ms
        return rows

    def fetch_quote(self, raw: str) -> dict[str, Any]:
        vs = self.venue_symbol(raw)
        payload = self._get("/api/v1/market/stats", {"symbol": vs})
        data = payload.get("data") if isinstance(payload, dict) else {}
        if not isinstance(data, dict) or not data:
            raise FeedError("KuCoin stats returned no data", source=self.name)
        return _quote_payload(
            symbol=self.canonical_symbol(vs),
            price=to_float(_first(data, "last")),
            open_=to_float(_first(data, "open")),
            high=to_float(_first(data, "high")),
            low=to_float(_first(data, "low")),
            volume=to_float(_first(data, "vol")),
            quote_volume=to_float(_first(data, "volValue")),
            bid=to_float(_first(data, "buy")),
            ask=to_float(_first(data, "sell")),
            timestamp=to_ms(_first(data, "time")),
            source=self.name,
            source_label=self.display_name,
        )

    def fetch_depth(self, raw: str, limit: int = 50) -> dict[str, Any]:
        payload = self._get("/api/v1/market/orderbook/level2_100", {"symbol": self.venue_symbol(raw)})
        data = payload.get("data") if isinstance(payload, dict) else {}
        return {
            "symbol": self.canonical_symbol(self.venue_symbol(raw)),
            "bids": [[to_float(level[0]), to_float(level[1])] for level in (data.get("bids") or [])[:limit] if isinstance(level, list) and len(level) >= 2],
            "asks": [[to_float(level[0]), to_float(level[1])] for level in (data.get("asks") or [])[:limit] if isinstance(level, list) and len(level) >= 2],
            "source": self.name,
            "timestamp": to_ms(data.get("time")) or _now_ms(),
        }

    def fetch_trades(self, raw: str, limit: int = 100) -> list[dict[str, Any]]:
        payload = self._get("/api/v1/market/histories", {"symbol": self.venue_symbol(raw)})
        data = payload.get("data") if isinstance(payload, dict) else []
        return [
            {"price": to_float(item.get("price")), "size": to_float(item.get("size")), "side": str(item.get("side") or "").lower(), "time": to_ms(item.get("time"))}
            for item in (data if isinstance(data, list) else [])[:limit] if isinstance(item, dict)
        ]

    def fetch_instruments(self) -> list[Instrument]:
        payload = self._get("/api/v2/symbols")
        data = payload.get("data") if isinstance(payload, dict) else []
        out: list[Instrument] = []
        for item in data if isinstance(data, list) else []:
            if not isinstance(item, dict) or item.get("enableTrading") is False:
                continue
            symbol = str(item.get("symbol") or "")
            if symbol:
                out.append(self.instrument(symbol))
        return out


VENUES: dict[str, CryptoVenue] = {
    "binance": BinanceSpotVenue(),
    "binance_futures": BinanceFuturesVenue(),
    "bybit": BybitVenue(category="spot"),
    "bybit_futures": BybitVenue(category="linear"),
    "mexc": MexcVenue(),
    "okx": OkxVenue(inst_type="SPOT"),
    "okx_swap": OkxVenue(inst_type="SWAP"),
    "coinbase": CoinbaseVenue(),
    "kraken": KrakenVenue(),
    "bitstamp": BitstampVenue(),
    "deribit": DeribitVenue(),
    "hyperliquid": HyperliquidVenue(),
    "kucoin": KucoinVenue(),
}

# Venue suffix -> adapter name.  Longest suffixes are checked first.
SUFFIX_VENUES: tuple[tuple[str, str], ...] = (
    (".BINANCEFUTURES", "binance_futures"),
    (".BINANCE_FUTURES", "binance_futures"),
    (".BYBIT.P", "bybit_futures"),
    (".BYBIT", "bybit"),
    (".MEXC", "mexc"),
    (".OKX.P", "okx_swap"),
    (".OKX", "okx"),
    (".COINBASE", "coinbase"),
    (".KRAKEN", "kraken"),
    (".BITSTAMP", "bitstamp"),
    (".DERIBIT", "deribit"),
    (".HYPERLIQUID", "hyperliquid"),
    (".KUCOIN", "kucoin"),
    (".P", "binance_futures"),
)


def venue_for_symbol(raw: str) -> tuple[CryptoVenue, str] | None:
    """Resolve a canonical ticker to its crypto venue adapter."""
    text = str(raw or "").strip().upper()
    if ":" in text:
        prefix, rest = text.split(":", 1)
        prefix_key = prefix.lower()
        if prefix_key in VENUES:
            return VENUES[prefix_key], rest
        text = rest
    for suffix, name in SUFFIX_VENUES:
        if text.endswith(suffix):
            return VENUES[name], text
    # Bare symbols default to Binance spot when they look like a crypto pair.
    for quote in ("USDT", "USDC", "FDUSD", "BUSD"):
        if text.endswith(quote) and len(text) > len(quote):
            return VENUES["binance"], text
    return None


def fallback_venues(primary: CryptoVenue, raw: str) -> list[CryptoVenue]:
    """Same-quote public fallbacks when the primary venue is blocked or down."""
    if primary.name == "binance":
        return [VENUES["bybit"], VENUES["mexc"], VENUES["okx"], VENUES["kucoin"]]
    if primary.name == "binance_futures":
        return [VENUES["bybit_futures"], VENUES["okx_swap"], VENUES["hyperliquid"]]
    if primary.name == "bybit":
        return [VENUES["binance"], VENUES["mexc"], VENUES["okx"]]
    if primary.name == "bybit_futures":
        return [VENUES["binance_futures"], VENUES["okx_swap"], VENUES["hyperliquid"]]
    if primary.name == "mexc":
        return [VENUES["binance"], VENUES["bybit"], VENUES["okx"]]
    if primary.name == "okx":
        return [VENUES["binance"], VENUES["bybit"], VENUES["mexc"]]
    if primary.name == "okx_swap":
        return [VENUES["binance_futures"], VENUES["bybit_futures"], VENUES["hyperliquid"]]
    if primary.name == "coinbase":
        return [VENUES["kraken"], VENUES["bitstamp"]]
    if primary.name == "kraken":
        return [VENUES["coinbase"], VENUES["bitstamp"]]
    if primary.name == "bitstamp":
        return [VENUES["coinbase"], VENUES["kraken"]]
    if primary.name == "deribit":
        return [VENUES["binance_futures"], VENUES["bybit_futures"]]
    if primary.name == "hyperliquid":
        return [VENUES["binance_futures"], VENUES["bybit_futures"]]
    if primary.name == "kucoin":
        return [VENUES["binance"], VENUES["bybit"], VENUES["mexc"]]
    return []
