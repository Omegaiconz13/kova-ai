"""Regression tests for the S3 projects evidence/import/coverage findings."""

from __future__ import annotations

import json
import sqlite3
from datetime import date
from pathlib import Path

import pytest

from src.projects import evidence_harness as harness
from src.projects import evidence_models as models
from src.projects import importer as importer_module
from src.projects import shared
from src.projects.catalog import StrategyCatalog
from src.projects.evidence_refresh import refresh_evidence, validate_refresh_entries
from src.projects.evidence_store import EvidenceStore
from src.projects.files import read_jsonl
from src.projects.financial_facts import validate_financial_facts
from src.projects.importer import LegacySources
from src.tools.path_utils import FileRoots
from tests.projects.test_evidence_harness import (
    _compute_with_fixture_windows,
    _write_run_fixture,
    _write_run_fixture_with_benchmark_gap,
    _write_run_state,
)


def _file_roots(tmp_path: Path) -> FileRoots:
    return FileRoots(
        reads="",
        writes="",
        runs="",
        runtime_root=tmp_path,
        swarm_runs_root=tmp_path / "swarm",
        home=tmp_path,
        cwd=tmp_path,
    )


def _valid_row(**overrides):
    fields = dict(
        strategy_id="alpha_zoo:ok",
        regime="bear_market",
        trades_in_regime=12,
        date_ranges=("2020-01 to 2021-12",),
        evidence_stage="backtest",
        provenance="/runs/ok",
    )
    fields.update(overrides)
    return models.EvidenceRow(**fields)


class TestEvidenceStoreCorruptRows:
    def test_corrupt_rows_are_skipped_not_fatal(self, tmp_path, caplog):
        store = EvidenceStore(tmp_path / "evidence.db")
        store.upsert_rows([_valid_row()])
        insert = (
            "INSERT INTO strategy_regime_evidence ("
            "strategy_id, regime, trades_in_regime, date_ranges, cost_sensitive, "
            "evidence_quality, warnings, last_verified, evidence_stage, provenance"
            ") VALUES (?, ?, ?, ?, 0, 'adequate', '[]', '', ?, ?)"
        )
        with sqlite3.connect(store.db_path) as conn:
            conn.execute(
                insert,
                ("bad-json", "bear_market", 12, "{not json", "backtest", "/runs/x"),
            )
            conn.execute(
                insert,
                ("bad-int", "bear_market", "not-an-int", "[]", "backtest", "/runs/x"),
            )
            conn.execute(
                insert,
                ("bad-provenance", "bear_market", 12, "[]", "backtest", ""),
            )
            conn.execute(
                insert,
                ("bad-shape", "bear_market", 12, "null", "backtest", "/runs/x"),
            )
            conn.commit()
        with caplog.at_level("WARNING"):
            rows = store.get_rows()
        assert [(r.strategy_id, r.regime) for r in rows] == [
            ("alpha_zoo:ok", "bear_market")
        ]
        assert any("skipping" in record.message for record in caplog.records)


class TestReadJsonlTornUtf8:
    def test_torn_utf8_line_is_skipped(self, tmp_path):
        path = tmp_path / "records.jsonl"
        path.write_bytes(b'{"n": 1}\n{"n": 2, "s": "\xe2\x82\n{"n": 3}\n')
        assert read_jsonl(path) == [{"n": 1}, {"n": 3}]

    def test_torn_utf8_at_eof_keeps_prior_records(self, tmp_path):
        path = tmp_path / "records.jsonl"
        path.write_bytes(b'{"n": 1}\n{"n": 2, "s": "\xe2\x82')
        assert read_jsonl(path) == [{"n": 1}]


class TestImportRetryAfterErrors:
    def test_failed_import_is_retried_on_next_open(self, tmp_path, monkeypatch):
        home = tmp_path / "home"
        home.mkdir()
        monkeypatch.setenv("VIBE_TRADING_HOME", str(home))
        hyp_path = tmp_path / "hypotheses.json"
        hyp_path.write_text("{not json", encoding="utf-8")
        monkeypatch.setattr(
            importer_module,
            "discover_sources",
            lambda: LegacySources(hypotheses=[hyp_path]),
        )
        shared.reset()
        try:
            store = shared.get_store()
            report_path = store.root / "_import" / "report.json"
            report = json.loads(report_path.read_text(encoding="utf-8"))
            assert report["errors"]
            assert report.get("complete") is False
            assert store.list_ideas() == []

            hyp_path.write_text(
                json.dumps(
                    [
                        {
                            "hypothesis_id": "hyp_1",
                            "title": "Recovered",
                            "thesis": "Retry works.",
                            "status": "exploring",
                        }
                    ]
                ),
                encoding="utf-8",
            )
            shared.reset()
            retried = shared.get_store()
            assert [idea.title for idea in retried.list_ideas()] == ["Recovered"]
            report = json.loads(report_path.read_text(encoding="utf-8"))
            assert report["complete"] is True
            assert report["errors"] == []
        finally:
            shared.reset()


class TestRefreshAllSkippedPreservesCache:
    def test_zero_trade_run_does_not_wipe_seeded_cache(self, tmp_path):
        roots = _file_roots(tmp_path)
        run_dir = _write_run_fixture(tmp_path / "runs")
        _write_run_state(run_dir, trade_count=0)
        store = EvidenceStore(tmp_path / "evidence.db")
        store.upsert_rows([_valid_row(strategy_id="alpha_zoo:prior")])

        result = refresh_evidence(
            roots=roots,
            runs=[{"strategy_id": "alpha_zoo:zero", "run_dir": str(run_dir)}],
            scope="all",
            evidence_store=store,
        )

        assert result["status"] == "ok"
        assert result["applied"] is False
        assert result["rows"] == 0
        assert result["skipped"]
        assert store.row_count() == 1
        assert [row.strategy_id for row in store.get_rows()] == ["alpha_zoo:prior"]


class TestRefreshEmptyOptIn:
    def test_successful_refresh_reports_applied(self, tmp_path):
        roots = _file_roots(tmp_path)
        run_dir = _write_run_fixture(tmp_path / "runs")
        store = EvidenceStore(tmp_path / "evidence.db")

        result = refresh_evidence(
            roots=roots,
            runs=[{"strategy_id": "alpha_zoo:ok", "run_dir": str(run_dir)}],
            scope="all",
            evidence_store=store,
        )

        assert result["status"] == "ok"
        assert result["applied"] is True
        assert result["rows"] > 0

    def test_empty_refresh_defaults_to_no_clear(self, tmp_path):
        roots = _file_roots(tmp_path)
        store = EvidenceStore(tmp_path / "evidence.db")
        store.upsert_rows([_valid_row(strategy_id="alpha_zoo:prior")])

        result = refresh_evidence(
            roots=roots,
            runs=[],
            scope="all",
            evidence_store=store,
        )

        assert result["status"] == "ok"
        assert result["applied"] is False
        assert result["rows"] == 0
        assert result["skipped"] == []
        assert store.row_count() == 1

    def test_allow_empty_clears_the_cache(self, tmp_path):
        roots = _file_roots(tmp_path)
        store = EvidenceStore(tmp_path / "evidence.db")
        store.upsert_rows([_valid_row(strategy_id="alpha_zoo:prior")])

        result = refresh_evidence(
            roots=roots,
            runs=[],
            scope="all",
            allow_empty=True,
            evidence_store=store,
        )

        assert result["status"] == "ok"
        assert result["applied"] is True
        assert result["runs"] == 0
        assert result["rows"] == 0
        assert store.row_count() == 0

    def test_allow_empty_with_all_invalid_entries_clears_and_reports_skips(
        self, tmp_path
    ):
        roots = _file_roots(tmp_path)
        store = EvidenceStore(tmp_path / "evidence.db")
        store.upsert_rows([_valid_row(strategy_id="alpha_zoo:prior")])

        result = refresh_evidence(
            roots=roots,
            runs=[{"strategy_id": "", "run_dir": str(tmp_path / "runs" / "gone")}],
            scope="all",
            allow_empty=True,
            evidence_store=store,
        )

        assert result["status"] == "ok"
        assert result["applied"] is True
        assert result["runs"] == 1
        assert result["rows"] == 0
        assert result["skipped"]
        assert store.row_count() == 0

    def test_allow_empty_scope_strategies_leaves_other_rows_intact(self, tmp_path):
        roots = _file_roots(tmp_path)
        store = EvidenceStore(tmp_path / "evidence.db")
        store.upsert_rows([_valid_row(strategy_id="alpha_zoo:prior")])

        result = refresh_evidence(
            roots=roots,
            runs=[],
            scope="strategies",
            allow_empty=True,
            evidence_store=store,
        )

        assert result["status"] == "ok"
        assert result["applied"] is False
        assert result["rows"] == 0
        assert store.row_count() == 1

    def test_allow_empty_rejects_non_boolean(self, tmp_path):
        roots = _file_roots(tmp_path)
        store = EvidenceStore(tmp_path / "evidence.db")

        with pytest.raises(ValueError, match="allow_empty must be a boolean"):
            refresh_evidence(
                roots=roots,
                runs=[],
                allow_empty="yes",  # type: ignore[arg-type]
                evidence_store=store,
            )


class TestCatalogQualityValidation:
    @pytest.mark.parametrize("bad", [[], {}, set()])
    def test_unhashable_min_evidence_quality_returns_error(self, tmp_path, bad):
        store = EvidenceStore(tmp_path / "evidence.db")
        facade = StrategyCatalog(evidence_store=store)
        payload = facade.query_strategies(min_evidence_quality=bad)
        assert payload["status"] == "error"
        assert "min_evidence_quality" in payload["error"]


class TestRefreshNulRunDir:
    def test_nul_run_dir_is_skipped_with_reason(self, tmp_path):
        roots = _file_roots(tmp_path)
        specs, skipped = validate_refresh_entries(
            [{"strategy_id": "alpha_zoo:nul", "run_dir": "bad\x00path"}], roots=roots
        )
        assert specs == []
        assert len(skipped) == 1
        assert "could not be resolved" in skipped[0]["reason"]

    def test_refresh_with_nul_run_dir_returns_structured_skip(self, tmp_path):
        roots = _file_roots(tmp_path)
        store = EvidenceStore(tmp_path / "evidence.db")
        result = refresh_evidence(
            roots=roots,
            runs=[{"strategy_id": "alpha_zoo:nul", "run_dir": "bad\x00path"}],
            evidence_store=store,
        )
        assert result["status"] == "ok"
        assert result["rows"] == 0
        assert len(result["skipped"]) == 1
        assert "could not be resolved" in result["skipped"][0]["reason"]


class TestYearZeroMonthParsing:
    def test_year_zero_is_rejected_cleanly(self):
        assert models._parse_month_first("0000-01") is None
        assert models.coverage_days_from_ranges(["0000-01 to 0000-12"]) == 0
        assert models.evidence_window_end(["0000-01 to 0000-12"]) is None
        assert (
            models.evidence_age_days(["0000-01 to 0000-12"], date(2026, 1, 1)) is None
        )
        assert (
            models.classify_decay(["0000-01 to 0000-12"], date(2026, 1, 1))
            == models.DECAY_STALE
        )
        assert (
            models.coverage_days_from_ranges(
                ["0000-01 to 0000-12", "2020-01 to 2020-12"]
            )
            == 365
        )


class TestFinancialFactsHugeInt:
    @pytest.mark.parametrize("value", [10**400, -(10**400)])
    def test_huge_int_value_is_rejected_as_value_error(self, value):
        document = {
            "schema_version": "financial-facts/v1",
            "subject": "Example",
            "sources": [{"id": "filing", "url": "https://example.org/filing"}],
            "facts": [
                {
                    "metric": "revenue",
                    "period_kind": "duration",
                    "period_start": "2025-01-01",
                    "period_end": "2025-12-31",
                    "scope": "consolidated",
                    "definition": "Revenue",
                    "verification_status": "verified",
                    "value": value,
                    "currency": "USD",
                    "unit": "millions",
                    "source_id": "filing",
                    "source_section": "Income statement",
                }
            ],
        }
        with pytest.raises(ValueError, match="finite numeric"):
            validate_financial_facts(document)


class TestRegimePositiveCurrentAnchor:
    def test_nonpositive_current_benchmark_is_structural(self):
        benchmarks = [100.0] * 5 + [0.0]
        assert (
            harness._regime_for_bar(5, benchmarks, 5, -0.10, 0.15) == "structural"
        )
        benchmarks = [100.0] * 5 + [-1.0]
        assert (
            harness._regime_for_bar(5, benchmarks, 5, -0.10, 0.15) == "structural"
        )
        assert (
            harness._label_regimes(benchmarks, 5, -0.10, 0.15)[-1] == "structural"
        )


class TestCoverageDaysUnion:
    def test_disjoint_windows_do_not_count_gap_days(self):
        assert (
            models.coverage_days_from_ranges(
                ["2021-01 to 2021-12", "2024-01 to 2024-12"]
            )
            == 729
        )
        assert models.classify_quality(10, 729) == models.QUALITY_MARGINAL
        assert (
            models.coverage_days_from_ranges(
                ["2018-01 to 2018-12", "2022-01 to 2022-12"]
            )
            == 728
        )

    def test_overlapping_and_adjacent_ranges_are_merged(self):
        assert models.coverage_days_from_ranges(
            ["2020-01 to 2020-12", "2020-06 to 2021-06"]
        ) == (date(2021, 6, 30) - date(2020, 1, 1)).days
        assert models.coverage_days_from_ranges(
            ["2020-01 to 2020-06", "2020-07 to 2020-12"]
        ) == models.coverage_days_from_ranges(["2020-01 to 2020-12"])
        assert models.coverage_days_from_ranges(["2024-01 to 2020-01"]) == 0


class TestExcessAlignedBars:
    def test_anchor_gap_does_not_compare_mismatched_windows(self, tmp_path):
        run_dir = _write_run_fixture_with_benchmark_gap(tmp_path, gap_index=7)
        rows = _compute_with_fixture_windows(run_dir)
        by_regime = {row.regime: row for row in rows}
        bear = by_regime["bear_market"]
        assert bear.benchmark_in_regime is not None
        assert bear.excess_in_regime is None

    def test_complete_benchmark_keeps_excess_identity(self, tmp_path):
        run_dir = _write_run_fixture(tmp_path)
        rows = _compute_with_fixture_windows(run_dir)
        assert rows
        for row in rows:
            if row.benchmark_in_regime is not None:
                assert row.excess_in_regime == pytest.approx(
                    row.return_in_regime - row.benchmark_in_regime
                )
