"""Unified market-feed routes for Kova charts, watchlists, and analytics."""

from __future__ import annotations

import logging
from typing import Any, Callable, Optional

from fastapi import Depends, FastAPI, Query

from src.market_feed.http import FeedError
from src.market_feed.schema import to_ms
from src.market_feed.service import get_market_feed

logger = logging.getLogger(__name__)


def _error(exc: Exception, *, symbol: str = "") -> dict[str, Any]:
    code = getattr(exc, "code", "unavailable")
    return {
        "ok": False,
        "symbol": symbol,
        "code": code,
        "error": str(exc),
        "bars": [],
    }


def _ms(value: Optional[str]) -> Optional[int]:
    return to_ms(value) if value not in (None, "") else None


def register_market_feed_routes(app: FastAPI, require_auth: Callable) -> None:
    """Register the unified feed endpoints under ``/api/markets/feed``."""

    @app.get("/api/markets/feed/bars", dependencies=[Depends(require_auth)])
    def feed_bars(
        symbol: str = Query(""),
        timeframe: str = Query("D"),
        limit: int = Query(500),
        from_: Optional[str] = Query(None, alias="from"),
        to: Optional[str] = Query(None),
    ) -> dict[str, Any]:
        try:
            return get_market_feed().get_bars(
                symbol,
                timeframe,
                limit=limit,
                start_ms=_ms(from_),
                end_ms=_ms(to),
            )
        except Exception as exc:  # noqa: BLE001 - structured error for the chart
            logger.info("feed bars failed for %s %s: %s", symbol, timeframe, exc)
            return _error(exc, symbol=symbol)

    @app.get("/api/markets/feed/quote", dependencies=[Depends(require_auth)])
    def feed_quote(symbol: str = Query("")) -> dict[str, Any]:
        try:
            return get_market_feed().get_quote(symbol)
        except Exception as exc:  # noqa: BLE001
            return _error(exc, symbol=symbol)

    @app.get("/api/markets/feed/quotes", dependencies=[Depends(require_auth)])
    def feed_quotes(symbols: str = Query("")) -> dict[str, Any]:
        raw = [item.strip() for item in symbols.split(",") if item.strip()]
        quotes = get_market_feed().get_quotes(raw)
        return {"ok": True, "quotes": quotes, "requested": raw}

    @app.get("/api/markets/feed/symbol-info", dependencies=[Depends(require_auth)])
    def feed_symbol_info(symbol: str = Query("")) -> dict[str, Any]:
        try:
            info = get_market_feed().get_symbol_info(symbol)
            return {"ok": True, **info}
        except Exception as exc:  # noqa: BLE001
            return _error(exc, symbol=symbol)

    @app.get("/api/markets/feed/symbols", dependencies=[Depends(require_auth)])
    def feed_symbols(
        query: str = Query(""),
        limit: int = Query(500),
        asset_class: str = Query(""),
    ) -> dict[str, Any]:
        symbols = get_market_feed().list_symbols(query, limit=limit, asset_class=asset_class)
        return {"ok": True, "symbols": symbols, "count": len(symbols)}

    @app.get("/api/markets/feed/depth", dependencies=[Depends(require_auth)])
    def feed_depth(symbol: str = Query(""), limit: int = Query(50)) -> dict[str, Any]:
        try:
            return get_market_feed().get_depth(symbol, limit=limit)
        except Exception as exc:  # noqa: BLE001
            return _error(exc, symbol=symbol)

    @app.get("/api/markets/feed/trades", dependencies=[Depends(require_auth)])
    def feed_trades(symbol: str = Query(""), limit: int = Query(100)) -> dict[str, Any]:
        try:
            return get_market_feed().get_trades(symbol, limit=limit)
        except Exception as exc:  # noqa: BLE001
            return _error(exc, symbol=symbol)

    @app.get("/api/markets/feed/derivatives", dependencies=[Depends(require_auth)])
    def feed_derivatives(symbol: str = Query("")) -> dict[str, Any]:
        try:
            return get_market_feed().get_derivatives(symbol)
        except Exception as exc:  # noqa: BLE001
            return _error(exc, symbol=symbol)

    @app.get("/api/markets/feed/liquidations", dependencies=[Depends(require_auth)])
    def feed_liquidations(
        symbol: str = Query(""),
        timeframe: str = Query("60"),
        limit: int = Query(200),
    ) -> dict[str, Any]:
        try:
            return get_market_feed().get_liquidations(symbol, timeframe=timeframe, limit=limit)
        except Exception as exc:  # noqa: BLE001
            return _error(exc, symbol=symbol)

    @app.get("/api/markets/feed/footprint", dependencies=[Depends(require_auth)])
    def feed_footprint(
        symbol: str = Query(""),
        timeframe: str = Query("5"),
        limit: int = Query(24),
    ) -> dict[str, Any]:
        try:
            return get_market_feed().get_footprint(symbol, timeframe=timeframe, limit=limit)
        except Exception as exc:  # noqa: BLE001
            return _error(exc, symbol=symbol)

    @app.get("/api/markets/feed/orderflow", dependencies=[Depends(require_auth)])
    def feed_orderflow(
        symbol: str = Query(""),
        timeframe: str = Query("5"),
        limit: int = Query(100),
    ) -> dict[str, Any]:
        try:
            return get_market_feed().get_orderflow(symbol, timeframe=timeframe, limit=limit)
        except Exception as exc:  # noqa: BLE001
            return _error(exc, symbol=symbol)

    @app.get("/api/markets/feed/gex", dependencies=[Depends(require_auth)])
    def feed_gex(symbol: str = Query(""), expiration: Optional[int] = Query(None)) -> dict[str, Any]:
        try:
            return get_market_feed().get_gex(symbol, expiration=expiration)
        except Exception as exc:  # noqa: BLE001
            return _error(exc, symbol=symbol)

    @app.get("/api/markets/feed/public/catalog", dependencies=[Depends(require_auth)])
    def feed_public_catalog() -> dict[str, Any]:
        items = get_market_feed().get_public_catalog()
        return {"ok": True, "endpoints": items, "count": len(items)}

    @app.get("/api/markets/feed/public/{endpoint_id}", dependencies=[Depends(require_auth)])
    def feed_public_endpoint(
        endpoint_id: str,
        symbol: str = Query(""),
        limit: Optional[int] = Query(None),
        currency: str = Query(""),
        index_name: str = Query(""),
    ) -> dict[str, Any]:
        params: dict[str, Any] = {}
        if symbol:
            params["symbol"] = symbol
        if limit is not None:
            params["limit"] = limit
        if currency:
            params["currency"] = currency
        if index_name:
            params["index_name"] = index_name
        try:
            return get_market_feed().get_public_endpoint(endpoint_id, params)
        except Exception as exc:  # noqa: BLE001
            return _error(exc)

    @app.get("/api/markets/feed/screener", dependencies=[Depends(require_auth)])
    def feed_screener(
        symbols: str = Query(""),
        timeframe: str = Query("D"),
        limit: int = Query(120),
    ) -> dict[str, Any]:
        raw = [item.strip() for item in symbols.split(",") if item.strip()]
        try:
            return get_market_feed().get_screener(raw, timeframe=timeframe, limit=limit)
        except Exception as exc:  # noqa: BLE001
            return _error(exc)

    @app.get("/api/markets/feed/news", dependencies=[Depends(require_auth)])
    def feed_news(symbol: str = Query(""), limit: int = Query(12)) -> dict[str, Any]:
        try:
            return get_market_feed().get_news(symbol, limit=limit)
        except Exception as exc:  # noqa: BLE001
            return _error(exc, symbol=symbol)

    @app.get("/api/markets/feed/calendar", dependencies=[Depends(require_auth)])
    def feed_calendar(
        week: str = Query("this"),
        impact: str = Query(""),
        currency: str = Query(""),
    ) -> dict[str, Any]:
        try:
            return get_market_feed().get_calendar(week=week, impact=impact, currency=currency)
        except Exception as exc:  # noqa: BLE001
            return _error(exc)

    @app.get("/api/markets/feed/cache-stats", dependencies=[Depends(require_auth)])
    def feed_cache_stats() -> dict[str, Any]:
        return {"ok": True, **get_market_feed().cache_stats()}
