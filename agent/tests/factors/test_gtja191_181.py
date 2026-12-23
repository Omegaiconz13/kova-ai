"""GTJA #181 uses benchmark prices, not benchmark returns, in its deviation terms.

Report: SUM(((CLOSE/DELAY(CLOSE,1)-1)-MEAN(CLOSE/DELAY(CLOSE,1)-1,20))
              -(BENCH-MEAN(BENCH,20))^2,20)/SUM((BENCH-MEAN(BENCH,20))^3,20)
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from src.factors.base import safe_div, ts_mean
from src.factors.zoo.gtja191 import alpha_181


def _panel(with_benchmark: bool) -> dict[str, pd.DataFrame]:
    rng = np.random.default_rng(181)
    n = 90
    idx = pd.bdate_range("2024-01-01", periods=n)
    cols = [f"S{i}" for i in range(6)]
    close = pd.DataFrame(20 + rng.normal(0, 0.6, (n, 6)).cumsum(axis=0), index=idx, columns=cols)
    panel = {"close": close}
    if with_benchmark:
        panel["benchmark_close"] = pd.DataFrame(
            100 + rng.normal(0, 0.8, (n, 6)).cumsum(axis=0), index=idx, columns=cols
        )
    return panel


def _expected(panel: dict[str, pd.DataFrame]) -> pd.DataFrame:
    c = panel["close"]
    if "benchmark_close" in panel:
        bench = panel["benchmark_close"]
    else:
        bench = pd.DataFrame(
            np.tile(c.mean(axis=1).to_numpy().reshape(-1, 1), (1, c.shape[1])),
            index=c.index,
            columns=c.columns,
        )
    cr = safe_div(c, c.shift(1)) - 1.0
    bdev = bench - ts_mean(bench, 20)
    diff = (cr - ts_mean(cr, 20)) - bdev ** 2
    return safe_div(diff.rolling(20).sum(), (bdev ** 3).rolling(20).sum())


@pytest.mark.parametrize("with_benchmark", [True, False])
def test_benchmark_deviation_uses_prices_not_returns(with_benchmark):
    panel = _panel(with_benchmark)
    got = alpha_181.compute(panel)
    expected = _expected(panel)

    assert got.iloc[-20:].notna().any().any()
    pd.testing.assert_frame_equal(got.iloc[40:], expected.iloc[40:], check_exact=False, rtol=1e-9)
