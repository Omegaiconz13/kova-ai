"""Catalog and fetchers for the 42 public market-data endpoints.

Each entry is wired to a venue adapter or a direct public HTTP call.  The
catalog is exposed through ``/api/markets/public/catalog`` and every endpoint
can be exercised through ``/api/markets/public/{endpoint_id}``.
"""

from __future__ import annotations

import time
from typing import Any

from . import http
from .crypto import (
    BinanceSpotVenue,
    BitstampVenue,
    CoinbaseVenue,
    DeribitVenue,
    KrakenVenue,
    OkxVenue,
    VENUES,
)
from .http import FeedError
from .schema import to_float

_BINANCE = BinanceSpotVenue()
_COINBASE = CoinbaseVenue()
_OKX = OkxVenue(inst_type="SPOT")
_OKX_SWAP = OkxVenue(inst_type="SWAP")
_KRAKEN = KrakenVenue()
_BITSTAMP = BitstampVenue()
_DERIBIT = DeribitVenue()


def _meta(
    id: str,
    provider: str,
    category: str,
    name: str,
    description: str,
    guide: str,
    url: str,
) -> dict[str, Any]:
    return {
        "id": id,
        "provider": provider,
        "category": category,
        "name": name,
        "description": description,
        "guide": guide,
        "url": url,
        "wired": True,
    }


PUBLIC_ENDPOINTS: list[dict[str, Any]] = [
    _meta("btc-candles", "Coinbase", "Spot", "BTC / USD candles", "Hourly open, high, low, close and volume for BTC-USD.", "Newest first. Each row is [Unix seconds, low, high, open, close, volume]. The latest candle can still change.", "https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=3600"),
    _meta("funding", "OKX", "Futures", "Perpetual funding rate", "Current and next funding rate for the BTC-USDT perpetual swap.", "Funding is quoted per settlement interval; the next funding timestamp is in milliseconds.", "https://www.okx.com/api/v5/public/funding-rate?instId=BTC-USDT-SWAP"),
    _meta("depth", "Kraken", "Spot", "BTC / USD order book", "Top ten bid and ask levels for XBT/USD.", "Bids and asks are arrays of [price, volume, timestamp].", "https://api.kraken.com/0/public/Depth?pair=XBTUSD&count=10"),
    _meta("perpetual", "Deribit", "Futures", "BTC perpetual summary", "Mark price, funding and open interest for BTC-PERPETUAL.", "A single instrument summary from Deribit's public book summary endpoint.", "https://www.deribit.com/api/v2/public/get_book_summary_by_instrument?instrument_name=BTC-PERPETUAL"),
    _meta("chains", "DefiLlama", "DeFi", "TVL by chain", "Total value locked across DeFi chains.", "Sorted by TVL descending; values are USD.", "https://api.llama.fi/v2/chains"),
    _meta("sentiment", "Alternative.me", "Insights", "Fear & Greed Index", "Daily crypto market sentiment index.", "Values 0-100 with a classification label; newest first.", "https://api.alternative.me/fng/?limit=7"),
    _meta("binance-ticker", "Binance", "Spot", "24h price change", "24-hour ticker for BTC/USDT.", "Includes last price, 24h change, high, low and volume.", "https://data-api.binance.vision/api/v3/ticker/24hr?symbol=BTCUSDT"),
    _meta("fees", "mempool.space", "On-chain", "Bitcoin fee estimates", "Recommended Bitcoin fee rates by confirmation target.", "Values are sat/vB for fastest, half-hour, hour, economy and minimum.", "https://mempool.space/api/v1/fees/recommended"),
    _meta("global", "CoinPaprika", "Insights", "Global crypto market", "Aggregate crypto market capitalization and volume.", "Market cap and 24h volume in USD, plus dominance percentages.", "https://api.coinpaprika.com/v1/global"),
    _meta("ticker", "Coinbase", "Spot", "BTC / USD ticker", "Latest price, bid, ask and 24h volume for BTC-USD.", "Ticker fields are strings; time is ISO 8601.", "https://api.exchange.coinbase.com/products/BTC-USD/ticker"),
    _meta("volatility", "Deribit", "Futures", "BTC historical volatility", "Historical realized volatility points for BTC.", "Points are [timestamp ms, volatility] pairs.", "https://www.deribit.com/api/v2/public/get_historical_volatility?currency=BTC"),
    _meta("solana", "DefiLlama", "DeFi", "Solana TVL history", "Historical total value locked on Solana.", "Daily points with Unix timestamp and USD TVL.", "https://api.llama.fi/v2/historicalChainTvl/Solana"),
    _meta("eur-usd", "ECB", "Insights", "EUR / USD reference rate", "Daily ECB euro reference rate against the US dollar.", "SDMX JSON observations; dates come from the observation dimension.", "https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A?lastNObservations=30&format=jsondata"),
    _meta("kraken-ticker", "Kraken", "Spot", "BTC / USD quotes", "Latest ticker for XBT/USD.", "Fields are arrays: c=last, o=open, h=high, l=low, v=volume, b=bid, a=ask.", "https://api.kraken.com/0/public/Ticker?pair=XBTUSD"),
    _meta("best-bid-ask", "Coinbase", "Spot", "Best bid & ask", "Level-1 order book for BTC-USD.", "Bids and asks contain [price, size, order count].", "https://api.exchange.coinbase.com/products/BTC-USD/book?level=1"),
    _meta("interest", "OKX", "Futures", "BTC open interest", "Open interest for the BTC-USDT perpetual swap.", "Open interest is reported in contracts and coin terms.", "https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=BTC-USDT-SWAP"),
    _meta("bitstamp-candles", "Bitstamp", "Spot", "48 hourly candles", "Hourly OHLCV candles for BTC/USD.", "Rows are ascending objects with timestamp, open, high, low, close and volume.", "https://www.bitstamp.net/api/v2/ohlc/btcusd/?step=3600&limit=48"),
    _meta("fee-targets", "Blockstream", "On-chain", "Fees by block target", "Estimated Bitcoin fee rates by confirmation block target.", "Map of block target to sat/vB.", "https://blockstream.info/api/fee-estimates"),
    _meta("stats", "Coinbase", "Spot", "BTC / USD daily stats", "24-hour open, high, low, volume and last price for BTC-USD.", "Stats are strings; volume is in base currency.", "https://api.exchange.coinbase.com/products/BTC-USD/stats"),
    _meta("trades", "Coinbase", "Spot", "BTC / USD trades", "Recent public trades for BTC-USD.", "Newest first; side is buy or sell from the maker perspective.", "https://api.exchange.coinbase.com/products/BTC-USD/trades?limit=10"),
    _meta("kraken-candles", "Kraken", "Spot", "Hourly OHLC & VWAP", "Hourly OHLCV and VWAP for XBT/USD.", "Rows are [time, open, high, low, close, vwap, volume, count].", "https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=60"),
    _meta("kraken-trades", "Kraken", "Spot", "Recent spot prints", "Recent public trades for XBT/USD.", "Rows are [price, volume, time, side, type, misc].", "https://api.kraken.com/0/public/Trades?pair=XBTUSD&count=10"),
    _meta("spreads", "Kraken", "Spot", "Bid-ask history", "Recent bid/ask spreads for XBT/USD.", "Rows are [time, bid, ask].", "https://api.kraken.com/0/public/Spread?pair=XBTUSD"),
    _meta("pair", "Kraken", "Spot", "BTC pair metadata", "Trading pair metadata for XBT/USD.", "Includes base/quote assets, tick size and lot size.", "https://api.kraken.com/0/public/AssetPairs?pair=XBTUSD"),
    _meta("okx-candles", "OKX", "Spot", "BTC / USDT candles", "Hourly candles for BTC-USDT.", "Newest first; rows are [ts, open, high, low, close, volume, ...].", "https://www.okx.com/api/v5/market/candles?instId=BTC-USDT&bar=1H&limit=48"),
    _meta("okx-depth", "OKX", "Spot", "Five-level order book", "Top five bid and ask levels for BTC-USDT.", "Bids and asks are [price, size, ...] arrays.", "https://www.okx.com/api/v5/market/books?instId=BTC-USDT&sz=5"),
    _meta("okx-trades", "OKX", "Spot", "BTC / USDT prints", "Recent public trades for BTC-USDT.", "Each trade has px, sz, side and ts.", "https://www.okx.com/api/v5/market/trades?instId=BTC-USDT&limit=10"),
    _meta("mark", "OKX", "Futures", "BTC perpetual mark price", "Mark price for the BTC-USDT perpetual swap.", "Mark price is used for margin and liquidation calculations.", "https://www.okx.com/api/v5/public/mark-price?instType=SWAP&instId=BTC-USDT-SWAP"),
    _meta("okx-ticker", "OKX", "Spot", "BTC / USDT ticker", "Latest ticker for BTC-USDT.", "Includes last, 24h open/high/low, volume, bid and ask.", "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT"),
    _meta("index", "Deribit", "Futures", "Bitcoin index price", "Deribit BTC index price.", "Index price for the btc_usd index.", "https://www.deribit.com/api/v2/public/get_index_price?index_name=btc_usd"),
    _meta("perp-depth", "Deribit", "Futures", "Perpetual order book", "Top five levels for BTC-PERPETUAL.", "Bids and asks are [price, amount] arrays.", "https://www.deribit.com/api/v2/public/get_order_book?instrument_name=BTC-PERPETUAL&depth=5"),
    _meta("perp-trades", "Deribit", "Futures", "Perpetual trades", "Recent trades for BTC-PERPETUAL.", "Each trade has price, amount, direction and timestamp.", "https://www.deribit.com/api/v2/public/get_last_trades_by_instrument?instrument_name=BTC-PERPETUAL&count=10"),
    _meta("contracts", "Deribit", "Futures", "BTC futures contracts", "List of active BTC futures and perpetual instruments.", "Includes instrument name, settlement, tick size and contract size.", "https://www.deribit.com/api/v2/public/get_instruments?currency=BTC&kind=future"),
    _meta("minute", "Bitstamp", "Spot", "Last minute of trades", "Recent trades for BTC/USD in the last minute.", "Each trade has price, amount, type and date.", "https://www.bitstamp.net/api/v2/transactions/btcusd/?time=minute"),
    _meta("binance-candles", "Binance", "Spot", "BTC / USDT hourly bars", "Hourly candles for BTC/USDT.", "Rows are [openTime, open, high, low, close, volume, ...].", "https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=48"),
    _meta("binance-depth", "Binance", "Spot", "BTC / USDT depth", "Top five bid and ask levels for BTC/USDT.", "Bids and asks are [price, quantity] arrays.", "https://data-api.binance.vision/api/v3/depth?symbol=BTCUSDT&limit=5"),
    _meta("binance-trades", "Binance", "Spot", "Last ten trades", "Recent public trades for BTC/USDT.", "Each trade has price, qty, time and isBuyerMaker.", "https://data-api.binance.vision/api/v3/trades?symbol=BTCUSDT&limit=10"),
    _meta("height", "mempool.space", "On-chain", "Bitcoin block height", "Current Bitcoin block tip height.", "Plain integer response.", "https://mempool.space/api/blocks/tip/height"),
    _meta("hashrate", "mempool.space", "On-chain", "Bitcoin hashrate", "Bitcoin network hashrate and difficulty history.", "Includes current hashrate, difficulty and historical points.", "https://mempool.space/api/v1/mining/hashrate/1m"),
    _meta("difficulty", "mempool.space", "On-chain", "Difficulty adjustment", "Estimated next Bitcoin difficulty adjustment.", "Includes progress, remaining blocks and estimated change.", "https://mempool.space/api/v1/difficulty-adjustment"),
    _meta("ethereum", "DefiLlama", "DeFi", "Ethereum TVL history", "Historical total value locked on Ethereum.", "Daily points with Unix timestamp and USD TVL.", "https://api.llama.fi/v2/historicalChainTvl/Ethereum"),
    _meta("bitcoin", "CoinPaprika", "Insights", "Bitcoin market cap", "Bitcoin price, market cap and 24h volume.", "Selected ticker fields from CoinPaprika.", "https://api.coinpaprika.com/v1/tickers/btc-bitcoin"),
]

ENDPOINTS_BY_ID: dict[str, dict[str, Any]] = {item["id"]: item for item in PUBLIC_ENDPOINTS}


def catalog() -> list[dict[str, Any]]:
    return [dict(item) for item in PUBLIC_ENDPOINTS]


def _symbol(params: dict[str, Any], default: str) -> str:
    return str(params.get("symbol") or params.get("inst_id") or params.get("pair") or default)


def _limit(params: dict[str, Any], default: int) -> int:
    try:
        value = int(params.get("limit") or default)
    except (TypeError, ValueError):
        value = default
    return max(1, min(5000, value))


def _defillama_chains() -> Any:
    data = http.get_json("https://api.llama.fi/v2/chains")
    items = [
        {"name": item.get("name"), "tvl": to_float(item.get("tvl")), "tokenSymbol": item.get("tokenSymbol")}
        for item in (data if isinstance(data, list) else []) if isinstance(item, dict)
    ]
    items.sort(key=lambda item: item.get("tvl") or 0, reverse=True)
    return {"items": items, "total": sum(item.get("tvl") or 0 for item in items)}


def _defillama_history(chain: str) -> Any:
    data = http.get_json(f"https://api.llama.fi/v2/historicalChainTvl/{chain}")
    points = [
        {"date": item.get("date"), "tvl": to_float(item.get("tvl"))}
        for item in (data if isinstance(data, list) else []) if isinstance(item, dict)
    ]
    return {"chain": chain, "points": points}


def _fng() -> Any:
    data = http.get_json("https://api.alternative.me/fng/", params={"limit": 7})
    items = []
    for item in (data.get("data") if isinstance(data, dict) else []) or []:
        if not isinstance(item, dict):
            continue
        items.append({
            "value": to_float(item.get("value")),
            "classification": item.get("value_classification"),
            "timestamp": int(item.get("timestamp") or 0) * 1000 if str(item.get("timestamp") or "").isdigit() else item.get("timestamp"),
        })
    return {"items": items, "latest": items[0] if items else None}


def _mempool_height() -> Any:
    text = http.get_text("https://mempool.space/api/blocks/tip/height")
    try:
        return {"height": int(str(text).strip())}
    except ValueError as exc:
        raise FeedError("mempool.space returned a non-numeric height") from exc


def _frankfurter_eur_usd() -> list[dict[str, Any]]:
    payload = http.get_json(
        "https://api.frankfurter.dev/v1/latest",
        params={"from": "EUR", "to": "USD"},
        timeout=3.0,
    )
    rate = to_float(((payload.get("rates") or {}) if isinstance(payload, dict) else {}).get("USD"))
    date_value = payload.get("date") if isinstance(payload, dict) else None
    return [{"date": date_value, "rate": rate}] if rate else []


def _ecb_eur_usd() -> Any:
    points: list[dict[str, Any]] = []
    try:
        points = _frankfurter_eur_usd()
    except Exception:  # noqa: BLE001 - fall back to the ECB reference series
        points = []
    if not points:
        try:
            payload = http.get_json(
                "https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A",
                params={"lastNObservations": 30, "format": "jsondata"},
                timeout=2.0,
            )
            if isinstance(payload, dict):
                structure = payload.get("structure") or {}
                dimensions = structure.get("dimensions") or {}
                observation = (dimensions.get("observation") or [{}])[0]
                values = observation.get("values") or []
                datasets = payload.get("dataSets") or []
                series = (datasets[0].get("series") if datasets and isinstance(datasets[0], dict) else {}) or {}
                first_series = next(iter(series.values()), {}) if isinstance(series, dict) else {}
                observations = first_series.get("observations") if isinstance(first_series, dict) else {}
                for key, value in (observations or {}).items():
                    try:
                        index = int(key)
                        date_value = values[index].get("id") if index < len(values) and isinstance(values[index], dict) else None
                        rate = to_float(value[0]) if isinstance(value, list) and value else None
                    except (ValueError, IndexError, TypeError):
                        continue
                    points.append({"date": date_value, "rate": rate})
        except Exception:  # noqa: BLE001 - both reference-rate sources failed
            points = []
    if not points:
        raise FeedError("EUR/USD reference rate unavailable", source="ecb")
    points.sort(key=lambda item: item.get("date") or "")
    return {"pair": "EUR/USD", "points": points, "latest": points[-1]}


def _coinpaprika_bitcoin() -> Any:
    data = http.get_json("https://api.coinpaprika.com/v1/tickers/btc-bitcoin")
    if not isinstance(data, dict):
        raise FeedError("CoinPaprika returned an unexpected payload")
    quotes = data.get("quotes") or {}
    usd = quotes.get("USD") if isinstance(quotes, dict) else {}
    return {
        "id": data.get("id"),
        "name": data.get("name"),
        "symbol": data.get("symbol"),
        "rank": data.get("rank"),
        "price": to_float((usd or {}).get("price")),
        "marketCap": to_float((usd or {}).get("market_cap")),
        "volume24h": to_float((usd or {}).get("volume_24h")),
        "change24h": to_float((usd or {}).get("percent_change_24h")),
        "lastUpdated": data.get("last_updated"),
    }


def _deribit_summary(symbol: str) -> Any:
    payload = http.get_json("https://www.deribit.com/api/v2/public/get_book_summary_by_instrument", params={"instrument_name": symbol})
    result = payload.get("result") if isinstance(payload, dict) else []
    return result[0] if isinstance(result, list) and result else {}


def _deribit_index(index_name: str) -> Any:
    payload = http.get_json("https://www.deribit.com/api/v2/public/get_index_price", params={"index_name": index_name})
    return payload.get("result") if isinstance(payload, dict) else {}


def _kraken_spreads(symbol: str) -> Any:
    payload = http.get_json("https://api.kraken.com/0/public/Spread", params={"pair": symbol})
    result = payload.get("result") if isinstance(payload, dict) else {}
    batch: list[Any] = []
    for key, value in (result or {}).items():
        if key != "last" and isinstance(value, list):
            batch = value
            break
    return [{"time": item[0], "bid": to_float(item[1]), "ask": to_float(item[2])} for item in batch if isinstance(item, list) and len(item) >= 3]


def _kraken_pair(symbol: str) -> Any:
    payload = http.get_json("https://api.kraken.com/0/public/AssetPairs", params={"pair": symbol})
    result = payload.get("result") if isinstance(payload, dict) else {}
    return next(iter((result or {}).values()), {})


def _coinbase_stats(symbol: str) -> Any:
    data = http.get_json(f"https://api.exchange.coinbase.com/products/{symbol}/stats")
    return data if isinstance(data, dict) else {}


def _coinbase_best_bid_ask(symbol: str) -> Any:
    data = http.get_json(f"https://api.exchange.coinbase.com/products/{symbol}/book", params={"level": 1})
    return data if isinstance(data, dict) else {}


def fetch_public_endpoint(endpoint_id: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    params = dict(params or {})
    meta = ENDPOINTS_BY_ID.get(endpoint_id)
    if meta is None:
        raise FeedError(f"unknown public endpoint: {endpoint_id}", code="not_found")
    symbol = _symbol(params, "BTCUSDT")
    limit = _limit(params, 10)
    data: Any
    if endpoint_id == "btc-candles":
        data = _COINBASE.fetch_bars(_symbol(params, "BTC-USD.COINBASE"), "60", limit=limit)
    elif endpoint_id == "funding":
        data = _OKX_SWAP.fetch_funding(_symbol(params, "BTC-USDT-SWAP.OKX"))
    elif endpoint_id == "depth":
        data = _KRAKEN.fetch_depth(_symbol(params, "XBTUSD.KRAKEN"), limit=limit)
    elif endpoint_id == "perpetual":
        data = _deribit_summary(_symbol(params, "BTC-PERPETUAL"))
    elif endpoint_id == "chains":
        data = _defillama_chains()
    elif endpoint_id == "sentiment":
        data = _fng()
    elif endpoint_id == "binance-ticker":
        data = _BINANCE.fetch_quote(_symbol(params, "BTCUSDT"))
    elif endpoint_id == "fees":
        data = http.get_json("https://mempool.space/api/v1/fees/recommended")
    elif endpoint_id == "global":
        data = http.get_json("https://api.coinpaprika.com/v1/global")
    elif endpoint_id == "ticker":
        data = _COINBASE.fetch_quote(_symbol(params, "BTC-USD.COINBASE"))
    elif endpoint_id == "volatility":
        data = _DERIBIT.fetch_volatility(_symbol(params, "BTC-PERPETUAL.DERIBIT"))
    elif endpoint_id == "solana":
        data = _defillama_history("Solana")
    elif endpoint_id == "eur-usd":
        data = _ecb_eur_usd()
    elif endpoint_id == "kraken-ticker":
        data = _KRAKEN.fetch_quote(_symbol(params, "XBTUSD.KRAKEN"))
    elif endpoint_id == "best-bid-ask":
        data = _coinbase_best_bid_ask(_symbol(params, "BTC-USD"))
    elif endpoint_id == "interest":
        data = _OKX_SWAP.fetch_open_interest(_symbol(params, "BTC-USDT-SWAP.OKX"))
    elif endpoint_id == "bitstamp-candles":
        data = _BITSTAMP.fetch_bars(_symbol(params, "btcusd.BITSTAMP"), "60", limit=_limit(params, 48))
    elif endpoint_id == "fee-targets":
        data = http.get_json("https://blockstream.info/api/fee-estimates")
    elif endpoint_id == "stats":
        data = _coinbase_stats(_symbol(params, "BTC-USD"))
    elif endpoint_id == "trades":
        data = _COINBASE.fetch_trades(_symbol(params, "BTC-USD.COINBASE"), limit=limit)
    elif endpoint_id == "kraken-candles":
        data = _KRAKEN.fetch_bars(_symbol(params, "XBTUSD.KRAKEN"), "60", limit=_limit(params, 48))
    elif endpoint_id == "kraken-trades":
        data = _KRAKEN.fetch_trades(_symbol(params, "XBTUSD.KRAKEN"), limit=limit)
    elif endpoint_id == "spreads":
        data = _kraken_spreads(_symbol(params, "XBTUSD"))
    elif endpoint_id == "pair":
        data = _kraken_pair(_symbol(params, "XBTUSD"))
    elif endpoint_id == "okx-candles":
        data = _OKX.fetch_bars(_symbol(params, "BTC-USDT.OKX"), "60", limit=_limit(params, 48))
    elif endpoint_id == "okx-depth":
        data = _OKX.fetch_depth(_symbol(params, "BTC-USDT.OKX"), limit=_limit(params, 5))
    elif endpoint_id == "okx-trades":
        data = _OKX.fetch_trades(_symbol(params, "BTC-USDT.OKX"), limit=limit)
    elif endpoint_id == "mark":
        data = _OKX_SWAP.fetch_mark(_symbol(params, "BTC-USDT-SWAP.OKX"))
    elif endpoint_id == "okx-ticker":
        data = _OKX.fetch_quote(_symbol(params, "BTC-USDT.OKX"))
    elif endpoint_id == "index":
        data = _deribit_index(str(params.get("index_name") or "btc_usd"))
    elif endpoint_id == "perp-depth":
        data = _DERIBIT.fetch_depth(_symbol(params, "BTC-PERPETUAL.DERIBIT"), limit=_limit(params, 5))
    elif endpoint_id == "perp-trades":
        data = _DERIBIT.fetch_trades(_symbol(params, "BTC-PERPETUAL.DERIBIT"), limit=limit)
    elif endpoint_id == "contracts":
        currency = str(params.get("currency") or "BTC").upper()
        payload = http.get_json("https://www.deribit.com/api/v2/public/get_instruments", params={"currency": currency, "kind": "future"})
        data = payload.get("result") if isinstance(payload, dict) else []
    elif endpoint_id == "minute":
        data = _BITSTAMP.fetch_trades(_symbol(params, "btcusd.BITSTAMP"), limit=limit)
    elif endpoint_id == "binance-candles":
        data = _BINANCE.fetch_bars(_symbol(params, "BTCUSDT"), "60", limit=_limit(params, 48))
    elif endpoint_id == "binance-depth":
        data = _BINANCE.fetch_depth(_symbol(params, "BTCUSDT"), limit=_limit(params, 5))
    elif endpoint_id == "binance-trades":
        data = _BINANCE.fetch_trades(_symbol(params, "BTCUSDT"), limit=limit)
    elif endpoint_id == "height":
        data = _mempool_height()
    elif endpoint_id == "hashrate":
        data = http.get_json("https://mempool.space/api/v1/mining/hashrate/1m")
    elif endpoint_id == "difficulty":
        data = http.get_json("https://mempool.space/api/v1/difficulty-adjustment")
    elif endpoint_id == "ethereum":
        data = _defillama_history("Ethereum")
    elif endpoint_id == "bitcoin":
        data = _coinpaprika_bitcoin()
    else:
        raise FeedError(f"endpoint {endpoint_id} is not wired", code="not_wired")
    return {
        "ok": True,
        "id": endpoint_id,
        "provider": meta["provider"],
        "category": meta["category"],
        "name": meta["name"],
        "url": meta["url"],
        "fetchedAt": int(time.time() * 1000),
        "data": data,
    }
