"""Bar-by-bar runtime for translated Quant Trading Vault Pine strategies.

Generated ``signal_engine.py`` files embed a compact Pine AST and call
:func:`run_pine_program`. This module interprets that AST with Pine's series
semantics (history ``[n]``, ``var`` state, ``ta.*`` indicators, strategy
order simulation) and returns one target-position series per symbol for the
kova-ai backtest engine.

The runtime is pure Python (plus pandas for the returned Series) and performs
no I/O, no network access, and no randomness. Approximations relative to
TradingView are documented in ``agent/src/skills/quant-vault/SKILL.md``:
orders fill at the next bar open (the backtest engine's convention), stop and
limit exits are evaluated against each bar's high/low and execute at the next
bar open, and ``strategy.exit(loss=..., profit=...)`` uses a 0.01 tick size.
"""

from __future__ import annotations

import datetime as _dt
import math
from typing import Any

import pandas as pd


class _Na:
    """Singleton representing Pine's ``na``."""

    __slots__ = ()

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return "na"

    def __bool__(self) -> bool:
        return False


NA = _Na()
UNSET = object()


def is_na(value: Any) -> bool:
    """Return True for Pine ``na``, Python ``None``, or NaN."""
    if value is NA or value is None:
        return True
    if isinstance(value, float) and math.isnan(value):
        return True
    return False


def to_bool(value: Any) -> bool:
    """Coerce a Pine value to a condition boolean (``na`` is false)."""
    if is_na(value):
        return False
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    if isinstance(value, str):
        return bool(value)
    return bool(value)


def to_num(value: Any) -> float:
    """Coerce a Pine value to a float (``na`` becomes NaN)."""
    if is_na(value):
        return float("nan")
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)):
        return float(value)
    try:
        return float(value)
    except (TypeError, ValueError):
        return float("nan")


def _int_arg(value: Any, default: int = 0) -> int:
    number = to_num(value)
    if not math.isfinite(number):
        return default
    return int(number)


def _num_or_na(value: Any) -> Any:
    if is_na(value):
        return NA
    if isinstance(value, bool):
        return 1 if value else 0
    if isinstance(value, (int, float)):
        return value
    return value


def _clean(value: Any) -> Any:
    if isinstance(value, float) and math.isnan(value):
        return NA
    return value


_CALENDAR_SERIES = frozenset(
    {"year", "month", "dayofmonth", "hour", "minute", "second", "dayofweek", "weekofyear"}
)


def _tr_at(bars: dict[str, list[float]], index: int) -> float:
    high = bars["high"][index]
    low = bars["low"][index]
    if index <= 0:
        return high - low
    prev_close = bars["close"][index - 1]
    return max(high - low, abs(high - prev_close), abs(low - prev_close))


def _calendar_at(bars: dict[str, list[float]], index: int, name: str) -> int:
    millis = bars["time"][index]
    dt = _dt.datetime.fromtimestamp(millis / 1000.0, tz=_dt.timezone.utc)
    if name == "year":
        return dt.year
    if name == "month":
        return dt.month
    if name == "dayofmonth":
        return dt.day
    if name == "hour":
        return dt.hour
    if name == "minute":
        return dt.minute
    if name == "second":
        return dt.second
    if name == "dayofweek":
        return (dt.weekday() + 1) % 7 + 1
    return dt.isocalendar()[1]


# ---------------------------------------------------------------------------
# Variable storage
# ---------------------------------------------------------------------------


class _Var:
    __slots__ = ("hist", "is_var", "initialized")

    def __init__(self, bar: int, is_var: bool = False) -> None:
        self.hist: list[Any] = [NA] * bar
        self.is_var = is_var
        self.initialized = False

    def ensure(self, bar: int) -> None:
        while len(self.hist) <= bar:
            self.hist.append(UNSET)

    def read(self, bar: int) -> Any:
        if bar < len(self.hist):
            value = self.hist[bar]
            if value is not UNSET:
                return value
        if bar > 0 and bar - 1 < len(self.hist):
            value = self.hist[bar - 1]
            if value is not UNSET:
                return value
        return NA

    def read_history(self, bar: int, offset: int) -> Any:
        index = bar - offset
        if 0 <= index < len(self.hist):
            value = self.hist[index]
            if value is not UNSET:
                return value
        return NA

    def write(self, bar: int, value: Any) -> None:
        self.ensure(bar)
        self.hist[bar] = value


class _Scope:
    __slots__ = ("vars", "parent", "persistent_vars")

    def __init__(self, parent: _Scope | None = None, persistent_vars: dict[str, _Var] | None = None) -> None:
        self.vars: dict[str, _Var] = {}
        self.parent = parent
        self.persistent_vars = persistent_vars


# ---------------------------------------------------------------------------
# Strategy state
# ---------------------------------------------------------------------------


class _StrategyState:
    def __init__(self, initial_capital: float = 100000.0, pyramiding: int = 0) -> None:
        self.initial_capital = float(initial_capital)
        self.pyramiding = int(pyramiding or 0)
        self.position = 0.0  # signed units held during the current bar
        self.target = 0.0  # signed units requested for the next bar
        self.open_entries: dict[str, dict[str, Any]] = {}
        self.pending_entries: dict[str, dict[str, Any]] = {}
        self.pending_exits: dict[str, dict[str, Any]] = {}
        self.pending_closes: list[dict[str, Any]] = []
        self.entry_price = float("nan")
        self.trail_high = float("nan")
        self.trail_low = float("nan")
        self.equity = self.initial_capital
        self.peak_equity = self.initial_capital
        self.cash = self.initial_capital
        self.realized = 0.0
        self.closed_trades = 0
        self.closed_trades_log: list[dict[str, Any]] = []
        self.allow_entry_in = "all"
        self.wins = 0
        self.losses = 0
        self.even = 0
        self.gross_profit = 0.0
        self.gross_loss = 0.0
        self.prev_close: float | None = None
        self.mintick = 0.01

    def reset_position(self) -> None:
        self.position = 0.0
        self.target = 0.0
        self.open_entries.clear()
        self.pending_exits.clear()
        self.pending_closes.clear()
        self.entry_price = float("nan")
        self.trail_high = float("nan")
        self.trail_low = float("nan")

    def _entry_snapshot(self) -> tuple[str | None, dict[str, Any]]:
        if self.open_entries:
            entry_id, record = next(iter(self.open_entries.items()))
            return entry_id, record
        return None, {"price": self.entry_price, "time": None, "bar": None, "dir": 1.0 if self.position >= 0 else -1.0, "qty": abs(self.position)}

    def _record_closed_trade(
        self,
        entry_id: str | None,
        entry: dict[str, Any],
        exit_price: float,
        bar_index: int | None,
        bar_time: int | None,
        pnl: float,
        size: float,
    ) -> None:
        self.closed_trades_log.append(
            {
                "entry_id": entry_id,
                "exit_id": entry_id,
                "entry_price": entry.get("price"),
                "exit_price": exit_price,
                "entry_time": entry.get("time"),
                "exit_time": bar_time,
                "entry_bar_index": entry.get("bar"),
                "exit_bar_index": bar_index,
                "profit": pnl,
                "size": size,
            }
        )

    def close_position(
        self,
        price: float,
        bar_index: int | None = None,
        bar_time: int | None = None,
    ) -> None:
        if self.position == 0.0 or not math.isfinite(self.entry_price) or self.entry_price <= 0:
            self.reset_position()
            return
        direction = 1.0 if self.position > 0 else -1.0
        units = abs(self.position)
        pnl_pct = direction * (price / self.entry_price - 1.0) * units
        pnl = self.equity * pnl_pct
        entry_id, entry = self._entry_snapshot()
        self._record_closed_trade(entry_id, entry, price, bar_index, bar_time, pnl, self.position)
        self.realized += pnl
        self.cash = self.initial_capital + self.realized
        self.closed_trades += 1
        if pnl > 0:
            self.wins += 1
            self.gross_profit += pnl
        elif pnl < 0:
            self.losses += 1
            self.gross_loss += pnl
        else:
            self.even += 1
        self.reset_position()

    def open_position(
        self,
        entry_id: str,
        direction: float,
        price: float,
        qty: float | None = None,
        bar_index: int | None = None,
        bar_time: int | None = None,
    ) -> None:
        if direction == 0:
            return
        if self.position != 0.0 and (self.position > 0) != (direction > 0):
            self.close_position(price, bar_index, bar_time)
        record = {
            "dir": direction,
            "qty": qty if qty is not None else 1.0,
            "price": price,
            "bar": bar_index,
            "time": bar_time,
        }
        if self.position == 0.0:
            self.position = direction
            self.target = direction
            self.entry_price = price
            self.trail_high = price
            self.trail_low = price
            self.open_entries = {entry_id: record}
        else:
            if entry_id in self.open_entries:
                return
            if self.pyramiding and len(self.open_entries) >= self.pyramiding:
                return
            self.open_entries[entry_id] = record
            # Weighted average entry price across open entries.
            total_qty = sum(float(item["qty"]) for item in self.open_entries.values())
            if total_qty > 0:
                self.entry_price = sum(float(item["price"]) * float(item["qty"]) for item in self.open_entries.values()) / total_qty

    def reduce_position(
        self,
        fraction: float,
        price: float,
        bar_index: int | None = None,
        bar_time: int | None = None,
    ) -> None:
        if self.position == 0.0:
            return
        fraction = max(0.0, min(1.0, fraction))
        if fraction >= 0.999:
            self.close_position(price, bar_index, bar_time)
            return
        direction = 1.0 if self.position > 0 else -1.0
        units = abs(self.position)
        closed_units = units * fraction
        pnl_pct = direction * (price / self.entry_price - 1.0) * closed_units if self.entry_price > 0 else 0.0
        pnl = self.equity * pnl_pct
        entry_id, entry = self._entry_snapshot()
        self._record_closed_trade(
            entry_id, entry, price, bar_index, bar_time, pnl, direction * closed_units
        )
        self.realized += pnl
        self.cash = self.initial_capital + self.realized
        self.closed_trades += 1
        if pnl > 0:
            self.wins += 1
            self.gross_profit += pnl
        elif pnl < 0:
            self.losses += 1
            self.gross_loss += pnl
        else:
            self.even += 1
        remaining = units - closed_units
        if remaining <= 1e-9:
            self.reset_position()
        else:
            self.position = direction * remaining
            self.target = self.position


# ---------------------------------------------------------------------------
# Indicator helpers
# ---------------------------------------------------------------------------


def _buf(state: dict[str, Any], key: str, value: Any, maxlen: int) -> list[Any]:
    buf = state.get(key)
    if buf is None:
        buf = []
        state[key] = buf
    buf.append(value)
    if len(buf) > maxlen:
        del buf[: len(buf) - maxlen]
    return buf


def _window(state: dict[str, Any], key: str, value: Any, length: int) -> list[Any] | None:
    """Append *value* and return the last *length* values, or None if short."""
    if length <= 0:
        return None
    buf = _buf(state, key, value, max(length, 1))
    if len(buf) < length:
        return None
    return buf[-length:]


def _sma(state: dict[str, Any], key: str, src: Any, length: int) -> Any:
    if is_na(src) or length <= 0:
        return NA
    window = _window(state, key, float(src), length)
    if window is None:
        return NA
    return sum(window) / length


def _ema(state: dict[str, Any], key: str, src: Any, length: int) -> Any:
    if is_na(src) or length <= 0:
        return NA
    alpha = 2.0 / (length + 1.0)
    prev = state.get(key)
    if prev is None or is_na(prev):
        value = float(src)
    else:
        value = alpha * float(src) + (1.0 - alpha) * float(prev)
    state[key] = value
    return value


def _rma(state: dict[str, Any], key: str, src: Any, length: int) -> Any:
    if is_na(src) or length <= 0:
        return NA
    alpha = 1.0 / length
    prev = state.get(key)
    if prev is None or is_na(prev):
        window = _window(state, key + "_seed", float(src), length)
        if window is None:
            return NA
        value = sum(window) / length
    else:
        value = alpha * float(src) + (1.0 - alpha) * float(prev)
    state[key] = value
    return value


def _wma(state: dict[str, Any], key: str, src: Any, length: int) -> Any:
    if is_na(src) or length <= 0:
        return NA
    window = _window(state, key, float(src), length)
    if window is None:
        return NA
    total_weight = length * (length + 1) / 2.0
    weighted = sum((index + 1) * value for index, value in enumerate(window))
    return weighted / total_weight


def _stdev_window(window: list[float]) -> float:
    mean = sum(window) / len(window)
    variance = sum((value - mean) ** 2 for value in window) / len(window)
    return math.sqrt(variance)


def _dev_window(window: list[float]) -> float:
    mean = sum(window) / len(window)
    return sum(abs(value - mean) for value in window) / len(window)


def _percentile(sorted_values: list[float], pct: float, *, linear: bool) -> float:
    if not sorted_values:
        return float("nan")
    pct = max(0.0, min(100.0, pct))
    if linear:
        rank = (pct / 100.0) * (len(sorted_values) - 1)
        low = int(math.floor(rank))
        high = int(math.ceil(rank))
        if low == high:
            return sorted_values[low]
        weight = rank - low
        return sorted_values[low] * (1 - weight) + sorted_values[high] * weight
    index = int(math.ceil((pct / 100.0) * len(sorted_values))) - 1
    index = max(0, min(len(sorted_values) - 1, index))
    return sorted_values[index]


# ---------------------------------------------------------------------------
# Interpreter
# ---------------------------------------------------------------------------


class _Interpreter:
    def __init__(
        self,
        program: dict[str, Any],
        bars: dict[str, list[float]],
        symbol: str,
        params: dict[str, Any] | None,
        timeframe: dict[str, Any],
    ) -> None:
        self.program = program
        self.bars = bars
        self.symbol = symbol
        self.n_bars = len(bars["close"])
        self.params = dict(params or {})
        self.timeframe = timeframe
        self.bar = 0
        self.call_path: tuple[int, ...] = ()
        self.ta_state: dict[tuple[int, ...], dict[str, Any]] = {}
        self.node_hist: dict[int, dict[int, Any]] = {}
        self.history_nodes: set[int] = set(program.get("history_nodes") or [])
        self.inputs_by_id: dict[int, dict[str, Any]] = {
            int(spec["id"]): spec for spec in program.get("inputs") or []
        }
        self.input_values: dict[int, Any] = {}
        self.functions: dict[str, dict[str, Any]] = program.get("functions") or {}
        self.global_scope = _Scope()
        self.scopes: list[_Scope] = [self.global_scope]
        self.all_vars: list[_Var] = []
        self.func_var_store: dict[tuple[int, ...], dict[str, _Var]] = {}
        self.signals: list[float] = []
        decl = program.get("decl") or {}
        self.strategy = _StrategyState(
            initial_capital=float(decl.get("initial_capital") or 100000.0),
            pyramiding=int(decl.get("pyramiding") or 0),
        )
        self.warnings: list[str] = []
        self._loop_guard = 0

    # ------------------------------------------------------------- bar access
    def _bar_value(self, name: str) -> Any:
        if name == "open":
            return self.bars["open"][self.bar]
        if name == "high":
            return self.bars["high"][self.bar]
        if name == "low":
            return self.bars["low"][self.bar]
        if name == "close":
            return self.bars["close"][self.bar]
        if name == "volume":
            return self.bars["volume"][self.bar]
        if name == "hl2":
            return (self.bars["high"][self.bar] + self.bars["low"][self.bar]) / 2.0
        if name == "hlc3":
            return (self.bars["high"][self.bar] + self.bars["low"][self.bar] + self.bars["close"][self.bar]) / 3.0
        if name == "ohlc4":
            return (
                self.bars["open"][self.bar]
                + self.bars["high"][self.bar]
                + self.bars["low"][self.bar]
                + self.bars["close"][self.bar]
            ) / 4.0
        if name == "hlcc4":
            return (
                self.bars["high"][self.bar]
                + self.bars["low"][self.bar]
                + 2.0 * self.bars["close"][self.bar]
            ) / 4.0
        if name in _CALENDAR_SERIES:
            return _calendar_at(self.bars, self.bar, name)
        if name == "tr":
            return _tr_at(self.bars, self.bar)
        if name == "time":
            return self.bars["time"][self.bar]
        if name == "time_close":
            if self.bar + 1 < self.n_bars:
                return self.bars["time"][self.bar + 1]
            return self.bars["time"][self.bar] + int(self.timeframe["seconds"] * 1000)
        if name == "timenow":
            return self.bars["time"][-1] if self.n_bars else 0
        if name == "bar_index":
            return self.bar
        if name == "last_bar_index":
            return self.n_bars - 1
        if name == "syminfo.tickerid":
            return self.symbol
        if name == "syminfo.ticker":
            return self.symbol.split("-")[0] if "-" in self.symbol else self.symbol
        if name == "syminfo.mintick":
            return self.strategy.mintick
        if name == "syminfo.currency":
            return "USDT" if "-" in self.symbol else "USD"
        if name == "syminfo.basecurrency":
            return self.symbol.split("-")[0] if "-" in self.symbol else self.symbol
        if name == "syminfo.pointvalue":
            return 1.0
        if name == "syminfo.timezone":
            return "UTC"
        if name == "syminfo.type":
            return "crypto" if "-" in self.symbol else "stock"
        if name == "syminfo.root":
            return self.symbol
        if name == "syminfo.minmove":
            return 1
        if name == "syminfo.pricescale":
            return 100
        if name == "timeframe.period":
            return self.timeframe["period"]
        if name == "timeframe.multiplier":
            return self.timeframe["multiplier"]
        if name == "timeframe.isintraday":
            return self.timeframe["isintraday"]
        if name == "timeframe.isdaily":
            return self.timeframe["isdaily"]
        if name == "timeframe.isweekly":
            return self.timeframe["isweekly"]
        if name == "timeframe.ismonthly":
            return self.timeframe["ismonthly"]
        if name == "timeframe.isminutes":
            return self.timeframe["isintraday"]
        if name == "timeframe.isseconds":
            return False
        if name == "timeframe.isdwm":
            return self.timeframe["isdwm"]
        if name == "timeframe.in_seconds":
            return self.timeframe["seconds"]
        if name == "barstate.isconfirmed":
            return True
        if name == "barstate.isfirst":
            return self.bar == 0
        if name == "barstate.islast":
            return self.bar == self.n_bars - 1
        if name == "barstate.isnew":
            return True
        if name == "barstate.isrealtime":
            return False
        if name == "barstate.ishistory":
            return True
        if name == "barstate.islastconfirmedhistory":
            return self.bar == self.n_bars - 1
        if name == "strategy.position_size":
            return self.strategy.position
        if name == "strategy.position_avg_price":
            if self.strategy.position == 0.0 or not math.isfinite(self.strategy.entry_price):
                return NA
            return self.strategy.entry_price
        if name == "strategy.opentrades":
            return len(self.strategy.open_entries) if self.strategy.position != 0.0 else 0
        if name == "strategy.closedtrades":
            return self.strategy.closed_trades
        if name == "strategy.wintrades":
            return self.strategy.wins
        if name == "strategy.losstrades":
            return self.strategy.losses
        if name == "strategy.eventrades":
            return self.strategy.even
        if name == "strategy.grossprofit":
            return self.strategy.gross_profit
        if name == "strategy.grossloss":
            return self.strategy.gross_loss
        if name == "strategy.netprofit":
            return self.strategy.realized
        if name == "strategy.openprofit":
            return self.strategy.equity - self.strategy.cash
        if name == "strategy.equity":
            return self.strategy.equity
        if name == "strategy.cash":
            return self.strategy.cash
        if name == "strategy.initial_capital":
            return self.strategy.initial_capital
        if name == "strategy.direction":
            if self.strategy.position > 0:
                return 1
            if self.strategy.position < 0:
                return -1
            return 0
        if name == "strategy.market_position":
            if self.strategy.position > 0:
                return "long"
            if self.strategy.position < 0:
                return "short"
            return "flat"
        if name == "strategy.max_drawdown":
            if self.strategy.peak_equity <= 0:
                return 0.0
            return (self.strategy.peak_equity - self.strategy.equity) / self.strategy.peak_equity * 100.0
        if name == "strategy.long":
            return 1
        if name == "strategy.short":
            return -1
        if name == "strategy.flat":
            return 0
        if name == "strategy.percent_of_equity":
            return "percent_of_equity"
        if name == "strategy.fixed":
            return "fixed"
        if name == "strategy.cash_qty":
            return "cash"
        if name == "strategy.commission.percent":
            return "percent"
        if name == "strategy.commission.cash_per_contract":
            return "cash_per_contract"
        if name == "strategy.commission.cash_per_order":
            return "cash_per_order"
        if name == "dayofweek.sunday":
            return 1
        if name == "dayofweek.monday":
            return 2
        if name == "dayofweek.tuesday":
            return 3
        if name == "dayofweek.wednesday":
            return 4
        if name == "dayofweek.thursday":
            return 5
        if name == "dayofweek.friday":
            return 6
        if name == "dayofweek.saturday":
            return 7
        if name == "math.pi":
            return math.pi
        if name == "math.phi":
            return (1 + math.sqrt(5)) / 2
        if name == "math.rphi":
            return (1 - math.sqrt(5)) / 2
        if name == "math.e":
            return math.e
        if name.startswith("color."):
            return name.split(".", 1)[1]
        if name.startswith("currency."):
            return name.split(".", 1)[1]
        if name.startswith("location."):
            return name.split(".", 1)[1]
        if name.startswith("shape."):
            return name.split(".", 1)[1]
        if name.startswith("size."):
            return name.split(".", 1)[1]
        if name.startswith("plot."):
            return name.split(".", 1)[1]
        if name.startswith("hline."):
            return name.split(".", 1)[1]
        if name.startswith("display."):
            return name.split(".", 1)[1]
        if name.startswith("format."):
            return name.split(".", 1)[1]
        if name.startswith("text."):
            return name.split(".", 1)[1]
        if name.startswith("position."):
            return name.split(".", 1)[1]
        if name.startswith("xloc."):
            return name.split(".", 1)[1]
        if name.startswith("yloc."):
            return name.split(".", 1)[1]
        if name.startswith("extend."):
            return name.split(".", 1)[1]
        if name.startswith("scale."):
            return name.split(".", 1)[1]
        if name.startswith("font."):
            return name.split(".", 1)[1]
        if name.startswith("order."):
            return name.split(".", 1)[1]
        if name.startswith("alert."):
            return name.split(".", 1)[1]
        if name.startswith("barmerge."):
            return name.split(".", 1)[1]
        if name.startswith("session."):
            return name.split(".", 1)[1]
        if name.startswith("adjustment."):
            return name.split(".", 1)[1]
        if name.startswith("dividends."):
            return name.split(".", 1)[1]
        if name.startswith("earnings."):
            return name.split(".", 1)[1]
        if name.startswith("splits."):
            return name.split(".", 1)[1]
        if name.startswith("backadjustment."):
            return name.split(".", 1)[1]
        if name.startswith("strategy.direction."):
            return name.split(".", 1)[1]
        if name.startswith("strategy.oca."):
            return name.split(".", 1)[1]
        if name.startswith("strategy.risk."):
            return name.split(".", 1)[1]
        return NA

    def _builtin_history(self, name: str, offset: int) -> Any:
        if name in ("hl2", "hlc3", "ohlc4", "hlcc4"):
            index = self.bar - offset
            if index < 0 or index >= self.n_bars:
                return NA
            if name == "hl2":
                return (self.bars["high"][index] + self.bars["low"][index]) / 2.0
            if name == "hlc3":
                return (self.bars["high"][index] + self.bars["low"][index] + self.bars["close"][index]) / 3.0
            if name == "ohlc4":
                return (
                    self.bars["open"][index]
                    + self.bars["high"][index]
                    + self.bars["low"][index]
                    + self.bars["close"][index]
                ) / 4.0
            return (
                self.bars["high"][index]
                + self.bars["low"][index]
                + 2.0 * self.bars["close"][index]
            ) / 4.0
        if name in self.bars:
            index = self.bar - offset
            if 0 <= index < self.n_bars:
                return self.bars[name][index]
            return NA
        if name == "bar_index":
            index = self.bar - offset
            return index if index >= 0 else NA
        if name == "time":
            index = self.bar - offset
            if 0 <= index < self.n_bars:
                return self.bars["time"][index]
            return NA
        if name in _CALENDAR_SERIES:
            index = self.bar - offset
            if 0 <= index < self.n_bars:
                return _calendar_at(self.bars, index, name)
            return NA
        if name == "tr":
            index = self.bar - offset
            if 0 <= index < self.n_bars:
                return _tr_at(self.bars, index)
            return NA
        return None

    # ------------------------------------------------------------- variables
    def _find_var(self, name: str) -> _Var | None:
        for scope in reversed(self.scopes):
            var = scope.vars.get(name)
            if var is not None:
                return var
            if scope.persistent_vars is not None:
                var = scope.persistent_vars.get(name)
                if var is not None:
                    return var
        return None

    def _get_var(self, name: str) -> Any:
        var = self._find_var(name)
        if var is not None:
            return var.read(self.bar)
        builtin = self._bar_value(name)
        if builtin is not NA:
            return builtin
        return NA

    def _get_history(self, name: str, offset: int) -> Any:
        if offset < 0:
            return NA
        var = self._find_var(name)
        if var is not None:
            return var.read_history(self.bar, offset)
        builtin = self._builtin_history(name, offset)
        if builtin is not None:
            return builtin
        return NA

    def _find_var_for_write(self, name: str) -> tuple[_Var | None, _Scope]:
        """Find the variable an assignment should write, respecting function scope."""
        for scope in reversed(self.scopes):
            var = scope.vars.get(name)
            if var is not None:
                return var, scope
            if scope.persistent_vars is not None:
                var = scope.persistent_vars.get(name)
                if var is not None:
                    return var, scope
                return None, scope
        return None, self.scopes[-1]

    def _set_var(self, name: str, value: Any, *, is_var: bool, op: str) -> None:
        var, owner = self._find_var_for_write(name)
        if is_var:
            if var is not None and var.is_var:
                if op == "=" and var.initialized:
                    return
                var.write(self.bar, value)
                var.initialized = True
                return
            var = _Var(self.bar, is_var=True)
            var.initialized = True
            if owner.persistent_vars is not None:
                owner.persistent_vars[name] = var
                self.all_vars.append(var)
            else:
                owner.vars[name] = var
                if len(self.scopes) == 1:
                    self.all_vars.append(var)
            var.write(self.bar, value)
            return
        if var is None:
            var = _Var(self.bar, is_var=False)
            if owner.persistent_vars is not None:
                owner.persistent_vars[name] = var
            else:
                owner.vars[name] = var
                if len(self.scopes) == 1:
                    self.all_vars.append(var)
        if op in ("+=", "-=", "*=", "/=", "%="):
            current = var.read(self.bar)
            value = self._binary_op(op[0], current, value)
        var.write(self.bar, value)

    def _fill_histories(self) -> None:
        for var in self.all_vars:
            var.ensure(self.bar)
            if var.hist[self.bar] is UNSET:
                previous = var.hist[self.bar - 1] if self.bar > 0 and var.hist[self.bar - 1] is not UNSET else NA
                var.hist[self.bar] = previous

    # ------------------------------------------------------------ expressions
    def _binary_op(self, op: str, left: Any, right: Any) -> Any:
        if op == "and":
            return to_bool(left) and to_bool(right)
        if op == "or":
            return to_bool(left) or to_bool(right)
        if op in ("==", "!="):
            if is_na(left) or is_na(right):
                return False
            if isinstance(left, str) or isinstance(right, str):
                result = str(left) == str(right)
            else:
                result = to_num(left) == to_num(right)
            return result if op == "==" else not result
        if op in ("<", "<=", ">", ">="):
            if is_na(left) or is_na(right):
                return False
            a, b = to_num(left), to_num(right)
            if op == "<":
                return a < b
            if op == "<=":
                return a <= b
            if op == ">":
                return a > b
            return a >= b
        if is_na(left) or is_na(right):
            return NA
        if op == "+":
            if isinstance(left, str) or isinstance(right, str):
                return str(left) + str(right)
            return _num_or_na(left) + _num_or_na(right)
        a, b = to_num(left), to_num(right)
        if op == "-":
            return a - b
        if op == "*":
            return a * b
        if op == "/":
            if b == 0:
                return NA
            return a / b
        if op == "%":
            if b == 0:
                return NA
            return math.fmod(a, b)
        return NA

    def _dotted(self, node: dict[str, Any]) -> str | None:
        parts: list[str] = []
        current = node
        while current.get("t") == "attr":
            parts.append(str(current["a"]))
            current = current["o"]
        if current.get("t") == "name":
            parts.append(str(current["n"]))
            return ".".join(reversed(parts))
        return None

    def _eval(self, node: dict[str, Any]) -> Any:
        kind = node.get("t")
        if kind == "num":
            return node["v"]
        if kind == "str":
            return node["v"]
        if kind == "bool":
            return node["v"]
        if kind == "na":
            return NA
        if kind == "name":
            return self._get_var(str(node["n"]))
        if kind == "attr":
            dotted = self._dotted(node)
            if dotted is not None:
                return self._bar_value(dotted)
            return NA
        if kind == "index":
            obj = node["o"]
            offset_value = self._eval(node["i"])
            if is_na(offset_value):
                return NA
            try:
                offset = int(offset_value)
            except (TypeError, ValueError):
                return NA
            if obj.get("t") == "name":
                return self._get_history(str(obj["n"]), offset)
            value = self._eval(obj)
            obj_id = obj.get("id")
            if obj_id is not None and obj_id in self.history_nodes:
                self.node_hist.setdefault(obj_id, {})[self.bar] = value
            if offset == 0:
                return value
            hist = self.node_hist.get(obj_id, {}) if obj_id is not None else {}
            return hist.get(self.bar - offset, NA)
        if kind == "call":
            return self._eval_call(node)
        if kind == "bin":
            left = self._eval(node["l"])
            right = self._eval(node["r"])
            return self._binary_op(str(node["op"]), left, right)
        if kind == "un":
            op = node["op"]
            value = self._eval(node["e"])
            if op == "not":
                return not to_bool(value)
            if is_na(value):
                return NA
            if op == "-":
                return -to_num(value)
            return to_num(value)
        if kind == "tern":
            cond = self._eval(node["c"])
            if to_bool(cond):
                return self._eval(node["a"])
            return self._eval(node["b"])
        if kind == "tuple":
            return tuple(self._eval(item) for item in node["e"])
        if kind == "ifexpr":
            cond = self._eval(node["c"])
            branch = node["b"] if to_bool(cond) else node.get("o") or []
            control, value = self._exec_block(branch, want_value=True)
            return value if value is not UNSET else NA
        if kind == "switch":
            return self._eval_switch(node)
        if kind == "for":
            control, value = self._exec_for(node, want_value=True)
            return value if value is not UNSET else NA
        return NA

    def _eval_switch(self, node: dict[str, Any]) -> Any:
        subject = self._eval(node["e"]) if node.get("e") is not None else None
        for case in node.get("cases") or []:
            values = case.get("v")
            matched = False
            if values is None:
                matched = True
            elif subject is None:
                matched = any(to_bool(self._eval(value)) for value in values)
            else:
                for value in values:
                    candidate = self._eval(value)
                    if not is_na(subject) and not is_na(candidate) and self._binary_op("==", subject, candidate):
                        matched = True
                        break
            if matched:
                control, value = self._exec_block(case.get("b") or [], want_value=True)
                return value if value is not UNSET else NA
        return NA

    def _state_key(self, node: dict[str, Any]) -> tuple[int, ...]:
        return self.call_path + (int(node.get("id", 0)),)

    def _eval_call(self, node: dict[str, Any]) -> Any:
        node_id = int(node.get("id", 0))
        if node_id in self.inputs_by_id:
            return self._eval_input(node, self.inputs_by_id[node_id])
        func = node["f"]
        dotted = self._dotted(func)
        if dotted is None:
            if func.get("t") == "name":
                dotted = str(func["n"])
            else:
                return NA
        args = [self._eval(arg) for arg in node.get("a") or []]
        kwargs = {key: self._eval(value) for key, value in (node.get("k") or {}).items()}
        state_key = self._state_key(node)
        state = self.ta_state.setdefault(state_key, {})
        return self._dispatch_call(dotted, args, kwargs, state, node)

    def _eval_input(self, node: dict[str, Any], spec: dict[str, Any]) -> Any:
        spec_id = int(spec["id"])
        name = spec.get("name") or f"input_{spec_id}"
        if name in self.params and self.params[name] is not None:
            value = self.params[name]
        elif spec_id in self.input_values:
            value = self.input_values[spec_id]
        elif "default_expr" in spec and spec["default_expr"] is not None:
            value = self._eval(spec["default_expr"])
            self.input_values[spec_id] = value
        else:
            value = spec.get("default")
        kind = spec.get("kind") or "float"
        if kind == "source":
            if isinstance(value, str):
                return self._get_var(value)
            return value
        if kind == "int":
            if is_na(value):
                return spec.get("default") if not is_na(spec.get("default")) else NA
            try:
                return int(float(value))
            except (TypeError, ValueError):
                return NA
        if kind in ("float", "price"):
            if is_na(value):
                return spec.get("default") if not is_na(spec.get("default")) else NA
            try:
                return float(value)
            except (TypeError, ValueError):
                return NA
        if kind == "bool":
            return to_bool(value)
        if kind in ("string", "timeframe", "session", "symbol", "resolution"):
            return "" if is_na(value) else str(value)
        if kind == "time":
            return value
        return value

    def _dispatch_call(
        self,
        name: str,
        args: list[Any],
        kwargs: dict[str, Any],
        state: dict[str, Any],
        node: dict[str, Any],
    ) -> Any:
        # User-defined functions.
        if name in self.functions:
            return self._call_user_function(name, args, kwargs, node)
        # Input calls not annotated (e.g. nested input in an expression).
        if name == "input" or name.startswith("input."):
            kind = name.split(".", 1)[1] if "." in name else "float"
            default = args[0] if args else kwargs.get("defval", kwargs.get("default", NA))
            if kind == "source":
                return self._get_var(str(default)) if isinstance(default, str) else default
            if kind == "int":
                return _int_arg(default) if not is_na(default) else NA
            if kind in ("float", "price"):
                return to_num(default) if not is_na(default) else NA
            if kind == "bool":
                return to_bool(default)
            if kind in ("string", "timeframe", "session", "symbol", "resolution"):
                return "" if is_na(default) else str(default)
            return default
        # Strategy API.
        if name.startswith("strategy."):
            return self._dispatch_strategy(name, args, kwargs)
        # Indicators (ta.* and legacy unprefixed).
        ta_name = name[3:] if name.startswith("ta.") else name
        if ta_name in _TA_FUNCTIONS:
            return _TA_FUNCTIONS[ta_name](self, state, args, kwargs)
        # Math.
        if name.startswith("math."):
            return self._dispatch_math(name[5:], args, kwargs, state)
        if name in _LEGACY_MATH:
            return self._dispatch_math(name, args, kwargs, state)
        # Strings.
        if name.startswith("str."):
            return self._dispatch_str(name[4:], args, kwargs)
        if name in ("tostring", "tonumber"):
            return self._dispatch_str("tostring" if name == "tostring" else "tonumber", args, kwargs)
        # Arrays.
        if name.startswith("array."):
            return self._dispatch_array(name[6:], args, kwargs)
        # Time functions.
        if name in ("timestamp", "year", "month", "dayofmonth", "hour", "minute", "second", "dayofweek", "weekofyear", "time"):
            return self._dispatch_time(name, args, kwargs)
        # No-op drawing / alerting / logging / risk APIs.
        if name.startswith(("label.", "line.", "box.", "table.", "log.", "chart.", "runtime.")):
            return NA
        if name in _NOOP_FUNCTIONS:
            return NA
        if name.startswith("color."):
            return "color"
        if name.startswith("ticker."):
            return self.symbol
        if name.startswith("request."):
            return NA
        if name.startswith("matrix.") or name.startswith("map."):
            return NA
        return NA

    def _call_user_function(self, name: str, args: list[Any], kwargs: dict[str, Any], node: dict[str, Any]) -> Any:
        spec = self.functions[name]
        params = spec.get("p") or []
        call_id = int(node.get("id", 0))
        if len(self.call_path) > 32:
            return NA
        persistent = self.func_var_store.setdefault(self.call_path + (call_id,), {})
        scope = _Scope(parent=self.scopes[-1], persistent_vars=persistent)
        for index, param in enumerate(params):
            pname = str(param["n"])
            if index < len(args):
                value = args[index]
            elif pname in kwargs:
                value = kwargs[pname]
            elif param.get("default") is not None:
                value = self._eval(param["default"])
            else:
                value = NA
            var = persistent.get(pname)
            if var is None:
                var = _Var(self.bar, is_var=False)
                persistent[pname] = var
            var.write(self.bar, value)
        self.scopes.append(scope)
        old_path = self.call_path
        self.call_path = old_path + (call_id,)
        try:
            control, value = self._exec_block(spec.get("b") or [], want_value=True)
            return value if value is not UNSET else NA
        finally:
            self.call_path = old_path
            self.scopes.pop()

    # ------------------------------------------------------------- statements
    def _exec_block(self, statements: list[dict[str, Any]], *, want_value: bool = False) -> tuple[str | None, Any]:
        last: Any = UNSET
        for statement in statements:
            control, value = self._exec_statement(statement, want_value=want_value)
            if value is not UNSET:
                last = value
            if control is not None:
                return control, last
        return None, last

    def _exec_statement(self, node: dict[str, Any], *, want_value: bool = False) -> tuple[str | None, Any]:
        kind = node.get("t")
        if kind == "assign":
            value = self._eval(node["e"])
            target = node["target"]
            if isinstance(target, list):
                items = list(value) if isinstance(value, (tuple, list)) else [value]
                for index, name in enumerate(target):
                    item = items[index] if index < len(items) else NA
                    self._set_var(str(name), item, is_var=bool(node.get("var")), op=str(node.get("op") or "="))
            else:
                self._set_var(str(target), value, is_var=bool(node.get("var")), op=str(node.get("op") or "="))
            return None, UNSET
        if kind == "expr":
            value = self._eval(node["e"])
            return None, value if want_value else UNSET
        if kind == "if":
            cond = self._eval(node["c"])
            branch = node["b"] if to_bool(cond) else node.get("o") or []
            return self._exec_block(branch, want_value=want_value)
        if kind == "for":
            return self._exec_for(node, want_value=want_value)
        if kind == "while":
            return self._exec_while(node, want_value=want_value)
        if kind == "switch":
            value = self._eval_switch(node)
            return None, value if want_value else UNSET
        if kind == "block":
            return self._exec_block(node.get("b") or [], want_value=want_value)
        if kind == "break":
            return "break", UNSET
        if kind == "continue":
            return "continue", UNSET
        if kind in ("func", "type", "method", "import"):
            return None, UNSET
        return None, UNSET

    def _exec_for(self, node: dict[str, Any], *, want_value: bool = False) -> tuple[str | None, Any]:
        last: Any = UNSET
        scope = _Scope(parent=self.scopes[-1])
        self.scopes.append(scope)
        try:
            if node.get("iter") is not None:
                iterable = self._eval(node["iter"])
                if not isinstance(iterable, (list, tuple)):
                    return None, UNSET
                target = node["v"]
                for index, item in enumerate(list(iterable)):
                    if isinstance(target, list):
                        if len(target) >= 1:
                            self._bind_loop_var(scope, str(target[0]), index)
                        if len(target) >= 2:
                            self._bind_loop_var(scope, str(target[1]), item)
                    else:
                        self._bind_loop_var(scope, str(target), item)
                    control, value = self._exec_block(node["b"], want_value=want_value)
                    if value is not UNSET:
                        last = value
                    if control == "break":
                        break
                    if control == "continue":
                        continue
                return None, last
            start = self._eval(node["s"])
            end = self._eval(node["e"])
            step_value = self._eval(node["step"]) if node.get("step") is not None else None
            if is_na(start) or is_na(end):
                return None, UNSET
            start_i = _int_arg(start)
            end_i = _int_arg(end)
            if step_value is None or is_na(step_value):
                step_i = 1 if end_i >= start_i else -1
            else:
                step_i = _int_arg(step_value)
            if step_i == 0:
                return None, UNSET
            iterations = 0
            current = start_i
            while (step_i > 0 and current <= end_i) or (step_i < 0 and current >= end_i):
                iterations += 1
                if iterations > 100000:
                    break
                self._bind_loop_var(scope, str(node["v"]), current)
                control, value = self._exec_block(node["b"], want_value=want_value)
                if value is not UNSET:
                    last = value
                if control == "break":
                    break
                current += step_i
            return None, last
        finally:
            self.scopes.pop()

    def _bind_loop_var(self, scope: _Scope, name: str, value: Any) -> None:
        var = scope.vars.get(name)
        if var is None:
            var = _Var(self.bar, is_var=False)
            scope.vars[name] = var
        var.write(self.bar, value)

    def _exec_while(self, node: dict[str, Any], *, want_value: bool = False) -> tuple[str | None, Any]:
        last: Any = UNSET
        iterations = 0
        while to_bool(self._eval(node["c"])):
            iterations += 1
            if iterations > 10000:
                break
            control, value = self._exec_block(node["b"], want_value=want_value)
            if value is not UNSET:
                last = value
            if control == "break":
                break
        return None, last

    # ------------------------------------------------------------- strategy
    def _dispatch_strategy(self, name: str, args: list[Any], kwargs: dict[str, Any]) -> Any:
        if name == "strategy.entry" or name == "strategy.order":
            return self._strategy_entry(args, kwargs)
        if name == "strategy.exit":
            return self._strategy_exit(args, kwargs)
        if name == "strategy.close":
            return self._strategy_close(args, kwargs)
        if name == "strategy.close_all":
            return self._strategy_close_all(kwargs, args)
        if name == "strategy.cancel":
            if not self._when_ok(kwargs, positional=args[1:2]):
                return NA
            entry_id = str(args[0]) if args else (str(kwargs["id"]) if "id" in kwargs else None)
            if entry_id is not None:
                self.strategy.pending_entries.pop(entry_id, None)
                self.strategy.pending_exits.pop(entry_id, None)
            return NA
        if name == "strategy.cancel_all":
            if self._when_ok(kwargs, positional=args[0:1]):
                self.strategy.pending_entries.clear()
                self.strategy.pending_exits.clear()
            return NA
        if name.startswith("strategy.opentrades."):
            return self._opentrade_value(name, args)
        if name.startswith("strategy.closedtrades."):
            return self._closedtrade_value(name, args)
        if name == "strategy.risk.allow_entry_in":
            value = args[0] if args else kwargs.get("value")
            if not is_na(value):
                self.strategy.allow_entry_in = str(value)
            return NA
        if name.startswith(("strategy.risk.", "strategy.oca.", "strategy.alert", "strategy.convert")):
            return NA
        return NA

    def _closedtrade_value(self, name: str, args: list[Any]) -> Any:
        if not args or is_na(args[0]):
            return NA
        try:
            index = _int_arg(args[0])
        except (TypeError, ValueError):
            return NA
        log = self.strategy.closed_trades_log
        if index < 0 or index >= len(log):
            return NA
        record = log[index]
        field = name.rsplit(".", 1)[-1]
        if field in ("entry_price", "exit_price", "entry_time", "exit_time", "entry_bar_index", "exit_bar_index", "profit", "size", "entry_id", "exit_id"):
            value = record.get(field)
            return NA if value is None else value
        return NA

    def _opentrade_value(self, name: str, args: list[Any]) -> Any:
        entries = list(self.strategy.open_entries.items())
        if not entries:
            return NA
        index = 0
        if args and not is_na(args[0]):
            try:
                index = _int_arg(args[0])
            except (TypeError, ValueError):
                return NA
        if index < 0 or index >= len(entries):
            return NA
        entry_id, record = entries[index]
        field = name.rsplit(".", 1)[-1]
        if field == "entry_price":
            return record.get("price", NA)
        if field == "entry_time":
            value = record.get("time")
            return NA if value is None else value
        if field == "entry_bar_index":
            value = record.get("bar")
            return NA if value is None else value
        if field == "entry_id":
            return entry_id
        if field == "size":
            return float(record.get("dir", 0.0)) * float(record.get("qty", 1.0))
        if field == "profit":
            price = self.bars["close"][self.bar]
            direction = float(record.get("dir", 0.0))
            qty = float(record.get("qty", 1.0))
            entry_price = float(record.get("price", 0.0))
            return direction * (price - entry_price) * qty
        return NA

    def _when_ok(self, kwargs: dict[str, Any], positional: list[Any] | None = None) -> bool:
        if "when" in kwargs:
            return to_bool(kwargs["when"])
        if positional:
            return to_bool(positional[0])
        return True

    def _strategy_entry(self, args: list[Any], kwargs: dict[str, Any]) -> Any:
        if not self._when_ok(kwargs, positional=args[8:9]):
            return NA
        entry_id = str(args[0]) if args else str(kwargs.get("id", "entry"))
        direction = args[1] if len(args) > 1 else kwargs.get("direction", kwargs.get("long", NA))
        if is_na(direction):
            return NA
        if isinstance(direction, bool):
            sign = 1.0 if direction else -1.0
        else:
            direction_value = to_num(direction)
            if direction_value == 0:
                return NA
            sign = 1.0 if direction_value > 0 else -1.0
        if self.strategy.allow_entry_in == "long" and sign < 0:
            return NA
        if self.strategy.allow_entry_in == "short" and sign > 0:
            return NA
        qty = args[2] if len(args) > 2 else kwargs.get("qty")
        limit = args[3] if len(args) > 3 else kwargs.get("limit", NA)
        stop = args[4] if len(args) > 4 else kwargs.get("stop", NA)
        if not is_na(limit) or not is_na(stop):
            self.strategy.pending_entries[entry_id] = {
                "dir": sign,
                "limit": None if is_na(limit) else to_num(limit),
                "stop": None if is_na(stop) else to_num(stop),
                "qty": None if is_na(qty) else to_num(qty),
            }
            return NA
        self.strategy.pending_entries[entry_id] = {
            "dir": sign,
            "market": True,
            "limit": None,
            "stop": None,
            "qty": None if is_na(qty) else to_num(qty),
        }
        self.strategy.target = sign
        return NA

    def _strategy_exit(self, args: list[Any], kwargs: dict[str, Any]) -> Any:
        if not self._when_ok(kwargs, positional=args[13:14]):
            return NA
        exit_id = str(args[0]) if args else str(kwargs.get("id", "exit"))
        from_entry = args[1] if len(args) > 1 else kwargs.get("from_entry")
        from_entry = None if is_na(from_entry) or from_entry is None else str(from_entry)
        stop = args[7] if len(args) > 7 else kwargs.get("stop", NA)
        limit = args[5] if len(args) > 5 else kwargs.get("limit", NA)
        loss = args[6] if len(args) > 6 else kwargs.get("loss", NA)
        profit = args[4] if len(args) > 4 else kwargs.get("profit", NA)
        trail_points = args[9] if len(args) > 9 else kwargs.get("trail_points", NA)
        trail_offset = args[10] if len(args) > 10 else kwargs.get("trail_offset", NA)
        trail_price = args[8] if len(args) > 8 else kwargs.get("trail_price", NA)
        qty_percent = args[3] if len(args) > 3 else kwargs.get("qty_percent", NA)
        stop_value = None if is_na(stop) else to_num(stop)
        limit_value = None if is_na(limit) else to_num(limit)
        loss_value = None if is_na(loss) else to_num(loss)
        profit_value = None if is_na(profit) else to_num(profit)
        entry_price = self.strategy.entry_price
        direction = 1.0 if self.strategy.position > 0 else (-1.0 if self.strategy.position < 0 else 0.0)
        if math.isfinite(entry_price) and direction != 0.0:
            if stop_value is None and loss_value is not None:
                stop_value = entry_price - direction * loss_value * self.strategy.mintick
            if limit_value is None and profit_value is not None:
                limit_value = entry_price + direction * profit_value * self.strategy.mintick
        self.strategy.pending_exits[exit_id] = {
            "from_entry": from_entry,
            "stop": stop_value,
            "limit": limit_value,
            "loss": loss_value,
            "profit": profit_value,
            "trail_points": None if is_na(trail_points) else to_num(trail_points),
            "trail_offset": None if is_na(trail_offset) else to_num(trail_offset),
            "trail_price": None if is_na(trail_price) else to_num(trail_price),
            "qty_percent": None if is_na(qty_percent) else to_num(qty_percent),
        }
        return NA

    def _strategy_close(self, args: list[Any], kwargs: dict[str, Any]) -> Any:
        if not self._when_ok(kwargs, positional=args[4:5]):
            return NA
        entry_id = args[0] if args else kwargs.get("id")
        if is_na(entry_id) or entry_id is None:
            self._close_all_entries()
            return NA
        entry_id = str(entry_id)
        if entry_id in self.strategy.open_entries:
            self.strategy.pending_closes.append({"entry_id": entry_id})
            if len(self.strategy.open_entries) <= 1:
                self.strategy.target = 0.0
        return NA

    def _strategy_close_all(self, kwargs: dict[str, Any], args: list[Any] | None = None) -> Any:
        if not self._when_ok(kwargs, positional=(args or [])[1:2]):
            return NA
        self._close_all_entries()
        return NA

    def _close_all_entries(self) -> None:
        self.strategy.pending_closes.append({"entry_id": None})
        self.strategy.target = 0.0

    # ------------------------------------------------------------- math/str
    def _dispatch_math(self, name: str, args: list[Any], kwargs: dict[str, Any], state: dict[str, Any]) -> Any:
        if name == "abs":
            return NA if not args or is_na(args[0]) else abs(to_num(args[0]))
        if name == "max":
            values = [to_num(a) for a in args if not is_na(a)]
            return max(values) if values else NA
        if name == "min":
            values = [to_num(a) for a in args if not is_na(a)]
            return min(values) if values else NA
        if name == "round":
            if not args or is_na(args[0]):
                return NA
            precision = _int_arg(args[1]) if len(args) > 1 and not is_na(args[1]) else 0
            value = to_num(args[0])
            if precision <= 0:
                return round(value)
            factor = 10 ** precision
            return round(value * factor) / factor
        if name == "floor":
            return NA if not args or is_na(args[0]) else math.floor(to_num(args[0]))
        if name == "ceil":
            return NA if not args or is_na(args[0]) else math.ceil(to_num(args[0]))
        if name == "sqrt":
            if not args or is_na(args[0]) or to_num(args[0]) < 0:
                return NA
            return math.sqrt(to_num(args[0]))
        if name == "pow":
            if len(args) < 2 or is_na(args[0]) or is_na(args[1]):
                return NA
            try:
                return math.pow(to_num(args[0]), to_num(args[1]))
            except (ValueError, OverflowError):
                return NA
        if name == "log":
            if not args or is_na(args[0]) or to_num(args[0]) <= 0:
                return NA
            return math.log(to_num(args[0]))
        if name == "log10":
            if not args or is_na(args[0]) or to_num(args[0]) <= 0:
                return NA
            return math.log10(to_num(args[0]))
        if name == "exp":
            if not args or is_na(args[0]):
                return NA
            try:
                return math.exp(to_num(args[0]))
            except OverflowError:
                return NA
        if name == "sign":
            if not args or is_na(args[0]):
                return NA
            value = to_num(args[0])
            return 1 if value > 0 else (-1 if value < 0 else 0)
        if name == "avg":
            if not args or any(is_na(a) for a in args):
                return NA
            return sum(to_num(a) for a in args) / len(args)
        if name == "sum":
            if len(args) >= 2 and not is_na(args[0]):
                return self._rolling_sum(state, args[0], _int_arg(args[1]))
            values = [to_num(a) for a in args if not is_na(a)]
            return sum(values) if values else NA
        if name == "variance":
            if len(args) < 2 or is_na(args[0]):
                return NA
            window = _window(state, "variance", to_num(args[0]), _int_arg(args[1]))
            if window is None:
                return NA
            mean = sum(window) / len(window)
            return sum((v - mean) ** 2 for v in window) / len(window)
        if name == "stdev":
            if len(args) < 2 or is_na(args[0]):
                return NA
            window = _window(state, "stdev", to_num(args[0]), _int_arg(args[1]))
            if window is None:
                return NA
            return _stdev_window(window)
        if name == "sin":
            return NA if not args or is_na(args[0]) else math.sin(to_num(args[0]))
        if name == "cos":
            return NA if not args or is_na(args[0]) else math.cos(to_num(args[0]))
        if name == "tan":
            return NA if not args or is_na(args[0]) else math.tan(to_num(args[0]))
        if name == "asin":
            return NA if not args or is_na(args[0]) else math.asin(max(-1.0, min(1.0, to_num(args[0]))))
        if name == "acos":
            return NA if not args or is_na(args[0]) else math.acos(max(-1.0, min(1.0, to_num(args[0]))))
        if name == "atan":
            return NA if not args or is_na(args[0]) else math.atan(to_num(args[0]))
        if name == "todegrees":
            return NA if not args or is_na(args[0]) else math.degrees(to_num(args[0]))
        if name == "toradians":
            return NA if not args or is_na(args[0]) else math.radians(to_num(args[0]))
        if name == "round_to_mintick":
            if not args or is_na(args[0]):
                return NA
            return round(to_num(args[0]) / 0.01) * 0.01
        if name == "random":
            return NA
        if name == "percentrank":
            if len(args) < 2 or is_na(args[0]):
                return NA
            window = _window(state, "percentrank", to_num(args[0]), _int_arg(args[1]))
            if window is None:
                return NA
            current = window[-1]
            return sum(1 for v in window if v <= current) / len(window) * 100.0
        return NA

    def _rolling_sum(self, state: dict[str, Any], src: Any, length: int) -> Any:
        if is_na(src) or length <= 0:
            return NA
        window = _window(state, "sum", to_num(src), length)
        if window is None:
            return NA
        return sum(window)

    def _dispatch_str(self, name: str, args: list[Any], kwargs: dict[str, Any]) -> Any:
        if name == "tostring":
            if not args or is_na(args[0]):
                return "NaN"
            value = args[0]
            fmt = args[1] if len(args) > 1 else None
            if isinstance(value, str):
                return value
            if isinstance(value, bool):
                return "true" if value else "false"
            number = to_num(value)
            if isinstance(fmt, str):
                if fmt in ("percent", "format.percent"):
                    return f"{number * 100:.2f}%"
                if fmt in ("volume", "format.volume"):
                    return f"{number:,.0f}"
                if fmt in ("price", "format.price", "mintick", "format.mintick"):
                    return f"{number:.2f}"
                if fmt.startswith("#") or fmt.startswith("0"):
                    decimals = len(fmt.split(".")[1]) if "." in fmt else 0
                    return f"{number:.{decimals}f}"
            if float(number).is_integer():
                return str(int(number))
            return f"{number:.6g}"
        if name == "tonumber":
            if not args or is_na(args[0]):
                return NA
            try:
                return float(str(args[0]).strip())
            except ValueError:
                return NA
        if name == "length":
            return len(str(args[0])) if args and not is_na(args[0]) else 0
        if name == "contains":
            return bool(args) and len(args) > 1 and str(args[1]) in str(args[0])
        if name == "startswith":
            return bool(args) and len(args) > 1 and str(args[0]).startswith(str(args[1]))
        if name == "endswith":
            return bool(args) and len(args) > 1 and str(args[0]).endswith(str(args[1]))
        if name == "replace":
            return str(args[0]).replace(str(args[1]), str(args[2]), 1) if len(args) > 2 else str(args[0])
        if name == "replace_all":
            return str(args[0]).replace(str(args[1]), str(args[2])) if len(args) > 2 else str(args[0])
        if name == "lower":
            return str(args[0]).lower() if args else ""
        if name == "upper":
            return str(args[0]).upper() if args else ""
        if name == "substring":
            if not args:
                return ""
            text = str(args[0])
            start = _int_arg(args[1]) if len(args) > 1 else 0
            end = _int_arg(args[2]) if len(args) > 2 and not is_na(args[2]) else len(text)
            return text[start:end]
        if name == "split":
            return str(args[0]).split(str(args[1])) if len(args) > 1 else [str(args[0])]
        if name == "format":
            if not args:
                return ""
            template = str(args[0])
            values = args[1:]
            for index, value in enumerate(values):
                template = template.replace("{" + str(index) + "}", str(value))
            return template
        return NA

    def _dispatch_array(self, name: str, args: list[Any], kwargs: dict[str, Any]) -> Any:
        if name in ("new_float", "new_int", "new_bool", "new_string", "new"):
            size = _int_arg(args[0]) if args and not is_na(args[0]) else 0
            initial = args[1] if len(args) > 1 else (0.0 if name == "new_float" else (0 if name == "new_int" else (False if name == "new_bool" else ("" if name == "new_string" else NA))))
            return [initial] * max(0, size)
        if name == "from":
            return list(args)
        if name == "push":
            if len(args) >= 2 and isinstance(args[0], list):
                args[0].append(args[1])
            return NA
        if name == "pop":
            return args[0].pop() if args and isinstance(args[0], list) and args[0] else NA
        if name == "shift":
            return args[0].pop(0) if args and isinstance(args[0], list) and args[0] else NA
        if name == "unshift":
            if len(args) >= 2 and isinstance(args[0], list):
                args[0].insert(0, args[1])
            return NA
        if name == "get":
            if len(args) >= 2 and isinstance(args[0], list):
                index = _int_arg(args[1])
                if 0 <= index < len(args[0]):
                    return args[0][index]
            return NA
        if name == "set":
            if len(args) >= 3 and isinstance(args[0], list):
                index = _int_arg(args[1])
                if 0 <= index < len(args[0]):
                    args[0][index] = args[2]
            return NA
        if name == "size":
            return len(args[0]) if args and isinstance(args[0], list) else 0
        if name == "remove":
            if len(args) >= 2 and isinstance(args[0], list):
                index = _int_arg(args[1])
                if 0 <= index < len(args[0]):
                    return args[0].pop(index)
            return NA
        if name == "clear":
            if args and isinstance(args[0], list):
                args[0].clear()
            return NA
        if name == "insert":
            if len(args) >= 3 and isinstance(args[0], list):
                index = _int_arg(args[1])
                args[0].insert(max(0, min(len(args[0]), index)), args[2])
            return NA
        if name == "sum":
            return sum(to_num(v) for v in args[0] if not is_na(v)) if args and isinstance(args[0], list) else 0.0
        if name == "avg":
            values = [to_num(v) for v in args[0] if not is_na(v)] if args and isinstance(args[0], list) else []
            return sum(values) / len(values) if values else NA
        if name == "min":
            values = [to_num(v) for v in args[0] if not is_na(v)] if args and isinstance(args[0], list) else []
            return min(values) if values else NA
        if name == "max":
            values = [to_num(v) for v in args[0] if not is_na(v)] if args and isinstance(args[0], list) else []
            return max(values) if values else NA
        if name == "copy":
            return list(args[0]) if args and isinstance(args[0], list) else []
        if name == "fill":
            if args and isinstance(args[0], list):
                value = args[1] if len(args) > 1 else NA
                start = _int_arg(args[2]) if len(args) > 2 and not is_na(args[2]) else 0
                end = _int_arg(args[3]) if len(args) > 3 and not is_na(args[3]) else len(args[0])
                for index in range(max(0, start), min(len(args[0]), end)):
                    args[0][index] = value
            return NA
        if name == "slice":
            if args and isinstance(args[0], list):
                start = _int_arg(args[1]) if len(args) > 1 else 0
                end = _int_arg(args[2]) if len(args) > 2 and not is_na(args[2]) else len(args[0])
                return list(args[0][start:end])
            return []
        if name == "concat":
            if len(args) >= 2 and isinstance(args[0], list) and isinstance(args[1], list):
                return list(args[0]) + list(args[1])
            return []
        if name == "join":
            if args and isinstance(args[0], list):
                sep = str(args[1]) if len(args) > 1 else ""
                return sep.join(str(v) for v in args[0])
            return ""
        if name == "includes":
            return bool(args) and len(args) > 1 and isinstance(args[0], list) and args[1] in args[0]
        if name == "indexof":
            if len(args) >= 2 and isinstance(args[0], list):
                try:
                    return args[0].index(args[1])
                except ValueError:
                    return -1
            return -1
        if name == "sort":
            if args and isinstance(args[0], list):
                reverse = False
                if len(args) > 1 and str(args[1]).lower() in ("descending", "desc", "order.descending"):
                    reverse = True
                items = list(args[0])
                present = [value for value in items if not is_na(value)]
                if present and isinstance(present[0], str):
                    present.sort(reverse=reverse)
                else:
                    present.sort(key=to_num, reverse=reverse)
                args[0][:] = present + [NA] * (len(items) - len(present))
            return NA
        if name == "abs":
            return [abs(to_num(v)) if not is_na(v) else NA for v in args[0]] if args and isinstance(args[0], list) else []
        if name == "percentrank":
            if len(args) >= 2 and isinstance(args[0], list):
                values = [to_num(v) for v in args[0] if not is_na(v)]
                target = to_num(args[1])
                return sum(1 for v in values if v <= target) / len(values) * 100.0 if values else NA
            return NA
        return NA

    def _dispatch_time(self, name: str, args: list[Any], kwargs: dict[str, Any]) -> Any:
        if name == "timestamp":
            return self._timestamp(args, kwargs)
        if name == "time":
            return self.bars["time"][self.bar]
        value = args[0] if args and not is_na(args[0]) else self.bars["time"][self.bar]
        try:
            millis = float(value)
        except (TypeError, ValueError):
            return NA
        dt = _dt.datetime.fromtimestamp(millis / 1000.0, tz=_dt.timezone.utc)
        if name == "year":
            return dt.year
        if name == "month":
            return dt.month
        if name == "dayofmonth":
            return dt.day
        if name == "hour":
            return dt.hour
        if name == "minute":
            return dt.minute
        if name == "second":
            return dt.second
        if name == "dayofweek":
            return (dt.weekday() + 1) % 7 + 1
        if name == "weekofyear":
            return dt.isocalendar()[1]
        return NA

    def _timestamp(self, args: list[Any], kwargs: dict[str, Any]) -> Any:
        if not args and not kwargs:
            return NA
        if args and isinstance(args[0], str) and len(args) == 1:
            text = args[0].strip()
            try:
                if "T" in text or " " in text:
                    dt = _dt.datetime.fromisoformat(text.replace("Z", "+00:00"))
                else:
                    dt = _dt.datetime.fromisoformat(text + "T00:00:00")
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=_dt.timezone.utc)
                return int(dt.timestamp() * 1000)
            except ValueError:
                return NA
        if args and isinstance(args[0], str) and len(args) >= 4:
            # timestamp(timezone, year, month, day, ...)
            args = args[1:]
        values = list(args)
        while len(values) < 6:
            values.append(0)
        try:
            year, month, day = _int_arg(values[0]), _int_arg(values[1]), _int_arg(values[2])
            hour, minute, second = _int_arg(values[3]), _int_arg(values[4]), _int_arg(values[5])
            dt = _dt.datetime(year, month, day, hour, minute, second, tzinfo=_dt.timezone.utc)
            return int(dt.timestamp() * 1000)
        except (ValueError, OverflowError, TypeError):
            return NA

    # ------------------------------------------------------------- bar loop
    def _process_pending(self) -> None:
        strategy = self.strategy
        if strategy.position == 0.0 and not strategy.pending_entries and not strategy.pending_exits:
            return
        bar_open = self.bars["open"][self.bar]
        bar_high = self.bars["high"][self.bar]
        bar_low = self.bars["low"][self.bar]
        bar_time = self.bars["time"][self.bar]
        # Pending entries fill first so same-bar exits can reference the new entry.
        for entry_id in list(strategy.pending_entries):
            entry_order = strategy.pending_entries.get(entry_id)
            if entry_order is None:
                continue
            direction = entry_order["dir"]
            limit = entry_order.get("limit")
            stop = entry_order.get("stop")
            fill_price: float | None = None
            if entry_order.get("market"):
                fill_price = bar_open
            elif direction > 0:
                if limit is not None and bar_low <= limit:
                    fill_price = min(bar_open, limit) if bar_open <= limit else limit
                elif stop is not None and bar_high >= stop:
                    fill_price = max(bar_open, stop) if bar_open >= stop else stop
            else:
                if limit is not None and bar_high >= limit:
                    fill_price = max(bar_open, limit) if bar_open >= limit else limit
                elif stop is not None and bar_low <= stop:
                    fill_price = min(bar_open, stop) if bar_open <= stop else stop
            if fill_price is not None:
                strategy.pending_entries.pop(entry_id, None)
                strategy.open_position(entry_id, direction, fill_price, entry_order.get("qty"), self.bar, bar_time)
        # Pending market closes fill at the next bar open.
        for close_order in list(strategy.pending_closes):
            entry_id = close_order.get("entry_id")
            if entry_id is None:
                if strategy.position != 0.0:
                    strategy.close_position(bar_open, self.bar, bar_time)
                else:
                    strategy.open_entries.clear()
                    strategy.pending_exits.clear()
            elif entry_id in strategy.open_entries:
                strategy.open_entries.pop(entry_id, None)
                if not strategy.open_entries:
                    strategy.close_position(bar_open, self.bar, bar_time)
        strategy.pending_closes.clear()
        # Pending exits.
        for exit_id in list(strategy.pending_exits):
            exit_order = strategy.pending_exits.get(exit_id)
            if exit_order is None:
                continue
            if strategy.position == 0.0:
                if strategy.pending_entries:
                    continue
                strategy.pending_exits.pop(exit_id, None)
                continue
            from_entry = exit_order.get("from_entry")
            if from_entry is not None and from_entry not in strategy.open_entries:
                continue
            if exit_order.get("stop") is None and exit_order.get("limit") is None:
                loss = exit_order.get("loss")
                profit = exit_order.get("profit")
                entry_price = strategy.entry_price
                if (loss is not None or profit is not None) and math.isfinite(entry_price):
                    direction = 1.0 if strategy.position > 0 else -1.0
                    if loss is not None:
                        exit_order["stop"] = entry_price - direction * loss * strategy.mintick
                    if profit is not None:
                        exit_order["limit"] = entry_price + direction * profit * strategy.mintick
            direction = 1.0 if strategy.position > 0 else -1.0
            fill_price: float | None = None
            if direction > 0:
                stop = exit_order.get("stop")
                limit = exit_order.get("limit")
                trail_points = exit_order.get("trail_points")
                trail_offset = exit_order.get("trail_offset")
                trail_price = exit_order.get("trail_price")
                if stop is not None and bar_low <= stop:
                    fill_price = min(bar_open, stop) if bar_open <= stop else stop
                elif limit is not None and bar_high >= limit:
                    fill_price = max(bar_open, limit) if bar_open >= limit else limit
                else:
                    strategy.trail_high = max(strategy.trail_high, bar_high) if math.isfinite(strategy.trail_high) else bar_high
                    if trail_offset is not None:
                        active = False
                        if trail_points is not None and strategy.trail_high - strategy.entry_price >= trail_points:
                            active = True
                        if trail_price is not None and strategy.trail_high >= trail_price:
                            active = True
                        if active:
                            trail_stop = strategy.trail_high - trail_offset
                            if bar_low <= trail_stop:
                                fill_price = min(bar_open, trail_stop) if bar_open <= trail_stop else trail_stop
            else:
                stop = exit_order.get("stop")
                limit = exit_order.get("limit")
                trail_points = exit_order.get("trail_points")
                trail_offset = exit_order.get("trail_offset")
                trail_price = exit_order.get("trail_price")
                if stop is not None and bar_high >= stop:
                    fill_price = max(bar_open, stop) if bar_open >= stop else stop
                elif limit is not None and bar_low <= limit:
                    fill_price = min(bar_open, limit) if bar_open <= limit else limit
                else:
                    strategy.trail_low = min(strategy.trail_low, bar_low) if math.isfinite(strategy.trail_low) else bar_low
                    if trail_offset is not None:
                        active = False
                        if trail_points is not None and strategy.entry_price - strategy.trail_low >= trail_points:
                            active = True
                        if trail_price is not None and strategy.trail_low <= trail_price:
                            active = True
                        if active:
                            trail_stop = strategy.trail_low + trail_offset
                            if bar_high >= trail_stop:
                                fill_price = max(bar_open, trail_stop) if bar_open >= trail_stop else trail_stop
            if fill_price is not None:
                qty_percent = exit_order.get("qty_percent")
                fraction = 1.0 if qty_percent is None else max(0.0, min(1.0, qty_percent / 100.0))
                strategy.reduce_position(fraction, fill_price, self.bar, bar_time)
                strategy.pending_exits.pop(exit_id, None)
                if strategy.position == 0.0:
                    strategy.pending_exits.clear()

    def _begin_bar(self) -> None:
        strategy = self.strategy
        if self.bar == 0:
            strategy.position = 0.0
            strategy.target = 0.0
        if strategy.position != 0.0 and not strategy.open_entries:
            # Keep the entry book consistent if a target was set without an id.
            strategy.open_entries["position"] = {
                "dir": 1.0 if strategy.position > 0 else -1.0,
                "qty": abs(strategy.position),
                "price": strategy.entry_price if math.isfinite(strategy.entry_price) else self.bars["open"][self.bar],
            }
        prev_position = strategy.position
        prev_close = strategy.prev_close
        bar_open = self.bars["open"][self.bar]
        if prev_close is not None and prev_close > 0 and prev_position != 0.0:
            strategy.equity *= 1.0 + prev_position * (bar_open / prev_close - 1.0)
            strategy.peak_equity = max(strategy.peak_equity, strategy.equity)
        self._process_pending()
        # Mark the position held after this bar's fills from its effective start price.
        close = self.bars["close"][self.bar]
        if strategy.position != 0.0:
            opened_this_bar = prev_position == 0.0 or (prev_position > 0) != (strategy.position > 0)
            start_price = strategy.entry_price if opened_this_bar and math.isfinite(strategy.entry_price) and strategy.entry_price > 0 else bar_open
            if start_price > 0:
                strategy.equity *= 1.0 + strategy.position * (close / start_price - 1.0)
                strategy.peak_equity = max(strategy.peak_equity, strategy.equity)
        strategy.prev_close = close

    def _end_bar(self) -> None:
        strategy = self.strategy
        self.signals.append(float(strategy.target))
        self._fill_histories()
        if strategy.position == 0.0 and not strategy.pending_entries:
            strategy.open_entries.clear()
            strategy.pending_exits.clear()
            strategy.pending_closes.clear()

    def run(self) -> list[float]:
        body = self.program.get("body") or []
        for bar in range(self.n_bars):
            self.bar = bar
            self._begin_bar()
            self._exec_block(body)
            self._end_bar()
        return self.signals


# ---------------------------------------------------------------------------
# Indicator dispatch table
# ---------------------------------------------------------------------------


def _ta_ema(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 14))
    return _ema(state, "ema", src, length)


def _ta_sma(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 14))
    return _sma(state, "sma", src, length)


def _ta_wma(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 14))
    return _wma(state, "wma", src, length)


def _ta_rma(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 14))
    return _rma(state, "rma", src, length)


def _ta_hma(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 9))
    if is_na(src) or length <= 0:
        return NA
    half = max(1, length // 2)
    sqrt_len = max(1, int(math.sqrt(length)))
    w1 = _wma(state, "w1", src, half)
    w2 = _wma(state, "w2", src, length)
    if is_na(w1) or is_na(w2):
        return NA
    return _wma(state, "w3", 2.0 * w1 - w2, sqrt_len)


def _ta_vwma(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 20))
    if is_na(src):
        return NA
    volume = interp.bars["volume"][interp.bar]
    num = _sma(state, "num", to_num(src) * to_num(volume), length)
    den = _sma(state, "den", volume, length)
    if is_na(num) or is_na(den) or to_num(den) == 0:
        return NA
    return to_num(num) / to_num(den)


def _ta_rsi(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 14))
    if is_na(src):
        return NA
    prev = state.get("prev_src")
    state["prev_src"] = to_num(src)
    if prev is None or is_na(prev):
        return NA
    change = to_num(src) - to_num(prev)
    gain = max(change, 0.0)
    loss = max(-change, 0.0)
    avg_gain = _rma(state, "avg_gain", gain, length)
    avg_loss = _rma(state, "avg_loss", loss, length)
    if is_na(avg_gain) or is_na(avg_loss):
        return NA
    if avg_loss == 0:
        return 100.0 if avg_gain > 0 else 50.0
    rs = avg_gain / avg_loss
    return 100.0 - 100.0 / (1.0 + rs)


def _ta_macd(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    fast = _int_arg(args[1] if len(args) > 1 else kwargs.get("fastlen", 12))
    slow = _int_arg(args[2] if len(args) > 2 else kwargs.get("slowlen", 26))
    signal_len = _int_arg(args[3] if len(args) > 3 else kwargs.get("siglen", 9))
    if is_na(src):
        return (NA, NA, NA)
    fast_ema = _ema(state, "fast", src, fast)
    slow_ema = _ema(state, "slow", src, slow)
    if is_na(fast_ema) or is_na(slow_ema):
        return (NA, NA, NA)
    macd = to_num(fast_ema) - to_num(slow_ema)
    signal = _ema(state, "signal", macd, signal_len)
    hist = macd - to_num(signal) if not is_na(signal) else NA
    return (macd, signal, hist)


def _ta_tr(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    return _tr_at(interp.bars, interp.bar)


def _ta_atr(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    length = _int_arg(args[0] if args else kwargs.get("length", 14))
    tr = _ta_tr(interp, state, [], {})
    return _rma(state, "atr", tr, length)


def _ta_bb(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 20))
    mult = to_num(args[2] if len(args) > 2 else kwargs.get("mult", 2.0))
    if is_na(src):
        return (NA, NA, NA)
    middle = _sma(state, "middle", src, length)
    window = _window(state, "stdev", to_num(src), length)
    if is_na(middle) or window is None:
        return (NA, NA, NA)
    dev = _stdev_window(window) * mult
    return (middle, to_num(middle) + dev, to_num(middle) - dev)


def _ta_stoch(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    high = args[1] if len(args) > 1 else kwargs.get("high", NA)
    low = args[2] if len(args) > 2 else kwargs.get("low", NA)
    length = _int_arg(args[3] if len(args) > 3 else kwargs.get("length", 14))
    if is_na(src) or is_na(high) or is_na(low):
        return NA
    high_window = _window(state, "high", to_num(high), length)
    low_window = _window(state, "low", to_num(low), length)
    if high_window is None or low_window is None:
        return NA
    highest = max(high_window)
    lowest = min(low_window)
    if highest == lowest:
        return NA
    return 100.0 * (to_num(src) - lowest) / (highest - lowest)


def _ta_crossover(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    a = args[0] if args else kwargs.get("source1", NA)
    b = args[1] if len(args) > 1 else kwargs.get("source2", NA)
    prev_a = state.get("prev_a")
    prev_b = state.get("prev_b")
    state["prev_a"] = a
    state["prev_b"] = b
    if is_na(a) or is_na(b) or prev_a is None or prev_b is None or is_na(prev_a) or is_na(prev_b):
        return False
    return to_num(a) > to_num(b) and to_num(prev_a) <= to_num(prev_b)


def _ta_crossunder(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    a = args[0] if args else kwargs.get("source1", NA)
    b = args[1] if len(args) > 1 else kwargs.get("source2", NA)
    prev_a = state.get("prev_a")
    prev_b = state.get("prev_b")
    state["prev_a"] = a
    state["prev_b"] = b
    if is_na(a) or is_na(b) or prev_a is None or prev_b is None or is_na(prev_a) or is_na(prev_b):
        return False
    return to_num(a) < to_num(b) and to_num(prev_a) >= to_num(prev_b)


def _ta_cross(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    a = args[0] if args else kwargs.get("source1", NA)
    b = args[1] if len(args) > 1 else kwargs.get("source2", NA)
    prev_a = state.get("prev_a")
    prev_b = state.get("prev_b")
    state["prev_a"] = a
    state["prev_b"] = b
    if is_na(a) or is_na(b) or prev_a is None or prev_b is None or is_na(prev_a) or is_na(prev_b):
        return False
    a_num, b_num = to_num(a), to_num(b)
    pa, pb = to_num(prev_a), to_num(prev_b)
    return (a_num > b_num and pa <= pb) or (a_num < b_num and pa >= pb)


def _ta_highest(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 14))
    if is_na(src):
        return NA
    window = _window(state, "highest", to_num(src), length)
    return max(window) if window is not None else NA


def _ta_lowest(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 14))
    if is_na(src):
        return NA
    window = _window(state, "lowest", to_num(src), length)
    return min(window) if window is not None else NA


def _ta_highestbars(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 14))
    if is_na(src):
        return NA
    window = _window(state, "highestbars", to_num(src), length)
    if window is None:
        return NA
    best = max(window)
    index = len(window) - 1 - window[::-1].index(best)
    return -(len(window) - 1 - index)


def _ta_lowestbars(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 14))
    if is_na(src):
        return NA
    window = _window(state, "lowestbars", to_num(src), length)
    if window is None:
        return NA
    best = min(window)
    index = len(window) - 1 - window[::-1].index(best)
    return -(len(window) - 1 - index)


def _ta_change(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 1))
    if is_na(src):
        return NA
    window = _window(state, "change", to_num(src), length + 1)
    if window is None:
        return NA
    return window[-1] - window[0]


def _ta_roc(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 1))
    if is_na(src):
        return NA
    window = _window(state, "roc", to_num(src), length + 1)
    if window is None or window[0] == 0:
        return NA
    return 100.0 * (window[-1] - window[0]) / window[0]


def _ta_mom(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 10))
    if is_na(src):
        return NA
    window = _window(state, "mom", to_num(src), length + 1)
    if window is None:
        return NA
    return window[-1] - window[0]


def _ta_stdev(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 14))
    if is_na(src):
        return NA
    window = _window(state, "stdev", to_num(src), length)
    return _stdev_window(window) if window is not None else NA


def _ta_dev(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 14))
    if is_na(src):
        return NA
    window = _window(state, "dev", to_num(src), length)
    return _dev_window(window) if window is not None else NA


def _ta_variance(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 14))
    if is_na(src):
        return NA
    window = _window(state, "variance", to_num(src), length)
    if window is None:
        return NA
    mean = sum(window) / len(window)
    return sum((v - mean) ** 2 for v in window) / len(window)


def _ta_linreg(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 14))
    offset = _int_arg(args[2] if len(args) > 2 else kwargs.get("offset", 0))
    if is_na(src):
        return NA
    window = _window(state, "linreg", to_num(src), length)
    if window is None:
        return NA
    n = len(window)
    mean_x = (n - 1) / 2.0
    mean_y = sum(window) / n
    denom = sum((i - mean_x) ** 2 for i in range(n))
    if denom == 0:
        return mean_y
    slope = sum((i - mean_x) * (window[i] - mean_y) for i in range(n)) / denom
    intercept = mean_y - slope * mean_x
    x = n - 1 - offset
    return intercept + slope * x


def _ta_correlation(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src1 = args[0] if args else kwargs.get("source1", NA)
    src2 = args[1] if len(args) > 1 else kwargs.get("source2", NA)
    length = _int_arg(args[2] if len(args) > 2 else kwargs.get("length", 14))
    if is_na(src1) or is_na(src2):
        return NA
    w1 = _window(state, "corr1", to_num(src1), length)
    w2 = _window(state, "corr2", to_num(src2), length)
    if w1 is None or w2 is None:
        return NA
    mean1 = sum(w1) / length
    mean2 = sum(w2) / length
    cov = sum((w1[i] - mean1) * (w2[i] - mean2) for i in range(length))
    var1 = sum((v - mean1) ** 2 for v in w1)
    var2 = sum((v - mean2) ** 2 for v in w2)
    if var1 <= 0 or var2 <= 0:
        return NA
    return cov / math.sqrt(var1 * var2)


def _ta_percentile(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any], *, linear: bool) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 14))
    pct = to_num(args[2] if len(args) > 2 else kwargs.get("percentage", 50))
    if is_na(src):
        return NA
    window = _window(state, "pct_linear" if linear else "pct_nearest", to_num(src), length)
    if window is None:
        return NA
    return _percentile(sorted(window), pct, linear=linear)


def _ta_median(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 14))
    if is_na(src):
        return NA
    window = _window(state, "median", to_num(src), length)
    if window is None:
        return NA
    ordered = sorted(window)
    mid = len(ordered) // 2
    if len(ordered) % 2:
        return ordered[mid]
    return (ordered[mid - 1] + ordered[mid]) / 2.0


def _ta_valuewhen(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    cond = args[0] if args else kwargs.get("condition", NA)
    src = args[1] if len(args) > 1 else kwargs.get("source", NA)
    occurrence = _int_arg(args[2] if len(args) > 2 else kwargs.get("occurrence", 0))
    values = state.setdefault("values", [])
    if to_bool(cond):
        values.append(src)
    if occurrence < 0 or len(values) <= occurrence:
        return NA
    return values[-1 - occurrence]


def _ta_barssince(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    cond = args[0] if args else kwargs.get("condition", NA)
    if to_bool(cond):
        state["bars"] = 0
        return 0
    if "bars" not in state:
        return NA
    state["bars"] += 1
    return state["bars"]


def _ta_cum(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    total = state.get("sum", 0.0)
    if not is_na(src):
        total += to_num(src)
    state["sum"] = total
    return total


def _ta_rising(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 1))
    if is_na(src):
        return False
    window = _window(state, "rising", to_num(src), length + 1)
    if window is None:
        return False
    return all(window[i] > window[i - 1] for i in range(1, len(window)))


def _ta_falling(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 1))
    if is_na(src):
        return False
    window = _window(state, "falling", to_num(src), length + 1)
    if window is None:
        return False
    return all(window[i] < window[i - 1] for i in range(1, len(window)))


def _ta_vwap(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else (interp.bars["high"][interp.bar] + interp.bars["low"][interp.bar] + interp.bars["close"][interp.bar]) / 3.0
    if is_na(src):
        return NA
    volume = to_num(interp.bars["volume"][interp.bar])
    state["pv"] = state.get("pv", 0.0) + to_num(src) * volume
    state["vol"] = state.get("vol", 0.0) + volume
    if state["vol"] == 0:
        return NA
    return state["pv"] / state["vol"]


def _ta_obv(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    close = interp.bars["close"][interp.bar]
    volume = to_num(interp.bars["volume"][interp.bar])
    prev_close = state.get("prev_close")
    state["prev_close"] = close
    obv = state.get("obv", 0.0)
    if prev_close is not None:
        if close > prev_close:
            obv += volume
        elif close < prev_close:
            obv -= volume
    state["obv"] = obv
    return obv


def _ta_mfi(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 14))
    if is_na(src):
        return NA
    volume = to_num(interp.bars["volume"][interp.bar])
    raw = to_num(src) * volume
    prev = state.get("prev_src")
    state["prev_src"] = to_num(src)
    pos = raw if prev is not None and to_num(src) > to_num(prev) else 0.0
    neg = raw if prev is not None and to_num(src) < to_num(prev) else 0.0
    pos_window = _window(state, "pos", pos, length)
    neg_window = _window(state, "neg", neg, length)
    if pos_window is None or neg_window is None:
        return NA
    pos_sum = sum(pos_window)
    neg_sum = sum(neg_window)
    if neg_sum == 0:
        return 100.0 if pos_sum > 0 else 50.0
    return 100.0 - 100.0 / (1.0 + pos_sum / neg_sum)


def _ta_cci(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 20))
    if is_na(src):
        return NA
    window = _window(state, "cci", to_num(src), length)
    if window is None:
        return NA
    mean = sum(window) / length
    dev = _dev_window(window)
    if dev == 0:
        return NA
    return (to_num(src) - mean) / (0.015 * dev)


def _ta_wpr(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    length = _int_arg(args[0] if args else kwargs.get("length", 14))
    high_window = _window(state, "high", interp.bars["high"][interp.bar], length)
    low_window = _window(state, "low", interp.bars["low"][interp.bar], length)
    if high_window is None or low_window is None:
        return NA
    highest = max(high_window)
    lowest = min(low_window)
    if highest == lowest:
        return NA
    return (highest - interp.bars["close"][interp.bar]) / (highest - lowest) * -100.0


def _ta_cmo(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 14))
    if is_na(src):
        return NA
    prev = state.get("prev_src")
    state["prev_src"] = to_num(src)
    change = 0.0 if prev is None or is_na(prev) else to_num(src) - to_num(prev)
    up = max(change, 0.0)
    down = max(-change, 0.0)
    up_window = _window(state, "up", up, length)
    down_window = _window(state, "down", down, length)
    if up_window is None or down_window is None:
        return NA
    up_sum = sum(up_window)
    down_sum = sum(down_window)
    if up_sum + down_sum == 0:
        return 0.0
    return 100.0 * (up_sum - down_sum) / (up_sum + down_sum)


def _ta_tsi(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    short = _int_arg(args[1] if len(args) > 1 else kwargs.get("short", 13))
    long = _int_arg(args[2] if len(args) > 2 else kwargs.get("long", 25))
    if is_na(src):
        return NA
    prev = state.get("prev_src")
    state["prev_src"] = to_num(src)
    change = 0.0 if prev is None or is_na(prev) else to_num(src) - to_num(prev)
    e1 = _ema(state, "e1", change, long)
    e2 = _ema(state, "e2", e1, short)
    a1 = _ema(state, "a1", abs(change), long)
    a2 = _ema(state, "a2", a1, short)
    if is_na(e2) or is_na(a2) or to_num(a2) == 0:
        return NA
    return 100.0 * to_num(e2) / to_num(a2)


def _ta_kc(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 20))
    mult = to_num(args[2] if len(args) > 2 else kwargs.get("mult", 2.0))
    if is_na(src):
        return (NA, NA, NA)
    middle = _ema(state, "middle", src, length)
    tr = _ta_tr(interp, state, [], {})
    range_ema = _ema(state, "range", tr, length)
    if is_na(middle) or is_na(range_ema):
        return (NA, NA, NA)
    width = to_num(range_ema) * mult
    return (middle, to_num(middle) + width, to_num(middle) - width)


def _ta_dmi(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    di_length = _int_arg(args[0] if args else kwargs.get("diLength", 14))
    adx_smoothing = _int_arg(args[1] if len(args) > 1 else kwargs.get("adxSmoothing", 14))
    high = interp.bars["high"][interp.bar]
    low = interp.bars["low"][interp.bar]
    prev_high = interp.bars["high"][interp.bar - 1] if interp.bar > 0 else high
    prev_low = interp.bars["low"][interp.bar - 1] if interp.bar > 0 else low
    up_move = high - prev_high
    down_move = prev_low - low
    plus_dm = up_move if up_move > down_move and up_move > 0 else 0.0
    minus_dm = down_move if down_move > up_move and down_move > 0 else 0.0
    tr = _ta_tr(interp, state, [], {})
    tr_rma = _rma(state, "tr", tr, di_length)
    plus_rma = _rma(state, "plus", plus_dm, di_length)
    minus_rma = _rma(state, "minus", minus_dm, di_length)
    if is_na(tr_rma) or is_na(plus_rma) or is_na(minus_rma) or to_num(tr_rma) == 0:
        return (NA, NA, NA)
    plus_di = 100.0 * to_num(plus_rma) / to_num(tr_rma)
    minus_di = 100.0 * to_num(minus_rma) / to_num(tr_rma)
    denom = plus_di + minus_di
    dx = 100.0 * abs(plus_di - minus_di) / denom if denom != 0 else 0.0
    adx = _rma(state, "adx", dx, adx_smoothing)
    return (plus_di, minus_di, adx)


def _ta_sar(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    start = to_num(args[0] if args else kwargs.get("start", 0.02))
    inc = to_num(args[1] if len(args) > 1 else kwargs.get("inc", 0.02))
    max_af = to_num(args[2] if len(args) > 2 else kwargs.get("max", 0.2))
    high = interp.bars["high"][interp.bar]
    low = interp.bars["low"][interp.bar]
    if "sar" not in state:
        state["trend"] = 1
        state["sar"] = low
        state["ep"] = high
        state["af"] = start
        return low
    trend = state["trend"]
    sar = state["sar"]
    ep = state["ep"]
    af = state["af"]
    sar = sar + af * (ep - sar)
    if trend > 0:
        if low < sar:
            trend = -1
            sar = ep
            ep = low
            af = start
        else:
            if high > ep:
                ep = high
                af = min(af + inc, max_af)
            sar = min(sar, low)
    else:
        if high > sar:
            trend = 1
            sar = ep
            ep = high
            af = start
        else:
            if low < ep:
                ep = low
                af = min(af + inc, max_af)
            sar = max(sar, high)
    state["trend"] = trend
    state["sar"] = sar
    state["ep"] = ep
    state["af"] = af
    return sar


def _ta_supertrend(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    factor = to_num(args[0] if args else kwargs.get("factor", 3.0))
    atr_period = _int_arg(args[1] if len(args) > 1 else kwargs.get("atrPeriod", 10))
    high = interp.bars["high"][interp.bar]
    low = interp.bars["low"][interp.bar]
    close = interp.bars["close"][interp.bar]
    hl2 = (high + low) / 2.0
    atr = _rma(state, "atr", _tr_at(interp.bars, interp.bar), atr_period)
    if is_na(atr):
        return (NA, NA)
    basic_upper = hl2 + factor * to_num(atr)
    basic_lower = hl2 - factor * to_num(atr)
    prev_upper = state.get("upper")
    prev_lower = state.get("lower")
    prev_close = interp.bars["close"][interp.bar - 1] if interp.bar > 0 else None
    if prev_upper is None or prev_lower is None or prev_close is None:
        final_upper = basic_upper
        final_lower = basic_lower
    else:
        final_upper = basic_upper if basic_upper < prev_upper or prev_close > prev_upper else prev_upper
        final_lower = basic_lower if basic_lower > prev_lower or prev_close < prev_lower else prev_lower
    prev_supertrend = state.get("supertrend")
    if prev_supertrend is None:
        direction = 1
    elif prev_supertrend == prev_upper:
        direction = -1 if close > final_upper else 1
    else:
        direction = 1 if close < final_lower else -1
    supertrend = final_lower if direction == -1 else final_upper
    state["upper"] = final_upper
    state["lower"] = final_lower
    state["supertrend"] = supertrend
    return (supertrend, direction)


def _ta_alma(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    length = _int_arg(args[1] if len(args) > 1 else kwargs.get("length", 9))
    offset = to_num(args[2] if len(args) > 2 else kwargs.get("offset", 0.85))
    sigma = to_num(args[3] if len(args) > 3 else kwargs.get("sigma", 6.0))
    if is_na(src) or length <= 0:
        return NA
    window = _window(state, "alma", to_num(src), length)
    if window is None:
        return NA
    m = offset * (length - 1)
    weights = [math.exp(-((i - m) ** 2) / (2 * sigma * sigma)) for i in range(length)]
    total = sum(weights)
    if total == 0:
        return NA
    return sum(weights[i] * window[i] for i in range(length)) / total


def _ta_swma(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else kwargs.get("source", NA)
    if is_na(src):
        return NA
    window = _window(state, "swma", to_num(src), 4)
    if window is None:
        return NA
    return (window[0] * 1 + window[1] * 2 + window[2] * 2 + window[3] * 1) / 6.0


def _ta_pvt(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    close = interp.bars["close"][interp.bar]
    volume = to_num(interp.bars["volume"][interp.bar])
    prev = state.get("prev_close")
    state["prev_close"] = close
    total = state.get("pvt", 0.0)
    if prev is not None and prev != 0:
        total += (close - prev) / prev * volume
    state["pvt"] = total
    return total


def _ta_pivot(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any], *, high: bool) -> Any:
    implicit_source = interp.bars["high"][interp.bar] if high else interp.bars["low"][interp.bar]
    if "source" in kwargs:
        src = kwargs["source"]
        left = _int_arg(args[0] if args else kwargs.get("leftbars", 5))
        right = _int_arg(args[1] if len(args) > 1 else kwargs.get("rightbars", 5))
    elif len(args) >= 3:
        src = args[0]
        left = _int_arg(args[1])
        right = _int_arg(args[2])
    elif len(args) == 2:
        src = implicit_source
        left = _int_arg(args[0])
        right = _int_arg(args[1])
    elif len(args) == 1 and ("leftbars" in kwargs or "rightbars" in kwargs):
        src = args[0]
        left = _int_arg(kwargs.get("leftbars", 5))
        right = _int_arg(kwargs.get("rightbars", 5))
    elif len(args) == 1:
        src = implicit_source
        left = _int_arg(args[0])
        right = _int_arg(kwargs.get("rightbars", 5))
    else:
        src = kwargs.get("source", implicit_source)
        left = _int_arg(kwargs.get("leftbars", 5))
        right = _int_arg(kwargs.get("rightbars", 5))
    if is_na(src):
        return NA
    window = _window(state, "pivot_high" if high else "pivot_low", to_num(src), left + right + 1)
    if window is None:
        return NA
    candidate = window[left]
    if high:
        return candidate if candidate == max(window) and window.count(candidate) == 1 else NA
    return candidate if candidate == min(window) and window.count(candidate) == 1 else NA


def _ta_fixnan(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    value = args[0] if args else NA
    if not is_na(value):
        state["last"] = value
        return value
    return state.get("last", NA)


def _ta_nz(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    value = args[0] if args else NA
    replacement = args[1] if len(args) > 1 else kwargs.get("replacement", 0)
    return replacement if is_na(value) else value


def _ta_na(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    return is_na(args[0]) if args else True


def _ta_iff(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    if len(args) < 3:
        return NA
    return args[1] if to_bool(args[0]) else args[2]


def _ta_sum(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else NA
    length = _int_arg(args[1] if len(args) > 1 else 14)
    if is_na(src):
        return NA
    window = _window(state, "sum", to_num(src), length)
    return sum(window) if window is not None else NA


def _ta_percentrank(interp: _Interpreter, state: dict[str, Any], args: list[Any], kwargs: dict[str, Any]) -> Any:
    src = args[0] if args else NA
    length = _int_arg(args[1] if len(args) > 1 else 14)
    if is_na(src):
        return NA
    window = _window(state, "percentrank", to_num(src), length)
    if window is None:
        return NA
    current = window[-1]
    return sum(1 for v in window if v <= current) / len(window) * 100.0


_TA_FUNCTIONS: dict[str, Any] = {
    "ema": _ta_ema,
    "sma": _ta_sma,
    "wma": _ta_wma,
    "rma": _ta_rma,
    "hma": _ta_hma,
    "vwma": _ta_vwma,
    "rsi": _ta_rsi,
    "macd": _ta_macd,
    "tr": _ta_tr,
    "atr": _ta_atr,
    "bb": _ta_bb,
    "stoch": _ta_stoch,
    "crossover": _ta_crossover,
    "crossunder": _ta_crossunder,
    "cross": _ta_cross,
    "highest": _ta_highest,
    "lowest": _ta_lowest,
    "highestbars": _ta_highestbars,
    "lowestbars": _ta_lowestbars,
    "change": _ta_change,
    "roc": _ta_roc,
    "mom": _ta_mom,
    "stdev": _ta_stdev,
    "dev": _ta_dev,
    "variance": _ta_variance,
    "linreg": _ta_linreg,
    "correlation": _ta_correlation,
    "percentile_linear_interpolation": lambda i, s, a, k: _ta_percentile(i, s, a, k, linear=True),
    "percentile_nearest_rank": lambda i, s, a, k: _ta_percentile(i, s, a, k, linear=False),
    "median": _ta_median,
    "valuewhen": _ta_valuewhen,
    "barssince": _ta_barssince,
    "cum": _ta_cum,
    "rising": _ta_rising,
    "falling": _ta_falling,
    "vwap": _ta_vwap,
    "obv": _ta_obv,
    "mfi": _ta_mfi,
    "cci": _ta_cci,
    "wpr": _ta_wpr,
    "cmo": _ta_cmo,
    "tsi": _ta_tsi,
    "kc": _ta_kc,
    "dmi": _ta_dmi,
    "sar": _ta_sar,
    "supertrend": _ta_supertrend,
    "alma": _ta_alma,
    "swma": _ta_swma,
    "pvt": _ta_pvt,
    "pivothigh": lambda i, s, a, k: _ta_pivot(i, s, a, k, high=True),
    "pivotlow": lambda i, s, a, k: _ta_pivot(i, s, a, k, high=False),
    "fixnan": _ta_fixnan,
    "nz": _ta_nz,
    "na": _ta_na,
    "iff": _ta_iff,
    "sum": _ta_sum,
    "percentrank": _ta_percentrank,
}

_LEGACY_MATH = frozenset(
    {
        "abs",
        "max",
        "min",
        "round",
        "floor",
        "ceil",
        "pow",
        "sqrt",
        "log",
        "exp",
        "sign",
        "avg",
        "sum",
        "variance",
        "stdev",
        "percentrank",
        "sin",
        "cos",
        "tan",
        "asin",
        "acos",
        "atan",
        "todegrees",
        "toradians",
        "random",
        "round_to_mintick",
    }
)

_NOOP_FUNCTIONS = frozenset(
    {
        "plot",
        "plotshape",
        "plotchar",
        "plotcandle",
        "plotbar",
        "plotarrow",
        "bgcolor",
        "barcolor",
        "fill",
        "hline",
        "alertcondition",
        "alert",
        "strategy",
        "study",
        "indicator",
        "library",
    }
)


# ---------------------------------------------------------------------------
# Public entry point
# ---------------------------------------------------------------------------


def _infer_timeframe(index: pd.DatetimeIndex) -> dict[str, Any]:
    seconds = 86400.0
    if len(index) >= 2:
        deltas = index.to_series().diff().dropna()
        if len(deltas):
            median = deltas.median()
            seconds = float(median.total_seconds())
    if seconds <= 60:
        period, multiplier, is_intraday = "1", 1, True
    elif seconds <= 300:
        period, multiplier, is_intraday = "5", 5, True
    elif seconds <= 900:
        period, multiplier, is_intraday = "15", 15, True
    elif seconds <= 1800:
        period, multiplier, is_intraday = "30", 30, True
    elif seconds <= 3600:
        period, multiplier, is_intraday = "60", 60, True
    elif seconds <= 14400:
        period, multiplier, is_intraday = "240", 240, True
    elif seconds <= 86400:
        period, multiplier, is_intraday = "D", 1, False
    elif seconds <= 604800:
        period, multiplier, is_intraday = "W", 1, False
    else:
        period, multiplier, is_intraday = "M", 1, False
    return {
        "period": period,
        "multiplier": multiplier,
        "isintraday": is_intraday,
        "isdaily": period == "D",
        "isweekly": period == "W",
        "ismonthly": period == "M",
        "isdwm": period in ("D", "W", "M"),
        "seconds": seconds,
    }


def _frame_to_bars(frame: pd.DataFrame) -> dict[str, list[float]]:
    def column(name: str, default: float = 0.0) -> list[float]:
        if name in frame.columns:
            return [float(v) if not pd.isna(v) else default for v in frame[name].tolist()]
        return [default] * len(frame)

    close = column("close")
    open_ = column("open") if "open" in frame.columns else list(close)
    high = column("high") if "high" in frame.columns else list(close)
    low = column("low") if "low" in frame.columns else list(close)
    volume = column("volume") if "volume" in frame.columns else [0.0] * len(frame)
    index = frame.index
    if isinstance(index, pd.DatetimeIndex):
        times = [int(ts.value // 1_000_000) for ts in index]
    else:
        times = [int(pd.Timestamp(ts).value // 1_000_000) for ts in index]
    return {"open": open_, "high": high, "low": low, "close": close, "volume": volume, "time": times}


def run_pine_program(
    program: dict[str, Any],
    data_map: dict[str, pd.DataFrame],
    params: dict[str, Any] | None = None,
) -> dict[str, pd.Series]:
    """Run a translated Pine program over every symbol's OHLCV frame.

    Args:
        program: Compiled program dict (AST + inputs + functions + decl).
        data_map: Symbol -> OHLCV DataFrame with a DatetimeIndex.
        params: Optional input overrides keyed by input variable name.

    Returns:
        Symbol -> target-position Series (values in ``[-1, 1]``).
    """
    signals: dict[str, pd.Series] = {}
    for symbol, frame in data_map.items():
        if frame is None or frame.empty:
            signals[symbol] = pd.Series(dtype=float)
            continue
        bars = _frame_to_bars(frame)
        timeframe = _infer_timeframe(frame.index if isinstance(frame.index, pd.DatetimeIndex) else pd.DatetimeIndex(frame.index))
        interpreter = _Interpreter(program, bars, symbol, params, timeframe)
        values = interpreter.run()
        series = pd.Series(values, index=frame.index, dtype=float)
        series = series.clip(-1.0, 1.0)
        signals[symbol] = series
    return signals
