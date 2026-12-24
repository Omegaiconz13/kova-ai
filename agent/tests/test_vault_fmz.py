"""FMZ JavaScript/Python pattern porter tests."""

from __future__ import annotations

import pandas as pd

from src.vault.fmz import port_fmz
from src.vault.validate import synthetic_ohlcv

MA_TREND_JS = """/*backtest
start: 2020-01-01 00:00:00
end: 2021-01-01 00:00:00
period: 1d
exchanges: [{"eid":"Binance","currency":"BTC_USDT"}]
*/
function main() {
    var records = exchange.GetRecords(PERIOD_D1);
    var ma = TA.MA(records, PERIOD);
    var lastMa = ma[ma.length - 1];
    var lastK = records[records.length - 1];
    if (lastK.Close >= lastMa) {
        exchange.Buy(ticker.Last, 1);
    } else if (lastK.Close < lastMa) {
        exchange.Sell(ticker.Last, 1);
    }
}
"""

MA_CROSS_JS = """function main() {
    var records = exchange.GetRecords(PERIOD_M15);
    var fast = TA.MA(records, FastPeriod);
    var slow = TA.MA(records, SlowPeriod);
    var n = _Cross(fast, slow);
    if (n > 0) exchange.Buy(ticker.Last, 1);
    if (n < 0) exchange.Sell(ticker.Last, 1);
}
"""

RSI_PY = """import talib
rsi_period = 14
rsi_buy = 30
rsi_sell = 70
while True:
    records = exchange.GetRecords()
    rsi = talib.RSI(records.Close, timeperiod=rsi_period)
    if rsi[-1] < rsi_buy:
        exchange.Buy(ticker.Sell, 1)
    elif rsi[-1] > rsi_sell:
        exchange.Sell(ticker.Buy, 1)
"""

MACD_JS = """function main() {
    var records = exchange.GetRecords();
    var macd = TA.MACD(records, 12, 26, 9);
    var dif = macd[0];
    var dea = macd[1];
    if (dif[dif.length - 1] > dea[dea.length - 1]) exchange.Buy(ticker.Last, 1);
    if (dif[dif.length - 1] < dea[dea.length - 1]) exchange.Sell(ticker.Last, 1);
}
"""

BOLL_JS = """function main() {
    var records = exchange.GetRecords();
    var bb = TA.BOLL(records, 20, 2);
    var close = records[records.length - 1].Close;
    if (close < bb[2][bb[2].length - 1]) exchange.Buy(ticker.Last, 1);
    if (close > bb[0][bb[0].length - 1]) exchange.Sell(ticker.Last, 1);
}
"""

GRID_JS = """function main() {
    var grid = [];
    while (true) {
        var records = exchange.GetRecords();
        exchange.Buy(ticker.Last, 1);
        exchange.Sell(ticker.Last, 1);
    }
}
"""

WEBSOCKET_JS = """var ws = new WebSocket("wss://example.invalid");
ws.on('message', function(msg) { Log(msg); });
"""

ACCOUNT_PY = """account = exchange.GetAccount()
orders = exchange.GetOrders()
exchange.CancelOrder(orders[0]["Id"])
"""

TICKER_JS = """function main() {
    while (true) {
        var ticker = exchange.GetTicker();
        if (ticker.Last > 100) exchange.Buy(ticker.Last, 1);
        else exchange.Sell(ticker.Last, 1);
    }
}
"""

INDICATOR_JS = """function main() {
    var records = exchange.GetRecords();
    var ma = TA.MA(records, 20);
    Plot("MA", ma[ma.length - 1]);
}
"""


def _run_engine(source: str, frame: pd.DataFrame | None = None) -> pd.Series:
    namespace: dict = {}
    exec(compile(source, "<fmz-engine>", "exec"), namespace)
    engine = namespace["SignalEngine"]()
    data = frame if frame is not None else synthetic_ohlcv(240, seed=5)
    signals = engine.generate({"TEST": data})
    return signals["TEST"]


def test_ma_trend_template():
    result = port_fmz(MA_TREND_JS, "javascript", strategy_id="ma-trend", arguments=[{"name": "PERIOD", "default": "120"}])
    assert result.status == "translated"
    assert result.template == "ma_trend"
    assert result.params["period"] == 120
    series = _run_engine(result.engine_source)
    assert set(series.unique()) <= {0.0, 1.0}


def test_ma_cross_template_uses_arguments():
    result = port_fmz(
        MA_CROSS_JS,
        "javascript",
        strategy_id="ma-cross",
        arguments=[{"name": "FastPeriod", "default": "5"}, {"name": "SlowPeriod", "default": "20"}],
    )
    assert result.status == "translated"
    assert result.template == "ma_cross"
    assert result.params["fast_period"] == 5
    assert result.params["slow_period"] == 20
    series = _run_engine(result.engine_source)
    assert set(series.unique()) <= {0.0, 1.0}


def test_rsi_reversion_template():
    result = port_fmz(RSI_PY, "python", strategy_id="rsi")
    assert result.status == "translated"
    assert result.template == "rsi_reversion"
    assert result.params["period"] == 14
    assert result.params["buy_threshold"] == 30.0
    assert result.params["sell_threshold"] == 70.0
    series = _run_engine(result.engine_source)
    assert set(series.unique()) <= {0.0, 1.0}


def test_macd_cross_template():
    result = port_fmz(MACD_JS, "javascript", strategy_id="macd")
    assert result.status == "translated"
    assert result.template == "macd_cross"
    series = _run_engine(result.engine_source)
    assert set(series.unique()) <= {0.0, 1.0}


def test_bollinger_reversion_template():
    result = port_fmz(BOLL_JS, "javascript", strategy_id="boll")
    assert result.status == "translated"
    assert result.template == "bollinger_reversion"
    assert result.params["breakout"] is False
    series = _run_engine(result.engine_source)
    assert set(series.unique()) <= {0.0, 1.0}


def test_not_portable_reasons():
    assert port_fmz(GRID_JS, "javascript", strategy_id="grid").reason_code == "fmz_grid"
    assert port_fmz(WEBSOCKET_JS, "javascript", strategy_id="ws").reason_code == "fmz_websocket"
    assert port_fmz(ACCOUNT_PY, "python", strategy_id="acct").reason_code == "fmz_account_tool"
    assert port_fmz(TICKER_JS, "javascript", strategy_id="tick").reason_code == "fmz_ticker_bot"
    assert port_fmz(INDICATOR_JS, "javascript", strategy_id="ind").reason_code == "fmz_indicator_only"
    assert port_fmz("", "MyLanguage", strategy_id="ml").reason_code == "mylanguage_proprietary"
    assert port_fmz("", "cpp", strategy_id="cpp").reason_code == "cpp_low_latency"


MA_RSI_JS = """function main() {
    var records = exchange.GetRecords();
    var fast = TA.MA(records, 5);
    var slow = TA.MA(records, 20);
    var rsi = TA.RSI(records, 10);
    var n = _Cross(fast, slow);
    if (n > 0 && rsi[-1] < 30) exchange.Buy(ticker.Last, 1);
    if (n < 0 && rsi[-1] > 70) exchange.Sell(ticker.Last, 1);
}
"""

BOLL_CROSS_JS = """function main() {
    var records = exchange.GetRecords();
    var bb = TA.BOLL(records, 20, 2);
    var up = bb[0];
    var down = bb[2];
    if (records[records.length - 1].Close > down[down.length - 1] && records[records.length - 2].Close < down[down.length - 2]) exchange.Buy(ticker.Last, 1);
    if (records[records.length - 1].Close > up[up.length - 1] && records[records.length - 2].Close < up[up.length - 2]) exchange.Sell(ticker.Last, 1);
}
"""


def _rising_frame(bars: int = 80) -> pd.DataFrame:
    frame = synthetic_ohlcv(bars, seed=1)
    close = pd.Series([100.0 + i for i in range(bars)], index=frame.index)
    open_ = close.shift(1).fillna(close.iloc[0])
    frame["close"] = close
    frame["open"] = open_
    frame["high"] = pd.concat([open_, close], axis=1).max(axis=1) + 0.5
    frame["low"] = pd.concat([open_, close], axis=1).min(axis=1) - 0.5
    return frame


def test_rsi_reversion_treats_zero_loss_rally_as_overbought():
    result = port_fmz(RSI_PY, "python", strategy_id="rsi")
    assert result.status == "translated"
    namespace: dict = {}
    exec(compile(result.engine_source, "<fmz-engine>", "exec"), namespace)
    engine = namespace["SignalEngine"](long_short=True)
    series = engine.generate({"TEST": _rising_frame()})["TEST"]
    assert series.iloc[-1] == -1.0


def test_ma_cross_rsi_helper_treats_zero_loss_rally_as_overbought():
    result = port_fmz(MA_RSI_JS, "javascript", strategy_id="ma-rsi")
    assert result.status == "translated"
    assert result.template == "ma_cross_rsi"
    namespace: dict = {}
    exec(compile(result.engine_source, "<fmz-engine>", "exec"), namespace)
    rsi = namespace["_rsi"](_rising_frame()["close"], 10)
    assert rsi.iloc[-1] == 100.0


def test_bollinger_crossover_port_buys_on_cross_above_lower_band():
    result = port_fmz(BOLL_CROSS_JS, "javascript", strategy_id="boll-cross")
    assert result.status == "translated"
    assert result.template == "bollinger_reversion"
    assert result.params["cross"] is True
    frame = synthetic_ohlcv(30, seed=2)
    close = pd.Series([100.0] * 25 + [80.0, 101.0, 101.0, 101.0, 101.0], index=frame.index)
    open_ = close.shift(1).fillna(close.iloc[0])
    frame["close"] = close
    frame["open"] = open_
    frame["high"] = pd.concat([open_, close], axis=1).max(axis=1) + 0.5
    frame["low"] = pd.concat([open_, close], axis=1).min(axis=1) - 0.5
    series = _run_engine(result.engine_source, frame)
    assert series.iloc[25] == 0.0
    assert series.iloc[26] == 1.0
