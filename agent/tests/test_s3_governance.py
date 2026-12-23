"""Regression tests for S3 governance findings (ledger archives/locking, manifest diff)."""

from __future__ import annotations

import dataclasses
import hashlib
import json
import os
import threading
import time
from pathlib import Path

import pytest

from src.governance import ledger as ledger_mod
from src.governance.ledger import (
    EXPORT_FORMAT,
    LedgerCorruptionError,
    append_record,
    build_export,
    export_chain_to_file,
    rotate_if_needed,
    verify_chain,
    verify_chain_with_archives,
    verify_export,
)
from src.governance.manifest import build_run_manifest, diff_manifests
from tests.module_os_helpers import patch_module_os


# ---------------------------------------------------------------------------
# M26 — append_record verifies sealed archive segments
# ---------------------------------------------------------------------------


def _append_n(path: Path, count: int, start: int = 0) -> list[dict]:
    return [append_record(path, {"n": start + i}) for i in range(count)]


def test_append_record_detects_tampered_archive_segment(tmp_path: Path) -> None:
    led = tmp_path / "audit_chain.jsonl"
    _append_n(led, 5)
    first = rotate_if_needed(led, max_bytes=1)
    assert first is not None
    _append_n(led, 5, start=5)
    second = rotate_if_needed(led, max_bytes=1)
    assert second is not None
    append_record(led, {"n": 10})

    lines = first.read_text(encoding="utf-8").splitlines()
    record = json.loads(lines[0])
    record["n"] = 999
    lines[0] = json.dumps(record, ensure_ascii=False)
    first.write_text("\n".join(lines) + "\n", encoding="utf-8")

    with pytest.raises(LedgerCorruptionError) as excinfo:
        append_record(led, {"n": 11})
    assert excinfo.value.chain_break.reason == "record_hash_mismatch"


def test_append_record_detects_deleted_earlier_archive_segment(tmp_path: Path) -> None:
    led = tmp_path / "audit_chain.jsonl"
    _append_n(led, 5)
    first = rotate_if_needed(led, max_bytes=1)
    assert first is not None
    _append_n(led, 5, start=5)
    second = rotate_if_needed(led, max_bytes=1)
    assert second is not None
    append_record(led, {"n": 10})

    first.unlink()

    with pytest.raises(LedgerCorruptionError) as excinfo:
        append_record(led, {"n": 11})
    assert excinfo.value.chain_break.reason == "seq_gap"


# ---------------------------------------------------------------------------
# M27 + K12-M5 — exports include archives and verify rotated chains
# ---------------------------------------------------------------------------


def test_build_export_includes_archive_segments_for_rotated_ledger(tmp_path: Path) -> None:
    led = tmp_path / "audit_chain.jsonl"
    _append_n(led, 5)
    archive = rotate_if_needed(led, max_bytes=1)
    assert archive is not None
    append_record(led, {"n": 5})

    whole = verify_chain_with_archives(led)
    assert whole.ok is True
    assert whole.record_count == 6

    export = build_export(led)
    assert export["record_count"] == 6
    assert export["verification"]["ok"] is True
    assert [record["seq"] for record in export["records"]] == [1, 2, 3, 4, 5, 6]

    # Offline verification: the export alone is enough.
    archive.unlink()
    led.unlink()
    result = verify_export(export)
    assert result.ok is True
    assert result.record_count == 6


def _resign_export(export: dict) -> dict:
    envelope = {
        "format": export["format"],
        "source_path": export["source_path"],
        "records": export["records"],
    }
    if "start_seq" in export:
        envelope["start_seq"] = export["start_seq"]
    if "start_prev_hash" in export:
        envelope["start_prev_hash"] = export["start_prev_hash"]
    body = json.dumps(envelope, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    export["export_hash"] = "sha256:" + hashlib.sha256(body.encode("utf-8")).hexdigest()
    return export


def test_verify_export_threads_start_seq_and_prev_hash(tmp_path: Path) -> None:
    led = tmp_path / "audit_chain.jsonl"
    _append_n(led, 6)
    full = build_export(led)
    tail_export = _resign_export(
        {
            "format": EXPORT_FORMAT,
            "source_path": str(led),
            "record_count": 1,
            "records": full["records"][-1:],
            "verification": full["verification"],
        }
    )

    # Without the continuation point the tail looks like a seq_gap.
    assert verify_export(tail_export).first_break.reason == "seq_gap"

    result = verify_export(
        tail_export,
        start_seq=6,
        start_prev_hash=full["records"][-2]["record_hash"],
    )
    assert result.ok is True
    assert result.record_count == 1


# ---------------------------------------------------------------------------
# M28 — corrupt content returns structured breaks instead of crashing
# ---------------------------------------------------------------------------


def test_verify_chain_reports_invalid_utf8_as_structured_break(tmp_path: Path) -> None:
    path = tmp_path / "chain.jsonl"
    append_record(path, {"n": 1})
    with path.open("ab") as handle:
        handle.write(b"\xff\xfe\n")

    result = verify_chain(path)
    assert result.ok is False
    assert result.first_break is not None
    assert result.first_break.index == 1
    assert result.first_break.reason == "malformed_json"


def test_verify_chain_reports_non_dict_json_as_structured_break(tmp_path: Path) -> None:
    path = tmp_path / "chain.jsonl"
    path.write_bytes(b"[1, 2, 3]\n")

    result = verify_chain(path)
    assert result.ok is False
    assert result.first_break is not None
    assert result.first_break.index == 0
    assert result.first_break.reason == "malformed_json"


def test_append_record_reports_corrupt_content_as_ledger_corruption(tmp_path: Path) -> None:
    path = tmp_path / "chain.jsonl"
    append_record(path, {"n": 1})
    with path.open("ab") as handle:
        handle.write(b"\xff\xfe\n")

    with pytest.raises(LedgerCorruptionError) as excinfo:
        append_record(path, {"n": 2})
    assert excinfo.value.chain_break.reason == "malformed_json"

    path.write_bytes(b"[1, 2, 3]\n")
    with pytest.raises(LedgerCorruptionError) as excinfo:
        append_record(path, {"n": 2})
    assert excinfo.value.chain_break.reason == "malformed_json"


def test_verify_chain_with_archives_reports_invalid_utf8_in_archive(tmp_path: Path) -> None:
    led = tmp_path / "audit_chain.jsonl"
    _append_n(led, 2)
    archive = rotate_if_needed(led, max_bytes=1)
    assert archive is not None
    append_record(led, {"n": 2})
    with archive.open("ab") as handle:
        handle.write(b"\xff\xfe\n")

    result = verify_chain_with_archives(led)
    assert result.ok is False
    assert result.first_break is not None
    assert result.first_break.reason == "malformed_json"


def test_verify_export_reports_non_dict_record_as_structured_break(tmp_path: Path) -> None:
    led = tmp_path / "audit_chain.jsonl"
    append_record(led, {"n": 1})
    export = build_export(led)
    export["records"] = [[1, 2, 3]]
    _resign_export(export)

    result = verify_export(export)
    assert result.ok is False
    assert result.first_break is not None
    assert result.first_break.reason == "malformed_json"


# ---------------------------------------------------------------------------
# M29 + K12-M4 — rotation takes the ledger lock and append re-opens
# ---------------------------------------------------------------------------


def test_rotate_if_needed_waits_for_append_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    led = tmp_path / "audit_chain.jsonl"
    _append_n(led, 5)

    real_archive_segments = ledger_mod.archive_segments
    append_in_archive_lookup = threading.Event()
    rotation_done = threading.Event()
    calls = {"count": 0}
    calls_lock = threading.Lock()

    def slow_archive_segments(path: Path) -> list[Path]:
        with calls_lock:
            calls["count"] += 1
            first_call = calls["count"] == 1
        if first_call:
            append_in_archive_lookup.set()
            # Before the fix rotation does not wait for the append's lock and
            # completes here; after the fix it blocks on the lock and this
            # wait times out, letting the append finish first.
            rotation_done.wait(timeout=0.3)
        return real_archive_segments(path)

    monkeypatch.setattr(ledger_mod, "archive_segments", slow_archive_segments)

    results: dict[str, object] = {}

    def do_append() -> None:
        try:
            results["record"] = append_record(led, {"n": 5})
        except Exception as exc:  # pragma: no cover - failure path
            results["append_error"] = exc

    def do_rotate() -> None:
        append_in_archive_lookup.wait(timeout=2.0)
        try:
            results["archive"] = rotate_if_needed(led, max_bytes=1)
        except Exception as exc:  # pragma: no cover - failure path
            results["rotate_error"] = exc
        finally:
            rotation_done.set()

    append_thread = threading.Thread(target=do_append)
    rotate_thread = threading.Thread(target=do_rotate)
    append_thread.start()
    rotate_thread.start()
    append_thread.join(timeout=5.0)
    rotate_thread.join(timeout=5.0)

    assert "append_error" not in results, results.get("append_error")
    assert "rotate_error" not in results, results.get("rotate_error")
    assert results["record"]["seq"] == 6  # type: ignore[index]
    assert results["archive"] is not None
    whole = verify_chain_with_archives(led)
    assert whole.ok is True
    assert whole.record_count == 6


def test_append_reopens_active_file_after_rotation_unlinks_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    led = tmp_path / "audit_chain.jsonl"
    _append_n(led, 5)

    real_link = os.link
    rotation_at_link = threading.Event()
    release_rotation = threading.Event()

    def paused_link(source, destination) -> None:
        rotation_at_link.set()
        assert release_rotation.wait(timeout=2.0)
        real_link(source, destination)

    patch_module_os(monkeypatch, ledger_mod, link=paused_link)

    results: dict[str, object] = {}

    def do_rotate() -> None:
        try:
            results["archive"] = rotate_if_needed(led, max_bytes=1)
        except Exception as exc:  # pragma: no cover - failure path
            results["rotate_error"] = exc

    def do_append() -> None:
        try:
            results["record"] = append_record(led, {"n": 5})
        except Exception as exc:  # pragma: no cover - failure path
            results["append_error"] = exc

    rotate_thread = threading.Thread(target=do_rotate)
    rotate_thread.start()
    assert rotation_at_link.wait(timeout=2.0)

    append_thread = threading.Thread(target=do_append)
    append_thread.start()
    time.sleep(0.1)
    release_rotation.set()

    rotate_thread.join(timeout=5.0)
    append_thread.join(timeout=5.0)

    assert "rotate_error" not in results, results.get("rotate_error")
    assert "append_error" not in results, results.get("append_error")
    assert results["record"]["seq"] == 6  # type: ignore[index]
    assert led.exists()
    active = [
        json.loads(line) for line in led.read_text(encoding="utf-8").splitlines() if line.strip()
    ]
    assert [record["seq"] for record in active] == [6]
    archive = results["archive"]
    assert isinstance(archive, Path)
    sealed = [
        json.loads(line) for line in archive.read_text(encoding="utf-8").splitlines() if line.strip()
    ]
    assert [record["seq"] for record in sealed] == [1, 2, 3, 4, 5]
    whole = verify_chain_with_archives(led)
    assert whole.ok is True
    assert whole.record_count == 6


def test_rotation_on_windows_truncates_active_in_place(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    led = tmp_path / "audit_chain.jsonl"
    _append_n(led, 5)
    monkeypatch.setattr(ledger_mod, "_IS_WINDOWS", True)

    archive = rotate_if_needed(led, max_bytes=1)

    assert archive is not None
    assert archive.exists()
    assert led.exists()
    assert led.read_text(encoding="utf-8") == ""
    sealed = [
        json.loads(line) for line in archive.read_text(encoding="utf-8").splitlines() if line.strip()
    ]
    assert [record["seq"] for record in sealed] == [1, 2, 3, 4, 5]
    record = append_record(led, {"n": 5})
    assert record["seq"] == 6
    whole = verify_chain_with_archives(led)
    assert whole.ok is True
    assert whole.record_count == 6


def test_rotation_cleans_up_archive_when_unlink_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    led = tmp_path / "audit_chain.jsonl"
    _append_n(led, 3)
    real_unlink = os.unlink

    def fail_active_unlink(target) -> None:
        if Path(target) == led:
            raise PermissionError("active ledger is in use")
        real_unlink(target)

    patch_module_os(monkeypatch, ledger_mod, unlink=fail_active_unlink)

    with pytest.raises(PermissionError):
        rotate_if_needed(led, max_bytes=1)

    assert led.exists()
    assert list(tmp_path.iterdir()) == [led]
    assert verify_chain_with_archives(led).ok is True


# ---------------------------------------------------------------------------
# M30 — append repairs a missing trailing newline
# ---------------------------------------------------------------------------


def test_append_record_repairs_missing_trailing_newline(tmp_path: Path) -> None:
    path = tmp_path / "chain.jsonl"
    _append_n(path, 2)
    path.write_bytes(path.read_bytes().rstrip(b"\n"))

    record = append_record(path, {"n": 2})
    assert record["seq"] == 3

    result = verify_chain(path)
    assert result.ok is True
    assert result.record_count == 3
    records = [
        json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()
    ]
    assert [item["seq"] for item in records] == [1, 2, 3]


# ---------------------------------------------------------------------------
# L20 — verify_export accepts a string file path
# ---------------------------------------------------------------------------


def test_verify_export_accepts_string_file_path(tmp_path: Path) -> None:
    path = tmp_path / "chain.jsonl"
    _append_n(path, 3)
    dest = tmp_path / "export.json"
    export_chain_to_file(path, dest)

    result = verify_export(str(dest))
    assert result.ok is True
    assert result.record_count == 3

    # A JSON string is still accepted.
    result_from_json = verify_export(dest.read_text(encoding="utf-8"))
    assert result_from_json.ok is True


# ---------------------------------------------------------------------------
# M31 — ManifestDiff.unchanged includes manifest_hash and tools_hash
# ---------------------------------------------------------------------------


def _manifest_kwargs() -> dict:
    return dict(
        run_id="run-1",
        timestamp="2026-08-06T00:00:00.000+00:00",
        system_prompt="You are a trading research agent.",
        skills={"tushare": "tushare skill body v1"},
        tool_names=["get_market_data", "backtest"],
        package_versions={"numpy": "2.4.4"},
        extra={"provider": "openrouter"},
    )


def test_manifest_diff_unchanged_considers_manifest_hash() -> None:
    baseline = build_run_manifest(**_manifest_kwargs())
    tampered = dataclasses.replace(baseline, manifest_hash="sha256:" + "0" * 64)

    diff = diff_manifests(baseline, tampered)
    assert diff.manifest_hash_changed is True
    assert diff.unchanged is False


def test_manifest_diff_unchanged_considers_tools_hash() -> None:
    baseline = build_run_manifest(**_manifest_kwargs())
    tampered = dataclasses.replace(
        baseline,
        tools=dataclasses.replace(baseline.tools, tools_hash="sha256:" + "0" * 64),
    )

    diff = diff_manifests(baseline, tampered)
    assert diff.unchanged is False
    assert diff.tools_hash_changed is True
