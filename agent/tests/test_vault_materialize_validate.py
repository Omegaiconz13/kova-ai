"""Materializer and validation harness tests."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pandas as pd
import pytest

from backtest.loaders.base import validate_ohlc
from src.tools.path_utils import FileRoots
from src.vault.catalog import get_catalog
from src.vault.materialize import materialize, write_engine
from src.vault.validate import (
    prepare_smoke_run,
    run_smoke_backtest,
    synthetic_ohlcv,
    validate_engine_source,
    validate_strategy,
)

PINE_ID = "2-20-exponential-moving-average-strategy"
FMZ_ID = "moving-average-breakthrough"


def test_synthetic_ohlcv_satisfies_ohlc_invariants():
    frame = synthetic_ohlcv(300, seed=7)
    assert list(frame.columns) == ["open", "high", "low", "close", "volume"]
    assert len(frame) == 300
    validate_ohlc(frame, strategy="raise")
    assert frame["close"].gt(0).all()


def test_materialize_pine_strategy_matches_coverage_hash():
    catalog = get_catalog()
    record = catalog.find(PINE_ID)
    assert record is not None and record["status"] == "translated"
    materialized = materialize(PINE_ID, catalog=catalog)
    assert materialized["language"] == "PineScript"
    assert materialized["template"] == "pine"
    assert materialized["engine_hash"] == record["port"]["engine_hash"]
    assert "class SignalEngine" in materialized["engine_source"]
    assert PINE_ID in materialized["engine_source"]


def test_materialize_fmz_strategy_matches_coverage_hash():
    catalog = get_catalog()
    record = catalog.find(FMZ_ID)
    assert record is not None and record["status"] == "translated"
    materialized = materialize(FMZ_ID, catalog=catalog)
    assert materialized["language"] == "javascript"
    assert materialized["template"] == "ma_trend"
    assert materialized["engine_hash"] == record["port"]["engine_hash"]


def test_materialize_rejects_untranslated_strategy():
    catalog = get_catalog()
    unsupported = catalog.search(status="unsupported", limit=1)["items"]
    assert unsupported
    with pytest.raises(ValueError, match="unsupported"):
        materialize(unsupported[0]["id"], catalog=catalog)


def test_write_engine_creates_run_directory(tmp_path: Path):
    run_dir = tmp_path / "run"
    result = write_engine(run_dir, PINE_ID)
    engine_path = Path(result["engine_path"])
    assert engine_path == (run_dir / "code" / "signal_engine.py").resolve()
    assert engine_path.is_file()
    assert "engine_source" not in result
    assert hashlib.sha256(engine_path.read_bytes()).hexdigest() == result["engine_hash"]


def test_validate_strategy_pine_and_fmz():
    pine = validate_strategy(PINE_ID)
    assert pine["ok"] is True
    assert pine["syntax_ok"] and pine["ast_guard_ok"] and pine["load_ok"] and pine["contract_ok"]
    assert pine["signal_changes"] >= 1
    fmz = validate_strategy(FMZ_ID)
    assert fmz["ok"] is True
    assert fmz["template"] == "ma_trend"


def test_validate_engine_source_reports_syntax_and_contract_errors():
    bad_syntax = validate_engine_source("class SignalEngine(:\n    pass\n", strategy_id="bad")
    assert bad_syntax["ok"] is False
    assert bad_syntax["syntax_ok"] is False
    bad_contract = validate_engine_source(
        "class SignalEngine:\n"
        "    def generate(self, data_map):\n"
        "        return {}\n",
        strategy_id="empty",
    )
    assert bad_contract["ok"] is False
    assert bad_contract["contract_ok"] is False
    out_of_range = validate_engine_source(
        "import pandas as pd\n"
        "class SignalEngine:\n"
        "    def generate(self, data_map):\n"
        "        return {code: pd.Series(2.0, index=frame.index) for code, frame in data_map.items()}\n",
        strategy_id="range",
    )
    assert out_of_range["ok"] is False
    assert "outside [-1, 1]" in out_of_range["error"]


def test_prepare_smoke_run_writes_frozen_snapshot(tmp_path: Path):
    prepared = prepare_smoke_run(PINE_ID, tmp_path, bars=120, seed=3)
    run_dir = Path(prepared["run_dir"])
    assert prepared["synthetic"] is True
    assert (run_dir / "code" / "signal_engine.py").is_file()
    config = json.loads((run_dir / "config.json").read_text())
    assert config["source"] == "auto"
    assert config["codes"] == ["AAPL.US"]
    manifest = json.loads(Path(prepared["manifest"]).read_text())
    assert manifest["sources"] == ["synthetic"]
    entry = manifest["frames"]["AAPL.US"]
    csv_path = run_dir / "snapshot" / entry["path"]
    assert hashlib.sha256(csv_path.read_bytes()).hexdigest() == entry["sha256"]
    frame = pd.read_csv(csv_path, index_col=0, parse_dates=True)
    assert len(frame) == 120


def test_run_smoke_backtest_wraps_backtest_tool(tmp_path: Path, monkeypatch):
    import src.tools.backtest_tool as backtest_tool

    monkeypatch.setattr(
        backtest_tool,
        "run_backtest",
        lambda run_dir, roots: json.dumps(
            {"status": "ok", "metrics": {"sharpe": 0.5, "trade_count": 3}}
        ),
    )
    result = run_smoke_backtest(PINE_ID, tmp_path, bars=60, seed=2)
    assert result["ok"] is True
    assert result["synthetic"] is True
    assert result["metrics"]["trade_count"] == 3
    assert Path(result["run_dir"]).is_dir()


def test_run_smoke_backtest_rejects_run_root_outside_roots(tmp_path: Path):
    roots = FileRoots(
        reads="",
        writes="",
        runs=str(tmp_path / "allowed"),
        runtime_root=tmp_path / "runtime",
        swarm_runs_root=tmp_path / "swarm",
        home=tmp_path / "home",
        cwd=tmp_path / "cwd",
    )
    outside = tmp_path / "outside"
    with pytest.raises(ValueError, match="outside allowed run roots"):
        run_smoke_backtest(PINE_ID, outside, bars=60, seed=2, roots=roots)
    assert not outside.exists()
