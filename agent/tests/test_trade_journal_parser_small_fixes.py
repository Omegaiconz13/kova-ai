"""Broker CSV parsing keeps decimal amounts, Excel clocks, and venue identity."""

from __future__ import annotations

import pytest

from src.tools.trade_journal_parsers import parse_eastmoney, parse_file, records_to_dataframe


def test_generic_comma_decimal_without_grouping(tmp_path) -> None:
    path = tmp_path / "fractional_shares.csv"
    path.write_text(
        'datetime,symbol,side,quantity,price,fee\n'
        '2026-01-02,AAPL,buy,"12,50","2,40","0,10"\n',
        encoding="utf-8",
    )

    fmt, records = parse_file(path)

    assert fmt == "generic"
    assert records[0].quantity == 12.5
    assert records[0].price == 2.4
    assert records[0].fee == 0.1
    assert records[0].amount == 30.0


@pytest.mark.parametrize(
    ("header", "row", "expected_format"),
    [
        (
            "Date,Time,Symbol,Side,Quantity,Price,Market",
            "2026-01-02,0.5,AAPL,Buy,1,100,US",
            "futu",
        ),
        (
            "成交日期,成交时间,股票代码,买卖标志,成交数量,成交均价",
            "20260102,0.5,600519,B,1,100",
            "eastmoney",
        ),
    ],
)
def test_broker_excel_fractional_time_is_noon(
    tmp_path, header: str, row: str, expected_format: str
) -> None:
    path = tmp_path / "excel_clock.csv"
    path.write_text(f"{header}\n{row}\n", encoding="utf-8")

    fmt, records = parse_file(path)

    assert fmt == expected_format
    assert records[0].datetime == "2026-01-02 12:00:00"
    assert records_to_dataframe(records)["datetime"].notna().all()


@pytest.mark.parametrize(
    ("symbol", "market"),
    [("600519.SH", "china_a"), ("000001.SZ", "china_a"), ("AAPL.US", "us")],
)
def test_futu_uses_qualified_symbol_when_market_column_missing(
    tmp_path, symbol: str, market: str
) -> None:
    path = tmp_path / "futu_without_market.csv"
    path.write_text(
        "Date,Time,Symbol,Side,Quantity,Price\n"
        f"2026-01-02,12:00:00,{symbol},Buy,1,100\n",
        encoding="utf-8",
    )

    fmt, records = parse_file(path)

    assert fmt == "futu"
    assert records[0].market == market


@pytest.mark.parametrize("raw_time", [float("nan"), "", "nan", "NaN", None])
def test_eastmoney_blank_or_nan_time_keeps_the_date(raw_time) -> None:
    import pandas as pd

    df = pd.DataFrame([{
        "成交日期": "20260115",
        "成交时间": raw_time,
        "股票代码": "600519",
        "买卖标志": "B",
        "成交数量": 1,
        "成交均价": 100,
    }])
    records = parse_eastmoney(df)
    assert records[0].datetime == "2026-01-15"
    assert records_to_dataframe(records)["datetime"].notna().all()


def test_eastmoney_missing_time_cell_in_csv_keeps_the_date(tmp_path) -> None:
    path = tmp_path / "eastmoney_blank_time.csv"
    path.write_text(
        "成交日期,成交时间,股票代码,买卖标志,成交数量,成交均价\n"
        "20260115,,600519,B,1,100\n",
        encoding="utf-8",
    )
    fmt, records = parse_file(path)
    assert fmt == "eastmoney"
    assert records[0].datetime == "2026-01-15"
    assert records_to_dataframe(records)["datetime"].notna().all()
