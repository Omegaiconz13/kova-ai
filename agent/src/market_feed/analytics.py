"""Derived market analytics: GEX, footprint, liquidation levels, order flow."""

from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any, Iterable

from .schema import to_float


def _norm_cdf(value: float) -> float:
    return 0.5 * (1.0 + math.erf(value / math.sqrt(2.0)))


def _norm_pdf(value: float) -> float:
    return math.exp(-0.5 * value * value) / math.sqrt(2.0 * math.pi)


def black_scholes_gamma(spot: float, strike: float, years: float, iv: float, rate: float = 0.04) -> float:
    """Black-Scholes gamma per unit of underlying."""
    if spot <= 0 or strike <= 0 or years <= 0 or iv <= 0:
        return 0.0
    vol_sqrt = iv * math.sqrt(years)
    if vol_sqrt <= 0:
        return 0.0
    d1 = (math.log(spot / strike) + (rate + 0.5 * iv * iv) * years) / vol_sqrt
    return _norm_pdf(d1) / (spot * vol_sqrt)


def compute_gex(chain: dict[str, Any], *, spot: float | None = None, risk_free: float = 0.04) -> dict[str, Any]:
    """Compute dealer gamma exposure by strike from a normalized option chain."""
    data = chain.get("data") if isinstance(chain, dict) and isinstance(chain.get("data"), dict) else chain
    if not isinstance(data, dict):
        return {"ok": False, "error": "option chain payload missing"}
    underlying = to_float(data.get("underlying_price")) or spot
    expiration = data.get("expiration")
    if underlying is None or underlying <= 0:
        return {"ok": False, "error": "underlying price unavailable"}
    try:
        expiry_ts = float(expiration)
        if expiry_ts > 1e12:
            expiry_ts /= 1000.0
        years = max((expiry_ts - datetime.now(timezone.utc).timestamp()) / (365.25 * 86400.0), 1.0 / (365.25 * 24.0))
    except (TypeError, ValueError):
        years = 30.0 / 365.25
    strikes: dict[float, dict[str, float]] = {}
    for side, sign in (("calls", 1.0), ("puts", -1.0)):
        for row in data.get(side) or []:
            if not isinstance(row, dict):
                continue
            strike = to_float(row.get("strike"))
            oi = to_float(row.get("openInterest") if row.get("openInterest") is not None else row.get("open_interest")) or 0.0
            iv = to_float(row.get("impliedVolatility") if row.get("impliedVolatility") is not None else row.get("implied_volatility")) or 0.0
            if iv > 3.0:
                iv /= 100.0
            if strike is None or strike <= 0 or oi <= 0:
                continue
            gamma = black_scholes_gamma(underlying, strike, years, iv, risk_free) if iv > 0 else 0.0
            gex = sign * gamma * oi * 100.0 * underlying * underlying * 0.01
            bucket = strikes.setdefault(strike, {"strike": strike, "callGex": 0.0, "putGex": 0.0, "callOi": 0.0, "putOi": 0.0, "netGex": 0.0})
            if side == "calls":
                bucket["callGex"] += gex
                bucket["callOi"] += oi
            else:
                bucket["putGex"] += gex
                bucket["putOi"] += oi
            bucket["netGex"] += gex
    rows = sorted(strikes.values(), key=lambda item: item["strike"])
    total = sum(row["netGex"] for row in rows)
    cumulative = 0.0
    flip = None
    for row in rows:
        previous = cumulative
        cumulative += row["netGex"]
        if flip is None and previous != 0 and cumulative != 0 and (previous < 0) != (cumulative < 0):
            flip = row["strike"]
    call_wall = max(rows, key=lambda item: item["callGex"], default=None)
    put_wall = min(rows, key=lambda item: item["putGex"], default=None)
    return {
        "ok": True,
        "ticker": data.get("ticker"),
        "source": chain.get("source") if isinstance(chain, dict) else None,
        "underlyingPrice": underlying,
        "expiration": expiration,
        "expirationDate": data.get("expiration_date") or data.get("expirationDate"),
        "totalGex": total,
        "gammaFlip": flip,
        "callWall": call_wall["strike"] if call_wall else None,
        "putWall": put_wall["strike"] if put_wall else None,
        "strikes": rows,
        "delayed": bool((chain.get("gateway") or {}).get("delayed") if isinstance(chain.get("gateway"), dict) else chain.get("delayed")) if isinstance(chain, dict) else None,
    }


def footprint_from_trades(
    bars: Iterable[dict[str, Any]],
    trades: Iterable[dict[str, Any]],
    *,
    bucket_count: int = 24,
) -> list[dict[str, Any]]:
    """Aggregate public trades into buy/sell volume by price bucket per bar."""
    bar_list = sorted((bar for bar in bars if isinstance(bar, dict)), key=lambda bar: bar["time"])
    if not bar_list:
        return []
    buckets: dict[int, list[dict[str, Any]]] = {int(bar["time"]): [] for bar in bar_list}
    times = [int(bar["time"]) for bar in bar_list]
    for trade in trades:
        if not isinstance(trade, dict):
            continue
        ts = to_float(trade.get("time"))
        price = to_float(trade.get("price"))
        size = to_float(trade.get("size"))
        if ts is None or price is None or size is None or size <= 0:
            continue
        ts_ms = int(ts * 1000) if ts < 1e11 else int(ts)
        # Find the latest bar whose open time is <= trade time.
        lo, hi = 0, len(times) - 1
        index = -1
        while lo <= hi:
            mid = (lo + hi) // 2
            if times[mid] <= ts_ms:
                index = mid
                lo = mid + 1
            else:
                hi = mid - 1
        if index < 0:
            continue
        buckets[times[index]].append({"price": price, "size": size, "side": str(trade.get("side") or "buy").lower()})
    out: list[dict[str, Any]] = []
    for bar in bar_list:
        bar_trades = buckets.get(int(bar["time"]), [])
        low = to_float(bar.get("low")) or 0.0
        high = to_float(bar.get("high")) or 0.0
        if not bar_trades or high <= low:
            out.append({"time": bar["time"], "low": low, "high": high, "levels": [], "delta": 0.0, "totalVolume": 0.0, "buyVolume": 0.0, "sellVolume": 0.0, "coverage": 0.0})
            continue
        step = (high - low) / max(1, bucket_count)
        levels: dict[int, dict[str, float]] = {}
        buy_total = 0.0
        sell_total = 0.0
        for trade in bar_trades:
            idx = min(bucket_count - 1, max(0, int((trade["price"] - low) / step)))
            level = levels.setdefault(idx, {"price": low + (idx + 0.5) * step, "buy": 0.0, "sell": 0.0})
            if trade["side"] == "sell":
                level["sell"] += trade["size"]
                sell_total += trade["size"]
            else:
                level["buy"] += trade["size"]
                buy_total += trade["size"]
        level_rows = [
            {"price": level["price"], "buy": level["buy"], "sell": level["sell"], "total": level["buy"] + level["sell"], "delta": level["buy"] - level["sell"]}
            for _, level in sorted(levels.items())
        ]
        total_volume = buy_total + sell_total
        bar_volume = to_float(bar.get("volume")) or 0.0
        coverage = min(1.0, total_volume / bar_volume) if bar_volume > 0 else 0.0
        out.append({
            "time": bar["time"],
            "low": low,
            "high": high,
            "levels": level_rows,
            "delta": buy_total - sell_total,
            "totalVolume": total_volume,
            "buyVolume": buy_total,
            "sellVolume": sell_total,
            "coverage": coverage,
        })
    return out


def liquidation_levels(
    bars: Iterable[dict[str, Any]],
    *,
    step_pct: float = 0.5,
    leverage_tiers: tuple[tuple[float, float], ...] = ((100, 0.15), (50, 0.30), (25, 0.35), (10, 0.20)),
) -> dict[str, Any]:
    """Estimate liquidation clusters from bar volume and typical leverage tiers."""
    bar_list = sorted((bar for bar in bars if isinstance(bar, dict)), key=lambda bar: bar["time"])
    if not bar_list:
        return {"levels": [], "maxPrice": None, "minPrice": None, "estimated": True}
    last_close = to_float(bar_list[-1].get("close")) or 0.0
    step = max(last_close * step_pct / 100.0, 1e-9)
    clusters: dict[int, float] = {}
    for bar in bar_list:
        high = to_float(bar.get("high")) or 0.0
        low = to_float(bar.get("low")) or 0.0
        close = to_float(bar.get("close")) or 0.0
        volume = to_float(bar.get("volume")) or 0.0
        typical = (high + low + close) / 3.0
        notional = volume * typical
        if notional <= 0:
            continue
        for leverage, share in leverage_tiers:
            for side in (-1, 1):
                price = typical * (1.0 + side / leverage)
                row = int(round(price / step))
                clusters[row] = clusters.get(row, 0.0) + notional * share
    rows = [
        {"price": row * step, "notional": value, "side": "long" if row * step < last_close else "short"}
        for row, value in clusters.items()
    ]
    rows.sort(key=lambda item: item["notional"], reverse=True)
    top = rows[:80]
    top.sort(key=lambda item: item["price"])
    return {
        "levels": top,
        "maxPrice": max((item["price"] for item in top), default=None),
        "minPrice": min((item["price"] for item in top), default=None),
        "lastPrice": last_close,
        "step": step,
        "estimated": True,
        "method": "volume-weighted leverage-tier model",
    }


def orderflow_metrics(
    bars: Iterable[dict[str, Any]],
    trades: Iterable[dict[str, Any]] = (),
    depth: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Compute compact order-flow metrics from bars, trades, and depth."""
    bar_list = sorted((bar for bar in bars if isinstance(bar, dict)), key=lambda bar: bar["time"])
    trade_list = [trade for trade in trades if isinstance(trade, dict)]
    buy = sum((to_float(t.get("size")) or 0.0) for t in trade_list if str(t.get("side") or "buy").lower() == "buy")
    sell = sum((to_float(t.get("size")) or 0.0) for t in trade_list if str(t.get("side") or "").lower() == "sell")
    cvd = buy - sell
    volumes = [to_float(bar.get("volume")) or 0.0 for bar in bar_list]
    mean_volume = sum(volumes) / len(volumes) if volumes else 0.0
    variance = sum((value - mean_volume) ** 2 for value in volumes) / len(volumes) if volumes else 0.0
    std_volume = math.sqrt(variance)
    volz = ((volumes[-1] - mean_volume) / std_volume) if volumes and std_volume > 0 else 0.0
    typical_prices = [((to_float(bar.get("high")) or 0.0) + (to_float(bar.get("low")) or 0.0) + (to_float(bar.get("close")) or 0.0)) / 3.0 for bar in bar_list]
    total_volume = sum(volumes)
    svwap = (sum(price * volume for price, volume in zip(typical_prices, volumes)) / total_volume) if total_volume > 0 else None
    big_trades = [t for t in trade_list if (to_float(t.get("size")) or 0.0) >= max(1.0, (sum((to_float(x.get("size")) or 0.0) for x in trade_list) / max(1, len(trade_list))) * 3.0)]
    bid_size = sum((to_float(level[1]) or 0.0) for level in (depth or {}).get("bids", []) if isinstance(level, list) and len(level) >= 2)
    ask_size = sum((to_float(level[1]) or 0.0) for level in (depth or {}).get("asks", []) if isinstance(level, list) and len(level) >= 2)
    obi = (bid_size - ask_size) / (bid_size + ask_size) if (bid_size + ask_size) > 0 else 0.0
    micro = None
    if trade_list:
        micro = (buy - sell) / (buy + sell) if (buy + sell) > 0 else 0.0
    return {
        "cvd": cvd,
        "buyVolume": buy,
        "sellVolume": sell,
        "volz": volz,
        "svwap": svwap,
        "bigTrades": len(big_trades),
        "bigTradeVolume": sum((to_float(t.get("size")) or 0.0) for t in big_trades),
        "obi": obi,
        "micro": micro,
        "spcvd": cvd / max(1.0, total_volume) if total_volume > 0 else 0.0,
        "lastPrice": to_float(bar_list[-1].get("close")) if bar_list else None,
    }
