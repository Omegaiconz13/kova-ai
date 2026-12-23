"""GTJA 10, 180 and 23 must not read a missing input as a zero or a False gate."""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from src.factors.registry import Registry
from src.factors.zoo.gtja191 import alpha_010, alpha_023, alpha_180


def _panel(n: int = 120, n_symbols: int = 3) -> dict[str, pd.DataFrame]:
    rng = np.random.default_rng(10)
    idx = pd.bdate_range("2024-01-01", periods=n)
    cols = [f"S{i}" for i in range(n_symbols)]
    close = pd.DataFrame(100 + rng.normal(0, 1.0, (n, n_symbols)).cumsum(axis=0), index=idx, columns=cols)
    volume = pd.DataFrame(rng.uniform(1e5, 5e5, (n, n_symbols)), index=idx, columns=cols)
    return {"close": close, "volume": volume}


def test_alpha010_does_not_treat_missing_return_as_non_negative():
    n = 80
    idx = pd.bdate_range("2024-01-01", periods=n)
    cols = ["S0", "S1", "S2"]
    close = pd.DataFrame(
        100 + np.arange(n, dtype=float)[:, None] + np.array([0.0, 0.1, 0.2]),
        index=idx,
        columns=cols,
    )
    gap = 40
    close.iloc[gap, 1] = np.nan
    out = alpha_010.compute({"close": close})

    # ret is undefined at the gap bar and the bar after it; the 5-bar max
    # window that still holds either bar must stay NaN.
    assert out.iloc[gap : gap + 6, 1].isna().all()
    assert out.iloc[gap + 6 :, 1].notna().all()
    assert out.iloc[gap + 6 :, 0].notna().all()


def test_alpha180_does_not_treat_missing_volume_mean_as_small():
    panel = _panel(n=160)
    gap = 80
    panel["volume"].iloc[gap, 1] = np.nan
    out = alpha_180.compute(panel)

    # ts_mean(volume, 20) is undefined for 20 bars from the gap; the
    # comparison must not fall through to the -volume branch.
    assert out.iloc[gap : gap + 20, 1].isna().all()
    assert out.iloc[gap + 20 :, 1].notna().all()


def test_alpha023_skips_the_gap_instead_of_zeroing_the_sma():
    rng = np.random.default_rng(23)
    n = 100
    idx = pd.bdate_range("2024-01-01", periods=n)
    cols = ["A", "B"]
    steps = np.where(np.arange(n) % 2 == 0, 1.0, -0.8)
    close = pd.DataFrame(
        100 + np.cumsum(steps)[:, None] + rng.normal(0, 0.1, (n, 2)), index=idx, columns=cols
    )
    panel = {"close": close}
    gap = 60
    panel["close"].iloc[gap, 1] = np.nan
    out = Registry().compute("gtja191_023", panel)

    # The gap bar and the bar after it (whose prior close is missing) are
    # skipped by the recursive SMA, so the state at gap+1 equals gap-1.
    assert np.isnan(out.iloc[gap, 1])
    assert out.iloc[gap + 1, 1] == pytest.approx(out.iloc[gap - 1, 1])
