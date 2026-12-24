"""Economic calendar fetching and normalization for the market feed."""

from __future__ import annotations

from typing import Any

import requests

from .http import FeedError
from .news import NEWS_UA

CALENDAR_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json"


def fetch_calendar() -> dict[str, Any]:
    try:
        response = requests.get(
            CALENDAR_URL,
            timeout=10.0,
            headers={"User-Agent": NEWS_UA, "Accept": "application/json"},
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
    return {
        "ok": True,
        "week": "this",
        "events": events,
        "source": "forexfactory",
        "sourceLabel": "Forex Factory",
    }
