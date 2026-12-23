"""Pine Script parser, translator, runtime, and codegen tests for the vault."""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from src.vault.pine.codegen import generate_engine_source
from src.vault.pine.lexer import split_logical_lines
from src.vault.pine.parser import PineParseError, parse_pine
from src.vault.pine.translator import translate_pine
from src.vault.pine_runtime import run_pine_program
from src.vault.validate import synthetic_ohlcv

MA_CROSS = """//@version=5
strategy("MA Cross", overlay=true, initial_capital=10000)
fastLen = input.int(5, "Fast")
slowLen = input.int(20, "Slow")
fast = ta.sma(close, fastLen)
slow = ta.sma(close, slowLen)
if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("Long")
"""

RSI_STRATEGY = """//@version=5
strategy("RSI Reversion", overlay=true)
len = input.int(14, "RSI Length")
r = ta.rsi(close, len)
if r < 30
    strategy.entry("Long", strategy.long)
if r > 70
    strategy.close("Long")
"""

EXIT_STRATEGY = """//@version=5
strategy("Exit Strategy", overlay=true)
fast = ta.ema(close, 9)
slow = ta.ema(close, 21)
if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
strategy.exit("Exit", "Long", loss=100, profit=200)
"""

CLOSED_TRADES = """//@version=5
strategy("Closed Trades", overlay=true)
strategy.risk.allow_entry_in(strategy.direction.long)
fast = ta.sma(close, 5)
slow = ta.sma(close, 20)
if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("Long")
if strategy.closedtrades > 0
    lastProfit = strategy.closedtrades.profit(strategy.closedtrades - 1)
    lastEntry = strategy.closedtrades.entry_price(strategy.closedtrades - 1)
"""

HTF_STRATEGY = """//@version=5
strategy("HTF")
htf = request.security(syminfo.tickerid, "D", close)
if close > htf
    strategy.entry("Long", strategy.long)
"""


def _run(source: str, frame: pd.DataFrame | None = None) -> tuple[dict, dict]:
    result = translate_pine(source)
    assert result.status == "translated", (result.reason_code, result.reason)
    data = frame if frame is not None else synthetic_ohlcv(240, seed=11)
    signals = run_pine_program(result.program, {"TEST": data}, {})
    return result, signals


def test_lexer_splits_logical_lines_and_handles_continuations():
    lines = split_logical_lines("x = 1 +\n    2\ny = x[1]\n")
    assert [line.text for line in lines] == ["x = 1 + 2", "y = x[1]"]


def test_parser_handles_typed_declarations_ternaries_and_generics():
    ast = parse_pine(
        "var float x = na\n"
        "var array<float> arr = array.new<float>(0)\n"
        "y = close > open ? 1 : -1\n"
        "if method == \"ATR\"\n"
        "    x := y\n"
    )
    assert ast["t"] == "program"
    assert len(ast["body"]) == 4


def test_parser_reports_syntax_errors():
    with pytest.raises(PineParseError):
        parse_pine("if close >\n    strategy.entry(\"x\", strategy.long)\n")


def test_translate_ma_cross_extracts_inputs_and_decl():
    result = translate_pine(MA_CROSS)
    assert result.status == "translated"
    assert result.decl["title"] == "MA Cross"
    names = [spec["name"] for spec in result.inputs]
    assert names == ["fastLen", "slowLen"]
    assert result.inputs[0]["default"] == 5
    assert result.inputs[1]["default"] == 20


def test_translate_unsupported_security_is_classified():
    result = translate_pine(HTF_STRATEGY)
    assert result.status == "unsupported"
    assert result.reason_code == "multi_timeframe_security"


def test_runtime_ma_cross_produces_target_positions():
    _, signals = _run(MA_CROSS)
    series = signals["TEST"]
    assert len(series) == 240
    assert set(series.unique()) <= {-1.0, 0.0, 1.0}
    assert int((series.diff().fillna(0) != 0).sum()) >= 2


def test_runtime_rsi_strategy_enters_and_exits():
    _, signals = _run(RSI_STRATEGY)
    series = signals["TEST"]
    assert set(series.unique()) <= {0.0, 1.0}
    assert series.max() == 1.0


def test_runtime_exit_strategy_runs_and_stays_in_range():
    _, signals = _run(EXIT_STRATEGY)
    series = signals["TEST"]
    assert series.between(-1.0, 1.0).all()
    assert series.notna().all()


def test_runtime_closedtrades_and_allow_entry_in():
    result, signals = _run(CLOSED_TRADES)
    assert result.status == "translated"
    series = signals["TEST"]
    assert series.between(0.0, 1.0).all()


def test_codegen_embeds_program_and_contract():
    result = translate_pine(MA_CROSS)
    source = generate_engine_source(
        result,
        strategy_id="test-ma-cross",
        name="MA Cross",
        author="tester",
        language="PineScript",
        source_url="https://example.invalid/strategy",
        vault_commit="deadbeef",
    )
    assert "class SignalEngine" in source
    assert "run_pine_program(_PROGRAM, data_map, self.params)" in source
    assert "test-ma-cross" in source
    namespace: dict = {}
    exec(compile(source, "<engine>", "exec"), namespace)
    engine = namespace["SignalEngine"]()
    frame = synthetic_ohlcv(240, seed=11)
    out = engine.generate({"TEST": frame})
    assert set(out["TEST"].unique()) <= {-1.0, 0.0, 1.0}


def test_translate_input_source_default_is_source_kind():
    source = """//@version=4
strategy("Source Input")
src = input(close)
len = input(3)
ma = sma(src, len)
if close > ma
    strategy.entry("Long", strategy.long)
"""
    result = translate_pine(source)
    assert result.status == "translated"
    by_name = {spec["name"]: spec for spec in result.inputs}
    assert by_name["src"]["kind"] == "source"
    assert by_name["src"]["default"] == "close"
    _, signals = _run(source)
    assert signals["TEST"].between(-1.0, 1.0).all()


def test_translate_comma_separated_statements_and_block_inputs():
    source = """//@version=4
strategy("Comma Statements")
src = close,
len1 = input(3, minval=1, title="Fast")
len2 = input(10, minval=1, title="Slow")
fast = ema(src, len1)
slow = ema(src, len2)
if crossover(fast, slow)
    strategy.entry("Long", strategy.long)
"""
    result = translate_pine(source)
    assert result.status == "translated"
    names = [spec["name"] for spec in result.inputs]
    assert names == ["len1", "len2"]
    _, signals = _run(source)
    assert signals["TEST"].between(-1.0, 1.0).all()


def test_runtime_avg_averages_arguments_and_propagates_na():
    source = """//@version=4
strategy("Avg")
x = avg(close, open)
y = avg(close, na)
if x > 0
    strategy.entry("Long", strategy.long)
if y > 0
    strategy.entry("Short", strategy.short)
"""
    _, signals = _run(source)
    series = signals["TEST"]
    assert series.eq(1.0).all()


def test_runtime_ta_with_na_length_returns_na_instead_of_raising():
    source = """//@version=4
strategy("Na Length")
len = na
m = ema(close, len)
if close > m
    strategy.entry("Long", strategy.long)
"""
    _, signals = _run(source)
    assert signals["TEST"].eq(0.0).all()


def test_runtime_array_sort_handles_na_values():
    source = """//@version=5
strategy("Array Sort")
var values = array.new_float(0)
array.push(values, close)
array.push(values, na)
array.push(values, open)
array.sort(values)
if array.get(values, 0) > 0
    strategy.entry("Long", strategy.long)
"""
    _, signals = _run(source)
    assert signals["TEST"].between(-1.0, 1.0).all()


def test_runtime_function_parameter_and_local_history_persist_across_bars():
    source = """//@version=5
strategy("Function History")
f(x) =>
    y = x
    y[1]
prev = f(close)
if not na(prev) and prev > 0
    strategy.entry("Long", strategy.long)
"""
    _, signals = _run(source)
    series = signals["TEST"]
    assert series.iloc[0] == 0.0
    assert series.max() == 1.0


def test_runtime_legacy_boolean_directions_place_short_and_long():
    source = """//@version=4
strategy("Legacy Bool")
if bar_index == 0
    strategy.entry("Short", false)
if bar_index == 2
    strategy.entry("Long", true)
"""
    _, signals = _run(source)
    series = signals["TEST"]
    assert series.iloc[0] == -1.0
    assert series.iloc[2] == 1.0

    keyword = """//@version=4
strategy("Legacy Keyword")
if bar_index == 0
    strategy.entry("Short", long=false)
"""
    _, kw_signals = _run(keyword)
    assert kw_signals["TEST"].iloc[0] == -1.0


def test_runtime_market_entry_fills_next_open_and_exit_uses_fill_price():
    index = pd.date_range("2024-01-02", periods=4, freq="B")
    frame = pd.DataFrame(
        {
            "open": [100.0, 120.0, 121.0, 121.0],
            "high": [101.0, 121.0, 123.0, 121.0],
            "low": [99.0, 119.0, 120.0, 120.0],
            "close": [100.0, 120.5, 122.0, 121.0],
            "volume": [1000.0] * 4,
        },
        index=index,
    )
    source = """//@version=5
strategy("Market Fill")
if bar_index == 0
    strategy.entry("Long", strategy.long)
    strategy.exit("Exit", "Long", profit=200)
"""
    _, signals = _run(source, frame)
    series = signals["TEST"]
    assert series.iloc[0] == 1.0
    assert series.iloc[1] == 1.0
    assert series.iloc[2] == 0.0


def test_runtime_implicit_source_pivots_use_high_and_low():
    values = [1.0, 2.0, 3.0, 4.0, 5.0, 4.0, 3.0, 2.0, 1.0, 2.0, 3.0, 4.0, 5.0, 4.0, 3.0, 2.0, 1.0]
    index = pd.date_range("2024-01-02", periods=len(values), freq="B")
    frame = pd.DataFrame(
        {
            "open": values,
            "high": values,
            "low": values,
            "close": values,
            "volume": [1000.0] * len(values),
        },
        index=index,
    )
    source = """//@version=5
strategy("Pivot")
swh = ta.pivothigh(4, 2)
swl = ta.pivotlow(4, 2)
if not na(swh)
    strategy.entry("Long", strategy.long)
if not na(swl)
    strategy.entry("Short", strategy.short)
"""
    _, signals = _run(source, frame)
    series = signals["TEST"]
    assert series.max() == 1.0
    assert series.min() == -1.0


def test_runtime_calendar_and_tr_builtin_series():
    frame = synthetic_ohlcv(60, seed=5)
    frame.index = pd.date_range("2024-01-02 10:00", periods=60, freq="B")
    source = """//@version=5
strategy("Builtins")
prev_hour = hour[1]
if hour >= 9 and prev_hour >= 9 and tr > 0
    strategy.entry("Long", strategy.long)
"""
    _, signals = _run(source, frame)
    series = signals["TEST"]
    assert series.iloc[0] == 0.0
    assert series.max() == 1.0


def _reference_supertrend(frame: pd.DataFrame, factor: float = 3.0, period: int = 10) -> list[float]:
    high = frame["high"].tolist()
    low = frame["low"].tolist()
    close = frame["close"].tolist()
    seed: list[float] = []
    prev_atr: float | None = None
    prev_upper: float | None = None
    prev_lower: float | None = None
    prev_st: float | None = None
    expected: list[float] = []
    for i in range(len(close)):
        tr = high[i] - low[i] if i == 0 else max(high[i] - low[i], abs(high[i] - close[i - 1]), abs(low[i] - close[i - 1]))
        if prev_atr is None:
            seed.append(tr)
            if len(seed) < period:
                atr = None
            else:
                atr = sum(seed[-period:]) / period
        else:
            atr = prev_atr + (tr - prev_atr) / period
        if atr is None:
            expected.append(0.0)
            continue
        hl2 = (high[i] + low[i]) / 2.0
        basic_upper = hl2 + factor * atr
        basic_lower = hl2 - factor * atr
        if prev_upper is None or prev_lower is None or i == 0:
            final_upper = basic_upper
            final_lower = basic_lower
        else:
            final_upper = basic_upper if basic_upper < prev_upper or close[i - 1] > prev_upper else prev_upper
            final_lower = basic_lower if basic_lower > prev_lower or close[i - 1] < prev_lower else prev_lower
        if prev_st is None:
            direction = 1
        elif prev_st == prev_upper:
            direction = -1 if close[i] > final_upper else 1
        else:
            direction = 1 if close[i] < final_lower else -1
        st = final_lower if direction == -1 else final_upper
        expected.append(1.0 if direction < 0 else -1.0)
        prev_atr = atr
        prev_upper, prev_lower, prev_st = final_upper, final_lower, st
    return expected


def test_runtime_supertrend_matches_pine_reference_values():
    source = """//@version=5
strategy("Supertrend")
[st, dir] = ta.supertrend(3, 10)
if dir < 0
    strategy.entry("Long", strategy.long)
if dir > 0
    strategy.entry("Short", strategy.short)
"""
    frame = synthetic_ohlcv(120, seed=13)
    _, signals = _run(source, frame)
    expected = _reference_supertrend(frame)
    assert signals["TEST"].tolist() == expected


def test_runtime_calendar_functions_honor_explicit_time_argument():
    frame = synthetic_ohlcv(30, seed=5)
    frame.index = pd.date_range("2024-01-02 10:00", periods=30, freq="B")
    source = """//@version=5
strategy("Explicit Time")
h = hour(timestamp("2024-01-02T03:45:00"))
m = minute(timestamp("2024-01-02T03:45:00"))
if h == 3 and m == 45
    strategy.entry("Long", strategy.long)
"""
    _, signals = _run(source, frame)
    assert signals["TEST"].max() == 1.0


def test_runtime_equity_mark_does_not_credit_entry_gap():
    index = pd.date_range("2024-01-02", periods=3, freq="B")
    frame = pd.DataFrame(
        {
            "open": [100.0, 120.0, 121.0],
            "high": [101.0, 122.0, 122.0],
            "low": [99.0, 119.0, 120.0],
            "close": [100.0, 121.0, 121.0],
            "volume": [1000.0] * 3,
        },
        index=index,
    )
    source = """//@version=5
strategy("Equity Gap")
if bar_index == 0
    strategy.entry("Long", strategy.long)
if bar_index == 1 and strategy.equity > 110000
    strategy.entry("Bad", strategy.short)
"""
    _, signals = _run(source, frame)
    assert signals["TEST"].iloc[1] == 1.0


def test_runtime_close_on_pending_entry_is_ignored():
    source = """//@version=5
strategy("Close Pending")
if bar_index == 0
    strategy.entry("Long", strategy.long)
    strategy.close("Long")
"""
    _, signals = _run(source)
    assert signals["TEST"].iloc[1] == 1.0
