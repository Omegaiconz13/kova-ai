"""Instrument metadata and OHLCV normalization for the unified feed."""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Any, Iterable

from .timeframes import STANDARD_TIMEFRAMES, normalize_timeframe, timeframe_ms


@dataclass(frozen=True)
class Instrument:
    """One tradable or quotable symbol across venues and asset classes."""

    symbol: str
    venue: str
    venue_symbol: str
    asset_class: str
    quote_currency: str = "USD"
    contract_unit: float = 1.0
    price_type: str = "last"
    timezone: str = "UTC"
    session: str = "24x7"
    session_extended: str | None = None
    session_all: str | None = None
    delay_minutes: int = 0
    timeframes: tuple[str, ...] = STANDARD_TIMEFRAMES
    volume: bool = True
    ohlc: bool = True
    description: str = ""
    prefix: str = ""
    market: str = ""
    logo_key: str = ""
    exchange: str = ""
    currency: str = "USD"
    pricescale: int = 100
    mintick: float = 0.01
    extra: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        payload = asdict(self)
        payload["timeframes"] = list(self.timeframes)
        return payload

    def vela_symbol_info(self) -> dict[str, Any]:
        """Shape consumed by the frontend Vela provider."""
        return {
            "ticker": self.symbol,
            "tickerid": self.symbol,
            "description": self.description or self.symbol,
            "type": self.asset_class,
            "exchange": self.exchange or self.venue,
            "mintick": self.mintick,
            "pricescale": self.pricescale,
            "timezone": self.timezone,
            "session": self.session,
            "session_extended": self.session_extended,
            "session_all": self.session_all,
            "timeframes": {
                "finest": self.timeframes[0] if self.timeframes else "1",
                "default": "D" if "D" in self.timeframes else (self.timeframes[0] if self.timeframes else "1"),
                "list": list(self.timeframes),
            },
            "volume": self.volume,
            "ohlc": self.ohlc,
            "currency": self.currency or self.quote_currency,
            "prefix": self.prefix,
            "market": self.market or self.asset_class,
            "delayMinutes": self.delay_minutes,
            "contractUnit": self.contract_unit,
            "priceType": self.price_type,
            "venue": self.venue,
            "venueSymbol": self.venue_symbol,
            "logoKey": self.logo_key or self.symbol,
        }


def to_decimal(value: Any) -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = Decimal(str(value).strip())
    except (InvalidOperation, ValueError, AttributeError):
        return None
    return number if number.is_finite() else None


def to_float(value: Any) -> float | None:
    number = to_decimal(value)
    return None if number is None else float(number)


def to_ms(value: Any) -> int | None:
    """Normalize epoch seconds, milliseconds, or ISO strings to milliseconds."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        number = float(value)
        if not math.isfinite(number):
            return None
        return int(number * 1000) if abs(number) < 1e11 else int(number)
    text = str(value).strip()
    if not text:
        return None
    try:
        number = float(text)
    except ValueError:
        try:
            parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        except ValueError:
            return None
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return int(parsed.timestamp() * 1000)
    if not math.isfinite(number):
        return None
    return int(number * 1000) if abs(number) < 1e11 else int(number)


def normalize_bars(
    rows: Iterable[dict[str, Any]],
    *,
    time_key: str = "time",
    interval_ms: int | None = None,
    now_ms: int | None = None,
    closed_only: bool = False,
    limit: int | None = None,
    start_ms: int | None = None,
    end_ms: int | None = None,
) -> list[dict[str, Any]]:
    """Validate, sort, dedupe, and window raw OHLCV rows.

    Rows may carry timestamps in seconds, milliseconds, or ISO strings.  Invalid
    or non-finite OHLC rows are dropped rather than fabricated.
    """
    by_time: dict[int, dict[str, Any]] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        ts = to_ms(row.get(time_key, row.get("timestamp", row.get("date"))))
        if ts is None:
            continue
        open_ = to_float(row.get("open"))
        high = to_float(row.get("high"))
        low = to_float(row.get("low"))
        close = to_float(row.get("close"))
        if None in (open_, high, low, close):
            continue
        assert open_ is not None and high is not None and low is not None and close is not None
        if not all(math.isfinite(v) for v in (open_, high, low, close)):
            continue
        high = max(high, open_, close)
        low = min(low, open_, close)
        volume = to_float(row.get("volume")) or 0.0
        if not math.isfinite(volume):
            volume = 0.0
        bar: dict[str, Any] = {
            "time": ts,
            "open": open_,
            "high": high,
            "low": low,
            "close": close,
            "volume": volume,
        }
        if "closed" in row:
            bar["closed"] = bool(row["closed"])
        elif interval_ms is not None and now_ms is not None:
            bar["closed"] = ts + interval_ms <= now_ms
        else:
            bar["closed"] = True
        if start_ms is not None and ts < start_ms:
            continue
        if end_ms is not None and ts > end_ms:
            continue
        by_time[ts] = bar
    bars = [by_time[key] for key in sorted(by_time)]
    if closed_only:
        bars = [bar for bar in bars if bar.get("closed", True)]
    if limit is not None and limit > 0:
        bars = bars[-limit:]
    return bars


def timeframe_interval_ms(timeframe: str) -> int | None:
    try:
        return timeframe_ms(normalize_timeframe(timeframe))
    except ValueError:
        return None
