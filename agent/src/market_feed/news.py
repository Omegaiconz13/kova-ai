"""News fetching and normalization for the market feed."""

from __future__ import annotations

import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import quote_plus

import requests

from .equities import yahoo_symbol
from .http import FeedError
from .schema import Instrument

NEWS_UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/126.0 Safari/537.36"
)
CRYPTO_BASES: dict[str, str] = {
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
    "ORDI": "ORDI", "1000SATS": "1000SATS", "BONK": "Bonk", "FLOKI": "Floki",
    "MEME": "Memecoin", "NOT": "Notcoin", "DOGS": "Dogs", "HMSTR": "Hamster Kombat",
    "CATI": "Catizen", "NEIRO": "Neiro", "HYPE": "Hyperliquid", "TRUMP": "Official Trump",
}
CRYPTO_QUOTES = ("USDT", "USDC", "FDUSD", "BUSD", "USD")
CRYPTO_RSS_FALLBACK = "https://cointelegraph.com/rss"


def crypto_base(symbol: str) -> str:
    text = str(symbol or "").upper().split(".")[0].split(":")[-1]
    for quote in CRYPTO_QUOTES:
        if text.endswith(quote) and len(text) > len(quote):
            return text[: -len(quote)]
    return text


def rss_news(url: str, limit: int) -> list[dict[str, Any]]:
    response = requests.get(
        url,
        timeout=8.0,
        headers={"User-Agent": NEWS_UA, "Accept": "application/rss+xml, application/xml, text/xml, */*"},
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


def google_news_url(query: str) -> str:
    return (
        "https://news.google.com/rss/search?q="
        + quote_plus(query)
        + "&hl=en-US&gl=US&ceid=US:en"
    )


def dedupe_news(items: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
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


def yahoo_news(query: str, limit: int) -> list[dict[str, Any]]:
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


def fetch_news(inst: Instrument, limit: int) -> dict[str, Any]:
    errors: list[str] = []
    items: list[dict[str, Any]] = []
    source = ""
    if inst.asset_class == "crypto":
        base = crypto_base(inst.symbol)
        name = CRYPTO_BASES.get(base, base)
        query = f"{name} OR {base} crypto" if name != base else f"{base} crypto"
        try:
            items = rss_news(google_news_url(query), limit)
            source = "google-news"
        except Exception as exc:  # noqa: BLE001
            errors.append(f"google-news: {exc}")
        if not items:
            try:
                items = rss_news(CRYPTO_RSS_FALLBACK, limit)
                source = "cointelegraph"
            except Exception as exc:  # noqa: BLE001
                errors.append(f"cointelegraph: {exc}")
    else:
        query = inst.symbol
        if inst.asset_class in {"forex", "futures", "commodity"}:
            query = yahoo_symbol(inst.symbol)
        try:
            items = yahoo_news(query, limit)
            source = "yahoo"
        except Exception as exc:  # noqa: BLE001
            errors.append(f"yahoo: {exc}")
        if not items:
            try:
                items = rss_news(google_news_url(f'{inst.symbol} OR "{inst.description}"'), limit)
                source = "google-news"
            except Exception as exc:  # noqa: BLE001
                errors.append(f"google-news: {exc}")
    normalized = dedupe_news(items, limit)
    if not normalized and errors:
        raise FeedError(f"news unavailable: {'; '.join(errors)}", source=source or "news")
    return {
        "ok": True,
        "symbol": inst.symbol,
        "items": normalized,
        "source": source,
        "note": "" if normalized else "No recent headlines for this symbol.",
    }
