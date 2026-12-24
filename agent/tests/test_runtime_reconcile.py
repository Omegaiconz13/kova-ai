"""Tests for crash recovery + position reconciliation (SPEC §7.5 component 5).

Drives each delta class with fabricated broker snapshots (no live broker), and
asserts the load-bearing invariants:

* classification (matched / unknown_fill / orphan_order / mid_order_ambiguous),
* ``is_safe`` / ``requires_halt`` derive correctly from the deltas,
* NO write callable is ever invoked (reconcile only receives READ callables),
* atomic last-known-state persistence round-trips,
* an unsafe reconcile does NOT advance (overwrite) the durable state.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Mapping, Sequence

import pytest

import src.live.paths as paths
from tests.module_os_helpers import patch_module_os
from src.live.runtime.reconcile import (
    CorruptRuntimeState,
    DeltaKind,
    ReconcileReport,
    reconcile,
)


@pytest.fixture()
def live_runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Point the live runtime root at an isolated tmp dir (no real ~/.vibe-trading)."""
    monkeypatch.setattr(paths, "get_runtime_root", lambda: tmp_path)
    return tmp_path


def _readers(
    *,
    positions: Sequence[Mapping[str, Any]] = (),
    balance: Mapping[str, Any] | None = None,
    open_orders: Sequence[Mapping[str, Any]] = (),
):
    """Build the three injected READ callables from fabricated snapshots."""
    bal = dict(balance or {"cash_usd": 10_000.0})
    return (
        lambda: [dict(p) for p in positions],
        lambda: dict(bal),
        lambda: [dict(o) for o in open_orders],
    )


def _seed_state(
    broker: str,
    *,
    open_orders: Sequence[Mapping[str, Any]] = (),
    positions: Sequence[Mapping[str, Any]] = (),
    balance: Mapping[str, Any] | None = None,
) -> Path:
    """Write a durable last-known runtime_state.json for ``broker`` directly."""
    path = paths.broker_dir(broker) / "runtime_state.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "schema_version": 1,
        "broker": broker,
        "reconciled_at": "2026-05-29T00:00:00.000+00:00",
        "open_orders": [dict(o) for o in open_orders],
        "positions": [dict(p) for p in positions],
        "balance": dict(balance or {"cash_usd": 10_000.0}),
    }
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def _kinds(report: ReconcileReport) -> set[str]:
    return {d.kind for d in report.deltas}


# ---------------------------------------------------------------------------
# Cold start
# ---------------------------------------------------------------------------


def test_cold_start_is_safe_and_persists(live_runtime: Path) -> None:
    """First run (no prior state) is safe and writes a baseline."""
    rp, rb, ro = _readers(
        positions=[{"symbol": "NVDA", "qty": 3}],
        open_orders=[{"order_id": "o1", "status": "open"}],
    )
    report = reconcile("robinhood", rp, rb, ro)

    assert report.had_prior_state is False
    assert report.is_safe is True
    assert report.requires_halt is False
    assert report.state_persisted is True
    assert (paths.broker_dir("robinhood") / "runtime_state.json").is_file()


# ---------------------------------------------------------------------------
# matched
# ---------------------------------------------------------------------------


def test_matched_order_and_position(live_runtime: Path) -> None:
    """Recorded order still open + recorded position unchanged == all matched."""
    _seed_state(
        "robinhood",
        open_orders=[{"order_id": "o1", "status": "open", "client_order_id": "c-1"}],
        positions=[{"symbol": "NVDA", "qty": 3}],
    )
    rp, rb, ro = _readers(
        positions=[{"symbol": "NVDA", "qty": 3}],
        open_orders=[{"order_id": "o1", "status": "open"}],
    )
    report = reconcile("robinhood", rp, rb, ro)

    assert _kinds(report) == {DeltaKind.MATCHED}
    assert report.is_safe is True
    assert report.requires_halt is False
    assert report.had_prior_state is True
    assert "c-1" in report.recorded_client_order_ids


# ---------------------------------------------------------------------------
# unknown_fill  (broker shows a position we never recorded)
# ---------------------------------------------------------------------------


def test_unknown_fill_forces_halt(live_runtime: Path) -> None:
    """A broker position with no recorded counterpart is an unknown_fill -> halt."""
    _seed_state("robinhood", positions=[])
    rp, rb, ro = _readers(positions=[{"symbol": "TSLA", "qty": 10}])
    report = reconcile("robinhood", rp, rb, ro)

    assert DeltaKind.UNKNOWN_FILL in _kinds(report)
    assert report.requires_halt is True
    assert report.is_safe is False


def test_unknown_fill_on_quantity_drift(live_runtime: Path) -> None:
    """A recorded position whose broker qty changed is an unknown_fill."""
    _seed_state("robinhood", positions=[{"symbol": "NVDA", "qty": 3}])
    rp, rb, ro = _readers(positions=[{"symbol": "NVDA", "qty": 8}])
    report = reconcile("robinhood", rp, rb, ro)

    assert DeltaKind.UNKNOWN_FILL in _kinds(report)
    assert report.requires_halt is True


@pytest.mark.parametrize("quantity", [3, -3])
def test_recorded_position_missing_at_broker_forces_halt(
    live_runtime: Path,
    quantity: int,
) -> None:
    """A recorded long or short cannot disappear without a halting delta."""
    state_path = _seed_state(
        "robinhood",
        positions=[{"symbol": "NVDA", "qty": quantity}],
    )
    before = state_path.read_text(encoding="utf-8")
    rp, rb, ro = _readers(positions=[])

    report = reconcile("robinhood", rp, rb, ro)

    assert DeltaKind.UNKNOWN_FILL in _kinds(report)
    assert report.requires_halt is True
    assert report.state_persisted is False
    assert state_path.read_text(encoding="utf-8") == before


# ---------------------------------------------------------------------------
# orphan_order  (we recorded a CONFIRMED order the broker no longer shows)
# ---------------------------------------------------------------------------


def test_orphan_order_is_safe(live_runtime: Path) -> None:
    """A confirmed order the broker no longer lists is orphan_order, not a halt."""
    _seed_state(
        "robinhood",
        open_orders=[
            {"order_id": "o9", "status": "accepted", "client_order_id": "c-9"}
        ],
    )
    rp, rb, ro = _readers(open_orders=[])  # broker shows nothing
    report = reconcile("robinhood", rp, rb, ro)

    kinds = _kinds(report)
    assert DeltaKind.ORPHAN_ORDER in kinds
    assert DeltaKind.MID_ORDER_AMBIGUOUS not in kinds
    assert report.requires_halt is False
    assert report.is_safe is True
    orphan = next(d for d in report.deltas if d.kind == DeltaKind.ORPHAN_ORDER)
    assert orphan.client_order_id == "c-9"
    assert orphan.broker is None


# ---------------------------------------------------------------------------
# mid_order_ambiguous  (submitted-but-unconfirmed order, broker silent)
# ---------------------------------------------------------------------------


def test_mid_order_ambiguous_forces_halt(live_runtime: Path) -> None:
    """An unconfirmed (pending, no broker id) recorded order absent from the
    broker is the dangerous crash case: classified ambiguous -> halt, never resent.
    """
    _seed_state(
        "robinhood",
        open_orders=[
            {"client_order_id": "c-pending", "status": "submitted", "symbol": "AAPL"}
        ],
    )
    rp, rb, ro = _readers(open_orders=[])  # broker neither shows it open nor confirms
    report = reconcile("robinhood", rp, rb, ro)

    kinds = _kinds(report)
    assert DeltaKind.MID_ORDER_AMBIGUOUS in kinds
    assert report.requires_halt is True
    assert report.is_safe is False
    amb = next(d for d in report.deltas if d.kind == DeltaKind.MID_ORDER_AMBIGUOUS)
    assert amb.client_order_id == "c-pending"
    assert "no-retry" in amb.detail
    # The recorded order is carried so the runner can surface it to a human.
    assert amb.recorded is not None and amb.recorded.get("client_order_id") == "c-pending"


# ---------------------------------------------------------------------------
# NO write callable is ever invoked
# ---------------------------------------------------------------------------


def test_reconcile_never_invokes_a_write_callable(
    live_runtime: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """reconcile receives only READ callables; it must never call a writer.

    The structural half pins the signature to the broker key + three readers.
    The behavioral half traps the broker write entry points reconcile could
    reach (and any write-named callable bound into its module globals), so a
    future change that imports or calls a broker writer fails this test.
    """
    import inspect

    import src.trading.service as trading_service
    from src.live.runtime import flatten as flatten_mod
    from src.live.runtime import reconcile as reconcile_mod

    _seed_state("robinhood", positions=[{"symbol": "NVDA", "qty": 3}])

    calls: list[str] = []

    def trap_write(*_: Any, **__: Any) -> None:
        calls.append("WRITE")
        raise AssertionError("reconcile invoked a broker write callable")

    def counting_positions() -> list[dict[str, Any]]:
        calls.append("read_positions")
        return [{"symbol": "NVDA", "qty": 3}]

    def counting_balance() -> dict[str, Any]:
        calls.append("read_balance")
        return {"cash_usd": 10_000.0}

    def counting_open_orders() -> list[dict[str, Any]]:
        calls.append("read_open_orders")
        return []

    params = list(inspect.signature(reconcile).parameters)
    assert params == ["broker", "read_positions", "read_balance", "read_open_orders"]

    write_names = {
        "place_order",
        "cancel_order",
        "submit_order",
        "close_position",
        "cancel_close_order",
    }
    assert write_names.isdisjoint(reconcile.__code__.co_names)

    for name in write_names:
        if hasattr(trading_service, name):
            monkeypatch.setattr(trading_service, name, trap_write)
    monkeypatch.setattr(flatten_mod, "flatten_and_cancel", trap_write)
    for name, value in vars(reconcile_mod).items():
        if callable(value) and any(token in name.lower() for token in write_names):
            monkeypatch.setattr(reconcile_mod, name, trap_write)

    report = reconcile(
        "robinhood", counting_positions, counting_balance, counting_open_orders
    )

    assert "WRITE" not in calls
    assert calls.count("read_positions") == 1
    assert calls.count("read_balance") == 1
    assert calls.count("read_open_orders") == 1
    assert report.is_safe is True


# ---------------------------------------------------------------------------
# atomic persistence round-trips on clean reconcile
# ---------------------------------------------------------------------------


def test_clean_reconcile_persists_broker_truth_roundtrip(live_runtime: Path) -> None:
    """A clean reconcile writes broker truth as the new baseline, round-trippable."""
    rp, rb, ro = _readers(
        positions=[{"symbol": "NVDA", "qty": 5}],
        balance={"cash_usd": 4242.0},
        open_orders=[{"order_id": "o2", "status": "open"}],
    )
    report = reconcile("robinhood", rp, rb, ro)
    assert report.state_persisted is True

    path = paths.broker_dir("robinhood") / "runtime_state.json"
    loaded = json.loads(path.read_text(encoding="utf-8"))
    assert loaded["positions"] == [{"symbol": "NVDA", "qty": 5}]
    assert loaded["open_orders"] == [{"order_id": "o2", "status": "open"}]
    assert loaded["balance"] == {"cash_usd": 4242.0}
    assert loaded["broker"] == "robinhood"
    assert loaded["schema_version"] == 1
    # No stray temp file left behind by the atomic replace.
    assert not (path.parent / ".runtime_state.json.tmp").exists()


def test_unsafe_reconcile_does_not_advance_state(live_runtime: Path) -> None:
    """An unsafe reconcile must NOT overwrite the durable record of the ambiguity."""
    _seed_state(
        "robinhood",
        open_orders=[{"client_order_id": "c-pending", "status": "submitted"}],
        positions=[{"symbol": "NVDA", "qty": 3}],
    )
    before = (paths.broker_dir("robinhood") / "runtime_state.json").read_text(
        encoding="utf-8"
    )
    rp, rb, ro = _readers(positions=[{"symbol": "NVDA", "qty": 3}], open_orders=[])
    report = reconcile("robinhood", rp, rb, ro)

    assert report.requires_halt is True
    assert report.state_persisted is False
    after = (paths.broker_dir("robinhood") / "runtime_state.json").read_text(
        encoding="utf-8"
    )
    assert before == after  # durable state preserved untouched


# ---------------------------------------------------------------------------
# corrupt state blocks until an operator repairs it
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("contents", ["{not json", "[]"])
def test_corrupt_state_fails_closed_and_preserves_evidence(
    live_runtime: Path,
    contents: str,
) -> None:
    """Malformed safety state blocks every reconcile and remains untouched."""
    path = paths.broker_dir("robinhood") / "runtime_state.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(contents, encoding="utf-8")
    read_calls: list[str] = []

    def read_positions() -> list[dict[str, Any]]:
        read_calls.append("positions")
        return [{"symbol": "NVDA", "qty": 1}]

    def read_balance() -> dict[str, Any]:
        read_calls.append("balance")
        return {"cash_usd": 10_000.0}

    def read_orders() -> list[dict[str, Any]]:
        read_calls.append("orders")
        return []

    for _ in range(2):
        with pytest.raises(CorruptRuntimeState, match="runtime_state.json"):
            reconcile("robinhood", read_positions, read_balance, read_orders)

    assert read_calls == []
    assert path.read_text(encoding="utf-8") == contents
    assert list(path.parent.glob("runtime_state.json.corrupt-*")) == []

# ---------------------------------------------------------------------------
# S1 review regressions: client-order-id correlation, aliases, atomic persist
# ---------------------------------------------------------------------------


def test_recorded_unconfirmed_order_matches_broker_by_client_order_id(
    live_runtime: Path,
) -> None:
    """A recorded order with only a client_order_id matches the broker's open
    order even when the broker keys it by its own order_id."""
    _seed_state(
        "robinhood",
        open_orders=[
            {"client_order_id": "c-pending", "status": "submitted", "symbol": "AAPL"}
        ],
    )
    rp, rb, ro = _readers(
        open_orders=[
            {
                "order_id": "broker-1",
                "client_order_id": "c-pending",
                "status": "open",
                "symbol": "AAPL",
            }
        ]
    )
    report = reconcile("robinhood", rp, rb, ro)

    assert _kinds(report) == {DeltaKind.MATCHED}
    assert report.requires_halt is False
    matched = next(d for d in report.deltas if d.kind == DeltaKind.MATCHED)
    assert matched.client_order_id == "c-pending"
    assert matched.broker is not None and matched.broker["order_id"] == "broker-1"


def test_alias_fields_reconcile_matched(live_runtime: Path) -> None:
    """Payloads using quantity/id aliases reconcile against qty/order_id."""
    _seed_state(
        "robinhood",
        open_orders=[{"id": "o1", "status": "accepted"}],
        positions=[{"symbol": "NVDA", "quantity": 3}],
    )
    rp, rb, ro = _readers(
        positions=[{"symbol": "NVDA", "qty": 3}],
        open_orders=[{"order_id": "o1", "status": "open"}],
    )
    report = reconcile("robinhood", rp, rb, ro)

    assert _kinds(report) == {DeltaKind.MATCHED}
    assert report.is_safe is True


def test_persist_state_uses_unique_temp_fsync_and_lock(
    live_runtime: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Persistence must use a unique temp file, fsync file + dir, and a lock."""
    import os
    import tempfile

    from src.live.runtime import reconcile as reconcile_mod

    calls = {"mkstemp": 0, "fsync": 0, "flock": 0}
    real_mkstemp = tempfile.mkstemp

    def counting_mkstemp(*args: Any, **kwargs: Any):
        calls["mkstemp"] += 1
        return real_mkstemp(*args, **kwargs)

    monkeypatch.setattr(reconcile_mod.tempfile, "mkstemp", counting_mkstemp)

    real_fsync = os.fsync

    def counting_fsync(fd: int) -> None:
        calls["fsync"] += 1
        return real_fsync(fd)

    patch_module_os(monkeypatch, reconcile_mod, fsync=counting_fsync)

    if reconcile_mod.fcntl is not None:
        real_flock = reconcile_mod.fcntl.flock

        def counting_flock(fd: int, op: int) -> None:
            calls["flock"] += 1
            return real_flock(fd, op)

        monkeypatch.setattr(reconcile_mod.fcntl, "flock", counting_flock)

    rp, rb, ro = _readers(positions=[{"symbol": "NVDA", "qty": 3}])
    report = reconcile("robinhood", rp, rb, ro)

    assert report.state_persisted is True
    assert calls["mkstemp"] >= 1
    assert calls["fsync"] >= 2  # temp file + parent directory
    if reconcile_mod.fcntl is not None:
        assert calls["flock"] >= 2  # lock + unlock


def test_concurrent_reconciles_leave_valid_state(live_runtime: Path) -> None:
    """Concurrent reconciles must not tear runtime_state.json."""
    from concurrent.futures import ThreadPoolExecutor

    _seed_state("robinhood", positions=[{"symbol": "NVDA", "qty": 3}])

    def run(index: int) -> ReconcileReport:
        rp, rb, ro = _readers(
            positions=[{"symbol": "NVDA", "qty": 3}],
            open_orders=[{"order_id": f"o{index}", "status": "open"}],
        )
        return reconcile("robinhood", rp, rb, ro)

    with ThreadPoolExecutor(max_workers=4) as pool:
        reports = list(pool.map(run, range(8)))

    assert all(report.is_safe for report in reports)
    path = paths.broker_dir("robinhood") / "runtime_state.json"
    loaded = json.loads(path.read_text(encoding="utf-8"))
    assert loaded["broker"] == "robinhood"
    assert not list(path.parent.glob(".runtime_state.json.*.tmp"))


def test_orphan_order_delta_is_logged_before_state_advances(
    live_runtime: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """A safe orphan delta is logged before persistence erases its record."""
    _seed_state(
        "robinhood",
        open_orders=[
            {"order_id": "o9", "status": "accepted", "client_order_id": "c-9"}
        ],
    )
    rp, rb, ro = _readers(open_orders=[])
    with caplog.at_level("WARNING", logger="src.live.runtime.reconcile"):
        report = reconcile("robinhood", rp, rb, ro)

    assert DeltaKind.ORPHAN_ORDER in _kinds(report)
    assert any(
        "orphan_order" in record.getMessage() and "o9" in record.getMessage()
        for record in caplog.records
    )
