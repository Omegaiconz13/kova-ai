"""Regression tests for ``factor_analysis`` input validation."""

from __future__ import annotations

import json

import pandas as pd
import pytest

from src.tools.factor_analysis_tool import run_factor_analysis


def _write_csvs(tmp_path):
    dates = pd.date_range("2026-01-01", periods=6, freq="D")
    codes = [f"C{i}" for i in range(6)]
    factor = pd.DataFrame(
        [[float(i * 10 + j) for j in range(6)] for i in range(6)],
        index=dates,
        columns=codes,
    )
    returns = pd.DataFrame(
        [[0.01 * (j + 1) for j in range(6)] for _ in range(6)],
        index=dates,
        columns=codes,
    )
    factor_csv = tmp_path / "factor.csv"
    return_csv = tmp_path / "return.csv"
    factor.to_csv(factor_csv)
    returns.to_csv(return_csv)
    return str(factor_csv), str(return_csv)


@pytest.mark.parametrize("bad", ["5", 2.5, None, True])
def test_non_integer_n_groups_returns_error_envelope(tmp_path, bad):
    factor_csv, return_csv = _write_csvs(tmp_path)

    out = json.loads(
        run_factor_analysis(
            factor_csv, return_csv, str(tmp_path / "out"), n_groups=bad
        )
    )

    assert out["status"] == "error"
    assert "n_groups" in out["error"]
