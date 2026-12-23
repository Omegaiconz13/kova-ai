"""Regression tests for the S1 connector review fixes.

Covers alpaca, binance, dhan, etoro, futu and ibkr connector fixes. All broker
SDKs and transports are mocked; no network, credentials, or live orders.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from src.trading.connectors.alpaca import sdk as alpaca_sdk
from src.trading.connectors.binance import sdk as binance_sdk
from src.trading.connectors.dhan import sdk as dhan_sdk
from src.trading.connectors.etoro import copy_trading as etoro_copy
from src.trading.connectors.etoro import sdk as etoro_sdk
from src.trading.connectors.etoro import trading as etoro_trading
from src.trading.connectors.etoro.client import EtoroConfig
from src.trading.connectors.futu import sdk as futu_sdk
from src.trading.connectors.ibkr import local as ibkr_local

pytestmark = pytest.mark.unit


def _futu_cfg() -> futu_sdk.FutuConfig:
    return futu_sdk.FutuConfig(host="127.0.0.1", port=11111, profile="live-readonly")


# ---------------------------------------------------------------------------
# 1. Futu SHORT positions emit signed qty/quantity
# ---------------------------------------------------------------------------


def test_futu_short_position_emits_signed_quantity() -> None:
    row = futu_sdk._position_to_dict(
        {
            "code": "HK.SYNTH",
            "qty": 100.0,
            "can_sell_qty": 100.0,
            "position_side": "SHORT",
            "position_market": "HK",
            "currency": "HKD",
        }
    )

    assert row["qty"] == -100.0
    assert row["quantity"] == -100.0
    assert row["position_side"] == "SHORT"
    assert row["can_sell_qty"] == 100.0


def test_futu_long_position_keeps_positive_quantity() -> None:
    row = futu_sdk._position_to_dict(
        {
            "code": "HK.SYNTH",
            "qty": 100.0,
            "position_side": "LONG",
            "position_market": "HK",
            "currency": "HKD",
        }
    )

    assert row["qty"] == 100.0
    assert row["quantity"] == 100.0


# ---------------------------------------------------------------------------
# 2. Binance spot positions include price/market_value
# ---------------------------------------------------------------------------


def test_binance_spot_positions_include_price_and_market_value(monkeypatch) -> None:
    class FakeExchange:
        def fetch_balance(self):
            return {
                "USDT": {"free": 12, "used": 0, "total": 12},
                "BTC": {"free": 0.5, "used": 0, "total": 0.5},
            }

        def sapi_get_simple_earn_flexible_position(self, params):
            return {"rows": []}

        def fetch_ticker(self, symbol):
            assert symbol == "BTC/USDT"
            return {"last": 50000.0}

    monkeypatch.setattr(binance_sdk, "_exchange", lambda _cfg: FakeExchange())

    result = binance_sdk.get_positions(
        binance_sdk.BinanceConfig(api_key="k", api_secret="s", profile="live-readonly")
    )

    rows = {row["symbol"]: row for row in result["positions"]}
    assert rows["USDT"]["price"] == 1.0
    assert rows["USDT"]["market_value"] == 12.0
    assert rows["BTC"]["price"] == 50000.0
    assert rows["BTC"]["market_value"] == 25000.0


def test_binance_spot_positions_batch_fetch_tickers_once(monkeypatch) -> None:
    ticker_calls: list[list[str]] = []
    per_asset_calls: list[str] = []

    class FakeExchange:
        def fetch_balance(self):
            return {
                "USDT": {"free": 100, "used": 0, "total": 100},
                "BTC": {"free": 0.5, "used": 0, "total": 0.5},
                "ETH": {"free": 2.0, "used": 0, "total": 2.0},
                "DOGE": {"free": 10.0, "used": 0, "total": 10.0},
            }

        def sapi_get_simple_earn_flexible_position(self, params):
            return {"rows": []}

        def fetch_tickers(self, symbols=None):
            ticker_calls.append(list(symbols or []))
            return {
                "BTC/USDT": {"last": 50000.0},
                "ETH/USDT": {"close": 3000.0},
            }

        def fetch_ticker(self, symbol):
            per_asset_calls.append(symbol)
            return {}

    monkeypatch.setattr(binance_sdk, "_exchange", lambda _cfg: FakeExchange())

    result = binance_sdk.get_positions(
        binance_sdk.BinanceConfig(api_key="k", api_secret="s", profile="live-readonly")
    )

    rows = {row["symbol"]: row for row in result["positions"]}
    assert len(ticker_calls) == 1
    assert per_asset_calls == []
    assert set(ticker_calls[0]) == {"BTC/USDT", "ETH/USDT", "DOGE/USDT"}
    assert rows["USDT"]["price"] == 1.0
    assert rows["USDT"]["market_value"] == 100.0
    assert rows["BTC"]["price"] == 50000.0
    assert rows["BTC"]["market_value"] == 25000.0
    assert rows["ETH"]["price"] == 3000.0
    assert rows["ETH"]["market_value"] == 6000.0
    assert rows["DOGE"]["price"] is None
    assert rows["DOGE"]["market_value"] is None


def test_binance_spot_positions_batch_ticker_failure_fails_closed(monkeypatch) -> None:
    per_asset_calls: list[str] = []

    class FakeExchange:
        def fetch_balance(self):
            return {
                "USDT": {"free": 12, "used": 0, "total": 12},
                "BTC": {"free": 0.5, "used": 0, "total": 0.5},
            }

        def sapi_get_simple_earn_flexible_position(self, params):
            return {"rows": []}

        def fetch_tickers(self, symbols=None):
            raise RuntimeError("ticker unavailable")

        def fetch_ticker(self, symbol):
            per_asset_calls.append(symbol)
            raise AssertionError("batch failure must not fall back to per-asset reads")

    monkeypatch.setattr(binance_sdk, "_exchange", lambda _cfg: FakeExchange())

    result = binance_sdk.get_positions(
        binance_sdk.BinanceConfig(api_key="k", api_secret="s", profile="live-readonly")
    )

    rows = {row["symbol"]: row for row in result["positions"]}
    assert per_asset_calls == []
    assert rows["USDT"]["price"] == 1.0
    assert rows["USDT"]["market_value"] == 12.0
    assert rows["BTC"]["price"] is None
    assert rows["BTC"]["market_value"] is None


# ---------------------------------------------------------------------------
# 3. eToro position rows emit signed quantity and price/market_value
# ---------------------------------------------------------------------------


def test_etoro_position_row_emits_signed_quantity_and_price() -> None:
    short = etoro_sdk._position_row(
        {
            "positionID": 1,
            "instrumentID": 100,
            "instrumentDisplayName": "AAPL",
            "units": 10.0,
            "openRate": 100.0,
            "currentRate": 110.0,
            "profit": -100.0,
            "isBuy": False,
        }
    )

    assert short["units"] == 10.0
    assert short["quantity"] == -10.0
    assert short["current_price"] == 110.0
    assert short["market_value"] == pytest.approx(1100.0)
    assert short["is_buy"] is False

    fallback = etoro_sdk._position_row(
        {
            "positionID": 2,
            "instrumentID": 101,
            "instrumentDisplayName": "MSFT",
            "units": 5.0,
            "openRate": 200.0,
            "profit": 0.0,
            "isBuy": True,
        }
    )

    assert fallback["quantity"] == 5.0
    assert fallback["current_price"] == 200.0
    assert fallback["market_value"] == pytest.approx(1000.0)


def test_etoro_position_row_derives_price_from_profit_without_current_rate() -> None:
    long = etoro_sdk._position_row(
        {
            "positionID": 3,
            "instrumentID": 102,
            "instrumentDisplayName": "NVDA",
            "units": 10.0,
            "openRate": 100.0,
            "profit": 50.0,
            "isBuy": True,
        }
    )

    assert long["quantity"] == 10.0
    assert long["current_price"] == pytest.approx(105.0)
    assert long["market_value"] == pytest.approx(1050.0)

    profitable_short = etoro_sdk._position_row(
        {
            "positionID": 4,
            "instrumentID": 103,
            "instrumentDisplayName": "AMD",
            "units": 10.0,
            "openRate": 100.0,
            "profit": 50.0,
            "isBuy": False,
        }
    )

    assert profitable_short["quantity"] == -10.0
    assert profitable_short["current_price"] == pytest.approx(95.0)
    assert profitable_short["market_value"] == pytest.approx(950.0)

    losing_short = etoro_sdk._position_row(
        {
            "positionID": 5,
            "instrumentID": 104,
            "instrumentDisplayName": "TSLA",
            "units": 10.0,
            "openRate": 100.0,
            "profit": -50.0,
            "isBuy": False,
        }
    )

    assert losing_short["quantity"] == -10.0
    assert losing_short["current_price"] == pytest.approx(105.0)
    assert losing_short["market_value"] == pytest.approx(1050.0)

    unpriceable = etoro_sdk._position_row(
        {
            "positionID": 6,
            "instrumentID": 105,
            "instrumentDisplayName": "META",
            "units": 10.0,
            "openRate": 100.0,
            "isBuy": True,
        }
    )

    assert unpriceable["current_price"] is None
    assert unpriceable["market_value"] is None


# ---------------------------------------------------------------------------
# 4. Dhan unrealized P&L comes from unrealizedProfit
# ---------------------------------------------------------------------------


def test_dhan_positions_map_unrealized_profit(monkeypatch) -> None:
    class FakeClient:
        def get_positions(self):
            return {
                "data": [
                    {
                        "tradingSymbol": "RELIANCE",
                        "securityId": "1",
                        "exchangeSegment": "NSE_EQ",
                        "productType": "INTRADAY",
                        "netQty": 10,
                        "costPrice": 100.0,
                        "currentPrice": 110.0,
                        "unrealizedProfit": 100.0,
                        "realizedProfit": 25.0,
                        "dayBuyQty": 10,
                        "daySellQty": 0,
                    }
                ]
            }

    monkeypatch.setattr(dhan_sdk, "_dhan_client", lambda cfg: FakeClient())

    result = dhan_sdk.get_positions(dhan_sdk.DhanConfig(profile="paper"))

    row = result["positions"][0]
    assert row["unrealized_pnl"] == 100.0
    assert row["realized_pnl"] == 25.0


# ---------------------------------------------------------------------------
# 5. eToro place_order validates numeric fields
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "kwargs",
    [
        {"notional": float("nan")},
        {"notional": float("inf")},
        {"notional": "abc"},
        {"quantity": float("nan")},
        {"quantity": float("inf")},
        {"quantity": 0},
        {"quantity": -1},
        {"notional": 50.0, "order_type": "limit", "limit_price": float("nan")},
        {"notional": 50.0, "order_type": "limit", "limit_price": float("inf")},
        {"notional": 50.0, "order_type": "limit", "limit_price": "abc"},
    ],
)
def test_etoro_place_order_rejects_invalid_numbers(monkeypatch, kwargs) -> None:
    cfg = EtoroConfig(profile="paper", api_key="k", user_key="u")
    monkeypatch.setattr(
        etoro_trading,
        "make_client",
        lambda cfg: pytest.fail("client must not be built for invalid input"),
    )

    result = etoro_trading.place_order(cfg, symbol="AAPL", side="buy", **kwargs)

    assert result["status"] == "error"


# ---------------------------------------------------------------------------
# 6. Futu failed reads return error envelopes
# ---------------------------------------------------------------------------


def test_futu_failed_reads_return_error_envelopes(monkeypatch) -> None:
    class FakeFutu:
        RET_OK = 0

        class KLType:
            K_DAY = "K_DAY"

        class AuType:
            QFQ = "QFQ"

    class FakeQuoteCtx:
        def get_market_snapshot(self, codes):
            return (1, "snapshot failed")

        def request_history_kline(self, code, **kwargs):
            return (1, "kline failed", None)

        def get_rehab(self, code):
            return (1, "rehab failed")

        def get_capital_flow(self, code, period_type=None):
            return (1, "flow failed")

        def get_capital_distribution(self, code):
            return (1, "distribution failed")

    class FakeTradeCtx:
        def order_list_query(self, **kwargs):
            return (1, "orders failed")

        def deal_list_query(self, **kwargs):
            return (1, "deals failed")

        def history_deal_list_query(self, **kwargs):
            return (1, "history failed")

        def get_acc_cash_flow(self, **kwargs):
            return (1, "cash failed")

    monkeypatch.setattr(futu_sdk, "_require_futu", lambda: FakeFutu)
    monkeypatch.setattr(futu_sdk, "_quote_ctx", lambda cfg: FakeQuoteCtx())
    monkeypatch.setattr(futu_sdk, "_trade_ctx", lambda cfg: FakeTradeCtx())
    monkeypatch.setattr(futu_sdk, "_close", lambda ctx: None)
    monkeypatch.setattr(futu_sdk, "_resolve_acc_id", lambda cfg, ctx: 1)
    monkeypatch.setattr(futu_sdk, "_trd_env_enum", lambda cfg: "REAL")
    cfg = _futu_cfg()

    checks = [
        (futu_sdk.get_open_orders(cfg, include_executions=True), "open_orders"),
        (futu_sdk.get_quote("US.AAPL", config=cfg), "quote"),
        (futu_sdk.get_historical_bars("US.AAPL", config=cfg), "bars"),
        (futu_sdk.get_history_deals("2026-01-01", "2026-01-02", config=cfg), "deals"),
        (futu_sdk.get_acc_cash_flow("2026-01-02", config=cfg), "cash_flows"),
        (futu_sdk.get_rehab("US.AAPL", config=cfg), "ex_dividend_events"),
        (futu_sdk.get_capital_flow("US.AAPL", config=cfg), "flows"),
        (futu_sdk.get_capital_distribution("US.AAPL", config=cfg), "distribution"),
    ]

    for result, key in checks:
        assert result["status"] == "error", result
        assert "failed" in result["error"]
        assert result[key] in ([], {})


# ---------------------------------------------------------------------------
# 7. Futu place_order rejects non-integral/non-finite quantity and price
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "quantity", [1.9, "1.5", float("inf"), float("nan"), 0, -2, "abc"]
)
def test_futu_place_order_rejects_invalid_quantity(quantity) -> None:
    result = futu_sdk.place_order(
        _futu_cfg(), symbol="US.AAPL", side="buy", quantity=quantity
    )

    assert result["status"] == "error"
    assert "quantity" in result["error"]


@pytest.mark.parametrize(
    "limit_price", [float("nan"), float("inf"), -1, 0, "abc"]
)
def test_futu_place_order_rejects_invalid_limit_price(limit_price) -> None:
    result = futu_sdk.place_order(
        _futu_cfg(),
        symbol="US.AAPL",
        side="buy",
        quantity=1,
        order_type="limit",
        limit_price=limit_price,
    )

    assert result["status"] == "error"
    assert "limit_price" in result["error"]


# ---------------------------------------------------------------------------
# 8. Binance paper profile rejects non-allowlisted testnet hosts
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_host",
    [
        "https://api.binance.com",
        "http://testnet.binance.vision",
        "https://testnet.binance.vision:8443",
        "https://testnet.binance.vision/evil",
        "https://example.invalid",
    ],
)
def test_binance_paper_profile_rejects_unapproved_testnet_host(bad_host) -> None:
    cfg = binance_sdk.BinanceConfig(profile="paper", testnet_host=bad_host)

    with pytest.raises(binance_sdk.BinanceConfigError):
        binance_sdk._assert_host(cfg)


def test_binance_default_paper_host_still_passes() -> None:
    binance_sdk._assert_host(binance_sdk.BinanceConfig(profile="paper"))


# ---------------------------------------------------------------------------
# 9. eToro caller-controlled path IDs are validated
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "call",
    [
        lambda cfg: etoro_trading.cancel_order(cfg, order_id="../admin"),
        lambda cfg: etoro_trading.close_position(
            cfg, position_id="../admin", instrument_id=1
        ),
        lambda cfg: etoro_trading.cancel_close_order(cfg, order_id="../admin"),
        lambda cfg: etoro_trading.edit_position_stops(
            cfg, position_id="../admin", stop_loss=1.0
        ),
    ],
)
def test_etoro_trading_rejects_unsafe_path_ids(monkeypatch, call) -> None:
    cfg = EtoroConfig(profile="paper", api_key="k", user_key="u")
    monkeypatch.setattr(
        etoro_trading,
        "make_client",
        lambda cfg: pytest.fail("client must not be built for unsafe path id"),
    )

    result = call(cfg)

    assert result["status"] == "error"


@pytest.mark.parametrize("reference_id", ["../x", "..", "a/b", "x" * 36])
def test_etoro_copy_poll_rejects_unsafe_reference_id(monkeypatch, reference_id) -> None:
    cfg = EtoroConfig(profile="live", api_key="k", user_key="u")
    monkeypatch.setattr(
        etoro_copy,
        "make_client",
        lambda cfg: pytest.fail("client must not be built for unsafe reference id"),
    )

    result = etoro_copy.copy_poll(cfg, reference_id=reference_id)

    assert result["status"] == "error"


# ---------------------------------------------------------------------------
# 10. Dhan PARTIALLY_FILLED appears in open orders and executions
# ---------------------------------------------------------------------------


def test_dhan_partially_filled_in_open_orders_and_executions(monkeypatch) -> None:
    class FakeClient:
        def get_order_list(self):
            return {
                "data": [
                    {"orderId": "1", "orderStatus": "PARTIALLY_FILLED"},
                    {"orderId": "2", "orderStatus": "TRADED"},
                    {"orderId": "3", "orderStatus": "PENDING"},
                ]
            }

    monkeypatch.setattr(dhan_sdk, "_dhan_client", lambda cfg: FakeClient())

    result = dhan_sdk.get_open_orders(
        dhan_sdk.DhanConfig(profile="paper"), include_executions=True
    )

    assert [row["order_id"] for row in result["open_orders"]] == ["1", "3"]
    assert [row["order_id"] for row in result["executions"]] == ["1", "2"]


# ---------------------------------------------------------------------------
# 11. Dhan limit_price validation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("limit_price", [float("nan"), float("inf"), -1, 0, "abc"])
def test_dhan_limit_order_rejects_invalid_limit_price(limit_price) -> None:
    result = dhan_sdk.place_order(
        dhan_sdk.DhanConfig(profile="paper"),
        symbol="RELIANCE",
        side="buy",
        quantity=1,
        order_type="limit",
        limit_price=limit_price,
    )

    assert result["status"] == "error"
    assert "limit_price" in result["error"]


# ---------------------------------------------------------------------------
# 12. Alpaca and Binance reject NaN/Inf order numbers
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "kwargs, token",
    [
        ({"quantity": float("nan")}, "quantity"),
        ({"quantity": float("inf")}, "quantity"),
        ({"notional": float("nan")}, "notional"),
        ({"notional": float("inf")}, "notional"),
        ({"quantity": 1, "order_type": "limit", "limit_price": float("nan")}, "limit_price"),
        ({"quantity": 1, "order_type": "limit", "limit_price": float("inf")}, "limit_price"),
    ],
)
def test_alpaca_place_order_rejects_non_finite_numbers(kwargs, token) -> None:
    result = alpaca_sdk.place_order(
        alpaca_sdk.AlpacaConfig(profile="paper"), symbol="AAPL", side="buy", **kwargs
    )

    assert result["status"] == "error"
    assert token in result["error"]


@pytest.mark.parametrize(
    "kwargs, token",
    [
        ({"quantity": float("nan")}, "quantity"),
        ({"quantity": float("inf")}, "quantity"),
        ({"notional": float("nan")}, "notional"),
        ({"notional": float("inf")}, "notional"),
        ({"quantity": 1, "order_type": "limit", "limit_price": float("nan")}, "limit_price"),
        ({"quantity": 1, "order_type": "limit", "limit_price": float("inf")}, "limit_price"),
    ],
)
def test_binance_place_order_rejects_non_finite_numbers(monkeypatch, kwargs, token) -> None:
    monkeypatch.setattr(
        binance_sdk,
        "_exchange",
        lambda cfg: pytest.fail("exchange must not be built for invalid input"),
    )

    result = binance_sdk.place_order(
        binance_sdk.BinanceConfig(profile="paper"),
        symbol="BTC/USDT",
        side="buy",
        **kwargs,
    )

    assert result["status"] == "error"
    assert token in result["error"]


# ---------------------------------------------------------------------------
# 13. Alpaca TAP URL paths validate and quote caller-controlled segments
# ---------------------------------------------------------------------------


def test_alpaca_tap_quote_rejects_unsafe_symbol(monkeypatch) -> None:
    monkeypatch.setattr(alpaca_sdk.tap_forward, "tap_enabled", lambda: True)
    monkeypatch.setattr(
        alpaca_sdk.tap_forward,
        "forward",
        lambda *a, **k: pytest.fail("TAP must not be called for unsafe symbol"),
    )

    with pytest.raises(ValueError):
        alpaca_sdk.get_quote("../admin", config=alpaca_sdk.AlpacaConfig(profile="paper"))


def test_alpaca_tap_quote_rejects_dot_segment_symbol(monkeypatch) -> None:
    monkeypatch.setattr(alpaca_sdk.tap_forward, "tap_enabled", lambda: True)
    monkeypatch.setattr(
        alpaca_sdk.tap_forward,
        "forward",
        lambda *a, **k: pytest.fail("TAP must not be called for dot-segment symbol"),
    )

    with pytest.raises(ValueError):
        alpaca_sdk.get_quote("..", config=alpaca_sdk.AlpacaConfig(profile="paper"))


def test_alpaca_tap_bars_rejects_unsafe_symbol(monkeypatch) -> None:
    monkeypatch.setattr(alpaca_sdk.tap_forward, "tap_enabled", lambda: True)
    monkeypatch.setattr(
        alpaca_sdk.tap_forward,
        "forward",
        lambda *a, **k: pytest.fail("TAP must not be called for unsafe symbol"),
    )

    with pytest.raises(ValueError):
        alpaca_sdk.get_historical_bars(
            "../admin", config=alpaca_sdk.AlpacaConfig(profile="paper")
        )


def test_alpaca_tap_cancel_rejects_unsafe_order_id(monkeypatch) -> None:
    monkeypatch.setattr(alpaca_sdk.tap_forward, "tap_enabled", lambda: True)
    monkeypatch.setattr(
        alpaca_sdk.tap_forward,
        "forward",
        lambda *a, **k: pytest.fail("TAP must not be called for unsafe order id"),
    )

    result = alpaca_sdk.cancel_order(
        alpaca_sdk.AlpacaConfig(profile="paper"), order_id="../admin"
    )

    assert result["status"] == "error"


# ---------------------------------------------------------------------------
# 14. IBKR pool retry keeps readonly=True when account kwarg is unsupported
# ---------------------------------------------------------------------------


def test_ibkr_pool_retry_keeps_readonly_when_account_unsupported(monkeypatch) -> None:
    calls: list[dict[str, Any]] = []

    class FakeIB:
        def connect(self, host, port, *, clientId, timeout, readonly=False, account=""):
            calls.append({"readonly": readonly, "account": account})
            if account:
                raise TypeError("unexpected keyword argument 'account'")

        def disconnect(self):
            pass

    monkeypatch.setattr(
        ibkr_local, "_require_ib_async", lambda: SimpleNamespace(IB=FakeIB)
    )
    monkeypatch.setattr(ibkr_local, "tcp_port_open", lambda *a, **k: True)

    pool = ibkr_local._TwsPool()
    cfg = ibkr_local.IBKRLocalConfig(
        profile="paper", account="DU12345", readonly=True
    )
    ib = pool.acquire(cfg)

    assert isinstance(ib, FakeIB)
    assert calls[0] == {"readonly": True, "account": "DU12345"}
    assert calls[1] == {"readonly": True, "account": ""}
    pool.release()
