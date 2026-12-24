"""Regression: alpha_bench report directory creation failures return an error envelope."""

from __future__ import annotations

import pandas as pd

from src.factors import bench_core
from src.tools import alpha_bench_tool as abt


class _Entry:
    meta: dict = {}


class _Registry:
    def get(self, aid):
        return _Entry()


def test_output_dir_mkdir_oserror_returns_error_envelope(tmp_path, monkeypatch):
    output_file = tmp_path / "not_a_dir"
    output_file.write_text("x", encoding="utf-8")
    panel = {
        "close": pd.DataFrame(
            {"A": [1.0, 2.0]}, index=pd.date_range("2020-01-01", periods=2)
        )
    }

    monkeypatch.setattr("src.factors.registry.get_default_registry", lambda: _Registry())
    monkeypatch.setattr(abt, "_select_alpha_ids", lambda registry, *, alpha_id, zoo: ["alpha001"])
    monkeypatch.setattr(abt, "split_supported_alphas", lambda registry, alpha_ids, universe: (alpha_ids, []))
    monkeypatch.setattr(bench_core, "validate_data_requirements", lambda registry, alpha_ids, universe: None)
    monkeypatch.setattr(abt, "_load_universe_panel", lambda universe, period: panel)
    monkeypatch.setattr(abt, "enrich_panel", lambda registry, alpha_ids, panel, universe, start, end: panel)
    monkeypatch.setattr(abt, "_compute_forward_returns", lambda panel, horizon=1: panel["close"].pct_change())
    monkeypatch.setattr(abt, "_bench_one_alpha", lambda registry, aid, panel, return_df: {"id": aid, "ir": 1.0})
    monkeypatch.setattr(bench_core, "build_availability_contract", lambda *args, **kwargs: {})
    monkeypatch.setattr(bench_core, "build_bench_research_contract", lambda *args, **kwargs: {})

    result = abt.run_alpha_bench(
        universe="csi300", period="2020-2021", output_dir=str(output_file)
    )

    assert result["status"] == "error"
    assert "failed to write report" in result["error"]
