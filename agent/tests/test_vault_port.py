"""Port orchestration and coverage summary tests."""

from __future__ import annotations

from pathlib import Path

from src.vault.catalog import load_coverage
from src.vault.port import port_all, port_record, summarize

PINE_OK = """//@version=5
strategy("MA Cross")
fast = ta.sma(close, 5)
slow = ta.sma(close, 20)
if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("Long")
"""

PINE_HTF = """//@version=5
strategy("HTF")
htf = request.security(syminfo.tickerid, "D", close)
if close > htf
    strategy.entry("Long", strategy.long)
"""

JS_MA = """function main() {
    var records = exchange.GetRecords();
    var ma = TA.MA(records, 20);
    var last = records[records.length - 1];
    if (last.Close > ma[ma.length - 1]) exchange.Buy(ticker.Last, 1);
    if (last.Close < ma[ma.length - 1]) exchange.Sell(ticker.Last, 1);
}
"""


def _record(strategy_id: str, language: str, source: str) -> dict:
    return {
        "id": strategy_id,
        "slug": strategy_id,
        "name": strategy_id,
        "author": "tester",
        "language": language,
        "source": source,
        "detail_url": "",
        "arguments": [],
    }


def test_port_record_classifies_pine_fmz_and_not_portable():
    ok = port_record(_record("pine-ok", "PineScript", PINE_OK), vault_commit="abc")
    assert ok["status"] == "translated"
    assert ok["template"] == "pine"
    assert ok["engine_hash"] and ok["engine_lines"] > 5

    htf = port_record(_record("pine-htf", "PineScript", PINE_HTF), vault_commit="abc")
    assert htf["status"] == "unsupported"
    assert htf["reason_code"] == "multi_timeframe_security"

    fmz = port_record(_record("js-ma", "javascript", JS_MA), vault_commit="abc")
    assert fmz["status"] == "translated"
    assert fmz["template"] == "ma_trend"

    ml = port_record(_record("ml", "MyLanguage", ""), vault_commit="abc")
    assert ml["status"] == "not_portable"
    assert ml["reason_code"] == "mylanguage_proprietary"


def test_port_all_writes_coverage_and_emits_engines(tmp_path: Path):
    catalog = {
        "vault": {"commit": "abc"},
        "strategies": [
            _record("pine-ok", "PineScript", PINE_OK),
            _record("pine-htf", "PineScript", PINE_HTF),
            _record("js-ma", "javascript", JS_MA),
            _record("ml", "MyLanguage", ""),
        ],
    }
    out = tmp_path / "coverage.json.gz"
    emit = tmp_path / "engines"
    rows, summary = port_all(catalog, out, emit_dir=emit)
    assert len(rows) == 4
    assert summary["total"] == 4
    assert summary["status_counts"] == {"not_portable": 1, "translated": 2, "unsupported": 1}
    assert summary["reason_counts"] == {"mylanguage_proprietary": 1, "multi_timeframe_security": 1}
    assert summary["template_counts"] == {"ma_trend": 1, "pine": 1}
    assert (emit / "pine-ok" / "signal_engine.py").is_file()
    assert (emit / "js-ma" / "signal_engine.py").is_file()
    assert not (emit / "pine-htf").exists()
    coverage = load_coverage(out)
    assert coverage["summary"]["total"] == 4
    assert coverage["results"]["pine-ok"]["status"] == "translated"


def test_summarize_counts_by_language():
    rows = [
        {"id": "a", "language": "PineScript", "status": "translated", "template": "pine"},
        {"id": "b", "language": "PineScript", "status": "unsupported", "reason_code": "parse_error"},
        {"id": "c", "language": "javascript", "status": "not_portable", "reason_code": "fmz_grid"},
    ]
    summary = summarize(rows, vault_commit="abc")
    assert summary["language_status"]["PineScript"] == {"translated": 1, "unsupported": 1}
    assert summary["reason_by_language"]["javascript"] == {"fmz_grid": 1}
