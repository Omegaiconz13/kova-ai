"""Small HTTP helpers for public market-data endpoints."""

from __future__ import annotations

from typing import Any

import requests

USER_AGENT = "KovaMarketFeed/1.0 (+https://kova.ai)"
DEFAULT_TIMEOUT = 12.0


class FeedError(RuntimeError):
    """A public feed could not answer; callers may try a fallback venue."""

    def __init__(self, message: str, *, source: str = "", code: str = "unavailable"):
        super().__init__(message)
        self.source = source
        self.code = code


def _headers(extra: dict[str, str] | None = None) -> dict[str, str]:
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json, text/plain, */*"}
    if extra:
        headers.update(extra)
    return headers


def get_json(
    url: str,
    *,
    params: dict[str, Any] | None = None,
    timeout: float = DEFAULT_TIMEOUT,
    headers: dict[str, str] | None = None,
) -> Any:
    try:
        response = requests.get(url, params=params, timeout=timeout, headers=_headers(headers))
        response.raise_for_status()
        return response.json()
    except Exception as exc:  # noqa: BLE001 - normalized into FeedError
        raise FeedError(f"GET {url} failed: {exc}") from exc


def post_json(
    url: str,
    *,
    payload: Any,
    timeout: float = DEFAULT_TIMEOUT,
    headers: dict[str, str] | None = None,
) -> Any:
    try:
        response = requests.post(url, json=payload, timeout=timeout, headers=_headers(headers))
        response.raise_for_status()
        return response.json()
    except Exception as exc:  # noqa: BLE001
        raise FeedError(f"POST {url} failed: {exc}") from exc


def get_text(
    url: str,
    *,
    params: dict[str, Any] | None = None,
    timeout: float = DEFAULT_TIMEOUT,
    headers: dict[str, str] | None = None,
) -> str:
    try:
        response = requests.get(url, params=params, timeout=timeout, headers=_headers(headers))
        response.raise_for_status()
        return response.text
    except Exception as exc:  # noqa: BLE001
        raise FeedError(f"GET {url} failed: {exc}") from exc
