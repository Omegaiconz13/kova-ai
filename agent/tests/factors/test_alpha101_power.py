"""Kakushadze alphas 67/69/70/78/80/85/90/94 raise rank to rank with ``^``.

The paper's ``^`` is exponentiation, not multiplication: a rank of 0.5 raised
to a rank of 2 is 0.25, not 1.0.
"""

from __future__ import annotations

import importlib

import numpy as np
import pandas as pd
import pytest

from src.factors.base import (
    delta,
    rank,
    ts_corr,
    ts_max,
    ts_mean,
    ts_min,
    ts_rank,
)


def _panel(n: int = 160, n_symbols: int = 8) -> dict[str, pd.DataFrame]:
    rng = np.random.default_rng(101)
    idx = pd.bdate_range("2024-01-01", periods=n)
    cols = [f"S{i}" for i in range(n_symbols)]
    close = pd.DataFrame(30 + rng.normal(0, 0.7, (n, n_symbols)).cumsum(axis=0), index=idx, columns=cols)
    open_ = close.shift(1).fillna(close) + rng.normal(0, 0.2, (n, n_symbols))
    high = np.maximum(open_, close) + rng.uniform(0.05, 0.6, (n, n_symbols))
    low = np.minimum(open_, close) - rng.uniform(0.05, 0.6, (n, n_symbols))
    volume = pd.DataFrame(rng.uniform(1e5, 9e5, (n, n_symbols)), index=idx, columns=cols)
    vwap = (high + low + 2 * close) / 4.0
    sector = pd.DataFrame(np.tile(np.arange(n_symbols) % 3, (n, 1)), index=idx, columns=cols)
    return {
        "open": open_,
        "high": high,
        "low": low,
        "close": close,
        "volume": volume,
        "vwap": vwap,
        "sector": sector,
    }


def _power(lhs: pd.DataFrame, rhs: pd.DataFrame) -> pd.DataFrame:
    arr_l = lhs.to_numpy(dtype=np.float64, na_value=np.nan)
    arr_r = rhs.to_numpy(dtype=np.float64, na_value=np.nan)
    arr = np.power(arr_l, arr_r)
    arr[np.isnan(arr_l) | np.isnan(arr_r)] = np.nan
    return pd.DataFrame(arr, index=lhs.index, columns=lhs.columns)


def _rolling_sum(df: pd.DataFrame, n: int) -> pd.DataFrame:
    return df.rolling(window=n, min_periods=n).sum()


def _expected(alpha: str, panel: dict[str, pd.DataFrame]) -> pd.DataFrame:
    c, o, h, l, v, vw = (panel[k] for k in ("close", "open", "high", "low", "volume", "vwap"))
    if alpha == "067":
        mod = importlib.import_module("src.factors.zoo.alpha101.alpha_067")
        adv20 = ts_mean(v, 20)
        lhs = rank(h - ts_min(h, 2))
        rhs = rank(ts_corr(mod._ind_neutralize(vw, panel), mod._ind_neutralize(adv20, panel), 6))
        return _power(lhs, rhs) * -1.0
    if alpha == "069":
        mod = importlib.import_module("src.factors.zoo.alpha101.alpha_069")
        adv20 = ts_mean(v, 20)
        lhs = rank(ts_max(delta(mod._ind_neutralize(vw, panel), 3), 5))
        mix = c * 0.490655 + vw * (1.0 - 0.490655)
        rhs = ts_rank(ts_corr(mix, adv20, 5), 9)
        return _power(lhs, rhs) * -1.0
    if alpha == "070":
        mod = importlib.import_module("src.factors.zoo.alpha101.alpha_070")
        adv50 = ts_mean(v, 50)
        lhs = rank(delta(vw, 1))
        rhs = ts_rank(ts_corr(mod._ind_neutralize(c, panel), adv50, 18), 18)
        return _power(lhs, rhs) * -1.0
    if alpha == "078":
        adv40 = ts_mean(v, 40)
        mix = l * 0.352233 + vw * (1.0 - 0.352233)
        lhs = rank(ts_corr(_rolling_sum(mix, 20), _rolling_sum(adv40, 20), 7))
        rhs = rank(ts_corr(rank(vw), rank(v), 6))
        return _power(lhs, rhs)
    if alpha == "080":
        mod = importlib.import_module("src.factors.zoo.alpha101.alpha_080")
        adv10 = ts_mean(v, 10)
        mix = o * 0.868128 + h * (1.0 - 0.868128)
        signed = np.sign(delta(mod._ind_neutralize(mix, panel), 4).to_numpy(dtype=np.float64, na_value=np.nan))
        lhs = rank(pd.DataFrame(signed, index=c.index, columns=c.columns))
        rhs = ts_rank(ts_corr(h, adv10, 5), 6)
        return _power(lhs, rhs) * -1.0
    if alpha == "085":
        adv30 = ts_mean(v, 30)
        mix = h * 0.876703 + c * (1.0 - 0.876703)
        lhs = rank(ts_corr(mix, adv30, 10))
        rhs = rank(ts_corr(ts_rank((h + l) / 2.0, 4), ts_rank(v, 10), 7))
        return _power(lhs, rhs)
    if alpha == "090":
        mod = importlib.import_module("src.factors.zoo.alpha101.alpha_090")
        adv40 = ts_mean(v, 40)
        lhs = rank(c - ts_max(c, 5))
        rhs = ts_rank(ts_corr(mod._ind_neutralize(adv40, panel), l, 5), 3)
        return _power(lhs, rhs) * -1.0
    if alpha == "094":
        adv60 = ts_mean(v, 60)
        lhs = rank(vw - ts_min(vw, 12))
        rhs = ts_rank(ts_corr(ts_rank(vw, 20), ts_rank(adv60, 4), 18), 3)
        return _power(lhs, rhs) * -1.0
    raise AssertionError(alpha)


@pytest.mark.parametrize("alpha", ["067", "069", "070", "078", "080", "085", "090", "094"])
def test_caret_is_exponentiation_not_product(alpha):
    panel = _panel()
    module = importlib.import_module(f"src.factors.zoo.alpha101.alpha_{alpha}")
    got = module.compute(panel)
    expected = _expected(alpha, panel)

    assert got.iloc[-20:].notna().any().any()
    pd.testing.assert_frame_equal(got.iloc[-20:], expected.iloc[-20:], check_exact=False, rtol=1e-9)


@pytest.mark.parametrize("alpha", ["067", "069", "070", "090", "094"])
def test_power_propagates_nan_when_the_base_is_one(alpha):
    """IEEE pow returns 1 for 1 ** NaN; a missing exponent is still missing."""
    panel = _panel(n=100, n_symbols=6)
    panel["volume"] = pd.DataFrame(1.0, index=panel["close"].index, columns=panel["close"].columns)
    got = importlib.import_module(f"src.factors.zoo.alpha101.alpha_{alpha}").compute(panel)
    assert got.isna().all().all()


def test_power_propagates_nan_for_alpha080():
    n = 30
    idx = pd.bdate_range("2024-01-01", periods=n)
    cols = ["A", "B", "C", "D"]
    t = np.arange(n, dtype=float)[:, None]
    prices = np.hstack([10.0 + 0.5 * t, 20.0 - 0.5 * t, 20.0 - 0.5 * t, 20.0 - 0.5 * t])
    price = pd.DataFrame(prices, index=idx, columns=cols)
    panel = {
        "open": price,
        "high": price,
        "close": price,
        "volume": pd.DataFrame(1.0, index=idx, columns=cols),
        "sector": pd.DataFrame("X", index=idx, columns=cols),
    }
    got = importlib.import_module("src.factors.zoo.alpha101.alpha_080").compute(panel)
    assert got.isna().all().all()
