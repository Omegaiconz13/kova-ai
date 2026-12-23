"""Regression coverage for S3 personal study, store, learner and comparison fixes."""

from datetime import UTC, date, datetime
import json
import logging
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest


def test_journal_tolerates_blank_fee_cells_and_skipped_corporate_actions(tmp_path, caplog):
    from src.personal.study import journal

    ths = tmp_path / "ths.csv"
    ths.write_text(
        "成交时间,证券代码,证券名称,操作,成交数量,成交价格,成交金额,手续费,印花税,过户费\n"
        "2026-01-02 09:35:00,600519,贵州茅台,买入,100,1700,170000,5,,0.1\n"
        "2026-01-08 10:00:00,600519,贵州茅台,卖出,100,1800,180000,5,180,\n"
        "2026-01-10 09:00:00,600519,贵州茅台,红股入账,10,,,0,0,0\n",
        encoding="utf-8",
    )
    with caplog.at_level(logging.WARNING, logger="src.personal.study"):
        records = journal(ths)
    assert [r["side"] for r in records] == ["buy", "sell"]
    assert [r["fee"] for r in records] == ["5.1", "185.0"]
    assert any("1 unmapped" in record.message for record in caplog.records)

    em = tmp_path / "em.csv"
    em.write_text(
        "成交日期,成交时间,股票代码,股票名称,买卖标志,成交数量,成交均价,成交金额,佣金,印花税\n"
        "20260102,09:35:00,600519,贵州茅台,B,100,1700,170000,5,\n"
        "20260108,10:00:00,600519,贵州茅台,S,100,1800,180000,5,180\n"
        "20260110,09:00:00,600519,贵州茅台,红股入账,10,,,0,0\n",
        encoding="utf-8",
    )
    records = journal(em)
    assert [r["side"] for r in records] == ["buy", "sell"]
    assert [r["fee"] for r in records] == ["5.0", "185.0"]

    invalid = tmp_path / "invalid.csv"
    invalid.write_text("datetime,symbol,side,qty,price,fee\n2025-12-31,AAPL,buy,1,123,unknown\n")
    with pytest.raises(ValueError, match="explicit_fees_required"):
        journal(invalid)


def test_publish_is_atomic_and_retryable(tmp_path, monkeypatch):
    from src.personal.store import _publish

    monkeypatch.setenv("VIBE_TRADING_HOME", str(tmp_path))
    dates = pd.DatetimeIndex(["2025-12-30", "2025-12-31"])
    study = SimpleNamespace(
        benchmark="SPY.US",
        frames={"SPY.US": pd.DataFrame({"close": [100.0, 101.0]}, index=dates)},
        dates=dates,
        ledger={"2025-12-31": {"nav": 100000.0}},
    )
    report = {"accepted": True, "model": {"universe": {"AAPL.US": "2025-01-01"}, "benchmark": "SPY.US"}}

    original_open = Path.open

    def fail_signal(self, mode="r", *args, **kwargs):
        if self.name == "signal_engine.py" and ("x" in mode or "w" in mode):
            raise OSError("simulated crash")
        return original_open(self, mode, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "open", fail_signal)
        with pytest.raises(OSError, match="simulated crash"):
            _publish(study, report, "v1")
    run_dir = tmp_path / "runs" / "personal-v1"
    assert not run_dir.exists()
    assert not list((tmp_path / "runs").glob(".personal-v1.*"))

    assert _publish(study, report, "v1") == "personal-v1"
    assert (run_dir / "config.json").is_file()
    assert (run_dir / "code" / "signal_engine.py").is_file()
    assert _publish(study, report, "v1") == "personal-v1"


def test_fetch_frames_allows_missing_final_bars():
    from src.paper.fees import decimal
    from src.paper.ledger import Ledger
    from src.paper.prices import Bar, Prices
    from src.personal.store import fetch_frames

    with Ledger.open(":memory:") as ledger:
        with ledger.transaction() as db:
            db.execute("INSERT INTO symbols VALUES(?,?,?,?,?)", ("SPY.US", "us", "USD", None, 1))
            db.execute("INSERT INTO symbols VALUES(?,?,?,?,?)", ("AAPL.US", "us", "USD", None, 0))

        class Fixture(Prices):
            def read(self, symbols, start, end, as_of, **kwargs):
                days = [d.date() for d in pd.bdate_range("2025-12-01", "2025-12-31")]
                spy = {
                    d: Bar(d, decimal(100), decimal(101), decimal(99), decimal(100), decimal(1000), "fixture")
                    for d in days
                }
                aapl = {
                    d: Bar(d, decimal(10), decimal(11), decimal(9), decimal(10), decimal(1000), "fixture")
                    for d in days
                    if d <= date(2025, 12, 15)
                }
                return {"SPY.US": spy, "AAPL.US": aapl}

        frames, instruments = fetch_frames(
            Fixture(ledger),
            {"SPY.US", "AAPL.US"},
            date(2025, 12, 1),
            date(2025, 12, 31),
            datetime(2025, 12, 31, 23, tzinfo=UTC),
        )
        assert frames["SPY.US"].index[-1].date() == date(2025, 12, 31)
        assert frames["AAPL.US"].index[-1].date() == date(2025, 12, 15)
        assert set(instruments) == {"SPY.US", "AAPL.US"}


def test_stop_calibration_uses_post_signal_window():
    from src.personal.learner import fit

    dates = pd.bdate_range("2024-01-01", periods=200)
    positives = list(range(10, 60, 5))
    index = pd.MultiIndex.from_tuples([(dates[i], "A") for i in range(80)])
    x = pd.DataFrame({"f": [1.0 if i in positives else 0.0 for i in range(80)]}, index=index)
    y = pd.Series([1 if i in positives else 0 for i in range(80)], index=index, dtype=int)
    close = np.full(200, 100.0)
    for i in positives:
        close[i] = 200.0
        close[i + 1] = 100.0
        close[i + 2] = 200.0
        close[i + 3] = 200.0
    ledger = {
        day.date().isoformat(): {
            "entries": [],
            "nav": 1000.0,
            "value": 500.0,
            "positions": {"A": {"qty": 1, "avg_cost": "100", "value": 500.0, "opened": "2024-01-01"}},
        }
        for day in dates[:80]
    }
    study = SimpleNamespace(
        dates=dates,
        x=x,
        y=y,
        spans=[("A", 0, 2)],
        signals={"A": pd.DataFrame({"close": close}, index=dates)},
        ledger=ledger,
        benchmark="B",
        universe={"A": "2024-01-01"},
        frames={},
        records=[],
        actions={},
        market="us",
    )
    model, _ = fit(study, len(dates))
    assert model["hold"] == 2
    assert model["stop"] == pytest.approx(0.0)


def test_compare_waits_for_common_marks_before_cashflow_break(monkeypatch):
    from src.paper.ledger import Ledger
    from src.personal import comparison

    now = datetime(2026, 1, 2, 23, tzinfo=UTC)
    daily = {
        "2025-12-31": {"nav": 1000.0, "flow": 0.0, "value": 0.0, "positions": {}, "entries": []},
        "2026-01-02": {"nav": 1100.0, "flow": 100.0, "value": 0.0, "positions": {}, "entries": []},
    }
    row = {"daily": json.dumps(daily), "through": "2026-01-02", "records": "[]"}
    monkeypatch.setattr(comparison, "get_study", lambda db, source_id, version=None: row)

    with Ledger.open(":memory:") as ledger:
        aid = ledger.create("shadow", "USD", "1000", now, request_id="shadow")
        with ledger.transaction() as db:
            db.execute(
                "INSERT INTO shadow_links VALUES(?,?,?,?,?,?,NULL,NULL)",
                (aid, "src", "v1", "2025-12-31", "2025-12-31", "v1"),
            )
            db.execute(
                "INSERT INTO shadow_flows(account_id,day,amount,applied) VALUES(?,?,?,0)",
                (aid, "2026-01-02", "100.00"),
            )
        report = comparison.compare(ledger, aid, sources=object())
        assert report["reason"] == "waiting_for_common_marks"
        assert report["curve"] == []

        with ledger.transaction() as db:
            db.execute(
                "INSERT INTO nav VALUES(?,?,?,?,?,?,?,?,?,?)",
                (aid, "2026-01-02", "1100", "1100", "0", "1", None, 0, 0, None),
            )
        report = comparison.compare(ledger, aid, sources=object())
        assert report["reason"] == "cashflow_break"
        assert report["curve"] == []


def test_inventory_includes_transfer_mark():
    from src.personal.comparison import _inventory

    model = {"universe": {"AAPL.US": "2025-01-01"}}
    history = {
        "2025-12-30": {"positions": {}, "transfers": {}},
        "2025-12-31": {
            "positions": {
                "AAPL.US": {"qty": 10, "avg_cost": "95", "value": 900.0, "opened": "2025-12-31"}
            },
            "transfers": {"AAPL.US": {"qty": 10, "mark": "100"}},
        },
    }
    assert _inventory(model, history, history["2025-12-31"]) == {
        "AAPL.US": {"age": 0, "high": 100.0}
    }


def test_readonly_store_accepts_relative_runtime_home(tmp_path, monkeypatch):
    from src.personal.store import store

    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("VIBE_TRADING_HOME", "relative-home")
    with store() as db:
        db.executescript("CREATE TABLE probe(value TEXT); INSERT INTO probe VALUES('ok');")
    with store(readonly=True) as db:
        assert db.execute("SELECT value FROM probe").fetchone()[0] == "ok"
