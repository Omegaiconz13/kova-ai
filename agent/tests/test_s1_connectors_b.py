"""Regression tests for S1 connector review fixes (connectors B)."""

from __future__ import annotations

import os
import sys
import types
from contextlib import contextmanager
from types import SimpleNamespace

import pytest

from src.live.enforcement import _position_signed_market_value
from src.trading.connectors.kis import sdk as kis
from src.trading.connectors.longbridge import sdk as lb
from src.trading.connectors.mt5 import _client as mt5_client
from src.trading.connectors.mt5 import orders as mt5_orders
from src.trading.connectors.mt5 import reads as mt5_reads
from src.trading.connectors.okx import sdk as ox
from src.trading.connectors.robinhood import extractor as rh
from src.trading.connectors.shoonya import sdk as sh
from src.trading.connectors.tiger import sdk as tg
from src.trading.connectors.toss import sdk as toss
from src.trading.connectors.trading212 import sdk as t212
from src.trading.connectors.upbit import sdk as up
from src.trading.connectors.zerodha import sdk as zsdk

pytestmark = pytest.mark.unit


# ---------------------------------------------------------------------------
# 1. OKX spot market BUY sized by base quantity must set tgtCcy=base_ccy
# ---------------------------------------------------------------------------


class _FakeOkxTrade:
    def __init__(self, response=None):
        self.params: dict = {}
        self.response = response or {"code": "0", "data": [{"sCode": "0", "ordId": "1"}]}

    def place_order(self, **params):
        self.params = params
        return self.response


def _okx_cfg(**kw):
    base = dict(api_key="k", api_secret="s", passphrase="p", profile="paper")
    base.update(kw)
    return ox.OKXConfig(**base)


def test_okx_market_buy_base_quantity_sets_tgtccy_base(monkeypatch) -> None:
    fake = _FakeOkxTrade()
    monkeypatch.setattr(ox, "_trade_client", lambda cfg: fake)
    out = ox.place_order(_okx_cfg(), symbol="BTC-USDT", side="buy", quantity=0.01, order_type="market")
    assert out["status"] == "ok"
    assert fake.params["sz"] == "0.01"
    assert fake.params["tgtCcy"] == "base_ccy"


def test_okx_market_notional_sets_tgtccy_quote_and_limit_omits_it(monkeypatch) -> None:
    fake = _FakeOkxTrade()
    monkeypatch.setattr(ox, "_trade_client", lambda cfg: fake)
    ox.place_order(_okx_cfg(), symbol="BTC-USDT", side="buy", notional=100, order_type="market")
    assert fake.params["tgtCcy"] == "quote_ccy"
    ox.place_order(
        _okx_cfg(), symbol="BTC-USDT", side="buy", quantity=0.01,
        order_type="limit", limit_price=50000,
    )
    assert "tgtCcy" not in fake.params


@pytest.mark.parametrize(
    "kwargs",
    [
        {"quantity": float("nan")},
        {"quantity": "nan"},
        {"quantity": float("inf")},
        {"quantity": "-inf"},
        {"quantity": 0},
        {"quantity": -1},
        {"notional": float("nan")},
        {"notional": float("-inf")},
        {"notional": 0},
        {"notional": -100},
    ],
)
def test_okx_place_order_rejects_bad_sizes(monkeypatch, kwargs) -> None:
    fake = _FakeOkxTrade()
    monkeypatch.setattr(ox, "_trade_client", lambda cfg: fake)
    out = ox.place_order(
        _okx_cfg(), symbol="BTC-USDT", side="buy", order_type="market", **kwargs
    )
    assert out["status"] == "error"
    assert "finite positive" in out["error"]
    assert fake.params == {}


@pytest.mark.parametrize(
    "limit_price",
    [float("nan"), "nan", float("inf"), float("-inf"), "-inf", 0, -50000, "abc"],
)
def test_okx_limit_order_rejects_bad_limit_price(monkeypatch, limit_price) -> None:
    fake = _FakeOkxTrade()
    monkeypatch.setattr(ox, "_trade_client", lambda cfg: fake)
    out = ox.place_order(
        _okx_cfg(), symbol="BTC-USDT", side="sell", quantity=0.01,
        order_type="limit", limit_price=limit_price,
    )
    assert out["status"] == "error"
    assert "limit_price" in out["error"]
    assert fake.params == {}


# ---------------------------------------------------------------------------
# 2. OKX positions: signed quantity / notional_usd / mark_price / position_side
# ---------------------------------------------------------------------------


def test_okx_short_position_is_signed_and_priced() -> None:
    row = ox._position_to_dict({
        "instId": "BTC-USDT-SWAP", "posSide": "short", "pos": "1",
        "avgPx": "51000", "markPx": "60000", "notionalUsd": "600",
        "upl": "-2000", "mgnMode": "cross", "lever": "10",
    })
    assert row["side"] == "short"
    assert row["position_side"] == "short"
    assert row["quantity"] == -1.0
    assert row["mark_price"] == 60000.0
    assert row["notional_usd"] == -600.0
    assert row["market_value"] == -600.0
    assert _position_signed_market_value(row) == -600.0


def test_okx_net_position_keeps_sign_and_falls_back_to_contracts_times_mark() -> None:
    row = ox._position_to_dict({"instId": "ETH-USDT", "posSide": "net", "pos": "-1.5", "markPx": "100"})
    assert row["quantity"] == -1.5
    assert row["notional_usd"] == -150.0
    assert row["market_value"] == -150.0
    long_row = ox._position_to_dict({"instId": "ETH-USDT", "posSide": "long", "pos": "3", "markPx": "10"})
    assert long_row["quantity"] == 3.0
    assert long_row["notional_usd"] == 30.0
    net_notional = ox._position_to_dict({
        "instId": "BTC-USDT-SWAP", "posSide": "net", "pos": "1",
        "markPx": "60000", "notionalUsd": "600",
    })
    assert net_notional["quantity"] == 1.0
    assert net_notional["notional_usd"] == 600.0
    assert net_notional["market_value"] == 600.0


# ---------------------------------------------------------------------------
# 3. Shoonya Noren stat != "Ok" error dicts are rejected on every read
# ---------------------------------------------------------------------------


class _FakeShoonya:
    def __init__(self, **kw):
        self._kw = kw
        self.quote_tokens: list[str] = []
        self.time_tokens: list[str] = []
        self.search_calls: list[dict] = []

    def get_limits(self):
        return self._kw.get("limits", {"stat": "Ok", "cash": "100"})

    def get_positions(self):
        return self._kw.get("positions", [])

    def get_order_book(self):
        return self._kw.get("orders", [])

    def get_quotes(self, exchange, token):
        self.quote_tokens.append(token)
        return self._kw.get("quote", {"stat": "Ok", "lp": "100"})

    def get_daily_price_series(self, **kw):
        return self._kw.get("daily", [])

    def get_time_price_series(self, **kw):
        self.time_tokens.append(kw.get("token"))
        return self._kw.get("time", [])

    def searchscrip(self, exchange, searchtext):
        self.search_calls.append({"exchange": exchange, "searchtext": searchtext})
        return self._kw.get(
            "search",
            {"stat": "Ok", "values": [{"token": "2885", "tsym": f"{searchtext}-EQ"}]},
        )


def _sh_cfg():
    return sh.ShoonyaConfig(
        user_id="u", password="p", vendor_code="v", api_secret="s", totp_secret="t",
        profile="paper",
    )


def test_shoonya_reads_reject_not_ok_stat(monkeypatch) -> None:
    err = {"stat": "Not_Ok", "emsg": "Invalid session"}
    fake = _FakeShoonya(limits=err, positions=err, orders=err, quote=err, daily=err)
    monkeypatch.setattr(sh, "_login", lambda cfg: fake)
    cfg = _sh_cfg()
    assert sh.get_account_snapshot(cfg)["status"] == "error"
    assert "Invalid session" in sh.get_account_snapshot(cfg)["error"]
    assert sh.get_positions(cfg)["status"] == "error"
    assert sh.get_open_orders(cfg)["status"] == "error"
    assert sh.get_quote("RELIANCE", config=cfg)["status"] == "error"
    assert sh.get_historical_bars("RELIANCE", config=cfg)["status"] == "error"


# ---------------------------------------------------------------------------
# 4. Shoonya resolves symbol -> token via searchscrip (or accepts token=)
# ---------------------------------------------------------------------------


def test_shoonya_quote_and_intraday_history_resolve_token(monkeypatch) -> None:
    fake = _FakeShoonya()
    monkeypatch.setattr(sh, "_login", lambda cfg: fake)
    cfg = _sh_cfg()
    assert sh.get_quote("RELIANCE", config=cfg)["status"] == "ok"
    assert fake.quote_tokens == ["2885"]
    assert sh.get_historical_bars("RELIANCE", config=cfg, period="5m")["status"] == "ok"
    assert fake.time_tokens == ["2885"]
    # Explicit token bypasses searchscrip.
    fake.search_calls.clear()
    assert sh.get_quote("RELIANCE", config=cfg, token="999")["status"] == "ok"
    assert fake.quote_tokens[-1] == "999"
    assert fake.search_calls == []


def test_shoonya_token_resolution_rejects_prefix_only_match(monkeypatch) -> None:
    cfg = _sh_cfg()
    prefix_only = _FakeShoonya(
        search={"stat": "Ok", "values": [{"token": "1234", "tsym": "BAJAJ-AUTO-EQ"}]}
    )
    monkeypatch.setattr(sh, "_login", lambda cfg: prefix_only)
    out = sh.get_quote("BAJAJ", config=cfg)
    assert out["status"] == "error"
    assert "not found" in out["error"]
    assert prefix_only.quote_tokens == []

    exact_eq = _FakeShoonya(
        search={
            "stat": "Ok",
            "values": [
                {"token": "1234", "tsym": "BAJAJ-AUTO-EQ"},
                {"token": "5678", "tsym": "BAJAJ-EQ"},
            ],
        }
    )
    monkeypatch.setattr(sh, "_login", lambda cfg: exact_eq)
    ok = sh.get_quote("BAJAJ", config=cfg)
    assert ok["status"] == "ok"
    assert exact_eq.quote_tokens == ["5678"]

    exact_plain = _FakeShoonya(
        search={"stat": "Ok", "values": [{"token": "9012", "tsym": "BAJAJ"}]}
    )
    monkeypatch.setattr(sh, "_login", lambda cfg: exact_plain)
    assert sh.get_quote("BAJAJ", config=cfg)["status"] == "ok"
    assert exact_plain.quote_tokens == ["9012"]


# ---------------------------------------------------------------------------
# 5. Zerodha open-order filter accepts Kite's "TRIGGER PENDING" and live states
# ---------------------------------------------------------------------------


class _FakeKite:
    def __init__(self, orders=None, quote=None):
        self._orders = orders or []
        self._quote = quote if quote is not None else {}
        self.access_token = None

    def set_access_token(self, token):
        self.access_token = token

    def orders(self):
        return self._orders

    def quote(self, keys):
        return self._quote


def test_zerodha_open_orders_include_trigger_pending_and_live_states(monkeypatch) -> None:
    rows = [
        {"order_id": "1", "status": "TRIGGER PENDING", "tradingsymbol": "RELIANCE"},
        {"order_id": "2", "status": "VALIDATION PENDING", "tradingsymbol": "RELIANCE"},
        {"order_id": "3", "status": "OPEN PENDING", "tradingsymbol": "RELIANCE"},
        {"order_id": "4", "status": "COMPLETE", "tradingsymbol": "RELIANCE"},
    ]
    monkeypatch.setattr(zsdk, "_login", lambda cfg: _FakeKite(orders=rows))
    out = zsdk.get_open_orders(zsdk.ZerodhaConfig(api_key="k", access_token="t"))
    assert [o["order_id"] for o in out["open_orders"]] == ["1", "2", "3"]


# ---------------------------------------------------------------------------
# 6. MT5 order sizing/price parsing rejects non-numeric, NaN and inf
# ---------------------------------------------------------------------------


class _FakeMt5:
    TRADE_ACTION_DEAL = 1
    TRADE_ACTION_PENDING = 5
    ORDER_TYPE_BUY = 0
    ORDER_TYPE_SELL = 1
    ORDER_TYPE_BUY_LIMIT = 2
    ORDER_TYPE_SELL_LIMIT = 3
    ORDER_TIME_GTC = 0
    ORDER_TIME_DAY = 1
    ORDER_FILLING_FOK = 0
    ORDER_FILLING_IOC = 1
    ORDER_FILLING_RETURN = 2
    SYMBOL_FILLING_FOK = 1
    SYMBOL_FILLING_IOC = 2
    TRADE_RETCODE_DONE = 10009
    TRADE_RETCODE_DONE_PARTIAL = 10010

    def __init__(self):
        self.sent: list[dict] = []
        self.checked: list[dict] = []

    def symbol_info(self, name):
        return SimpleNamespace(
            volume_min=0.01, volume_max=100.0, volume_step=0.01, filling_mode=3,
        )

    def symbol_info_tick(self, name):
        return SimpleNamespace(ask=1.08, bid=1.079)

    def order_check(self, request):
        self.checked.append(request)
        return SimpleNamespace(retcode=0, comment="ok")

    def order_send(self, request):
        self.sent.append(request)
        return SimpleNamespace(
            retcode=self.TRADE_RETCODE_DONE, order=1, deal=2, volume=request["volume"],
            price=request["price"], comment="done",
        )


def _patch_mt5(monkeypatch):
    fake = _FakeMt5()

    @contextmanager
    def session(cfg):
        yield fake

    monkeypatch.setattr(mt5_orders._client, "_session", session)
    monkeypatch.setattr(mt5_orders, "_resolve_symbol", lambda mt5, cfg, symbol: "EURUSDm")
    monkeypatch.setattr(mt5_orders, "_usd_contract_value", lambda mt5, cfg, name, lots: lots * 108000.0)
    return fake


def _mt5_cfg():
    return mt5_client.MT5Config(login=12345, password="p", server="s", profile="paper")


@pytest.mark.parametrize("quantity", ["abc", float("nan"), float("inf"), -1.0, 0.0])
def test_mt5_place_order_rejects_bad_quantity(monkeypatch, quantity) -> None:
    fake = _patch_mt5(monkeypatch)
    out = mt5_orders.place_order(_mt5_cfg(), symbol="EURUSD", side="buy", quantity=quantity)
    assert out["status"] == "error"
    assert fake.sent == [] and fake.checked == []


@pytest.mark.parametrize("limit_price", ["abc", float("nan"), float("inf"), -1.0, 0.0])
def test_mt5_limit_order_rejects_bad_limit_price(monkeypatch, limit_price) -> None:
    fake = _patch_mt5(monkeypatch)
    out = mt5_orders.place_order(
        _mt5_cfg(), symbol="EURUSD", side="buy", quantity=0.05,
        order_type="limit", limit_price=limit_price,
    )
    assert out["status"] == "error"
    assert fake.sent == [] and fake.checked == []


def test_mt5_valid_order_still_sends(monkeypatch) -> None:
    fake = _patch_mt5(monkeypatch)
    out = mt5_orders.place_order(_mt5_cfg(), symbol="EURUSD", side="buy", quantity=0.05)
    assert out["status"] == "ok"
    assert len(fake.sent) == 1


# ---------------------------------------------------------------------------
# 7. Unsupported periods fail closed instead of aliasing to 1h/day
# ---------------------------------------------------------------------------


def test_okx_unknown_period_rejected(monkeypatch) -> None:
    monkeypatch.setattr(ox, "_market_client", lambda cfg: object())
    out = ox.get_historical_bars("BTC-USDT", config=_okx_cfg(), period="2H")
    assert out["status"] == "error"
    assert "unsupported period" in out["error"]


def test_mt5_unknown_period_rejected() -> None:
    out = mt5_reads.get_historical_bars("EURUSD", config=_mt5_cfg(), period="2H")
    assert out["status"] == "error"
    assert "unsupported period" in out["error"]


def test_longbridge_unknown_and_4h_periods_rejected() -> None:
    cfg = lb.LongbridgeConfig(app_key="k", app_secret="s", access_token="t")
    for period in ("2H", "4H", "4h"):
        out = lb.get_historical_bars("AAPL.US", config=cfg, period=period)
        assert out["status"] == "error"
        assert "unsupported period" in out["error"]
    with pytest.raises(lb.LongbridgeConfigError):
        lb._candlestick_enums("2H")


def test_tiger_unknown_and_4h_periods_rejected() -> None:
    cfg = tg.TigerConfig(
        tiger_id="x", private_key_path="x", account="20191106192858300", profile="paper",
    )
    for period in ("2H", "4H", "4h"):
        out = tg.get_historical_bars("AAPL", config=cfg, period=period)
        assert out["status"] == "error"
        assert "unsupported period" in out["error"]


# ---------------------------------------------------------------------------
# 8. OKX reads reject business errors and missing SDK methods
# ---------------------------------------------------------------------------


class _FakeOkxAccount:
    def __init__(self, **kw):
        self._kw = kw

    def get_account_balance(self):
        return self._kw.get("balance", {"code": "0", "data": []})

    def get_positions(self):
        return self._kw.get("positions", {"code": "0", "data": []})


class _FakeOkxTradeReads:
    def __init__(self, **kw):
        self._kw = kw

    def get_order_list(self):
        return self._kw.get("orders", {"code": "0", "data": []})

    def get_fills(self):
        return self._kw.get("fills", {"code": "0", "data": []})


class _FakeOkxMarket:
    def __init__(self, **kw):
        self._kw = kw

    def get_ticker(self, instId=None):
        return self._kw.get("ticker", {"code": "0", "data": []})

    def get_candlesticks(self, instId=None, bar=None, limit=None):
        return self._kw.get("candles", {"code": "0", "data": []})


def test_okx_reads_reject_business_errors_and_missing_methods(monkeypatch) -> None:
    cfg = _okx_cfg()
    bad = {"code": "500", "msg": "boom"}
    monkeypatch.setattr(ox, "_account_client", lambda c: _FakeOkxAccount(balance=bad, positions=bad))
    assert ox.get_account_snapshot(cfg)["status"] == "error"
    assert ox.get_positions(cfg)["status"] == "error"
    monkeypatch.setattr(ox, "_account_client", lambda c: object())
    assert ox.get_account_snapshot(cfg)["status"] == "error"
    assert ox.get_positions(cfg)["status"] == "error"

    monkeypatch.setattr(ox, "_trade_client", lambda c: _FakeOkxTradeReads(orders=bad, fills=bad))
    assert ox.get_open_orders(cfg)["status"] == "error"
    assert ox.get_open_orders(cfg, include_executions=True)["status"] == "error"
    monkeypatch.setattr(ox, "_trade_client", lambda c: object())
    assert ox.get_open_orders(cfg)["status"] == "error"

    monkeypatch.setattr(ox, "_market_client", lambda c: _FakeOkxMarket(ticker=bad, candles=bad))
    assert ox.get_quote("BTC-USDT", config=cfg)["status"] == "error"
    assert ox.get_historical_bars("BTC-USDT", config=cfg, period="1h")["status"] == "error"
    monkeypatch.setattr(ox, "_market_client", lambda c: object())
    assert ox.get_quote("BTC-USDT", config=cfg)["status"] == "error"
    assert ox.get_historical_bars("BTC-USDT", config=cfg, period="1h")["status"] == "error"


# ---------------------------------------------------------------------------
# 9. OKX expected_uid pin fails closed on missing uid or failed check
# ---------------------------------------------------------------------------


class _FakeOkxUidAccount:
    def __init__(self, response=None, exc=None):
        self._response = response
        self._exc = exc

    def get_account_config(self):
        if self._exc is not None:
            raise self._exc
        return self._response


def _patch_okx_status(monkeypatch, account):
    monkeypatch.setattr(ox, "okx_available", lambda: True)
    monkeypatch.setattr(ox, "get_account_snapshot", lambda cfg: {"status": "ok", "account": {"total_equity": "100"}})
    monkeypatch.setattr(ox, "_account_client", lambda cfg: account)


def test_okx_expected_uid_mismatch_missing_and_error_fail_closed(monkeypatch) -> None:
    cfg = _okx_cfg(expected_uid="123")
    _patch_okx_status(monkeypatch, _FakeOkxUidAccount({"code": "0", "data": [{"uid": "999"}]}))
    assert ox.check_status(cfg)["status"] == "error"
    _patch_okx_status(monkeypatch, _FakeOkxUidAccount({"code": "0", "data": [{}]}))
    assert ox.check_status(cfg)["status"] == "error"
    _patch_okx_status(monkeypatch, _FakeOkxUidAccount({"code": "500", "msg": "denied"}))
    assert ox.check_status(cfg)["status"] == "error"
    _patch_okx_status(monkeypatch, _FakeOkxUidAccount(exc=RuntimeError("network")))
    assert ox.check_status(cfg)["status"] == "error"
    _patch_okx_status(monkeypatch, _FakeOkxUidAccount({"code": "0", "data": [{"uid": "123"}]}))
    assert ox.check_status(cfg)["status"] == "ok"


# ---------------------------------------------------------------------------
# 10. KIS place_order/cancel_order return error envelopes on KISAPIError
# ---------------------------------------------------------------------------


def _kis_cfg():
    return kis.KISConfig(app_key="k", app_secret="s", account_no="12345678", profile="paper")


def test_kis_order_methods_catch_broker_rejection(monkeypatch) -> None:
    def fail(*args, **kwargs):
        raise kis.KISAPIError("KIS API rejected the request: invalid account")

    monkeypatch.setattr(kis, "_post", fail)
    placed = kis.place_order(_kis_cfg(), symbol="005930", side="buy", quantity=1)
    assert placed["status"] == "error"
    assert "invalid account" in placed["error"]
    cancelled = kis.cancel_order(_kis_cfg(), "1", order_branch="b")
    assert cancelled["status"] == "error"
    assert cancelled["cancelled"] is False


# ---------------------------------------------------------------------------
# 11. Robinhood extractor rejects inf
# ---------------------------------------------------------------------------


def test_robinhood_extractor_rejects_inf() -> None:
    assert rh._first_positive_float({"notional_usd": float("inf")}, ("notional_usd",)) is None
    assert rh._first_positive_float({"notional_usd": "inf"}, ("notional_usd",)) is None
    assert rh.extract_order_intent(
        "place_equity_order",
        {"symbol": "AAPL", "side": "buy", "instrument_type": "equity", "notional_usd": float("inf")},
    ) is None
    assert rh.extract_order_intent(
        "place_equity_order",
        {
            "symbol": "AAPL", "side": "buy", "instrument_type": "equity",
            "quantity": 1, "limit_price": float("inf"),
        },
    ) is None


# ---------------------------------------------------------------------------
# 12. Credential files are created owner-only (no write-then-chmod race)
# ---------------------------------------------------------------------------


@pytest.mark.skipif(not hasattr(os, "fchmod"), reason="POSIX file modes")
@pytest.mark.parametrize(
    "module, config",
    [
        (ox, ox.OKXConfig()),
        (sh, sh.ShoonyaConfig()),
        (zsdk, zsdk.ZerodhaConfig()),
        (tg, tg.TigerConfig()),
        (t212, t212.Trading212Config()),
        (up, up.UpbitConfig()),
        (lb, lb.LongbridgeConfig()),
        (mt5_client, mt5_client.MT5Config()),
        (kis, kis.KISConfig()),
        (toss, toss.TossConfig()),
    ],
)
def test_save_config_is_owner_only(monkeypatch, tmp_path, module, config) -> None:
    path = tmp_path / "config.json"
    real_open = os.open
    real_fchmod = os.fchmod
    opened: list[tuple[int, int]] = []
    fchmods: list[int] = []

    def spy_open(file, flags, mode=0o777, *args, **kwargs):
        opened.append((flags, mode))
        return real_open(file, flags, mode, *args, **kwargs)

    def spy_fchmod(fd, mode):
        fchmods.append(mode)
        return real_fchmod(fd, mode)

    monkeypatch.setattr(os, "open", spy_open)
    monkeypatch.setattr(os, "fchmod", spy_fchmod)
    monkeypatch.setattr(module, "config_path", lambda: path)

    saved = module.save_config(config)
    assert saved == path
    assert path.stat().st_mode & 0o777 == 0o600
    create_calls = [
        (flags, mode)
        for flags, mode in opened
        if flags & os.O_CREAT and flags & os.O_TRUNC
    ]
    assert create_calls, "save_config must create the file with os.open"
    assert all(mode & 0o777 == 0o600 for _, mode in create_calls)
    assert not fchmods or all(mode & 0o777 == 0o600 for mode in fchmods)

    # Replacing a world-readable file must tighten it without a readable window.
    path.chmod(0o644)
    opened.clear()
    fchmods.clear()
    assert module.save_config(config) == path
    assert path.stat().st_mode & 0o777 == 0o600
    create_calls = [
        (flags, mode)
        for flags, mode in opened
        if flags & os.O_CREAT and flags & os.O_TRUNC
    ]
    assert create_calls
    assert all(mode & 0o777 == 0o600 for _, mode in create_calls)


# ---------------------------------------------------------------------------
# 13. Tiger contract currency is derived from the symbol market
# ---------------------------------------------------------------------------


def test_tiger_contract_currency_derivation() -> None:
    assert tg._contract_currency("AAPL.US") == "USD"
    assert tg._contract_currency("700.HK") == "HKD"
    assert tg._contract_currency("D05.SI") == "SGD"
    assert tg._contract_currency("BHP.AU") == "AUD"
    assert tg._contract_currency("AIR.NZ") == "NZD"
    assert tg._contract_currency("600519.SH") == "CNY"
    assert tg._contract_currency("00700") == "HKD"
    assert tg._contract_currency("AAPL") == "USD"


def test_tiger_place_order_passes_derived_currency(monkeypatch) -> None:
    recorded: dict = {}
    tigeropen = types.ModuleType("tigeropen")
    common = types.ModuleType("tigeropen.common")
    util = types.ModuleType("tigeropen.common.util")
    contract_utils = types.ModuleType("tigeropen.common.util.contract_utils")
    order_utils = types.ModuleType("tigeropen.common.util.order_utils")

    def stock_contract(symbol, currency):
        recorded["symbol"] = symbol
        recorded["currency"] = currency
        return SimpleNamespace(symbol=symbol, currency=currency)

    def market_order(**kwargs):
        return SimpleNamespace(id=None, status="", reason=None)

    contract_utils.stock_contract = stock_contract
    order_utils.market_order = market_order
    order_utils.limit_order = lambda **kwargs: SimpleNamespace(id=None, status="", reason=None)
    for name, mod in {
        "tigeropen": tigeropen,
        "tigeropen.common": common,
        "tigeropen.common.util": util,
        "tigeropen.common.util.contract_utils": contract_utils,
        "tigeropen.common.util.order_utils": order_utils,
    }.items():
        monkeypatch.setitem(sys.modules, name, mod)

    class _Trade:
        def place_order(self, order):
            order.id = "42"
            return "42"

    monkeypatch.setattr(tg, "_trade_client", lambda cfg: _Trade())
    cfg = tg.TigerConfig(
        tiger_id="x", private_key_path="x", account="20191106192858300", profile="paper",
    )
    out = tg.place_order(cfg, symbol="700.HK", side="buy", quantity=1)
    assert out["status"] == "ok"
    assert recorded == {"symbol": "700.HK", "currency": "HKD"}


# ---------------------------------------------------------------------------
# 14. Zerodha quote missing key errors; _login always requires access_token
# ---------------------------------------------------------------------------


def test_zerodha_quote_missing_key_errors(monkeypatch) -> None:
    monkeypatch.setattr(zsdk, "_login", lambda cfg: _FakeKite(quote={}))
    cfg = zsdk.ZerodhaConfig(api_key="k", access_token="t")
    out = zsdk.get_quote("RELIANCE", config=cfg)
    assert out["status"] == "error"
    assert "no quote" in out["error"]
    monkeypatch.setattr(
        zsdk, "_login",
        lambda cfg: _FakeKite(quote={"NSE:RELIANCE": {"last_price": 100, "ohlc": {"open": 90}, "volume": 5}}),
    )
    ok = zsdk.get_quote("RELIANCE", config=cfg)
    assert ok["status"] == "ok" and ok["quote"]["ltp"] == 100.0


def test_zerodha_login_requires_access_token(monkeypatch) -> None:
    class _KiteConnect:
        def __init__(self, api_key):
            self.api_key = api_key
            self.token = None

        def set_access_token(self, token):
            self.token = token

    monkeypatch.setattr(zsdk, "_require_kite", lambda: _KiteConnect)
    with pytest.raises(zsdk.ZerodhaConfigError):
        zsdk._login(zsdk.ZerodhaConfig(api_key="k"))
    with pytest.raises(zsdk.ZerodhaConfigError):
        zsdk._login(zsdk.ZerodhaConfig(api_key="k", api_secret="s"))
    kite = zsdk._login(zsdk.ZerodhaConfig(api_key="k", access_token="t"))
    assert kite.token == "t"


# ---------------------------------------------------------------------------
# 15. Toss snapshot fails closed on None/non-Mapping; empty response errors
# ---------------------------------------------------------------------------


def _toss_cfg():
    return toss.TossConfig(client_id="c", client_secret="s", account_seq="1")


def test_toss_snapshot_fails_closed(monkeypatch) -> None:
    monkeypatch.setattr(toss, "_get", lambda *a, **k: None)
    assert toss.get_account_snapshot(_toss_cfg())["status"] == "error"
    monkeypatch.setattr(toss, "_get", lambda *a, **k: {"result": []})
    assert toss.get_account_snapshot(_toss_cfg())["status"] == "error"
    monkeypatch.setattr(toss, "_get", lambda *a, **k: {"result": {"totalPurchaseAmount": {"krw": "1"}}})
    assert toss.get_account_snapshot(_toss_cfg())["status"] == "ok"


def test_toss_empty_response_raises_and_check_status_surfaces_it(monkeypatch) -> None:
    class _Empty:
        status_code = 200
        content = b""
        text = ""
        reason = "OK"

        def json(self):
            return {}

    monkeypatch.setattr(toss, "_access_token", lambda cfg: "tok")
    monkeypatch.setattr(toss.requests, "get", lambda *a, **k: _Empty())
    with pytest.raises(toss.TossAPIError):
        toss._get(_toss_cfg(), "/api/v1/holdings", authed=True, account_scoped=True)
    monkeypatch.setattr(toss, "get_account_snapshot", lambda cfg: {"status": "error", "error": "boom"})
    report = toss.check_status(_toss_cfg())
    assert report["status"] == "error" and "boom" in report["error"]


# ---------------------------------------------------------------------------
# 16. KIS side uses code field; limit_price must be positive
# ---------------------------------------------------------------------------


def test_kis_order_side_uses_code_field() -> None:
    assert kis._order_to_dict({"sll_buy_dvsn_cd": "02", "sll_buy_dvsn_cd_name": "매도"})["side"] == "buy"
    assert kis._order_to_dict({"sll_buy_dvsn_cd": "01", "sll_buy_dvsn_cd_name": "매수"})["side"] == "sell"
    assert kis._order_to_dict({"sll_buy_dvsn_cd_name": "매수"})["side"] == "buy"


@pytest.mark.parametrize("limit_price", [-100, 0, float("nan"), float("inf"), "abc"])
def test_kis_limit_price_must_be_positive(monkeypatch, limit_price) -> None:
    calls = []
    monkeypatch.setattr(kis, "_post", lambda *a, **k: calls.append(1) or {"rt_cd": "0"})
    out = kis.place_order(
        _kis_cfg(), symbol="005930", side="buy", quantity=1,
        order_type="limit", limit_price=limit_price,
    )
    assert out["status"] == "error"
    assert calls == []


# ---------------------------------------------------------------------------
# 17. Upbit order parsing rejects bad floats and non-positive limits
# ---------------------------------------------------------------------------


def _patch_upbit_quote(monkeypatch, last=100):
    monkeypatch.setattr(up, "get_quote", lambda *a, **k: {"status": "ok", "quote": {"last": last}})


@pytest.mark.parametrize("kwargs", [
    {"quantity": "abc"},
    {"quantity": float("nan")},
    {"quantity": float("inf")},
    {"quantity": -1},
    {"notional": "abc"},
    {"notional": float("nan")},
    {"notional": float("inf")},
    {"notional": 0},
])
def test_upbit_place_order_rejects_bad_sizes(monkeypatch, kwargs) -> None:
    _patch_upbit_quote(monkeypatch)
    cfg = up.UpbitConfig(access_key="ak", secret_key="sk", profile="paper")
    out = up.place_order(cfg, symbol="KRW-BTC", side="buy", **kwargs)
    assert out["status"] == "error"


@pytest.mark.parametrize("side,limit_price", [
    ("sell", -5), ("sell", 0), ("buy", -5), ("buy", 0),
    ("sell", "abc"), ("sell", float("nan")), ("sell", float("inf")),
])
def test_upbit_limit_price_must_be_positive_finite(monkeypatch, side, limit_price) -> None:
    _patch_upbit_quote(monkeypatch)
    cfg = up.UpbitConfig(access_key="ak", secret_key="sk", profile="paper")
    out = up.place_order(
        cfg, symbol="KRW-BTC", side=side, quantity=1,
        order_type="limit", limit_price=limit_price,
    )
    assert out["status"] == "error"


# ---------------------------------------------------------------------------
# 18. OKX candle confirm only read from the 9-field shape
# ---------------------------------------------------------------------------


def test_okx_candle_confirm_only_from_nine_field_shape() -> None:
    seven = ox._candle_to_dict(["1700000000000", "1", "2", "0.5", "1.5", "10", "100"])
    assert seven["confirm"] is None
    assert seven["volume_ccy"] == "100"
    eight = ox._candle_to_dict(["1700000000000", "1", "2", "0.5", "1.5", "10", "100", "100"])
    assert eight["confirm"] is None
    nine = ox._candle_to_dict(["1700000000000", "1", "2", "0.5", "1.5", "10", "100", "100", "1"])
    assert nine["confirm"] == "1"


# ---------------------------------------------------------------------------
# 19. Shoonya check_status probes a bounded read
# ---------------------------------------------------------------------------


def test_shoonya_check_status_probes_read(monkeypatch) -> None:
    monkeypatch.setattr(sh, "shoonya_available", lambda: True)
    cfg = _sh_cfg()
    monkeypatch.setattr(sh, "get_account_snapshot", lambda c: {"status": "error", "error": "login failed"})
    report = sh.check_status(cfg)
    assert report["status"] == "error" and "login failed" in report["error"]
    monkeypatch.setattr(sh, "get_account_snapshot", lambda c: {"status": "ok"})
    report = sh.check_status(cfg)
    assert report["status"] == "ok"
    assert report["account"]["profile"] == "paper"
