"""Unified market-feed service with bounded caching and venue failover."""

from __future__ import annotations

import json
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor, wait
from typing import Any

from src.config.accessor import get_env_value

from . import analytics, crypto, equities, public_endpoints
from .http import FeedError
from .schema import Instrument, normalize_bars, to_float
from .timeframes import (
    STANDARD_TIMEFRAMES,
    is_intraday,
    normalize_timeframe,
    timeframe_ms,
    timeframe_seconds,
)

CRYPTO_BASES = {
    "BTC", "ETH", "SOL", "XRP", "BNB", "ADA", "DOGE", "AVAX", "DOT", "LINK",
    "LTC", "BCH", "TRX", "SHIB", "UNI", "ATOM", "XLM", "NEAR", "APT", "ARB",
    "OP", "SUI", "INJ", "FIL", "ICP", "AAVE", "TIA", "WIF", "PEPE", "TON",
    "MATIC", "POL", "ETC", "XMR", "ALGO", "VET", "RNDR", "RENDER", "SEI",
    "STX", "IMX", "GRT", "LDO", "MKR", "SNX", "CRV", "COMP", "SAND", "MANA",
    "AXS", "GALA", "FTM", "THETA", "EOS", "NEO", "IOTA", "QNT", "KAS", "TAO",
    "ONDO", "ENA", "JUP", "PYTH", "WLD", "FET", "RUNE", "ORDI", "1000SATS",
    "BONK", "FLOKI", "MEME", "NOT", "DOGS", "HMSTR", "CATI", "NEIRO",
}

CRYPTO_SEEDS: list[tuple[str, str]] = [
    ("BTCUSDT", "Bitcoin / TetherUS · Binance"),
    ("ETHUSDT", "Ethereum / TetherUS · Binance"),
    ("BNBUSDT", "BNB / TetherUS · Binance"),
    ("SOLUSDT", "Solana / TetherUS · Binance"),
    ("XRPUSDT", "XRP / TetherUS · Binance"),
    ("ADAUSDT", "Cardano / TetherUS · Binance"),
    ("DOGEUSDT", "Dogecoin / TetherUS · Binance"),
    ("AVAXUSDT", "Avalanche / TetherUS · Binance"),
    ("DOTUSDT", "Polkadot / TetherUS · Binance"),
    ("LINKUSDT", "Chainlink / TetherUS · Binance"),
    ("LTCUSDT", "Litecoin / TetherUS · Binance"),
    ("BCHUSDT", "Bitcoin Cash / TetherUS · Binance"),
    ("TRXUSDT", "TRON / TetherUS · Binance"),
    ("SHIBUSDT", "Shiba Inu / TetherUS · Binance"),
    ("UNIUSDT", "Uniswap / TetherUS · Binance"),
    ("ATOMUSDT", "Cosmos / TetherUS · Binance"),
    ("XLMUSDT", "Stellar / TetherUS · Binance"),
    ("NEARUSDT", "NEAR Protocol / TetherUS · Binance"),
    ("APTUSDT", "Aptos / TetherUS · Binance"),
    ("ARBUSDT", "Arbitrum / TetherUS · Binance"),
    ("OPUSDT", "Optimism / TetherUS · Binance"),
    ("SUIUSDT", "Sui / TetherUS · Binance"),
    ("INJUSDT", "Injective / TetherUS · Binance"),
    ("FILUSDT", "Filecoin / TetherUS · Binance"),
    ("ICPUSDT", "Internet Computer / TetherUS · Binance"),
    ("AAVEUSDT", "Aave / TetherUS · Binance"),
    ("TIAUSDT", "Celestia / TetherUS · Binance"),
    ("PEPEUSDT", "Pepe / TetherUS · Binance"),
    ("WIFUSDT", "dogwifhat / TetherUS · Binance"),
    ("TONUSDT", "Toncoin / TetherUS · Binance"),
    ("BTCUSDT.P", "Bitcoin / TetherUS Perpetual · Binance Futures"),
    ("ETHUSDT.P", "Ethereum / TetherUS Perpetual · Binance Futures"),
    ("SOLUSDT.P", "Solana / TetherUS Perpetual · Binance Futures"),
    ("BNBUSDT.P", "BNB / TetherUS Perpetual · Binance Futures"),
    ("XRPUSDT.P", "XRP / TetherUS Perpetual · Binance Futures"),
    ("DOGEUSDT.P", "Dogecoin / TetherUS Perpetual · Binance Futures"),
    ("AVAXUSDT.P", "Avalanche / TetherUS Perpetual · Binance Futures"),
    ("LINKUSDT.P", "Chainlink / TetherUS Perpetual · Binance Futures"),
    ("ARBUSDT.P", "Arbitrum / TetherUS Perpetual · Binance Futures"),
    ("OPUSDT.P", "Optimism / TetherUS Perpetual · Binance Futures"),
    ("SUIUSDT.P", "Sui / TetherUS Perpetual · Binance Futures"),
    ("LTCUSDT.P", "Litecoin / TetherUS Perpetual · Binance Futures"),
    ("BCHUSDT.P", "Bitcoin Cash / TetherUS Perpetual · Binance Futures"),
    ("AAVEUSDT.P", "Aave / TetherUS Perpetual · Binance Futures"),
    ("UNIUSDT.P", "Uniswap / TetherUS Perpetual · Binance Futures"),
    ("APTUSDT.P", "Aptos / TetherUS Perpetual · Binance Futures"),
    ("TIAUSDT.P", "Celestia / TetherUS Perpetual · Binance Futures"),
    ("INJUSDT.P", "Injective / TetherUS Perpetual · Binance Futures"),
    ("WIFUSDT.P", "dogwifhat / TetherUS Perpetual · Binance Futures"),
    ("PEPEUSDT.P", "Pepe / TetherUS Perpetual · Binance Futures"),
    ("BTCUSDT.BYBIT", "Bitcoin / TetherUS · Bybit"),
    ("ETHUSDT.BYBIT", "Ethereum / TetherUS · Bybit"),
    ("SOLUSDT.BYBIT", "Solana / TetherUS · Bybit"),
    ("XRPUSDT.BYBIT", "XRP / TetherUS · Bybit"),
    ("DOGEUSDT.BYBIT", "Dogecoin / TetherUS · Bybit"),
    ("BNBUSDT.BYBIT", "BNB / TetherUS · Bybit"),
    ("ADAUSDT.BYBIT", "Cardano / TetherUS · Bybit"),
    ("BTCUSDT.BYBIT.P", "Bitcoin / TetherUS Perpetual · Bybit"),
    ("ETHUSDT.BYBIT.P", "Ethereum / TetherUS Perpetual · Bybit"),
    ("SOLUSDT.BYBIT.P", "Solana / TetherUS Perpetual · Bybit"),
    ("XRPUSDT.BYBIT.P", "XRP / TetherUS Perpetual · Bybit"),
    ("DOGEUSDT.BYBIT.P", "Dogecoin / TetherUS Perpetual · Bybit"),
    ("BTCUSDT.MEXC", "Bitcoin / TetherUS · MEXC"),
    ("ETHUSDT.MEXC", "Ethereum / TetherUS · MEXC"),
    ("SOLUSDT.MEXC", "Solana / TetherUS · MEXC"),
    ("XRPUSDT.MEXC", "XRP / TetherUS · MEXC"),
    ("DOGEUSDT.MEXC", "Dogecoin / TetherUS · MEXC"),
    ("BNBUSDT.MEXC", "BNB / TetherUS · MEXC"),
    ("ADAUSDT.MEXC", "Cardano / TetherUS · MEXC"),
    ("TRXUSDT.MEXC", "TRON / TetherUS · MEXC"),
    ("PEPEUSDT.MEXC", "Pepe / TetherUS · MEXC"),
    ("BTC-USDT.OKX", "Bitcoin / TetherUS · OKX"),
    ("ETH-USDT.OKX", "Ethereum / TetherUS · OKX"),
    ("SOL-USDT.OKX", "Solana / TetherUS · OKX"),
    ("XRP-USDT.OKX", "XRP / TetherUS · OKX"),
    ("DOGE-USDT.OKX", "Dogecoin / TetherUS · OKX"),
    ("BNB-USDT.OKX", "BNB / TetherUS · OKX"),
    ("ADA-USDT.OKX", "Cardano / TetherUS · OKX"),
    ("OKB-USDT.OKX", "OKB / TetherUS · OKX"),
    ("LINK-USDT.OKX", "Chainlink / TetherUS · OKX"),
    ("AVAX-USDT.OKX", "Avalanche / TetherUS · OKX"),
    ("BTC-USDT-SWAP.OKX", "Bitcoin / TetherUS Perpetual · OKX"),
    ("ETH-USDT-SWAP.OKX", "Ethereum / TetherUS Perpetual · OKX"),
    ("SOL-USDT-SWAP.OKX", "Solana / TetherUS Perpetual · OKX"),
    ("XRP-USDT-SWAP.OKX", "XRP / TetherUS Perpetual · OKX"),
    ("DOGE-USDT-SWAP.OKX", "Dogecoin / TetherUS Perpetual · OKX"),
    ("BTC-USD.COINBASE", "Bitcoin / US Dollar · Coinbase"),
    ("ETH-USD.COINBASE", "Ethereum / US Dollar · Coinbase"),
    ("SOL-USD.COINBASE", "Solana / US Dollar · Coinbase"),
    ("XRP-USD.COINBASE", "XRP / US Dollar · Coinbase"),
    ("ADA-USD.COINBASE", "Cardano / US Dollar · Coinbase"),
    ("DOGE-USD.COINBASE", "Dogecoin / US Dollar · Coinbase"),
    ("AVAX-USD.COINBASE", "Avalanche / US Dollar · Coinbase"),
    ("LINK-USD.COINBASE", "Chainlink / US Dollar · Coinbase"),
    ("LTC-USD.COINBASE", "Litecoin / US Dollar · Coinbase"),
    ("BTC-EUR.COINBASE", "Bitcoin / Euro · Coinbase"),
    ("ETH-EUR.COINBASE", "Ethereum / Euro · Coinbase"),
    ("XBTUSD.KRAKEN", "Bitcoin / US Dollar · Kraken"),
    ("ETHUSD.KRAKEN", "Ethereum / US Dollar · Kraken"),
    ("SOLUSD.KRAKEN", "Solana / US Dollar · Kraken"),
    ("XRPUSD.KRAKEN", "XRP / US Dollar · Kraken"),
    ("ADAUSD.KRAKEN", "Cardano / US Dollar · Kraken"),
    ("DOGEUSD.KRAKEN", "Dogecoin / US Dollar · Kraken"),
    ("DOTUSD.KRAKEN", "Polkadot / US Dollar · Kraken"),
    ("LINKUSD.KRAKEN", "Chainlink / US Dollar · Kraken"),
    ("LTCUSD.KRAKEN", "Litecoin / US Dollar · Kraken"),
    ("XBTEUR.KRAKEN", "Bitcoin / Euro · Kraken"),
    ("BTCUSD.BITSTAMP", "Bitcoin / US Dollar · Bitstamp"),
    ("ETHUSD.BITSTAMP", "Ethereum / US Dollar · Bitstamp"),
    ("SOLUSD.BITSTAMP", "Solana / US Dollar · Bitstamp"),
    ("XRPUSD.BITSTAMP", "XRP / US Dollar · Bitstamp"),
    ("ADAUSD.BITSTAMP", "Cardano / US Dollar · Bitstamp"),
    ("DOGEUSD.BITSTAMP", "Dogecoin / US Dollar · Bitstamp"),
    ("LTCUSD.BITSTAMP", "Litecoin / US Dollar · Bitstamp"),
    ("BTC-PERPETUAL.DERIBIT", "Bitcoin Perpetual · Deribit"),
    ("ETH-PERPETUAL.DERIBIT", "Ethereum Perpetual · Deribit"),
    ("SOL-PERPETUAL.DERIBIT", "Solana Perpetual · Deribit"),
    ("XRP-PERPETUAL.DERIBIT", "XRP Perpetual · Deribit"),
    ("AVAX-PERPETUAL.DERIBIT", "Avalanche Perpetual · Deribit"),
    ("LTC-PERPETUAL.DERIBIT", "Litecoin Perpetual · Deribit"),
    ("DOGE-PERPETUAL.DERIBIT", "Dogecoin Perpetual · Deribit"),
    ("BTC.HYPERLIQUID", "Bitcoin Perpetual · Hyperliquid"),
    ("ETH.HYPERLIQUID", "Ethereum Perpetual · Hyperliquid"),
    ("SOL.HYPERLIQUID", "Solana Perpetual · Hyperliquid"),
    ("XRP.HYPERLIQUID", "XRP Perpetual · Hyperliquid"),
    ("DOGE.HYPERLIQUID", "Dogecoin Perpetual · Hyperliquid"),
    ("AVAX.HYPERLIQUID", "Avalanche Perpetual · Hyperliquid"),
    ("LINK.HYPERLIQUID", "Chainlink Perpetual · Hyperliquid"),
    ("ARB.HYPERLIQUID", "Arbitrum Perpetual · Hyperliquid"),
    ("OP.HYPERLIQUID", "Optimism Perpetual · Hyperliquid"),
    ("SUI.HYPERLIQUID", "Sui Perpetual · Hyperliquid"),
    ("BTC-USDT.KUCOIN", "Bitcoin / TetherUS · KuCoin"),
    ("ETH-USDT.KUCOIN", "Ethereum / TetherUS · KuCoin"),
    ("SOL-USDT.KUCOIN", "Solana / TetherUS · KuCoin"),
    ("XRP-USDT.KUCOIN", "XRP / TetherUS · KuCoin"),
    ("DOGE-USDT.KUCOIN", "Dogecoin / TetherUS · KuCoin"),
    ("ADA-USDT.KUCOIN", "Cardano / TetherUS · KuCoin"),
    ("BNB-USDT.KUCOIN", "BNB / TetherUS · KuCoin"),
    ("TRX-USDT.KUCOIN", "TRON / TetherUS · KuCoin"),
]


class BoundedCache:
    """Byte-bounded LRU cache with per-entry TTL."""

    def __init__(self, max_bytes: int):
        self.max_bytes = max(1, max_bytes)
        self._entries: OrderedDict[str, tuple[float, int, Any]] = OrderedDict()
        self._bytes = 0
        self._lock = threading.Lock()

    def get(self, key: str) -> Any | None:
        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                return None
            expires_at, size, value = entry
            if time.monotonic() >= expires_at:
                self._entries.pop(key, None)
                self._bytes -= size
                return None
            self._entries.move_to_end(key)
            return value

    def set(self, key: str, value: Any, ttl: float) -> None:
        try:
            size = len(json.dumps(value, default=str).encode("utf-8"))
        except Exception:  # noqa: BLE001
            return
        if size > self.max_bytes:
            return
        with self._lock:
            existing = self._entries.pop(key, None)
            if existing is not None:
                self._bytes -= existing[1]
            self._entries[key] = (time.monotonic() + ttl, size, value)
            self._bytes += size
            while self._bytes > self.max_bytes and self._entries:
                _, (_, old_size, _) = self._entries.popitem(last=False)
                self._bytes -= old_size

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()
            self._bytes = 0

    def stats(self) -> dict[str, int]:
        with self._lock:
            return {"entries": len(self._entries), "bytes": self._bytes, "maxBytes": self.max_bytes}


def _cache_bytes() -> int:
    raw = get_env_value("VIBE_CHART_CACHE_MB", "10")
    try:
        megabytes = float(raw)
    except ValueError:
        megabytes = 10.0
    megabytes = min(1024.0, max(1.0, megabytes))
    return int(megabytes * 1024 * 1024)


def _looks_crypto(raw: str) -> bool:
    text = str(raw or "").strip().upper()
    if not text:
        return False
    if ":" in text and text.split(":", 1)[0].lower() in crypto.VENUES:
        return True
    for suffix, _ in crypto.SUFFIX_VENUES:
        if text.endswith(suffix):
            return True
    if "/" in text:
        base, quote = text.split("/", 1)
        return base in CRYPTO_BASES and quote in {"USD", "USDT", "USDC", "EUR", "BTC", "ETH"}
    if "-" in text:
        parts = text.split("-")
        if parts[0] in CRYPTO_BASES and parts[1] in {"USD", "USDT", "USDC", "EUR"}:
            return True
    for quote in ("USDT", "USDC", "FDUSD", "BUSD"):
        if text.endswith(quote) and len(text) > len(quote) and text[: -len(quote)] in CRYPTO_BASES:
            return True
    return text in CRYPTO_BASES


def _resolve_crypto(raw: str) -> tuple[crypto.CryptoVenue, str] | None:
    text = str(raw or "").strip().upper()
    if not text:
        return None
    direct = crypto.venue_for_symbol(text)
    if direct is not None:
        return direct
    if "/" in text:
        base, quote = text.split("/", 1)
        if base in CRYPTO_BASES:
            if quote in {"USD", "EUR"}:
                return crypto.VENUES["coinbase"], text
            if quote in {"USDT", "USDC"}:
                return crypto.VENUES["binance"], text
            return crypto.VENUES["binance"], text
    if "-" in text:
        parts = text.split("-")
        if parts[0] in CRYPTO_BASES and parts[1] in {"USD", "EUR"}:
            return crypto.VENUES["coinbase"], text
        if parts[0] in CRYPTO_BASES and parts[1] in {"USDT", "USDC"}:
            return crypto.VENUES["binance"], text
    if text in CRYPTO_BASES:
        return crypto.VENUES["binance"], f"{text}USDT"
    return None


def _disabled_sources() -> set[str]:
    try:
        from backtest.loaders import registry
    except Exception:  # noqa: BLE001 - settings policy is optional outside the agent runtime
        return set()
    try:
        return {str(item).strip().lower() for item in registry.disabled_data_sources() if str(item).strip()}
    except Exception:  # noqa: BLE001
        return set()


def _policy_key(disabled: set[str]) -> str:
    return ",".join(sorted(disabled))


_NEWS_UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/126.0 Safari/537.36"
)
_CRYPTO_NAMES: dict[str, str] = {
    "BTC": "Bitcoin", "ETH": "Ethereum", "SOL": "Solana", "BNB": "BNB", "XRP": "XRP",
    "ADA": "Cardano", "DOGE": "Dogecoin", "AVAX": "Avalanche", "DOT": "Polkadot",
    "LINK": "Chainlink", "LTC": "Litecoin", "BCH": "Bitcoin Cash", "TRX": "TRON",
    "SHIB": "Shiba Inu", "UNI": "Uniswap", "ATOM": "Cosmos", "XLM": "Stellar",
    "NEAR": "NEAR Protocol", "APT": "Aptos", "ARB": "Arbitrum", "OP": "Optimism",
    "SUI": "Sui", "INJ": "Injective", "FIL": "Filecoin", "ICP": "Internet Computer",
    "AAVE": "Aave", "TIA": "Celestia", "PEPE": "Pepe", "WIF": "dogwifhat",
    "TON": "Toncoin", "MATIC": "Polygon", "POL": "Polygon", "ETC": "Ethereum Classic",
    "XMR": "Monero", "ALGO": "Algorand", "VET": "VeChain", "RNDR": "Render",
    "RENDER": "Render", "SEI": "Sei", "STX": "Stacks", "IMX": "Immutable",
    "GRT": "The Graph", "LDO": "Lido DAO", "MKR": "Maker", "SNX": "Synthetix",
    "CRV": "Curve DAO", "COMP": "Compound", "SAND": "The Sandbox", "MANA": "Decentraland",
    "AXS": "Axie Infinity", "GALA": "Gala", "FTM": "Fantom", "THETA": "Theta Network",
    "EOS": "EOS", "NEO": "NEO", "IOTA": "IOTA", "QNT": "Quant", "KAS": "Kaspa",
    "TAO": "Bittensor", "ONDO": "Ondo", "ENA": "Ethena", "JUP": "Jupiter",
    "PYTH": "Pyth Network", "WLD": "Worldcoin", "FET": "Fetch.ai", "RUNE": "THORChain",
    "ORDI": "ORDI", "BONK": "Bonk", "FLOKI": "Floki", "MEME": "Memecoin",
    "NOT": "Notcoin", "DOGS": "Dogs", "HMSTR": "Hamster Kombat", "CATI": "Catizen",
    "NEIRO": "Neiro", "HYPE": "Hyperliquid", "TRUMP": "Official Trump",
}
_CRYPTO_QUOTES = ("USDT", "USDC", "FDUSD", "BUSD", "USD")
_CRYPTO_RSS_FALLBACK = "https://cointelegraph.com/rss"
_CALENDAR_URLS = {
    "this": "https://nfs.faireconomy.media/ff_calendar_thisweek.json",
    "next": "https://nfs.faireconomy.media/ff_calendar_nextweek.json",
}


def _crypto_base(symbol: str) -> str:
    text = str(symbol or "").upper().split(".")[0].split(":")[-1]
    for quote in _CRYPTO_QUOTES:
        if text.endswith(quote) and len(text) > len(quote):
            return text[: -len(quote)]
    return text


def _rss_news(url: str, limit: int) -> list[dict[str, Any]]:
    import xml.etree.ElementTree as ET
    from email.utils import parsedate_to_datetime

    import requests

    response = requests.get(
        url,
        timeout=8.0,
        headers={"User-Agent": _NEWS_UA, "Accept": "application/rss+xml, application/xml, text/xml, */*"},
    )
    response.raise_for_status()
    root = ET.fromstring(response.content)
    items: list[dict[str, Any]] = []
    for node in root.iter("item"):
        title = (node.findtext("title") or "").strip()
        link = (node.findtext("link") or "").strip()
        if not title or not link:
            continue
        publisher = (node.findtext("source") or "").strip()
        if " - " in title:
            head, tail = title.rsplit(" - ", 1)
            if tail and len(tail) <= 48:
                title, publisher = head.strip(), publisher or tail.strip()
        published: int | None = None
        pub_date = (node.findtext("pubDate") or "").strip()
        if pub_date:
            try:
                published = int(parsedate_to_datetime(pub_date).timestamp() * 1000)
            except Exception:  # noqa: BLE001 - malformed feed dates are skipped
                published = None
        items.append({
            "title": title,
            "publisher": publisher or None,
            "link": link,
            "publishedAt": published,
            "summary": None,
        })
        if len(items) >= limit:
            break
    return items


def _google_news_url(query: str) -> str:
    from urllib.parse import quote_plus

    return (
        "https://news.google.com/rss/search?q="
        + quote_plus(query)
        + "&hl=en-US&gl=US&ceid=US:en"
    )


def _dedupe_news(items: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    for item in items:
        title = str(item.get("title") or "").strip()
        if not title:
            continue
        key = title.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(item)
        if len(out) >= limit:
            break
    return out


class MarketFeedService:
    def __init__(self) -> None:
        self.cache = BoundedCache(_cache_bytes())
        self.quote_cache = BoundedCache(max(1 * 1024 * 1024, _cache_bytes() // 4))
        self.meta_cache = BoundedCache(max(1 * 1024 * 1024, _cache_bytes() // 4))
        self._symbols: list[dict[str, Any]] | None = None
        self._lock = threading.Lock()

    # -- symbol resolution ---------------------------------------------
    def resolve(self, raw: str) -> tuple[Instrument, crypto.CryptoVenue | None]:
        text = str(raw or "").strip()
        if not text:
            raise FeedError("symbol is required", code="invalid_symbol")
        if _looks_crypto(text):
            resolved = _resolve_crypto(text)
            if resolved is not None:
                venue, symbol = resolved
                return venue.instrument(symbol), venue
        inst = equities.instrument_for(text)
        return inst, None

    def get_instrument(self, raw: str) -> Instrument:
        return self.resolve(raw)[0]

    # -- bars -----------------------------------------------------------
    def _bars_ttl(self, timeframe: str) -> float:
        if is_intraday(timeframe):
            return 5.0
        seconds = timeframe_seconds(timeframe)
        if seconds is not None and seconds >= 7 * 86400:
            return 300.0
        return 30.0

    def get_bars(
        self,
        raw: str,
        timeframe: str = "D",
        *,
        limit: int = 500,
        start_ms: int | None = None,
        end_ms: int | None = None,
    ) -> dict[str, Any]:
        inst, venue = self.resolve(raw)
        try:
            target = normalize_timeframe(timeframe)
        except ValueError as exc:
            raise FeedError(str(exc), code="invalid_timeframe") from exc
        limit = max(1, min(5000, int(limit or 500)))
        disabled = _disabled_sources()
        cache_key = f"bars:{inst.symbol}:{target}:{limit}:{start_ms}:{end_ms}:{_policy_key(disabled)}"
        cached = self.cache.get(cache_key)
        if cached is not None:
            return cached
        if venue is not None:
            payload = self._crypto_bars(inst, venue, target, limit, start_ms, end_ms, disabled)
        else:
            payload = self._equity_bars(inst, target, limit, start_ms, end_ms, disabled)
        payload["timeframe"] = target
        payload["fetchedAt"] = int(time.time() * 1000)
        self.cache.set(cache_key, payload, self._bars_ttl(target))
        return payload

    def _crypto_bars(
        self,
        inst: Instrument,
        venue: crypto.CryptoVenue,
        target: str,
        limit: int,
        start_ms: int | None,
        end_ms: int | None,
        disabled: set[str] | None = None,
    ) -> dict[str, Any]:
        if not venue.supports_timeframe(target):
            raise FeedError(f"timeframe {target!r} is not served for {inst.symbol}", source=venue.name, code="unsupported_timeframe")
        base, quote = venue.base_quote(inst.venue_symbol)
        fallback_raw = f"{base}{quote}"
        attempts: list[tuple[crypto.CryptoVenue, str]] = [(venue, inst.venue_symbol)]
        for fallback in crypto.fallback_venues(venue, inst.venue_symbol):
            attempts.append((fallback, fallback_raw))
        disabled_sources = disabled or set()
        primary_disabled = venue.name.lower() in disabled_sources
        if disabled_sources:
            attempts = [(adapter, symbol) for adapter, symbol in attempts if adapter.name.lower() not in disabled_sources]
        if not attempts:
            raise FeedError(
                f"all crypto venues are disabled in settings for {inst.symbol}",
                source=venue.name,
                code="provider_disabled",
            )
        errors: list[str] = []
        for index, (adapter, symbol) in enumerate(attempts):
            try:
                bars = adapter.fetch_bars(symbol, target, limit=limit, start_ms=start_ms, end_ms=end_ms)
            except Exception as exc:  # noqa: BLE001 - try the next public venue
                errors.append(f"{adapter.name}: {exc}")
                continue
            if not bars:
                errors.append(f"{adapter.name}: empty")
                continue
            delay = adapter.delay_minutes
            return {
                "ok": True,
                "symbol": inst.symbol,
                "instrument": inst.to_dict(),
                "timeframe": target,
                "bars": bars,
                "source": adapter.name,
                "sourceLabel": adapter.display_name,
                "delayMinutes": delay,
                "failover": primary_disabled or index > 0,
                "errors": errors,
                "currency": inst.currency,
            }
        raise FeedError(f"no bars for {inst.symbol}: {'; '.join(errors)}", source=venue.name)

    def _equity_bars(
        self,
        inst: Instrument,
        target: str,
        limit: int,
        start_ms: int | None,
        end_ms: int | None,
        disabled: set[str] | None = None,
    ) -> dict[str, Any]:
        meta = equities.EQUITY_VENUE.fetch_bars_with_meta(
            inst.symbol, target, limit=limit, start_ms=start_ms, end_ms=end_ms, disabled=disabled
        )
        return {
            "ok": True,
            "symbol": inst.symbol,
            "instrument": inst.to_dict(),
            "timeframe": target,
            "bars": meta["bars"],
            "source": meta["source"],
            "sourceLabel": meta["sourceLabel"],
            "delayMinutes": meta["delayMinutes"],
            "failover": meta["failover"],
            "errors": meta.get("errors") or [],
            "currency": inst.currency,
        }

    # -- quotes ---------------------------------------------------------
    def get_quote(self, raw: str) -> dict[str, Any]:
        inst, venue = self.resolve(raw)
        disabled = _disabled_sources()
        cache_key = f"quote:{inst.symbol}:{_policy_key(disabled)}"
        cached = self.quote_cache.get(cache_key)
        if cached is not None:
            return cached
        if venue is not None:
            base, quote = venue.base_quote(inst.venue_symbol)
            fallback_raw = f"{base}{quote}"
            attempts: list[tuple[crypto.CryptoVenue, str]] = [(venue, inst.venue_symbol)]
            for fallback in crypto.fallback_venues(venue, inst.venue_symbol):
                attempts.append((fallback, fallback_raw))
            primary_disabled = venue.name.lower() in disabled
            if disabled:
                attempts = [(adapter, symbol) for adapter, symbol in attempts if adapter.name.lower() not in disabled]
            if not attempts:
                raise FeedError(
                    f"all crypto venues are disabled in settings for {inst.symbol}",
                    source=venue.name,
                    code="provider_disabled",
                )
            errors: list[str] = []
            for index, (adapter, symbol) in enumerate(attempts):
                try:
                    quote = adapter.fetch_quote(symbol)
                except Exception as exc:  # noqa: BLE001
                    errors.append(f"{adapter.name}: {exc}")
                    continue
                if not quote or quote.get("price") is None:
                    errors.append(f"{adapter.name}: empty")
                    continue
                quote["symbol"] = inst.symbol
                quote["failover"] = primary_disabled or index > 0
                quote["errors"] = errors
                quote["ok"] = True
                self.quote_cache.set(cache_key, quote, 10.0)
                return quote
            raise FeedError(f"no quote for {inst.symbol}: {'; '.join(errors)}", source=venue.name)
        quote = equities.EQUITY_VENUE.fetch_quote(inst.symbol, disabled=disabled)
        quote["symbol"] = inst.symbol
        quote["ok"] = True
        self.quote_cache.set(cache_key, quote, 15.0)
        return quote

    def get_quotes(self, symbols: list[str], *, deadline_seconds: float = 8.0) -> list[dict[str, Any]]:
        cleaned = [str(symbol).strip() for symbol in symbols if str(symbol).strip()][:50]
        if not cleaned:
            return []
        results: list[dict[str, Any] | None] = [None] * len(cleaned)
        pool = ThreadPoolExecutor(max_workers=min(8, len(cleaned)))
        futures = {pool.submit(self.get_quote, symbol): index for index, symbol in enumerate(cleaned)}
        done, pending = wait(futures, timeout=max(0.0, deadline_seconds))
        for future in done:
            index = futures[future]
            try:
                results[index] = future.result()
            except Exception as exc:  # noqa: BLE001
                results[index] = {"ok": False, "symbol": cleaned[index], "error": str(exc)}
        for future in pending:
            index = futures[future]
            future.cancel()
            results[index] = {"ok": False, "symbol": cleaned[index], "error": "quote timed out", "timeout": True}
        pool.shutdown(wait=False, cancel_futures=True)
        return [item for item in results if item is not None]

    # -- symbol metadata / search --------------------------------------
    def get_symbol_info(self, raw: str) -> dict[str, Any]:
        inst = self.get_instrument(raw)
        cache_key = f"info:{inst.symbol}"
        cached = self.meta_cache.get(cache_key)
        if cached is not None:
            return cached
        info = inst.vela_symbol_info()
        info["timeframes"] = {"finest": "1", "default": "D"}
        self.meta_cache.set(cache_key, info, 3600.0)
        return info

    def _symbol_catalog(self) -> list[dict[str, Any]]:
        if self._symbols is not None:
            return self._symbols
        with self._lock:
            if self._symbols is not None:
                return self._symbols
            items: list[dict[str, Any]] = []
            for seed, description in CRYPTO_SEEDS:
                try:
                    inst = self.get_instrument(seed)
                except Exception:  # noqa: BLE001
                    continue
                items.append({
                    "ticker": inst.symbol,
                    "description": description,
                    "type": "crypto",
                    "market": inst.market,
                    "provider": "kova",
                })
            for item in equities.CATALOG:
                items.append({
                    "ticker": item["symbol"],
                    "description": item["description"],
                    "type": item["asset_class"],
                    "prefix": item["prefix"],
                    "market": item["market"],
                    "provider": "kova",
                })
            self._symbols = items
            return items

    def list_symbols(self, query: str = "", limit: int = 500, asset_class: str = "") -> list[dict[str, Any]]:
        needle = str(query or "").strip().lower()
        limit = max(1, min(2000, int(limit or 500)))
        items = self._symbol_catalog()
        if asset_class:
            items = [item for item in items if str(item.get("type") or "").lower() == asset_class.lower()]
        if needle:
            prefix: list[dict[str, Any]] = []
            contains: list[dict[str, Any]] = []
            for item in items:
                ticker = str(item.get("ticker") or "").lower()
                description = str(item.get("description") or "").lower()
                if ticker.startswith(needle):
                    prefix.append(item)
                elif needle in ticker or needle in description:
                    contains.append(item)
            items = prefix + contains
        return items[:limit]

    # -- depth / trades / derivatives ----------------------------------
    def _crypto_adapter(self, raw: str) -> tuple[Instrument, crypto.CryptoVenue]:
        inst, venue = self.resolve(raw)
        if venue is None:
            raise FeedError(f"{inst.symbol} is not a crypto market", code="unsupported")
        return inst, venue

    def get_depth(self, raw: str, limit: int = 50) -> dict[str, Any]:
        inst, venue = self._crypto_adapter(raw)
        base, quote = venue.base_quote(inst.venue_symbol)
        fallback_raw = f"{base}{quote}"
        errors: list[str] = []
        for index, (adapter, symbol) in enumerate([(venue, inst.venue_symbol)] + [(fb, fallback_raw) for fb in crypto.fallback_venues(venue, inst.venue_symbol)]):
            try:
                depth = adapter.fetch_depth(symbol, limit=limit)
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{adapter.name}: {exc}")
                continue
            depth["symbol"] = inst.symbol
            depth["sourceLabel"] = adapter.display_name
            depth["failover"] = index > 0
            depth["ok"] = True
            return depth
        raise FeedError(f"no depth for {inst.symbol}: {'; '.join(errors)}", source=venue.name)

    def get_trades(self, raw: str, limit: int = 100) -> dict[str, Any]:
        inst, venue = self._crypto_adapter(raw)
        base, quote = venue.base_quote(inst.venue_symbol)
        fallback_raw = f"{base}{quote}"
        errors: list[str] = []
        for index, (adapter, symbol) in enumerate([(venue, inst.venue_symbol)] + [(fb, fallback_raw) for fb in crypto.fallback_venues(venue, inst.venue_symbol)]):
            try:
                trades = adapter.fetch_trades(symbol, limit=limit)
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{adapter.name}: {exc}")
                continue
            if not trades:
                errors.append(f"{adapter.name}: empty")
                continue
            return {"ok": True, "symbol": inst.symbol, "trades": trades, "source": adapter.name, "sourceLabel": adapter.display_name, "failover": index > 0, "errors": errors}
        raise FeedError(f"no trades for {inst.symbol}: {'; '.join(errors)}", source=venue.name)

    def get_derivatives(self, raw: str) -> dict[str, Any]:
        inst, venue = self._crypto_adapter(raw)
        cache_key = f"derivatives:{inst.symbol}"
        cached = self.cache.get(cache_key)
        if cached is not None:
            return cached
        base, quote = venue.base_quote(inst.venue_symbol)
        candidates: list[tuple[crypto.CryptoVenue, str]] = [(venue, inst.venue_symbol)]
        if venue.market == "spot":
            derivative_map = {
                "binance": ("binance_futures", "okx_swap", "hyperliquid", "bybit_futures"),
                "bybit": ("bybit_futures", "okx_swap", "hyperliquid"),
                "okx": ("okx_swap", "hyperliquid", "bybit_futures"),
                "mexc": ("okx_swap", "hyperliquid", "bybit_futures"),
                "kucoin": ("okx_swap", "hyperliquid", "bybit_futures"),
            }
            for derivative_name in derivative_map.get(venue.name, ("okx_swap", "hyperliquid")):
                derivative_venue = crypto.VENUES.get(derivative_name)
                if derivative_venue is not None and all(derivative_venue.name != item[0].name for item in candidates):
                    candidates.append((derivative_venue, f"{base}{quote}"))
        for fallback in crypto.fallback_venues(venue, inst.venue_symbol):
            if fallback.market != "spot" and all(fallback.name != item[0].name for item in candidates):
                candidates.append((fallback, f"{base}{quote}"))
        funding = None
        open_interest = None
        mark = None
        errors: list[str] = []
        used_venue = venue
        for adapter, symbol in candidates:
            funding = None
            open_interest = None
            mark = None
            for method_name in ("fetch_funding", "fetch_open_interest", "fetch_mark"):
                try:
                    value = getattr(adapter, method_name)(symbol)
                except Exception as exc:  # noqa: BLE001
                    errors.append(f"{adapter.name}.{method_name}: {exc}")
                    value = None
                if method_name == "fetch_funding":
                    funding = value
                elif method_name == "fetch_open_interest":
                    open_interest = value
                else:
                    mark = value
            if any(value is not None for value in (funding, open_interest, mark)):
                used_venue = adapter
                break
        available = any(value is not None for value in (funding, open_interest, mark))
        payload = {
            "ok": True,
            "symbol": inst.symbol,
            "available": available,
            "funding": funding,
            "openInterest": open_interest,
            "mark": mark,
            "source": used_venue.name,
            "sourceLabel": used_venue.display_name,
            "errors": errors,
            "reason": None if available else "no public derivatives feed for this symbol",
        }
        self.cache.set(cache_key, payload, 15.0)
        return payload

    def get_liquidations(self, raw: str, timeframe: str = "60", limit: int = 200) -> dict[str, Any]:
        inst, venue = self._crypto_adapter(raw)
        bars_payload = self.get_bars(inst.symbol, timeframe, limit=limit)
        levels = analytics.liquidation_levels(bars_payload["bars"])
        return {
            "ok": True,
            "symbol": inst.symbol,
            "timeframe": normalize_timeframe(timeframe),
            "source": venue.name,
            "sourceLabel": venue.display_name,
            "estimated": True,
            "levels": levels.get("levels") or [],
            "lastPrice": levels.get("lastPrice"),
            "step": levels.get("step"),
            "method": levels.get("method"),
            "note": "Estimated from public OHLCV and typical leverage tiers; not an exchange liquidation feed.",
        }

    def get_footprint(self, raw: str, timeframe: str = "5", limit: int = 24) -> dict[str, Any]:
        inst, venue = self._crypto_adapter(raw)
        target = normalize_timeframe(timeframe)
        cache_key = f"footprint:{inst.symbol}:{target}:{limit}"
        cached = self.cache.get(cache_key)
        if cached is not None:
            return cached
        with ThreadPoolExecutor(max_workers=2) as pool:
            bars_future = pool.submit(self.get_bars, inst.symbol, timeframe, limit=limit)
            trades_future = pool.submit(self.get_trades, inst.symbol, limit=1000)
            bars_payload = bars_future.result()
            trades_payload = trades_future.result()
        trades = trades_payload["trades"]
        footprint = analytics.footprint_from_trades(bars_payload["bars"], trades, bucket_count=24)
        covered_bars = sum(1 for bar in footprint if bar.get("levels"))
        total_bars = len(footprint)
        timeframe_supported = target in {"1", "3", "5"}
        if not trades:
            coverage_note = "No recent public trades were returned, so footprint levels are empty."
        elif covered_bars == 0:
            coverage_note = (
                f"Recent public trades did not fall inside the displayed {target} bars; "
                "the public trade feed only returns the latest 1,000 trades."
            )
        elif covered_bars < total_bars:
            coverage_note = (
                f"Recent public trades cover {covered_bars} of {total_bars} displayed bars; "
                "older bars are empty because the public trade feed only returns the latest 1,000 trades."
            )
        else:
            coverage_note = f"Recent public trades cover all {total_bars} displayed bars."
        if not timeframe_supported:
            coverage_note += (
                f" Footprint uses the latest 1,000 public trades (~1-2 minutes of flow), so {target} bars "
                "older than that window stay empty; use 1m, 3m, or 5m for fuller coverage."
            )
        payload = {
            "ok": True,
            "symbol": inst.symbol,
            "timeframe": target,
            "source": venue.name,
            "sourceLabel": venue.display_name,
            "bars": footprint,
            "partial": True,
            "coveredBars": covered_bars,
            "totalBars": total_bars,
            "timeframeSupported": timeframe_supported,
            "coverageNote": coverage_note,
            "note": "Built from recent public trades; coverage is shown per bar.",
        }
        self.cache.set(cache_key, payload, 5.0)
        return payload

    def get_orderflow(self, raw: str, timeframe: str = "5", limit: int = 100) -> dict[str, Any]:
        inst, venue = self._crypto_adapter(raw)
        cache_key = f"orderflow:{inst.symbol}:{normalize_timeframe(timeframe)}:{limit}"
        cached = self.cache.get(cache_key)
        if cached is not None:
            return cached
        with ThreadPoolExecutor(max_workers=3) as pool:
            bars_future = pool.submit(self.get_bars, inst.symbol, timeframe, limit=limit)
            trades_future = pool.submit(self.get_trades, inst.symbol, limit=500)
            depth_future = pool.submit(self.get_depth, inst.symbol, limit=50)
            bars_payload = bars_future.result()
            try:
                trades = trades_future.result()["trades"]
            except Exception:  # noqa: BLE001
                trades = []
            try:
                depth = depth_future.result()
            except Exception:  # noqa: BLE001
                depth = None
        metrics = analytics.orderflow_metrics(bars_payload["bars"], trades, depth)
        payload = {
            "ok": True,
            "symbol": inst.symbol,
            "timeframe": normalize_timeframe(timeframe),
            "source": venue.name,
            "sourceLabel": venue.display_name,
            "metrics": metrics,
            "depth": depth,
            "trades": trades[:100],
        }
        self.cache.set(cache_key, payload, 5.0)
        return payload

    def get_gex(self, raw: str, expiration: int | None = None) -> dict[str, Any]:
        inst = self.get_instrument(raw)
        if inst.asset_class not in {"stock", "index"} or inst.market not in {"us_equity", "index"}:
            raise FeedError("GEX is available for US-listed equities and indices", code="unsupported")
        ticker = inst.symbol
        if not ticker.startswith("^") and not ticker.endswith(".US"):
            ticker = f"{ticker}.US"
        cache_key = f"gex:{ticker}:{expiration}"
        cached = self.cache.get(cache_key)
        if cached is not None:
            return cached
        from src.data_gateway import get_gateway

        result = get_gateway().options_chain(ticker, expiration, full=True)
        if not result.get("ok"):
            raise FeedError(str(result.get("error") or "options chain unavailable"), source="options")
        gex = analytics.compute_gex(result)
        gex["source"] = result.get("source")
        gex["ticker"] = inst.symbol
        self.cache.set(cache_key, gex, 60.0)
        return gex

    # -- public endpoints ----------------------------------------------
    def get_public_catalog(self) -> list[dict[str, Any]]:
        return public_endpoints.catalog()

    def get_public_endpoint(self, endpoint_id: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        cache_key = f"public:{endpoint_id}:{json.dumps(params or {}, sort_keys=True, default=str)}"
        cached = self.cache.get(cache_key)
        if cached is not None:
            return cached
        payload = public_endpoints.fetch_public_endpoint(endpoint_id, params)
        self.cache.set(cache_key, payload, 30.0)
        return payload

    # -- screener / news / calendar ------------------------------------
    DEFAULT_SCREENER_SYMBOLS: tuple[str, ...] = (
        "BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "DOGEUSDT",
        "ADAUSDT", "AVAXUSDT", "LINKUSDT", "LTCUSDT", "AAPL", "MSFT", "NVDA",
        "TSLA", "AMZN", "GOOGL", "META", "SPY", "QQQ", "EURUSD", "XAUUSD",
    )

    def get_screener(self, symbols: list[str], *, timeframe: str = "D", limit: int = 120) -> dict[str, Any]:
        cleaned = [str(symbol).strip() for symbol in symbols if str(symbol).strip()][:40]
        if not cleaned:
            cleaned = list(self.DEFAULT_SCREENER_SYMBOLS)
        cache_key = f"screener:{normalize_timeframe(timeframe)}:{limit}:{','.join(cleaned)}"
        cached = self.cache.get(cache_key)
        if cached is not None:
            return cached
        rows: list[dict[str, Any]] = []
        def fetch(symbol: str) -> tuple[str, list[dict[str, Any]] | Exception]:
            try:
                return symbol, self.get_bars(symbol, timeframe, limit=limit)["bars"]
            except Exception as exc:  # noqa: BLE001
                return symbol, exc
        with ThreadPoolExecutor(max_workers=min(8, len(cleaned))) as pool:
            fetched = list(pool.map(fetch, cleaned))
        for symbol, result in fetched:
            if isinstance(result, Exception):
                rows.append({"symbol": symbol, "ok": False, "error": str(result)})
                continue
            bars = result
            closes = [bar["close"] for bar in bars]
            volumes = [bar["volume"] for bar in bars]
            if len(closes) < 20:
                rows.append({"symbol": symbol, "ok": False, "error": "not enough bars"})
                continue
            def sma(values: list[float], period: int) -> float | None:
                return sum(values[-period:]) / period if len(values) >= period else None
            def ema(values: list[float], period: int) -> float:
                k = 2.0 / (period + 1.0)
                value = values[0]
                for item in values[1:]:
                    value = item * k + value * (1 - k)
                return value
            def rsi(values: list[float], period: int = 14) -> float | None:
                if len(values) <= period:
                    return None
                gains = []
                losses = []
                for index in range(-period, 0):
                    delta = values[index] - values[index - 1]
                    gains.append(max(delta, 0.0))
                    losses.append(max(-delta, 0.0))
                avg_gain = sum(gains) / period
                avg_loss = sum(losses) / period
                if avg_loss == 0:
                    return 100.0
                rs = avg_gain / avg_loss
                return 100.0 - 100.0 / (1.0 + rs)
            last = closes[-1]
            ema12 = ema(closes[-60:], 12)
            ema26 = ema(closes[-60:], 26)
            macd = ema12 - ema26
            signal = ema([ema(closes[max(0, i - 25):i + 1], 12) - ema(closes[max(0, i - 25):i + 1], 26) for i in range(max(26, len(closes) - 35), len(closes))], 9) if len(closes) >= 35 else macd
            sma20 = sma(closes, 20)
            sma50 = sma(closes, 50)
            rsi14 = rsi(closes, 14)
            avg_volume = sum(volumes[-20:]) / min(20, len(volumes)) if volumes else 0.0
            rvol = (volumes[-1] / avg_volume) if avg_volume > 0 else None
            flags: list[str] = []
            if rsi14 is not None and rsi14 >= 70:
                flags.append("overbought")
            if rsi14 is not None and rsi14 <= 30:
                flags.append("oversold")
            if sma20 and sma50 and sma20 > sma50:
                flags.append("uptrend")
            if sma20 and sma50 and sma20 < sma50:
                flags.append("downtrend")
            if macd > signal:
                flags.append("macd_bull")
            else:
                flags.append("macd_bear")
            if rvol is not None and rvol >= 2:
                flags.append("volume_spike")
            rows.append({
                "symbol": symbol,
                "ok": True,
                "price": last,
                "changePercent": ((last - closes[-2]) / closes[-2] * 100.0) if len(closes) > 1 and closes[-2] else None,
                "rsi": rsi14,
                "macd": macd,
                "macdSignal": signal,
                "ema12": ema12,
                "ema26": ema26,
                "sma20": sma20,
                "sma50": sma50,
                "rvol": rvol,
                "flags": flags,
            })
        payload = {"ok": True, "timeframe": normalize_timeframe(timeframe), "rows": rows}
        self.cache.set(cache_key, payload, 30.0)
        return payload

    def _yahoo_news(self, query: str, limit: int) -> list[dict[str, Any]]:
        from backtest.loaders import yahoo_client

        items = yahoo_client.search_news(query, max(1, min(30, limit)))
        normalized: list[dict[str, Any]] = []
        for item in items or []:
            if not isinstance(item, dict):
                continue
            normalized.append({
                "title": item.get("title"),
                "publisher": item.get("publisher"),
                "link": item.get("link") or item.get("url"),
                "publishedAt": item.get("providerPublishTime") or item.get("publishedAt"),
                "summary": item.get("summary"),
            })
        return normalized

    def get_news(self, raw: str, limit: int = 12) -> dict[str, Any]:
        inst = self.get_instrument(raw)
        limit = max(1, min(30, int(limit or 12)))
        cache_key = f"news:{inst.symbol}:{limit}"
        cached = self.cache.get(cache_key)
        if cached is not None:
            return cached
        errors: list[str] = []
        items: list[dict[str, Any]] = []
        source = ""
        if inst.asset_class == "crypto":
            base = _crypto_base(inst.symbol)
            name = _CRYPTO_NAMES.get(base, base)
            query = f"{name} OR {base} crypto" if name != base else f"{base} crypto"
            try:
                items = _rss_news(_google_news_url(query), limit)
                source = "google-news"
            except Exception as exc:  # noqa: BLE001
                errors.append(f"google-news: {exc}")
            if not items:
                try:
                    items = _rss_news(_CRYPTO_RSS_FALLBACK, limit)
                    source = "cointelegraph"
                except Exception as exc:  # noqa: BLE001
                    errors.append(f"cointelegraph: {exc}")
        else:
            query = inst.symbol
            if inst.asset_class in {"forex", "futures", "commodity"}:
                query = equities._yahoo_symbol(inst.symbol)
            try:
                items = self._yahoo_news(query, limit)
                source = "yahoo"
            except Exception as exc:  # noqa: BLE001
                errors.append(f"yahoo: {exc}")
            if not items:
                try:
                    items = _rss_news(_google_news_url(f'{inst.symbol} OR "{inst.description}"'), limit)
                    source = "google-news"
                except Exception as exc:  # noqa: BLE001
                    errors.append(f"google-news: {exc}")
        normalized = _dedupe_news(items, limit)
        if not normalized and errors:
            raise FeedError(f"news unavailable: {'; '.join(errors)}", source=source or "news")
        payload = {
            "ok": True,
            "symbol": inst.symbol,
            "items": normalized,
            "source": source,
            "note": "" if normalized else "No recent headlines for this symbol.",
        }
        self.cache.set(cache_key, payload, 120.0)
        return payload

    def get_calendar(self, week: str = "this", impact: str = "", currency: str = "") -> dict[str, Any]:
        import requests

        key = "next" if str(week or "").strip().lower().startswith("next") else "this"
        cache_key = f"calendar:{key}"
        cached = self.cache.get(cache_key)
        if cached is None:
            try:
                response = requests.get(
                    _CALENDAR_URLS[key],
                    timeout=10.0,
                    headers={"User-Agent": _NEWS_UA, "Accept": "application/json"},
                )
                response.raise_for_status()
                raw = response.json()
            except Exception as exc:  # noqa: BLE001
                raise FeedError(f"calendar unavailable: {exc}", source="forexfactory") from exc
            events: list[dict[str, Any]] = []
            for item in raw if isinstance(raw, list) else []:
                if not isinstance(item, dict):
                    continue
                title = str(item.get("title") or "").strip()
                date = str(item.get("date") or "").strip()
                if not title or not date:
                    continue
                events.append({
                    "title": title,
                    "currency": str(item.get("country") or "").strip().upper(),
                    "date": date,
                    "impact": str(item.get("impact") or "Low").strip().title(),
                    "forecast": str(item.get("forecast") or "").strip(),
                    "previous": str(item.get("previous") or "").strip(),
                    "actual": str(item.get("actual") or "").strip(),
                })
            events.sort(key=lambda event: event["date"])
            cached = {
                "ok": True,
                "week": key,
                "events": events,
                "source": "forexfactory",
                "sourceLabel": "Forex Factory",
            }
            self.cache.set(cache_key, cached, 900.0)
        events = cached["events"]
        if impact:
            events = [event for event in events if event["impact"].lower() == impact.lower()]
        if currency:
            events = [event for event in events if event["currency"].upper() == currency.upper()]
        return {**cached, "events": events}

    def cache_stats(self) -> dict[str, Any]:
        return {"bars": self.cache.stats(), "quotes": self.quote_cache.stats(), "meta": self.meta_cache.stats()}


_service: MarketFeedService | None = None
_service_lock = threading.Lock()


def get_market_feed() -> MarketFeedService:
    global _service
    with _service_lock:
        if _service is None:
            _service = MarketFeedService()
        return _service
