"""Timeframe grammar and OHLCV aggregation shared by every feed adapter.

Canonical chart codes follow Vela's grammar: bare numbers are minutes, ``S``
seconds, ``H`` hours, ``D`` days, ``W`` weeks, ``M`` months, and lowercase
``m`` minutes.  The twelve standard chart intervals are exposed separately for
provider metadata and UI pickers.
"""

from __future__ import annotations

import math
import re
from datetime import date, datetime, timedelta, timezone
from typing import Any, Iterable
from zoneinfo import ZoneInfo

STANDARD_TIMEFRAMES: tuple[str, ...] = (
    "1", "3", "5", "15", "30", "60", "120", "240", "720", "D", "W", "M",
)

_TF_RE = re.compile(r"^(\d*)([A-Za-z]*)$")
_UNIT_SECONDS = {
    "S": 1,
    "s": 1,
    "H": 3600,
    "h": 3600,
    "D": 86400,
    "d": 86400,
    "W": 604800,
    "w": 604800,
}


def parse_timeframe(raw: str) -> tuple[int, str]:
    """Return ``(count, unit)`` for a Vela-style timeframe string.

    Units are normalized to ``S``, ``T``, ``H``, ``D``, ``W``, ``M`` (months),
    or ``m`` (minutes).  Raises ``ValueError`` for malformed or zero values.
    """
    text = str(raw or "").strip()
    if not text:
        raise ValueError("timeframe is required")
    match = _TF_RE.fullmatch(text)
    if not match:
        raise ValueError(f"invalid timeframe: {raw!r}")
    count_text, unit_text = match.groups()
    count = int(count_text) if count_text else 1
    if count <= 0:
        raise ValueError(f"timeframe count must be positive: {raw!r}")
    if count > 100_000:
        raise ValueError(f"timeframe is too large: {raw!r}")
    if not unit_text:
        return count, "m"
    if unit_text in {"m", "min", "mins", "minute", "minutes"}:
        return count, "m"
    if unit_text in {"M", "mo", "mos", "month", "months"}:
        return count, "M"
    if unit_text in {"T", "t", "tick", "ticks"}:
        return count, "T"
    if unit_text in _UNIT_SECONDS:
        return count, unit_text.upper()
    raise ValueError(f"unsupported timeframe unit: {raw!r}")


def normalize_timeframe(raw: str) -> str:
    """Canonicalize a timeframe into Vela's compact form."""
    count, unit = parse_timeframe(raw)
    if unit == "m":
        return str(count)
    if unit == "H":
        return str(count * 60)
    if unit == "S":
        return f"{count}S"
    if unit == "T":
        return f"{count}T"
    if unit == "D":
        return "D" if count == 1 else f"{count}D"
    if unit == "W":
        return "W" if count == 1 else f"{count}W"
    if unit == "M":
        return "M" if count == 1 else f"{count}M"
    raise ValueError(f"unsupported timeframe: {raw!r}")


def timeframe_seconds(raw: str) -> int | None:
    """Fixed duration in seconds, or ``None`` for calendar months/ticks."""
    count, unit = parse_timeframe(raw)
    if unit == "m":
        return count * 60
    if unit == "H":
        return count * 3600
    if unit == "S":
        return count
    if unit == "D":
        return count * 86400
    if unit == "W":
        return count * 7 * 86400
    return None


def timeframe_ms(raw: str) -> int | None:
    seconds = timeframe_seconds(raw)
    return None if seconds is None else seconds * 1000


def is_intraday(raw: str) -> bool:
    seconds = timeframe_seconds(raw)
    return seconds is not None and seconds < 86400


def _zone(name: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(name or "UTC")
    except Exception:  # noqa: BLE001 - unknown zone falls back to UTC
        return ZoneInfo("UTC")


def _day_start_ms(ts_ms: int, tz: ZoneInfo) -> int:
    local = datetime.fromtimestamp(ts_ms / 1000.0, tz=timezone.utc).astimezone(tz)
    start = datetime(local.year, local.month, local.day, tzinfo=tz)
    return int(start.timestamp() * 1000)


_SESSION_OPEN_RE = re.compile(r"^(\d{2})(\d{2})-")


def _session_open_offset_ms(ts_ms: int, day_start: int, tz: ZoneInfo, session: str) -> int:
    match = _SESSION_OPEN_RE.match(session or "")
    if match is None:
        return 0
    hour, minute = int(match.group(1)), int(match.group(2))
    if hour > 23 or minute > 59:
        return 0
    local = datetime.fromtimestamp(ts_ms / 1000.0, tz=timezone.utc).astimezone(tz)
    try:
        open_dt = datetime(local.year, local.month, local.day, hour, minute, tzinfo=tz)
        return int(open_dt.timestamp() * 1000) - day_start
    except Exception:  # noqa: BLE001 - invalid local time falls back to midnight
        return 0


def _utc_midnight_ms(day: date) -> int:
    return int(datetime(day.year, day.month, day.day, tzinfo=timezone.utc).timestamp() * 1000)


def _month_start_ms(year: int, month: int) -> int:
    return int(datetime(year, month, 1, tzinfo=timezone.utc).timestamp() * 1000)


def _bucket_key(
    ts_ms: int,
    target_seconds: int | None,
    target_months: int | None,
    tz: ZoneInfo,
    session: str,
    date_index: dict[date, int],
) -> tuple[Any, int]:
    """Return ``(group_key, bucket_start_ms)`` for one source bar."""
    local = datetime.fromtimestamp(ts_ms / 1000.0, tz=timezone.utc).astimezone(tz)
    day = local.date()
    if target_months is not None:
        month_index = local.year * 12 + (local.month - 1)
        bucket = month_index // target_months
        year, month0 = divmod(bucket * target_months, 12)
        return ("M", bucket), _month_start_ms(year, month0 + 1)
    assert target_seconds is not None
    if target_seconds < 86400:
        day_start = _day_start_ms(ts_ms, tz)
        open_offset = _session_open_offset_ms(ts_ms, day_start, tz, session)
        target_ms = target_seconds * 1000
        offset = math.floor((ts_ms - day_start - open_offset) / target_ms)
        bucket_start = day_start + open_offset + offset * target_ms
        return ("I", bucket_start), bucket_start
    days = max(1, target_seconds // 86400)
    if days == 1:
        return ("D", day), _utc_midnight_ms(day)
    if days % 7 == 0:
        weeks = days // 7
        monday = day - timedelta(days=day.weekday())
        epoch_monday = date(1970, 1, 5)
        week_index = (monday - epoch_monday).days // 7
        bucket = week_index // weeks
        start = epoch_monday + timedelta(days=bucket * weeks * 7)
        return ("W", bucket), _utc_midnight_ms(start)
    if session == "24x7":
        epoch = date(1970, 1, 1)
        bucket = (day - epoch).days // days
        start = epoch + timedelta(days=bucket * days)
        return ("D", bucket), _utc_midnight_ms(start)
    index = date_index.get(day)
    if index is None:
        return ("D", day), _utc_midnight_ms(day)
    bucket = index // days
    return ("D", bucket), _utc_midnight_ms(day)


def aggregate_bars(
    bars: Iterable[dict[str, Any]],
    target_timeframe: str,
    *,
    timezone_name: str = "UTC",
    session: str = "24x7",
    now_ms: int | None = None,
) -> list[dict[str, Any]]:
    """Aggregate ascending OHLCV bars into a coarser timeframe.

    Input bars use millisecond timestamps.  The output keeps the first open,
    highest high, lowest low, last close, and summed volume per bucket.  Bars
    finer than the target are returned unchanged (no synthetic upsampling).
    """
    target = normalize_timeframe(target_timeframe)
    count, unit = parse_timeframe(target)
    if unit == "T":
        raise ValueError("tick timeframes cannot be aggregated from OHLCV bars")
    target_seconds = timeframe_seconds(target)
    target_months = count if unit == "M" else None
    tz = _zone(timezone_name)
    source = sorted(
        (bar for bar in bars if isinstance(bar, dict) and isinstance(bar.get("time"), (int, float))),
        key=lambda bar: bar["time"],
    )
    if not source:
        return []
    if target_seconds is not None and target_seconds < 86400:
        # No-op when the source is already at or below the target cadence.
        pass
    date_index: dict[date, int] = {}
    if session != "24x7" and target_seconds is not None and target_seconds >= 2 * 86400:
        unique_days = sorted(
            {
                datetime.fromtimestamp(bar["time"] / 1000.0, tz=timezone.utc).astimezone(tz).date()
                for bar in source
            }
        )
        date_index = {day: index for index, day in enumerate(unique_days)}

    grouped: dict[Any, dict[str, Any]] = {}
    order: list[Any] = []
    for bar in source:
        ts_ms = int(bar["time"])
        key, bucket_start = _bucket_key(
            ts_ms, target_seconds, target_months, tz, session, date_index
        )
        try:
            open_ = float(bar["open"])
            high = float(bar["high"])
            low = float(bar["low"])
            close = float(bar["close"])
        except (KeyError, TypeError, ValueError):
            continue
        if not all(math.isfinite(v) for v in (open_, high, low, close)):
            continue
        try:
            volume = float(bar.get("volume") or 0.0)
            if not math.isfinite(volume):
                volume = 0.0
        except (TypeError, ValueError):
            volume = 0.0
        current = grouped.get(key)
        if current is None:
            current = {
                "time": bucket_start,
                "open": open_,
                "high": high,
                "low": low,
                "close": close,
                "volume": volume,
                "closed": bool(bar.get("closed", True)),
            }
            grouped[key] = current
            order.append(key)
        else:
            current["high"] = max(current["high"], high)
            current["low"] = min(current["low"], low)
            current["close"] = close
            current["volume"] += volume
            current["closed"] = bool(bar.get("closed", True))
    result = [grouped[key] for key in order]
    if target_seconds is not None and now_ms is not None:
        for bar in result:
            bar["closed"] = bool(bar.get("closed", True)) and (
                bar["time"] + target_seconds * 1000 <= now_ms
            )
    return result


def base_timeframe_for(target: str, supported: Iterable[str]) -> str | None:
    """Pick the coarsest supported timeframe that divides *target* evenly.

    Returns ``None`` when no supported interval divides the target evenly.
    """
    target_norm = normalize_timeframe(target)
    target_seconds = timeframe_seconds(target_norm)
    target_count, target_unit = parse_timeframe(target_norm)
    candidates: list[tuple[int, str]] = []
    for raw in supported:
        try:
            norm = normalize_timeframe(raw)
            seconds = timeframe_seconds(norm)
        except ValueError:
            continue
        if seconds is None:
            if target_unit == "M" and norm == "M":
                candidates.append((31 * 86400, norm))
            continue
        if target_seconds is not None and target_seconds % seconds == 0:
            candidates.append((seconds, norm))
        elif target_unit == "M" and norm == "M":
            candidates.append((31 * 86400, norm))
    if not candidates:
        return None
    candidates.sort(key=lambda item: item[0], reverse=True)
    return candidates[0][1]
