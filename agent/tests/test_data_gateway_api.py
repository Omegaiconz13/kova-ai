"""HTTP auth and capability routing without the conflicted main API entry."""

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from src.data_gateway.api import register_gateway_routes


def test_gateway_routes_use_host_auth():
    app = FastAPI()

    def denied():
        raise HTTPException(401, "required")

    register_gateway_routes(app, denied)
    with TestClient(app) as client:
        assert client.get("/data/options?ticker=AAPL").status_code == 401
        assert client.get("/data/status").status_code == 401
        assert client.get("/data/stream?topics=crypto:BTC-USDT").status_code == 401
        assert client.get("/data/subscriptions").status_code == 401


def test_bar_requests_reject_unknown_intervals_and_local_symbols():
    import pytest
    from src.data_gateway.api import BarsRequest, ScanRequest

    for model in (BarsRequest, ScanRequest):
        with pytest.raises(ValueError):
            model(codes=["AAPL.US"], start_date="2026-01-02", end_date="2026-01-03", interval="2m")
        with pytest.raises(ValueError):
            model(codes=["LOCAL:AAPL.US"], start_date="2026-01-02", end_date="2026-01-03")
        assert model(codes=["AAPL.US"], start_date="2026-01-02", end_date="2026-01-03", interval="1m").interval == "1m"


def test_stream_route_reserves_capacity_before_response_and_releases_on_close(monkeypatch, tmp_path):
    import asyncio
    from dataclasses import replace
    from types import SimpleNamespace
    import pytest
    from src.data_gateway import api
    from src.data_gateway.config import Config
    from src.data_gateway.streams import StreamHub, Topic

    created = []

    async def no_feed(*args):
        await asyncio.Future()

    class RecordingHub(StreamHub):
        def __init__(self, gateway):
            super().__init__(gateway, crypto_feed=no_feed, snapshot_feed=no_feed)
            created.append(self)

    config = replace(Config(tmp_path), stream_clients=1, stream_reservation_ttl=0.05)
    monkeypatch.setattr(api, "StreamHub", RecordingHub)
    monkeypatch.setattr(api, "get_gateway", lambda: SimpleNamespace(config=config))
    app = FastAPI()
    register_gateway_routes(app, lambda: None)
    endpoint = next(route.endpoint for route in app.routes if getattr(route, "path", None) == "/data/stream")

    async def disconnected():
        return False

    request = SimpleNamespace(is_disconnected=disconnected)

    async def run():
        response = await endpoint(request, topics="crypto:BTC-USDT")
        hub = created[0]
        assert hub.status()["clients"] == 0 and not hub.channels
        with pytest.raises(HTTPException) as exc:
            await endpoint(request, topics="crypto:BTC-USDT")
        assert exc.value.status_code == 422
        await response.body_iterator.aclose()
        assert hub.status()["clients"] == 0 and not hub.channels

        response = await endpoint(request, topics="crypto:BTC-USDT")
        chunk = await anext(response.body_iterator)
        assert "retry:" in chunk
        assert hub.status()["clients"] == 1 and hub.channels
        with pytest.raises(HTTPException) as exc:
            await endpoint(request, topics="crypto:BTC-USDT")
        assert exc.value.status_code == 422
        await response.body_iterator.aclose()
        assert hub.status()["clients"] == 0 and not hub.channels

        listener = hub.subscribe([Topic.parse("crypto:ETH-USDT")])
        try:
            with pytest.raises(HTTPException) as exc:
                await endpoint(request, topics="crypto:BTC-USDT")
            assert exc.value.status_code == 422
        finally:
            await hub.unsubscribe(listener)
            await hub.close()

    asyncio.run(run())


def test_stream_route_abandoned_reservation_expires_without_leaking_a_listener(monkeypatch, tmp_path):
    import asyncio
    from dataclasses import replace
    from types import SimpleNamespace
    import pytest
    from src.data_gateway import api
    from src.data_gateway.config import Config
    from src.data_gateway.streams import StreamHub

    created = []

    async def no_feed(*args):
        await asyncio.Future()

    class RecordingHub(StreamHub):
        def __init__(self, gateway):
            super().__init__(gateway, crypto_feed=no_feed, snapshot_feed=no_feed)
            created.append(self)

    config = replace(Config(tmp_path), stream_clients=1, stream_reservation_ttl=0.05)
    monkeypatch.setattr(api, "StreamHub", RecordingHub)
    monkeypatch.setattr(api, "get_gateway", lambda: SimpleNamespace(config=config))
    app = FastAPI()
    register_gateway_routes(app, lambda: None)
    endpoint = next(route.endpoint for route in app.routes if getattr(route, "path", None) == "/data/stream")

    async def disconnected():
        return False

    request = SimpleNamespace(is_disconnected=disconnected)

    async def run():
        abandoned = await endpoint(request, topics="crypto:BTC-USDT")
        hub = created[0]
        assert hub.status()["clients"] == 0 and not hub.channels
        with pytest.raises(HTTPException) as exc:
            await endpoint(request, topics="crypto:BTC-USDT")
        assert exc.value.status_code == 422
        await asyncio.sleep(0.1)
        assert hub.status()["clients"] == 0 and not hub.channels
        accepted = await endpoint(request, topics="crypto:BTC-USDT")
        await abandoned.body_iterator.aclose()
        await accepted.body_iterator.aclose()
        assert hub.status()["clients"] == 0 and not hub.channels
        await hub.close()

    asyncio.run(run())


def test_http_wraps_gateway_and_preserves_stale_status(monkeypatch):
    class Gateway:
        def options_chain(self, ticker, expiration, **kwargs):
            return {"ok": True, "data": {"ticker": ticker}, "gateway": {"cache": "stale"}}

    monkeypatch.setattr("src.data_gateway.api.get_gateway", lambda: Gateway())
    app = FastAPI()
    register_gateway_routes(app, lambda: None)
    with TestClient(app) as client:
        assert client.get("/data/options?ticker=AAPL").json()["gateway"]["cache"] == "stale"
        assert client.get("/data/options?ticker=AAPL&expiration=-1").status_code == 422
        assert client.get("/data/stream?topics=unknown:ANY").status_code == 422
        assert (
            client.post(
                "/data/bars", json={"codes": ["AAPL.US"], "start_date": "2026-01-02", "end_date": "2026-01-01"}
            ).status_code
            == 422
        )
