"""Loopback HTTP API for local agents and chart tooling.

Every route is restricted to loopback clients. The endpoints mirror the MCP
chart tools so a local agent can inspect the active market, bars, order flow,
derivatives, liquidations and GEX without going through the browser.
"""

from __future__ import annotations

from typing import Any, Callable

from fastapi import Depends, FastAPI, HTTPException, Query, Request

from src.market_feed.service import get_market_feed

_LOOPBACK_HOSTS = {"127.0.0.1", "::1", "localhost", "testclient"}

_AGENT_TOOLS: list[dict[str, str]] = [
    {"name": "chart_state", "description": "Instrument, quote and bar summary for a symbol/timeframe."},
    {"name": "chart_bars", "description": "Normalized OHLCV bars from the unified market feed."},
    {"name": "footprint", "description": "Recent-trade footprint by price bucket for the latest bars."},
    {"name": "gex_report", "description": "Dealer gamma exposure by strike for US equities/indices."},
    {"name": "derivatives", "description": "Funding, open interest and mark price for crypto venues."},
    {"name": "liquidations", "description": "Estimated liquidation clusters from OHLCV and leverage tiers."},
    {"name": "liquidation_levels", "description": "Compact liquidation level list for chart overlays."},
    {"name": "screener", "description": "Momentum/RSI/volume scan over a symbol universe."},
    {"name": "news", "description": "Recent headlines for equities and indices."},
]


def _require_loopback(request: Request) -> None:
    host = (request.client.host if request.client else "") or ""
    if host not in _LOOPBACK_HOSTS:
        raise HTTPException(status_code=403, detail="Agent API is loopback-only.")


def _error(exc: Exception, **extra: Any) -> dict[str, Any]:
    code = getattr(exc, "code", "error")
    return {"ok": False, "code": code, "error": str(exc), **extra}


def register_agent_routes(app: FastAPI, require_auth: Callable | None = None) -> None:
    """Register the loopback agent API routes."""
    del require_auth

    @app.get("/api/agent/tools", dependencies=[Depends(_require_loopback)])
    def agent_tools() -> dict[str, Any]:
        return {"ok": True, "tools": _AGENT_TOOLS}

    @app.get("/api/agent/chart/state", dependencies=[Depends(_require_loopback)])
    def agent_chart_state(
        symbol: str = Query(""),
        timeframe: str = Query("D"),
        limit: int = Query(120),
    ) -> dict[str, Any]:
        feed = get_market_feed()
        try:
            instrument = feed.get_instrument(symbol)
            quote = feed.get_quote(symbol)
            bars_payload = feed.get_bars(symbol, timeframe, limit=limit)
            bars = bars_payload.get("bars") or []
            closes = [bar.get("close") for bar in bars if isinstance(bar, dict) and bar.get("close") is not None]
            first = bars[0] if bars else None
            last = bars[-1] if bars else None
            change = None
            change_pct = None
            if len(closes) >= 2 and closes[0]:
                change = closes[-1] - closes[0]
                change_pct = (change / closes[0]) * 100.0
            return {
                "ok": True,
                "symbol": instrument.symbol,
                "timeframe": bars_payload.get("timeframe"),
                "instrument": instrument.to_dict(),
                "quote": quote,
                "bars": {
                    "count": len(bars),
                    "first": first,
                    "last": last,
                    "change": change,
                    "changePercent": change_pct,
                },
                "source": bars_payload.get("source"),
                "sourceLabel": bars_payload.get("sourceLabel"),
                "delayMinutes": bars_payload.get("delayMinutes"),
                "failover": bars_payload.get("failover"),
            }
        except Exception as exc:  # noqa: BLE001 - structured API error
            return _error(exc, symbol=symbol)

    @app.get("/api/agent/chart/bars", dependencies=[Depends(_require_loopback)])
    def agent_chart_bars(
        symbol: str = Query(""),
        timeframe: str = Query("D"),
        limit: int = Query(200),
        from_ms: int | None = Query(None, alias="from"),
        to_ms: int | None = Query(None, alias="to"),
    ) -> dict[str, Any]:
        try:
            return get_market_feed().get_bars(symbol, timeframe, limit=limit, start_ms=from_ms, end_ms=to_ms)
        except Exception as exc:  # noqa: BLE001
            return _error(exc, symbol=symbol)

    @app.get("/api/agent/chart/footprint", dependencies=[Depends(_require_loopback)])
    def agent_footprint(
        symbol: str = Query(""),
        timeframe: str = Query("5"),
        limit: int = Query(24),
    ) -> dict[str, Any]:
        try:
            return get_market_feed().get_footprint(symbol, timeframe=timeframe, limit=limit)
        except Exception as exc:  # noqa: BLE001
            return _error(exc, symbol=symbol)

    @app.get("/api/agent/chart/gex", dependencies=[Depends(_require_loopback)])
    def agent_gex(symbol: str = Query(""), expiration: int | None = Query(None)) -> dict[str, Any]:
        try:
            return get_market_feed().get_gex(symbol, expiration=expiration)
        except Exception as exc:  # noqa: BLE001
            return _error(exc, symbol=symbol)

    @app.get("/api/agent/chart/derivatives", dependencies=[Depends(_require_loopback)])
    def agent_derivatives(symbol: str = Query("")) -> dict[str, Any]:
        try:
            return get_market_feed().get_derivatives(symbol)
        except Exception as exc:  # noqa: BLE001
            return _error(exc, symbol=symbol)

    @app.get("/api/agent/chart/liquidations", dependencies=[Depends(_require_loopback)])
    def agent_liquidations(
        symbol: str = Query(""),
        timeframe: str = Query("60"),
        limit: int = Query(200),
    ) -> dict[str, Any]:
        try:
            return get_market_feed().get_liquidations(symbol, timeframe=timeframe, limit=limit)
        except Exception as exc:  # noqa: BLE001
            return _error(exc, symbol=symbol)

    @app.get("/api/agent/chart/liquidation-levels", dependencies=[Depends(_require_loopback)])
    def agent_liquidation_levels(
        symbol: str = Query(""),
        timeframe: str = Query("60"),
        limit: int = Query(200),
    ) -> dict[str, Any]:
        try:
            payload = get_market_feed().get_liquidations(symbol, timeframe=timeframe, limit=limit)
            return {
                "ok": True,
                "symbol": payload.get("symbol"),
                "timeframe": payload.get("timeframe"),
                "source": payload.get("source"),
                "sourceLabel": payload.get("sourceLabel"),
                "estimated": payload.get("estimated"),
                "lastPrice": payload.get("lastPrice"),
                "step": payload.get("step"),
                "method": payload.get("method"),
                "levels": payload.get("levels") or [],
            }
        except Exception as exc:  # noqa: BLE001
            return _error(exc, symbol=symbol)

    @app.get("/api/agent/screener", dependencies=[Depends(_require_loopback)])
    def agent_screener(
        symbols: str = Query(""),
        timeframe: str = Query("D"),
        limit: int = Query(120),
    ) -> dict[str, Any]:
        raw = [item.strip() for item in symbols.split(",") if item.strip()]
        try:
            return get_market_feed().get_screener(raw, timeframe=timeframe, limit=limit)
        except Exception as exc:  # noqa: BLE001
            return _error(exc)

    @app.get("/api/agent/news", dependencies=[Depends(_require_loopback)])
    def agent_news(symbol: str = Query(""), limit: int = Query(12)) -> dict[str, Any]:
        try:
            return get_market_feed().get_news(symbol, limit=limit)
        except Exception as exc:  # noqa: BLE001
            return _error(exc, symbol=symbol)
