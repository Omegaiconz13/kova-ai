"""Public journal analysis must reject invalid buy/sell prices."""

from __future__ import annotations

import json

import pandas as pd
import pytest

from src.config.accessor import get_env_config
from src.tools.path_utils import FileRoots
from src.tools.trade_journal_tool import analyze_trade_journal


def _row(side="buy", quantity=1, price=100, symbol="AAPL", day=1, fee=1):
    return dict(
        datetime=f"2026-01-{day:02d}",
        symbol=symbol,
        side=side,
        quantity=quantity,
        price=price,
        fee=fee,
    )


def _analyze(tmp_path, monkeypatch, rows, mode="full", filter_expr="", excel=False):
    monkeypatch.setenv("VIBE_TRADING_ALLOWED_FILE_ROOTS", str(tmp_path))
    path = tmp_path / ("journal.xlsx" if excel else "journal.csv")
    frame = pd.DataFrame(rows)
    if excel:
        frame.to_excel(path, index=False)
    else:
        frame.to_csv(path, index=False)
    return json.loads(
        analyze_trade_journal(
            str(path), mode, filter_expr, roots=FileRoots.from_config(get_env_config().api)
        )
    )


def _assert_price_error(result, tmp_path):
    assert set(result) == {"status", "error"}
    assert result["status"] == "error"
    assert "price" in result["error"].lower()
    assert "correct" in result["error"].lower()
    assert str(tmp_path) not in result["error"]
    assert "private-bad-value" not in result["error"]


@pytest.mark.parametrize("bad", ["", "private-bad-value", "0", "-1", "NaN", "Infinity"])
@pytest.mark.parametrize("side", ["buy", "sell"])
def test_invalid_price_cannot_be_ignored(tmp_path, monkeypatch, bad, side):
    rows = [_row(), _row("sell", price=110, day=2), _row(side, price=bad, day=3)]
    _assert_price_error(_analyze(tmp_path, monkeypatch, rows), tmp_path)


def test_missing_price_column(tmp_path, monkeypatch):
    row = _row()
    row.pop("price")
    _assert_price_error(_analyze(tmp_path, monkeypatch, [row]), tmp_path)


@pytest.mark.parametrize("mode", ["full", "profile", "behavior", "strategy"])
def test_all_modes_check_price(tmp_path, monkeypatch, mode):
    _assert_price_error(
        _analyze(tmp_path, monkeypatch, [_row(price=0)], mode=mode), tmp_path
    )


@pytest.mark.parametrize(
    "expr", ["2026-01 to 2026-01", "symbol=AAPL", "market=us", "symbol=NONE"]
)
def test_filter_cannot_hide_bad_price(tmp_path, monkeypatch, expr):
    bad = _row(price=0, symbol="00700.HK")
    bad["datetime"] = "2026-02-01"
    _assert_price_error(
        _analyze(tmp_path, monkeypatch, [_row(), bad], filter_expr=expr), tmp_path
    )


def test_excel_invalid_price(tmp_path, monkeypatch):
    _assert_price_error(
        _analyze(tmp_path, monkeypatch, [_row(price="bad")], excel=True), tmp_path
    )


@pytest.mark.parametrize("fmt", ["tonghuashun", "eastmoney", "futu"])
def test_broker_prices_checked(tmp_path, monkeypatch, fmt):
    if fmt == "tonghuashun":
        row = {
            "成交时间": "2026-01-01",
            "证券代码": "600519",
            "操作": "买入",
            "成交数量": 1,
            "成交价格": "bad",
        }
    elif fmt == "eastmoney":
        row = {
            "成交日期": "20260101",
            "成交时间": "10:00:00",
            "股票代码": "600519",
            "买卖标志": "B",
            "成交数量": 1,
            "成交均价": "bad",
        }
    else:
        row = dict(
            Date="2026-01-01", Symbol="AAPL", Side="buy", Quantity=1, Price="bad"
        )
    _assert_price_error(_analyze(tmp_path, monkeypatch, [row]), tmp_path)


def test_dividend_zero_price_is_still_accepted(tmp_path, monkeypatch):
    dividend = _row("dividend", 0, 0, day=3, fee=0)
    dividend["amount"] = 5
    result = _analyze(
        tmp_path,
        monkeypatch,
        [_row(fee=0), _row("sell", price=110, day=2, fee=0), dividend],
    )
    assert result["status"] == "ok"
    assert result["profile"]["total_dividends"] == 5
    assert result["profile"]["total_pnl"] == 15
