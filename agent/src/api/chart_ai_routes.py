"""AI chart drawing for the /charts workspace.

The browser sends the visible candles, the current drawing document, an optional
chart screenshot and the user's request. The configured Kova LLM returns a
strict drawing plan that the browser applies to the live Vela chart through
``chart.drawings``. The route never places orders and never fetches market data.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Literal, Optional

from fastapi import Depends, FastAPI, HTTPException
from pydantic import BaseModel, Field

logger = logging.getLogger(__name__)

ALLOWED_DRAWING_TYPES = frozenset(
    {
        "trendline",
        "ray",
        "extendedline",
        "hline",
        "vline",
        "hray",
        "box",
        "ellipse",
        "arrow",
        "fibretracement",
        "fibextension",
        "parallelchannel",
        "text",
        "note",
        "callout",
        "pricelabel",
    }
)
SINGLE_ANCHOR_TYPES = frozenset({"hline", "vline", "hray", "text", "note", "pricelabel"})
TEXT_ONLY_TYPES = frozenset({"text", "note", "callout", "pricelabel"})
ALLOWED_INDICATORS = frozenset(
    {"moving-average", "rsi", "macd", "bollinger-bands", "vwap", "volume"}
)
ALLOWED_LINE_STYLES = frozenset({"solid", "dashed", "dotted", "dashdot"})
ALLOWED_INDICATOR_INPUTS = frozenset(
    {
        "maType",
        "length",
        "source",
        "fastLength",
        "slowLength",
        "signalLength",
        "stdDev",
        "mult",
        "bandWidth",
        "period",
    }
)

_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{3,8}$")
_SECRET_RE = re.compile(r"(sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{12,})")

SYSTEM_PROMPT = """You are Kova AI's chart drawing copilot inside the live /charts workspace.
You turn a trader's plain-language request into normal chart drawings on the VISIBLE candles.

Return ONLY one JSON object (no markdown, no code fences) with this exact shape:
{
  "reply": "short plain-text answer",
  "clear": false,
  "remove": ["existing drawing id", "..."],
  "drawings": [
    {
      "type": "trendline",
      "anchors": [{"time": 1700000000000, "price": 101.2}, {"time": 1700086400000, "price": 104.8}],
      "label": "BOS",
      "color": "#22C55E",
      "fillColor": "#22C55E22",
      "lineWidth": 1,
      "lineStyle": "solid"
    }
  ],
  "indicators": [
    {"type": "moving-average", "inputs": {"maType": "EMA", "length": 9}}
  ]
}

Rules:
- Allowed drawing types: trendline, ray, extendedline, hline, vline, hray, box, ellipse, arrow, fibretracement, fibextension, parallelchannel, text, note, callout, pricelabel.
- hline, vline, hray, text, note and pricelabel need 1 anchor. text/note use "text" or "label" for their words. Other tools need 2 anchors; parallelchannel needs 3.
- Anchor "time" MUST be one of the exact epoch-millisecond timestamps from CHART_BARS. Never invent a timestamp. Prices must fit the visible range.
- Use "box" for fair value gaps and zones: two anchors at the zone's start/end times and low/high prices, with a translucent fillColor.
- Use "trendline" for structure breaks (BOS/CHoCH): from the broken swing point's time at the level to the breakout bar's time at the same level, with a short label such as "BOS" or "CHoCH".
- Colors: use #22C55E for bullish, #E50914 for bearish, #38BDF8 for neutral, #F59E0B for warnings. Keep drawings readable: at most 30 drawings, at most 5 indicators.
- Allowed indicator types: moving-average (inputs: maType "EMA"/"SMA", length), rsi (length), macd, bollinger-bands, vwap, volume.
- For edit requests: CURRENT_DRAWINGS lists ids. Use "remove" for ids to delete, or "clear": true to replace all drawings, and add the new drawings in "drawings". Do not resend unchanged drawings.
- For screenshot rebuilds: read the chart screenshot and redraw the same kinds of levels/zones/patterns on the live candles in CHART_BARS. Explain what changed since the screenshot.
- If the visible range has no clear structure, return "drawings": [] and say so honestly. Do not invent levels.
- Never place orders, never recommend a trade execution, and never output anything outside the JSON object.
- In "reply", summarize what you changed and list each label with its price level and date/time so the user can check it against the chart. Keep it concise (under 1200 characters)."""


class ChartBar(BaseModel):
    """One OHLCV candle in epoch milliseconds."""

    time: int = Field(..., ge=0)
    open: float
    high: float
    low: float
    close: float
    volume: float = 0.0


class ChartAiDrawRequest(BaseModel):
    """Request to draw or edit chart annotations with the configured LLM."""

    symbol: str = Field(..., min_length=1, max_length=48)
    timeframe: str = Field(..., min_length=1, max_length=16)
    prompt: str = Field(..., min_length=1, max_length=3000)
    bars: List[ChartBar] = Field(default_factory=list, max_length=400)
    existing_drawings: List[Dict[str, Any]] = Field(default_factory=list, max_length=150)
    screenshot: Optional[str] = Field(default=None, max_length=8_000_000)
    mode: Literal["draw", "edit", "rebuild"] = "draw"


def _finite(value: Any) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _clean_color(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    color = value.strip()
    return color if _HEX_COLOR_RE.fullmatch(color) else None


def _clean_text(value: Any, limit: int) -> Optional[str]:
    if isinstance(value, dict):
        value = value.get("value") or value.get("text")
    if not isinstance(value, str):
        return None
    text = " ".join(value.split()).strip()
    return text[:limit] if text else None


def _fmt_number(value: float) -> str:
    if abs(value) >= 1000:
        return f"{value:,.2f}"
    if abs(value) >= 1:
        return f"{value:,.4f}"
    return f"{value:.8f}".rstrip("0").rstrip(".")


def _fmt_time(ms: int) -> str:
    try:
        return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime("%b %d, %Y %H:%M UTC")
    except (OverflowError, OSError, ValueError):
        return str(ms)


def _drawing_details(drawings: List[Dict[str, Any]]) -> str:
    """Deterministic label/price/time list so the user can verify each mark."""
    lines: List[str] = []
    for spec in drawings[:8]:
        anchors = spec.get("anchors") or []
        prices = [a["price"] for a in anchors if isinstance(a, dict) and "price" in a]
        if not prices:
            continue
        low, high = min(prices), max(prices)
        level = _fmt_number(low) if abs(high - low) < 1e-9 else f"{_fmt_number(low)} - {_fmt_number(high)}"
        label = spec.get("label") or spec.get("type", "drawing")
        lines.append(f"- {label}: {level} ({_fmt_time(anchors[0]['time'])})")
    if len(drawings) > 8:
        lines.append(f"- ...and {len(drawings) - 8} more drawings")
    return ("Drawings added:\n" + "\n".join(lines)) if lines else ""


def _extract_json_object(text: str) -> Dict[str, Any]:
    """Parse a JSON object from a model reply, tolerating code fences."""
    raw = (text or "").strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw)
    start = raw.find("{")
    end = raw.rfind("}")
    if start == -1 or end == -1 or end <= start:
        raise ValueError("The model did not return a JSON drawing plan.")
    try:
        parsed = json.loads(raw[start : end + 1])
    except json.JSONDecodeError as exc:
        raise ValueError("The model returned an invalid JSON drawing plan.") from exc
    if not isinstance(parsed, dict):
        raise ValueError("The model returned an invalid drawing plan.")
    return parsed


def _sanitize_plan(
    raw: Dict[str, Any],
    bar_times: List[int],
    existing_ids: set[str],
) -> Dict[str, Any]:
    """Clamp an untrusted model plan to supported, finite, bar-anchored drawings."""
    min_time = min(bar_times) if bar_times else None
    max_time = max(bar_times) if bar_times else None
    reply = _clean_text(raw.get("reply"), 1500) or "Chart updated."

    clear = raw.get("clear") is True
    remove: List[str] = []
    raw_remove = raw.get("remove")
    if isinstance(raw_remove, list):
        for item in raw_remove[:80]:
            if isinstance(item, str) and item in existing_ids and item not in remove:
                remove.append(item)

    drawings: List[Dict[str, Any]] = []
    raw_drawings = raw.get("drawings")
    if isinstance(raw_drawings, list):
        for entry in raw_drawings[:40]:
            if not isinstance(entry, dict):
                continue
            kind = entry.get("type")
            if not isinstance(kind, str) or kind not in ALLOWED_DRAWING_TYPES:
                continue
            raw_anchors = entry.get("anchors")
            if not isinstance(raw_anchors, list):
                continue
            anchors: List[Dict[str, float | int]] = []
            for point in raw_anchors[:4]:
                if not isinstance(point, dict):
                    continue
                time = _finite(point.get("time"))
                price = _finite(point.get("price"))
                if time is None or price is None:
                    continue
                timestamp = int(round(time))
                if min_time is not None and max_time is not None:
                    if timestamp < min_time or timestamp > max_time:
                        continue
                anchors.append({"time": timestamp, "price": round(price, 8)})
            minimum = 1 if kind in SINGLE_ANCHOR_TYPES else (3 if kind == "parallelchannel" else 2)
            if len(anchors) < minimum:
                continue
            spec: Dict[str, Any] = {"type": kind, "anchors": anchors}
            label = _clean_text(entry.get("label"), 80) or _clean_text(entry.get("text"), 120)
            if kind in TEXT_ONLY_TYPES and not label:
                continue
            if label:
                spec["label"] = label
            color = _clean_color(entry.get("color"))
            if color:
                spec["color"] = color
            fill_color = _clean_color(entry.get("fillColor"))
            if fill_color:
                spec["fillColor"] = fill_color
            line_width = _finite(entry.get("lineWidth"))
            if line_width is not None:
                spec["lineWidth"] = max(1, min(4, int(round(line_width))))
            line_style = entry.get("lineStyle")
            if isinstance(line_style, str) and line_style in ALLOWED_LINE_STYLES:
                spec["lineStyle"] = line_style
            drawings.append(spec)
    drawings = drawings[:30]

    indicators: List[Dict[str, Any]] = []
    raw_indicators = raw.get("indicators")
    if isinstance(raw_indicators, list):
        for entry in raw_indicators[:5]:
            if not isinstance(entry, dict):
                continue
            kind = entry.get("type")
            if not isinstance(kind, str) or kind not in ALLOWED_INDICATORS:
                continue
            inputs: Dict[str, Any] = {}
            raw_inputs = entry.get("inputs")
            if isinstance(raw_inputs, dict):
                for key, value in raw_inputs.items():
                    if key not in ALLOWED_INDICATOR_INPUTS:
                        continue
                    if isinstance(value, bool):
                        inputs[key] = value
                    elif isinstance(value, str):
                        inputs[key] = value[:24]
                    else:
                        number = _finite(value)
                        if number is not None:
                            inputs[key] = number
            spec = {"type": kind}
            if inputs:
                spec["inputs"] = inputs
            indicators.append(spec)

    details = _drawing_details(drawings)
    if details:
        reply = f"{reply}\n{details}" if reply else details
    if len(reply) > 1800:
        reply = reply[:1797].rstrip() + "..."
    return {
        "reply": reply,
        "clear": clear,
        "remove": remove,
        "drawings": drawings,
        "indicators": indicators,
    }


def _build_messages(request: ChartAiDrawRequest) -> List[Dict[str, Any]]:
    mode = "rebuild" if request.screenshot else request.mode
    existing: List[Dict[str, Any]] = []
    for item in request.existing_drawings[:80]:
        if not isinstance(item, dict):
            continue
        entry: Dict[str, Any] = {
            "id": item.get("id"),
            "type": item.get("type"),
            "anchors": item.get("anchors"),
        }
        text = item.get("text")
        if isinstance(text, dict):
            value = text.get("value")
            if isinstance(value, str) and value.strip():
                entry["label"] = value.strip()[:80]
        elif isinstance(text, str) and text.strip():
            entry["label"] = text.strip()[:80]
        existing.append(entry)

    payload = {
        "symbol": request.symbol,
        "timeframe": request.timeframe,
        "mode": mode,
        "request": request.prompt,
        "current_drawings": existing,
        "chart_bars_columns": ["time_ms", "open", "high", "low", "close", "volume"],
        "chart_bars": [
            [
                bar.time,
                round(bar.open, 8),
                round(bar.high, 8),
                round(bar.low, 8),
                round(bar.close, 8),
                round(bar.volume, 4),
            ]
            for bar in request.bars
        ],
    }
    user_text = (
        "Build the drawing plan for this live chart request.\n"
        + json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    )
    if request.screenshot:
        user_content: Any = [
            {"type": "text", "text": user_text},
            {"type": "image_url", "image_url": {"url": request.screenshot}},
        ]
    else:
        user_content = user_text
    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]


def _run_ai_draw(request: ChartAiDrawRequest) -> Dict[str, Any]:
    from src.config.accessor import get_env_config
    from src.product.tool_policy import ToolPolicy
    from src.providers.chat import ChatLLM

    messages = _build_messages(request)
    policy = ToolPolicy.from_config(get_env_config())
    llm = ChatLLM(policy=policy)
    try:
        response = llm.chat(messages, timeout=90)
        raw_text = (response.content or "").strip()
    finally:
        llm.close()
    if not raw_text:
        raise ValueError("The configured model returned an empty reply.")
    parsed = _extract_json_object(raw_text)
    bar_times = [bar.time for bar in request.bars]
    existing_ids = {
        str(item.get("id"))
        for item in request.existing_drawings
        if isinstance(item, dict) and item.get("id")
    }
    return _sanitize_plan(parsed, bar_times, existing_ids)


def _safe_error(exc: Exception) -> str:
    message = _SECRET_RE.sub("[redacted]", str(exc)).strip()
    if not message:
        message = type(exc).__name__
    return message[:320]


def register_chart_ai_routes(app: FastAPI, require_auth: Any) -> None:
    """Register the AI chart drawing route on the main API app."""

    @app.post("/api/charts/ai-draw", dependencies=[Depends(require_auth)])
    async def chart_ai_draw(request: ChartAiDrawRequest) -> Dict[str, Any]:
        if not request.bars:
            raise HTTPException(
                status_code=422,
                detail="No visible chart candles are available. Wait for the chart to load, then try again.",
            )
        if request.screenshot and not re.match(
            r"^data:image/(png|jpeg|jpg|webp|gif);base64,", request.screenshot, re.IGNORECASE
        ):
            raise HTTPException(status_code=422, detail="The screenshot must be a PNG, JPEG, WebP or GIF image.")
        try:
            plan = await asyncio.to_thread(_run_ai_draw, request)
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001 - provider errors go back to the UI
            logger.warning("AI chart drawing failed: %s", _safe_error(exc))
            raise HTTPException(
                status_code=502,
                detail=f"AI chart drawing failed: {_safe_error(exc)}",
            ) from None
        return {"ok": True, **plan}
