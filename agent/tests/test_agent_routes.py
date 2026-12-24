"""Tests for the loopback agent HTTP API and MCP chart tools."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from src.api import agent_routes


class FakeInstrument:
    symbol = "BTCUSDT"

    def to_dict(self):
        return {"symbol": self.symbol, "venue": "binance", "asset_class": "crypto"}


class FakeFeed:
    def get_instrument(self, symbol):
        return FakeInstrument()

    def get_quote(self, symbol):
        return {"ok": True, "symbol": symbol, "price": 100.0, "source": "binance"}

    def get_bars(self, symbol, timeframe="D", limit=200, start_ms=None, end_ms=None):
        return {
            "ok": True,
            "symbol": symbol,
            "timeframe": timeframe,
            "bars": [
                {"time": 1000, "open": 90, "high": 105, "low": 89, "close": 100, "volume": 10},
                {"time": 2000, "open": 100, "high": 112, "low": 99, "close": 110, "volume": 20},
            ],
            "source": "binance",
            "sourceLabel": "Binance",
            "delayMinutes": 0,
            "failover": False,
        }

    def get_footprint(self, symbol, timeframe="5", limit=24):
        return {"ok": True, "symbol": symbol, "timeframe": timeframe, "bars": []}

    def get_gex(self, symbol, expiration=None):
        return {"ok": True, "ticker": symbol, "strikes": [], "totalGex": 0}

    def get_derivatives(self, symbol):
        return {"ok": True, "symbol": symbol, "available": True, "funding": {"fundingRate": 0.0001}}

    def get_liquidations(self, symbol, timeframe="60", limit=200):
        return {
            "ok": True,
            "symbol": symbol,
            "timeframe": timeframe,
            "source": "binance",
            "sourceLabel": "Binance",
            "estimated": True,
            "lastPrice": 100.0,
            "step": 0.5,
            "method": "volume-weighted leverage-tier model",
            "levels": [{"price": 95.0, "notional": 1000.0, "side": "long"}],
        }

    def get_screener(self, symbols, timeframe="D", limit=120):
        return {"ok": True, "timeframe": timeframe, "rows": [{"symbol": "BTCUSDT", "ok": True}]}

    def get_news(self, symbol, limit=12):
        return {"ok": True, "symbol": symbol, "items": [{"title": "Headline"}]}


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setattr(agent_routes, "get_market_feed", lambda: FakeFeed())
    app = FastAPI()
    agent_routes.register_agent_routes(app)
    return TestClient(app)


def test_agent_tools_lists_chart_tools(client):
    response = client.get("/api/agent/tools")
    assert response.status_code == 200
    names = {tool["name"] for tool in response.json()["tools"]}
    assert {"chart_state", "chart_bars", "footprint", "gex_report", "derivatives", "liquidations", "liquidation_levels"} <= names


def test_agent_chart_state_and_bars(client):
    state = client.get("/api/agent/chart/state", params={"symbol": "BTCUSDT", "timeframe": "60"}).json()
    assert state["ok"] is True
    assert state["symbol"] == "BTCUSDT"
    assert state["bars"]["count"] == 2
    assert state["bars"]["changePercent"] == pytest.approx(10.0)
    assert state["source"] == "binance"

    bars = client.get("/api/agent/chart/bars", params={"symbol": "BTCUSDT", "timeframe": "60", "limit": 2}).json()
    assert bars["ok"] is True
    assert len(bars["bars"]) == 2


def test_agent_analytics_endpoints(client):
    footprint = client.get("/api/agent/chart/footprint", params={"symbol": "BTCUSDT"}).json()
    assert footprint["ok"] is True
    gex = client.get("/api/agent/chart/gex", params={"symbol": "AAPL"}).json()
    assert gex["ok"] is True
    derivatives = client.get("/api/agent/chart/derivatives", params={"symbol": "BTCUSDT"}).json()
    assert derivatives["available"] is True
    liquidations = client.get("/api/agent/chart/liquidations", params={"symbol": "BTCUSDT"}).json()
    assert liquidations["levels"][0]["price"] == 95.0
    levels = client.get("/api/agent/chart/liquidation-levels", params={"symbol": "BTCUSDT"}).json()
    assert levels["levels"] == liquidations["levels"]
    screener = client.get("/api/agent/screener").json()
    assert screener["rows"][0]["symbol"] == "BTCUSDT"
    news = client.get("/api/agent/news", params={"symbol": "AAPL"}).json()
    assert news["items"][0]["title"] == "Headline"


def test_agent_routes_reject_non_loopback_clients():
    request = SimpleNamespace(client=SimpleNamespace(host="8.8.8.8"))
    with pytest.raises(HTTPException) as exc:
        agent_routes._require_loopback(request)
    assert exc.value.status_code == 403


def test_mcp_chart_tools_return_json(monkeypatch):
    import mcp_server

    monkeypatch.setattr(mcp_server, "_market_feed", lambda: FakeFeed())
    state = json.loads(mcp_server.chart_state("BTCUSDT", "60"))
    assert state["status"] == "ok"
    assert state["bars"]["count"] == 2
    bars = json.loads(mcp_server.chart_bars("BTCUSDT", "60", 2))
    assert bars["status"] == "ok"
    footprint = json.loads(mcp_server.footprint("BTCUSDT"))
    assert footprint["status"] == "ok"
    gex = json.loads(mcp_server.gex_report("AAPL"))
    assert gex["status"] == "ok"
    derivatives_payload = json.loads(mcp_server.derivatives("BTCUSDT"))
    assert derivatives_payload["available"] is True
    liquidations_payload = json.loads(mcp_server.liquidations("BTCUSDT"))
    assert liquidations_payload["levels"][0]["price"] == 95.0
    levels = json.loads(mcp_server.liquidation_levels("BTCUSDT"))
    assert levels["levels"] == liquidations_payload["levels"]
    screener_payload = json.loads(mcp_server.screener(["BTCUSDT"]))
    assert screener_payload["rows"][0]["symbol"] == "BTCUSDT"


def test_journal_sync_runs_bridge_call_off_the_event_loop(monkeypatch):
    import asyncio
    import threading
    import time

    import httpx

    from src.api import journal_routes

    app = FastAPI()
    journal_routes.register_journal_routes(app, lambda: None)
    release = threading.Event()

    def slow_bridge(path, *, method="GET", payload=None, timeout=4.0):
        release.wait(timeout=3.0)
        return 200, {"ok": True, "path": path, "method": method}

    monkeypatch.setattr(journal_routes, "_call_bridge", slow_bridge)

    async def scenario():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            tick = time.monotonic()
            task = asyncio.create_task(client.post("/api/journal/broker/sync", json={"broker": "alpaca"}))
            await asyncio.sleep(0.05)
            elapsed = time.monotonic() - tick
            release.set()
            response = await task
            return response, elapsed

    response, elapsed = asyncio.run(scenario())
    assert response.status_code == 200
    assert response.json() == {"ok": True, "path": "/sync", "method": "POST"}
    assert elapsed < 0.5
