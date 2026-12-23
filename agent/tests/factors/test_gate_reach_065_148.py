"""alpha101_065 and gtja191_148 mask their comparison gates on input reach.

A constant-volume symbol makes the correlation undefined on complete data;
the gate keeps its 0/1 verdict (#1452). A gap inside the reach is NaN (#1463).
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from src.factors.zoo.alpha101 import alpha_065
from src.factors.zoo.gtja191 import alpha_148

_MODULES = {"alpha101_065": alpha_065, "gtja191_148": alpha_148}
_REACH = {"alpha101_065": 73, "gtja191_148": 73}
_INPUT_REACH = {
    "alpha101_065": [("volume", 73), ("open", 14), ("vwap", 6)],
    "gtja191_148": [("volume", 73), ("open", 14)],
}


def _panel(n: int = 200, n_symbols: int = 5) -> dict[str, pd.DataFrame]:
    rng = np.random.default_rng(65)
    idx = pd.bdate_range("2024-01-01", periods=n)
    cols = [f"S{i}" for i in range(n_symbols)]
    close = pd.DataFrame(50 + rng.normal(0, 0.8, (n, n_symbols)).cumsum(axis=0), index=idx, columns=cols)
    open_ = close.shift(1).fillna(close) + rng.normal(0, 0.2, (n, n_symbols))
    high = np.maximum(open_, close) + rng.uniform(0.05, 0.5, (n, n_symbols))
    low = np.minimum(open_, close) - rng.uniform(0.05, 0.5, (n, n_symbols))
    volume = pd.DataFrame(rng.uniform(1e5, 9e5, (n, n_symbols)), index=idx, columns=cols)
    vwap = (high + low + 2 * close) / 4.0
    return {"open": open_, "high": high, "low": low, "close": close, "volume": volume, "vwap": vwap}


@pytest.mark.parametrize("alpha_id", ["alpha101_065", "gtja191_148"])
def test_constant_volume_symbol_keeps_its_verdict_on_complete_data(alpha_id):
    panel = _panel()
    panel["volume"]["S0"] = 1.0
    out = _MODULES[alpha_id].compute(panel)
    reach = _REACH[alpha_id]

    assert np.isnan(out.iloc[: reach - 1].to_numpy(dtype=float)).all()
    tail = out.iloc[reach - 1 :].to_numpy(dtype=float)
    assert np.isfinite(tail).all()
    assert set(np.unique(tail)) <= {0.0, -1.0}


@pytest.mark.parametrize(
    ("alpha_id", "column", "reach"),
    [
        (alpha_id, column, reach)
        for alpha_id, inputs in _INPUT_REACH.items()
        for column, reach in inputs
    ],
)
def test_gap_inside_reach_is_nan(alpha_id, column, reach):
    panel = _panel()
    gap = 100
    panel[column].iloc[gap, 1] = np.nan
    out = _MODULES[alpha_id].compute(panel)

    assert out.iloc[gap : gap + reach, 1].isna().all()
    assert out.iloc[gap + reach :, 1].notna().all()
    assert out.iloc[gap + reach :, 0].notna().all()
