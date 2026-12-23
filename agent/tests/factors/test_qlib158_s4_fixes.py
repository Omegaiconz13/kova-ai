"""Regression tests for S4 review fixes in qlib158 volume, position, K-bar, and metadata."""

from __future__ import annotations

import ast
import importlib
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

_WINDOWS = (5, 10, 20, 30, 60)
_QLIB158_DIR = Path(__file__).resolve().parents[2] / "src" / "factors" / "zoo" / "qlib158"


def _volume_panel(values: list[float]) -> dict[str, pd.DataFrame]:
    return {"volume": pd.DataFrame({"A": values}, dtype=float)}


@pytest.mark.parametrize("stem", ("vma", "vstd"))
@pytest.mark.parametrize("window", _WINDOWS)
def test_volume_ratio_zero_volume_bar_is_nan(stem: str, window: int) -> None:
    module = importlib.import_module(f"src.factors.zoo.qlib158.{stem}{window}")
    values = [100.0 + i for i in range(window + 2)]
    values[window] = 0.0

    out = module.compute(_volume_panel(values))["A"]

    assert pd.isna(out.iloc[window])


@pytest.mark.parametrize("stem", ("vma", "vstd"))
@pytest.mark.parametrize("window", _WINDOWS)
def test_volume_ratio_all_zero_volume_is_nan(stem: str, window: int) -> None:
    module = importlib.import_module(f"src.factors.zoo.qlib158.{stem}{window}")

    out = module.compute(_volume_panel([0.0] * (window + 2)))["A"]

    assert out.isna().all()


@pytest.mark.parametrize("stem", ("vma", "vstd"))
@pytest.mark.parametrize("window", _WINDOWS)
def test_volume_ratio_nonzero_bar_matches_formula(stem: str, window: int) -> None:
    module = importlib.import_module(f"src.factors.zoo.qlib158.{stem}{window}")
    values = [100.0 + i for i in range(window + 2)]
    series = pd.Series(values, dtype=float)
    if stem == "vma":
        expected = series.rolling(window, min_periods=window).mean().iloc[-1] / values[-1]
    else:
        expected = series.rolling(window, min_periods=window).std(ddof=1).iloc[-1] / values[-1]

    out = module.compute(_volume_panel(values))["A"]

    assert out.iloc[-1] == pytest.approx(expected, rel=1e-9)


@pytest.mark.parametrize("window", _WINDOWS)
def test_imax_returns_one_based_position_over_window(window: int) -> None:
    module = importlib.import_module(f"src.factors.zoo.qlib158.imax{window}")
    early = pd.DataFrame({"A": [100.0] + [90.0 - i for i in range(window + 1)]})
    late = pd.DataFrame({"A": [90.0 + i for i in range(window + 1)]})

    early_out = module.compute({"high": early})["A"]
    late_out = module.compute({"high": late})["A"]

    assert early_out.iloc[: window - 1].isna().all()
    assert early_out.iloc[window - 1] == pytest.approx(1.0 / window)
    assert late_out.iloc[window - 1] == pytest.approx(1.0)


@pytest.mark.parametrize("window", _WINDOWS)
def test_imin_returns_one_based_position_over_window(window: int) -> None:
    module = importlib.import_module(f"src.factors.zoo.qlib158.imin{window}")
    early = pd.DataFrame({"A": [10.0] + [20.0 + i for i in range(window + 1)]})
    late = pd.DataFrame({"A": [20.0 - i for i in range(window + 1)]})

    early_out = module.compute({"low": early})["A"]
    late_out = module.compute({"low": late})["A"]

    assert early_out.iloc[: window - 1].isna().all()
    assert early_out.iloc[window - 1] == pytest.approx(1.0 / window)
    assert late_out.iloc[window - 1] == pytest.approx(1.0)


def test_klow2_and_kup2_propagate_missing_open() -> None:
    panel = {
        "open": pd.DataFrame({"A": [10.0, 12.0, np.nan]}),
        "close": pd.DataFrame({"A": [12.0, 10.0, 11.0]}),
        "high": pd.DataFrame({"A": [13.0, 13.0, 13.0]}),
        "low": pd.DataFrame({"A": [9.0, 9.0, 9.0]}),
    }
    klow2 = importlib.import_module("src.factors.zoo.qlib158.klow2")
    kup2 = importlib.import_module("src.factors.zoo.qlib158.kup2")

    klow = klow2.compute(panel)["A"]
    kup = kup2.compute(panel)["A"]

    assert klow.iloc[0] == pytest.approx(0.25)
    assert kup.iloc[0] == pytest.approx(0.25)
    assert klow.iloc[1] == pytest.approx(0.25)
    assert kup.iloc[1] == pytest.approx(0.25)
    assert pd.isna(klow.iloc[2])
    assert pd.isna(kup.iloc[2])


def test_ksft2_does_not_require_or_read_open() -> None:
    module = importlib.import_module("src.factors.zoo.qlib158.ksft2")
    panel = {
        "close": pd.DataFrame({"A": [12.0, 10.0]}),
        "high": pd.DataFrame({"A": [13.0, 13.0]}),
        "low": pd.DataFrame({"A": [9.0, 9.0]}),
    }

    out = module.compute(panel)["A"]

    assert module.__alpha_meta__["columns_required"] == ["high", "low", "close"]
    assert out.iloc[0] == pytest.approx(0.5)
    assert out.iloc[1] == pytest.approx(-0.5)


def test_qlib158_formula_latex_uses_single_backslashes() -> None:
    paths = sorted(p for p in _QLIB158_DIR.glob("*.py") if p.name != "__init__.py")
    assert paths
    for path in paths:
        tree = ast.parse(path.read_text(encoding="utf-8"))
        meta = None
        for node in tree.body:
            if isinstance(node, ast.Assign) and any(
                isinstance(target, ast.Name) and target.id == "__alpha_meta__"
                for target in node.targets
            ):
                meta = ast.literal_eval(node.value)
                break
        assert meta is not None, path.name
        formula = meta["formula_latex"]
        assert "\\\\" not in formula, f"{path.name}: double-escaped formula_latex {formula!r}"
        assert "\\" in formula, f"{path.name}: expected LaTeX backslashes in {formula!r}"


def test_qlib158_formula_latex_runtime_sample() -> None:
    vma5 = importlib.import_module("src.factors.zoo.qlib158.vma5")
    cord20 = importlib.import_module("src.factors.zoo.qlib158.cord20")

    assert vma5.__alpha_meta__["formula_latex"] == (
        r"\mathrm{ts\_mean}(\mathrm{volume}, 5) / \mathrm{volume}"
    )
    assert "\\\\" not in cord20.__alpha_meta__["formula_latex"]
    assert "\\mathrm{ts\\_corr}" in cord20.__alpha_meta__["formula_latex"]
