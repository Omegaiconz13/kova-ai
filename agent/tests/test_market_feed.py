"""Unit tests for the unified market-feed package."""

from __future__ import annotations

import time
from datetime import datetime, timezone

import pytest

from src.market_feed import analytics, crypto, equities, public_endpoints, schema, service, timeframes
from src.market_feed.http import FeedError


def _ms(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> int:
    return int(datetime(year, month, day, hour, minute, tzinfo=timezone.utc).timestamp() * 1000)


def test_timeframe_grammar_and_standard_list():
    assert timeframes.normalize_timeframe("1m") == "1"
    assert timeframes.normalize_timeframe("1") == "1"
    assert timeframes.normalize_timeframe("1h") == "60"
    assert timeframes.normalize_timeframe("2H") == "120"
    assert timeframes.normalize_timeframe("1d") == "D"
    assert timeframes.normalize_timeframe("1w") == "W"
    assert timeframes.normalize_timeframe("1M") == "M"
    assert timeframes.normalize_timeframe("3M") == "3M"
    assert timeframes.normalize_timeframe("90m") == "90"
    assert timeframes.normalize_timeframe("2D") == "2D"
    assert timeframes.timeframe_seconds("M") is None
    assert timeframes.timeframe_seconds("W") == 7 * 86400
    assert len(timeframes.STANDARD_TIMEFRAMES) == 12
    with pytest.raises(ValueError):
        timeframes.normalize_timeframe("0")
    with pytest.raises(ValueError):
        timeframes.normalize_timeframe("abc")


def test_aggregate_bars_intraday_and_calendar():
    bars = [
        {"time": _ms(2026, 1, 5, 0, 0), "open": 10, "high": 12, "low": 9, "close": 11, "volume": 100},
        {"time": _ms(2026, 1, 5, 0, 1), "open": 11, "high": 13, "low": 10, "close": 12, "volume": 50},
        {"time": _ms(2026, 1, 5, 0, 2), "open": 12, "high": 14, "low": 11, "close": 13, "volume": 25},
        {"time": _ms(2026, 1, 5, 0, 3), "open": 13, "high": 15, "low": 12, "close": 14, "volume": 75},
    ]
    five = timeframes.aggregate_bars(bars, "5", now_ms=_ms(2026, 1, 5, 1))
    assert len(five) == 1
    assert five[0]["open"] == 10 and five[0]["close"] == 14
    assert five[0]["high"] == 15 and five[0]["low"] == 9
    assert five[0]["volume"] == 250
    assert five[0]["time"] == _ms(2026, 1, 5, 0, 0)

    daily = [
        {"time": _ms(2026, 1, 5), "open": 10, "high": 12, "low": 9, "close": 11, "volume": 1},
        {"time": _ms(2026, 1, 6), "open": 11, "high": 13, "low": 10, "close": 12, "volume": 2},
        {"time": _ms(2026, 1, 7), "open": 12, "high": 14, "low": 11, "close": 13, "volume": 3},
    ]
    weekly = timeframes.aggregate_bars(daily, "W")
    assert len(weekly) == 1
    assert weekly[0]["time"] == _ms(2026, 1, 5)
    assert weekly[0]["volume"] == 6
    two_day = timeframes.aggregate_bars(daily, "2D", session="0930-1600", timezone_name="America/New_York")
    assert len(two_day) == 2
    assert two_day[0]["volume"] == 3 and two_day[1]["volume"] == 3
    monthly = timeframes.aggregate_bars(daily, "M")
    assert len(monthly) == 1 and monthly[0]["time"] == _ms(2026, 1, 1)


def test_normalize_bars_sorts_dedupes_and_drops_invalid():
    rows = [
        {"time": 1700000002000, "open": "2", "high": "3", "low": "1", "close": "2.5", "volume": "10"},
        {"time": 1700000001000, "open": "1", "high": "2", "low": "0.5", "close": "1.5", "volume": "5"},
        {"time": 1700000002000, "open": "2", "high": "4", "low": "1", "close": "3", "volume": "20"},
        {"time": 1700000003000, "open": "bad", "high": "3", "low": "1", "close": "2"},
    ]
    bars = schema.normalize_bars(rows)
    assert [bar["time"] for bar in bars] == [1700000001000, 1700000002000]
    assert bars[1]["close"] == 3 and bars[1]["volume"] == 20


def test_binance_spot_bars_quote_depth_trades(monkeypatch):
    venue = crypto.BinanceSpotVenue()

    def fake_get(url, params=None, **kwargs):
        if url.endswith("/klines"):
            if (params or {}).get("interval") == "3m":
                return [
                    [1700000000000, "100", "115", "90", "112", "30", 0, "0", 0, "0", "0", "0"],
                ]
            return [
                [1700000000000, "100", "110", "90", "105", "10", 0, "0", 0, "0", "0", "0"],
                [1700000060000, "105", "115", "100", "112", "20", 0, "0", 0, "0", "0", "0"],
            ]
        if url.endswith("/ticker/24hr"):
            return {"lastPrice": "112", "openPrice": "100", "highPrice": "115", "lowPrice": "90", "volume": "30", "quoteVolume": "3000", "bidPrice": "111", "askPrice": "113", "closeTime": 1700000100000}
        if url.endswith("/depth"):
            return {"bids": [["111", "2"]], "asks": [["113", "3"]]}
        if url.endswith("/trades"):
            return [{"price": "112", "qty": "1", "time": 1700000100000, "isBuyerMaker": False}]
        raise AssertionError(url)

    monkeypatch.setattr(crypto.http, "get_json", fake_get)
    bars = venue.fetch_bars("BTCUSDT", "1", limit=10)
    assert len(bars) == 2 and bars[0]["open"] == 100.0
    three = venue.fetch_bars("BTCUSDT", "3", limit=10)
    assert len(three) == 1 and three[0]["volume"] == 30.0
    quote = venue.fetch_quote("BTCUSDT")
    assert quote["price"] == 112.0 and quote["changePercent"] == pytest.approx(12.0)
    depth = venue.fetch_depth("BTCUSDT", limit=5)
    assert depth["bids"] == [[111.0, 2.0]]
    trades = venue.fetch_trades("BTCUSDT", limit=5)
    assert trades[0]["side"] == "buy"


def test_binance_futures_derivatives(monkeypatch):
    venue = crypto.BinanceFuturesVenue()

    def fake_get(url, params=None, **kwargs):
        if url.endswith("/premiumIndex"):
            return {"lastFundingRate": "0.0001", "markPrice": "101", "indexPrice": "100", "nextFundingTime": 1700003600000, "time": 1700000000000}
        if url.endswith("/openInterest"):
            return {"openInterest": "12345", "time": 1700000000000}
        raise AssertionError(url)

    monkeypatch.setattr(crypto.http, "get_json", fake_get)
    inst = venue.instrument("BTCUSDT.P")
    assert inst.symbol == "BTCUSDT.P" and inst.market == "perp"
    funding = venue.fetch_funding("BTCUSDT.P")
    assert funding["fundingRate"] == 0.0001 and funding["markPrice"] == 101.0
    oi = venue.fetch_open_interest("BTCUSDT.P")
    assert oi["openInterest"] == 12345.0


def test_other_crypto_venues_parse_symbols_and_bars(monkeypatch):
    def fake_get(url, params=None, **kwargs):
        if "bybit.com" in url:
            return {"retCode": 0, "result": {"list": [["1700000000000", "1", "2", "0.5", "1.5", "10"]]}}
        if "mexc.com" in url:
            return [[1700000000000, "1", "2", "0.5", "1.5", "10"]]
        if "okx.com" in url:
            return {"code": "0", "data": [["1700000000000", "1", "2", "0.5", "1.5", "10", "0", "0", "1"]]}
        if "coinbase.com" in url:
            return [[1700000000, "0.5", "2", "1", "1.5", "10"]]
        if "kraken.com" in url:
            return {"error": [], "result": {"XXBTZUSD": [[1700000000, "1", "2", "0.5", "1.5", "1.2", "10", 5]], "last": 1700000000}}
        if "bitstamp.net" in url:
            return {"data": [{"timestamp": "1700000000", "open": "1", "high": "2", "low": "0.5", "close": "1.5", "volume": "10"}]}
        if "deribit.com" in url:
            return {"result": {"ticks": [1700000000000], "open": [1], "high": [2], "low": [0.5], "close": [1.5], "volume": [10]}}
        if "kucoin.com" in url:
            return {"code": "200000", "data": [["1700000000", "1", "1.5", "2", "0.5", "10", "15"]]}
        raise AssertionError(url)

    def fake_post(url, payload=None, **kwargs):
        if payload.get("type") == "candleSnapshot":
            return [{"t": 1700000000000, "o": "1", "h": "2", "l": "0.5", "c": "1.5", "v": "10"}]
        raise AssertionError(payload)

    monkeypatch.setattr(crypto.http, "get_json", fake_get)
    monkeypatch.setattr(crypto.http, "post_json", fake_post)

    bybit = crypto.BybitVenue(category="spot")
    assert bybit.instrument("BTCUSDT.BYBIT").symbol == "BTCUSDT.BYBIT"
    assert len(bybit.fetch_bars("BTCUSDT.BYBIT", "1", limit=5)) == 1
    mexc = crypto.MexcVenue()
    assert len(mexc.fetch_bars("BTCUSDT.MEXC", "1", limit=5)) == 1
    okx = crypto.OkxVenue(inst_type="SPOT")
    assert okx.instrument("BTC-USDT.OKX").symbol == "BTC-USDT.OKX"
    assert len(okx.fetch_bars("BTC-USDT.OKX", "1", limit=5)) == 1
    coinbase = crypto.CoinbaseVenue()
    assert len(coinbase.fetch_bars("BTC-USD.COINBASE", "1", limit=5)) == 1
    kraken = crypto.KrakenVenue()
    assert kraken.venue_symbol("BTC-USD.KRAKEN") == "XBTUSD"
    assert len(kraken.fetch_bars("XBTUSD.KRAKEN", "1", limit=5)) == 1
    bitstamp = crypto.BitstampVenue()
    assert len(bitstamp.fetch_bars("BTCUSD.BITSTAMP", "1", limit=5)) == 1
    deribit = crypto.DeribitVenue()
    assert len(deribit.fetch_bars("BTC-PERPETUAL.DERIBIT", "1", limit=5)) == 1
    hyper = crypto.HyperliquidVenue()
    assert len(hyper.fetch_bars("BTC.HYPERLIQUID", "1", limit=5)) == 1
    kucoin = crypto.KucoinVenue()
    assert len(kucoin.fetch_bars("BTC-USDT.KUCOIN", "1", limit=5)) == 1


def test_equities_yahoo_and_eastmoney_tencent_failover(monkeypatch):
    def fake_chart(symbol, *, interval="1d", period1=None, period2=None, range_=None, meta_out=None, native_quotes=False):
        if meta_out is not None:
            meta_out["exchange_timezone"] = "America/New_York"
        return [
            {"trade_date": 1704119400, "open": 100, "high": 110, "low": 95, "close": 105, "volume": 1000},
            {"trade_date": 1704205800, "open": 105, "high": 115, "low": 100, "close": 112, "volume": 2000},
        ], "USD"

    monkeypatch.setattr("backtest.loaders.yahoo_client.get_chart", fake_chart)
    venue = equities.EquityVenue()
    inst = venue.instrument("AAPL")
    assert inst.symbol == "AAPL" and inst.asset_class == "stock"
    meta = venue.fetch_bars_with_meta("AAPL", "D", limit=10)
    assert meta["source"] == "yahoo" and meta["delayMinutes"] == 15
    assert len(meta["bars"]) == 2 and meta["bars"][0]["time"] == _ms(2024, 1, 1)
    quote = venue.fetch_quote("AAPL")
    assert quote["price"] == 112.0 and quote["changePercent"] == pytest.approx((112 - 105) / 105 * 100)

    # A-share: Eastmoney fails, Tencent daily succeeds.
    import pandas as pd

    frame = pd.DataFrame(
        [{"open": 10, "high": 12, "low": 9, "close": 11, "volume": 100}],
        index=pd.DatetimeIndex([pd.Timestamp("2026-01-05")], name="trade_date"),
    )

    def fail_eastmoney(*args, **kwargs):
        raise RuntimeError("eastmoney blocked")

    def fake_tencent(*args, **kwargs):
        return [{"time": _ms(2026, 1, 5), "open": 10, "high": 12, "low": 9, "close": 11, "volume": 100, "closed": True}]

    monkeypatch.setattr(equities, "_fetch_eastmoney", fail_eastmoney)
    monkeypatch.setattr(equities, "_fetch_tencent", fake_tencent)
    meta = venue.fetch_bars_with_meta("600519.SH", "D", limit=10)
    assert meta["source"] == "tencent" and meta["failover"] is True
    assert meta["bars"][0]["time"] == _ms(2026, 1, 5)


def test_service_failover_cache_and_symbols(monkeypatch):
    svc = service.MarketFeedService()
    binance = crypto.VENUES["binance"]
    bybit = crypto.VENUES["bybit"]
    calls = {"binance": 0, "bybit": 0}

    def fail_binance(*args, **kwargs):
        calls["binance"] += 1
        raise FeedError("blocked", source="binance")

    def ok_bybit(symbol, timeframe, **kwargs):
        calls["bybit"] += 1
        return [{"time": _ms(2026, 1, 5), "open": 1, "high": 2, "low": 0.5, "close": 1.5, "volume": 10, "closed": True}]

    monkeypatch.setattr(binance, "fetch_bars", fail_binance)
    monkeypatch.setattr(bybit, "fetch_bars", ok_bybit)
    payload = svc.get_bars("BTCUSDT", "D", limit=10)
    assert payload["ok"] is True and payload["source"] == "bybit" and payload["failover"] is True
    assert calls["binance"] == 1 and calls["bybit"] == 1
    cached = svc.get_bars("BTCUSDT", "D", limit=10)
    assert cached is payload
    assert calls["binance"] == 1
    symbols = svc.list_symbols("", limit=1000)
    tickers = {item["ticker"] for item in symbols}
    assert "BTCUSDT" in tickers and "AAPL" in tickers and "600519.SH" in tickers
    info = svc.get_symbol_info("AAPL")
    assert info["ticker"] == "AAPL" and info["timeframes"]["default"] == "D"


def test_public_catalog_has_42_wired_endpoints(monkeypatch):
    items = public_endpoints.catalog()
    assert len(items) == 42
    assert all(item["wired"] for item in items)
    ids = {item["id"] for item in items}
    assert {"btc-candles", "funding", "chains", "eur-usd", "height", "bitcoin"} <= ids

    def fake_get(url, params=None, **kwargs):
        if "llama.fi/v2/chains" in url:
            return [{"name": "Ethereum", "tvl": 100.0, "tokenSymbol": "ETH"}, {"name": "Solana", "tvl": 50.0, "tokenSymbol": "SOL"}]
        if "alternative.me" in url:
            return {"data": [{"value": "55", "value_classification": "Neutral", "timestamp": "1700000000"}]}
        if "ecb.europa.eu" in url:
            return {"structure": {"dimensions": {"observation": [{"values": [{"id": "2026-01-02"}, {"id": "2026-01-03"}]}]}}, "dataSets": [{"series": {"0:0:0:0:0": {"observations": {"0": [1.1], "1": [1.2]}}}}]}
        if "mempool.space/api/blocks/tip/height" in url:
            return "900000"
        raise AssertionError(url)

    monkeypatch.setattr(public_endpoints.http, "get_json", fake_get)
    monkeypatch.setattr(public_endpoints.http, "get_text", lambda url, **kwargs: "900000")
    chains = public_endpoints.fetch_public_endpoint("chains")
    assert chains["data"]["items"][0]["name"] == "Ethereum"
    sentiment = public_endpoints.fetch_public_endpoint("sentiment")
    assert sentiment["data"]["latest"]["value"] == 55.0
    ecb = public_endpoints.fetch_public_endpoint("eur-usd")
    assert ecb["data"]["latest"]["rate"] == 1.2
    height = public_endpoints.fetch_public_endpoint("height")
    assert height["data"]["height"] == 900000


def test_eur_usd_prefers_frankfurter_and_falls_back_to_ecb(monkeypatch):
    calls: list[str] = []

    def frankfurter_first(url, params=None, **kwargs):
        calls.append(url)
        if "frankfurter" in url:
            return {"date": "2026-01-05", "rates": {"USD": 1.09}}
        raise AssertionError(url)

    monkeypatch.setattr(public_endpoints.http, "get_json", frankfurter_first)
    primary = public_endpoints.fetch_public_endpoint("eur-usd")
    assert primary["data"]["latest"] == {"date": "2026-01-05", "rate": 1.09}
    assert len(calls) == 1 and "frankfurter" in calls[0]

    calls.clear()

    def ecb_fallback(url, params=None, **kwargs):
        calls.append(url)
        if "frankfurter" in url:
            raise FeedError("frankfurter unavailable")
        if "ecb.europa.eu" in url:
            return {
                "structure": {"dimensions": {"observation": [{"values": [{"id": "2026-01-02"}, {"id": "2026-01-03"}]}]}},
                "dataSets": [{"series": {"0:0:0:0:0": {"observations": {"0": [1.1], "1": [1.2]}}}}],
            }
        raise AssertionError(url)

    monkeypatch.setattr(public_endpoints.http, "get_json", ecb_fallback)
    fallback = public_endpoints.fetch_public_endpoint("eur-usd")
    assert fallback["data"]["latest"]["rate"] == 1.2
    assert len(calls) == 2 and "frankfurter" in calls[0] and "ecb.europa.eu" in calls[1]

    def both_fail(url, params=None, **kwargs):
        raise FeedError("unavailable")

    monkeypatch.setattr(public_endpoints.http, "get_json", both_fail)
    with pytest.raises(FeedError):
        public_endpoints.fetch_public_endpoint("eur-usd")


def test_analytics_gex_footprint_liquidations_orderflow():
    chain = {
        "source": "cboe",
        "data": {
            "ticker": "AAPL",
            "underlying_price": 100.0,
            "expiration": int(time.time()) + 30 * 86400,
            "calls": [{"strike": 105, "openInterest": 1000, "impliedVolatility": 0.3}],
            "puts": [{"strike": 95, "openInterest": 1500, "impliedVolatility": 0.35}],
        },
    }
    gex = analytics.compute_gex(chain)
    assert gex["ok"] is True and gex["underlyingPrice"] == 100.0
    assert len(gex["strikes"]) == 2 and gex["totalGex"] != 0
    bars = [
        {"time": _ms(2026, 1, 5, 0), "open": 100, "high": 102, "low": 99, "close": 101, "volume": 10},
        {"time": _ms(2026, 1, 5, 1), "open": 101, "high": 103, "low": 100, "close": 102, "volume": 20},
    ]
    trades = [
        {"time": _ms(2026, 1, 5, 0, 30), "price": 101, "size": 2, "side": "buy"},
        {"time": _ms(2026, 1, 5, 0, 40), "price": 100.5, "size": 1, "side": "sell"},
    ]
    fp = analytics.footprint_from_trades(bars, trades, bucket_count=4)
    assert fp[0]["delta"] == 1.0 and fp[0]["totalVolume"] == 3.0
    liq = analytics.liquidation_levels(bars)
    assert liq["estimated"] is True and len(liq["levels"]) > 0
    metrics = analytics.orderflow_metrics(bars, trades, {"bids": [[100, 5]], "asks": [[101, 3]]})
    assert metrics["cvd"] == 1.0 and metrics["obi"] == pytest.approx(0.25)
