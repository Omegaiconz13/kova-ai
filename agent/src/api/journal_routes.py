"""Journal broker bridge proxy.

The broker bridge is a local loopback process at ``BROKER_BRIDGE_URL``
(default ``http://127.0.0.1:8898``). Calling it directly from the browser makes
the browser log a failed request when the bridge is not running. These routes
call the bridge from the backend instead and return a structured JSON message
with HTTP 200 when it is offline, so the Journal modal can show a clean notice.
"""

from __future__ import annotations

import asyncio
import json
import socket
import urllib.error
import urllib.request
from typing import Any, Callable, Optional

from fastapi import Depends, FastAPI, Request
from fastapi.responses import JSONResponse

from src.config.accessor import get_env_value

_BROKERS_TIMEOUT = 4.0
_SYNC_TIMEOUT = 55.0


def _bridge_url() -> str:
    return (get_env_value("BROKER_BRIDGE_URL") or "http://127.0.0.1:8898").rstrip("/")


def _offline_message() -> str:
    return (
        f'The local broker bridge is not running at {_bridge_url()}. '
        'Start it with "npm start" in tools/broker-bridge.'
    )


def _offline_payload(code: str = "bridge_offline", message: Optional[str] = None) -> dict[str, Any]:
    return {
        "ok": False,
        "connected": False,
        "error": {"code": code, "message": message or _offline_message()},
    }


def _call_bridge(
    path: str,
    *,
    method: str = "GET",
    payload: Optional[dict[str, Any]] = None,
    timeout: float = _BROKERS_TIMEOUT,
) -> tuple[int, dict[str, Any]]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    request = urllib.request.Request(
        f"{_bridge_url()}{path}",
        data=data,
        method=method,
        headers={"content-type": "application/json", "accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310 - local bridge only
            raw = response.read().decode("utf-8", errors="replace")
            try:
                body = json.loads(raw) if raw else {}
            except json.JSONDecodeError:
                body = {"ok": False, "error": {"code": "bad_reply", "message": "The broker bridge sent a reply that is not JSON."}}
            return int(response.status), body if isinstance(body, dict) else {"data": body}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            body = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            body = {}
        if not isinstance(body, dict):
            body = {}
        return int(exc.code), body or {
            "ok": False,
            "error": {"code": "bridge_error", "message": f"The broker bridge failed with HTTP {exc.code}."},
        }
    except (TimeoutError, socket.timeout):
        return 200, _offline_payload(
            "timeout",
            f"The broker bridge did not answer within {int(timeout)} seconds. Check the bridge window for the broker error.",
        )
    except (urllib.error.URLError, ConnectionError, OSError):
        return 200, _offline_payload()


def register_journal_routes(app: FastAPI, require_auth: Callable[..., Any]) -> None:
    @app.get("/api/journal/broker/brokers", dependencies=[Depends(require_auth)])
    def _brokers():
        status, body = _call_bridge("/brokers")
        return JSONResponse(status_code=200 if status >= 500 else status, content=body)

    @app.post("/api/journal/broker/sync", dependencies=[Depends(require_auth)])
    async def _sync(request: Request):
        try:
            payload = await request.json()
        except Exception:
            payload = {}
        if not isinstance(payload, dict):
            payload = {}
        status, body = await asyncio.to_thread(
            _call_bridge, "/sync", method="POST", payload=payload, timeout=_SYNC_TIMEOUT
        )
        return JSONResponse(status_code=200 if status >= 500 else status, content=body)
