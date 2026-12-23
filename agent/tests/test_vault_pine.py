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
