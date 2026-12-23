"""Regression tests for the S1 live-runtime review fixes.

Covers runner sweep episode re-arming, startup expiry sweep, multi-sentinel
latch coverage, flatten cancel-before-flatten abort, scheduler fresh-clock
advance, runner orphan-delta surfacing, claim failure containment, long-tick
heartbeat refresh, and tick-completion audit kind.
"""

from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Mapping

import pytest

from src.live import paths
from src.live.halt import broker_halt_path, clear_halt, halt_path, trip_halt
from src.live.mandate.model import (
    MANDATE_SCHEMA_VERSION,
    AssetClass,
    ConsentMeta,
    HardCaps,
    InstrumentType,
    Mandate,
    UniverseConstraint,
)
from src.live.runtime import flatten, scheduler as scheduler_mod, sweep_latch
from src.live.runtime.runner import (
    TICK_EXPIRED,
    TICK_HALTED,
    TICK_INVOKED,
    LiveRunner,
)

BROKER = "robinhood"
_FIXED_NOW = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)


@pytest.fixture
def live_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(paths, "get_runtime_root", lambda: tmp_path)
    return tmp_path


def _trip_with_timestamp(broker: str | None, tripped_at: str) -> None:
    path = broker_halt_path(broker) if broker else halt_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"tripped_at": tripped_at, "by": "cli", "reason": "test"}),
        encoding="utf-8",
    )


def _make_mandate(*, expires_at: str) -> Mandate:
    return Mandate(
        schema_version=MANDATE_SCHEMA_VERSION,
        hard_caps=HardCaps(
            account_funding_usd=10_000.0,
            max_order_notional_usd=750.0,
            max_total_exposure_usd=5_000.0,
            max_leverage=1.0,
            allowed_instruments=(InstrumentType.EQUITY, InstrumentType.ETF),
            max_trades_per_day=5,
        ),
        universe=UniverseConstraint(
            asset_classes=(AssetClass.US_EQUITY,),
            min_market_cap_usd=1_000_000_000.0,
            min_avg_daily_volume_usd=5_000_000.0,
            exclude_symbols=("GME", "AMC"),
        ),
        consent=ConsentMeta(
            created_at="2026-06-01T00:00:00Z",
            consent_token_sha256="deadbeef",
            broker=BROKER,
            account_ref="acct-xyz",
            expires_at=expires_at,
        ),
    )


def _future_expiry() -> str:
    return (_FIXED_NOW + timedelta(days=30)).isoformat().replace("+00:00", "Z")


def _past_expiry() -> str:
    return (_FIXED_NOW - timedelta(seconds=1)).isoformat().replace("+00:00", "Z")


class _SafeReport:
    safe_to_trade = True


class _FakeScheduler:
    def __init__(self) -> None:
        self.started = False
        self.jobs: list[Any] = []

    def start(self) -> None:
        self.started = True

    def stop(self) -> None:
        pass

    def add_job(self, job) -> None:
        self.jobs.append(job)

    def remove_job(self, job_id: str) -> None:
        self.jobs = [j for j in self.jobs if j.id != job_id]


def _build_runner(
    *,
    fired: list[str] | None = None,
    audits: list[Any] | None = None,
    halt_flag_fn=None,
    load_mandate_fn=None,
    reconcile_fn=None,
    agent_caller=None,
    trip_halt_fn=trip_halt,
    submit_fn=None,
    flatten_fn=None,
    scheduler=None,
    heartbeat_fn=None,
    heartbeat_interval_s: float = 30.0,
    clock=lambda: _FIXED_NOW,
) -> LiveRunner:
    fired = fired if fired is not None else []
    audits = audits if audits is not None else []

    async def _default_agent(session_id: str, prompt: str) -> Mapping[str, Any]:
        return {"status": "success"}

    def _default_flatten(broker, submit, read_positions, read_open_orders):
        fired.append(broker)
        return {"side_effects_attempted": True}

    def _audit(event) -> Mapping[str, Any]:
        audits.append(event)
        return {"audit_id": "a1"}

    return LiveRunner(
        BROKER,
        agent_caller=agent_caller or _default_agent,
        reconcile_fn=reconcile_fn or (lambda *a, **k: _SafeReport()),
        read_positions=list,
        read_balance=list,
        read_open_orders=list,
        scheduler=scheduler,
        clock=clock,
        load_mandate_fn=load_mandate_fn
        or (lambda b: _make_mandate(expires_at=_future_expiry())),
        write_audit_fn=_audit,
        halt_flag_fn=halt_flag_fn or (lambda broker: True),
        trip_halt_fn=trip_halt_fn,
        submit_fn=submit_fn if submit_fn is not None else (lambda request: {"status": "ok"}),
        flatten_fn=flatten_fn or _default_flatten,
        heartbeat_fn=heartbeat_fn or (lambda runner_id, now_ms=None: now_ms or 0),
        heartbeat_interval_s=heartbeat_interval_s,
        session_id="s1-test",
    )


# ---------------------------------------------------------------------------
# Finding 1: in-process sweep latch must re-arm for a new halt episode
# ---------------------------------------------------------------------------


def test_runner_rearms_sweep_for_new_halt_episode(live_root: Path) -> None:
    _trip_with_timestamp(BROKER, "2026-08-27T01:00:00+00:00")
    fired: list[str] = []
    runner = _build_runner(fired=fired)
    asyncio.run(runner.run_once())
    assert fired == [BROKER]

    clear_halt(BROKER)
    _trip_with_timestamp(BROKER, "2026-08-27T09:30:00+00:00")
    asyncio.run(runner.run_once())
    assert fired == [BROKER, BROKER]


# ---------------------------------------------------------------------------
# Finding 2: startup with an expired mandate runs the preemptive sweep
# ---------------------------------------------------------------------------


def test_startup_expired_mandate_runs_preemptive_sweep(live_root: Path) -> None:
    fired: list[str] = []
    sched = _FakeScheduler()
    runner = _build_runner(
        fired=fired,
        scheduler=sched,
        load_mandate_fn=lambda b: _make_mandate(expires_at=_past_expiry()),
    )
    runner.run_loop()

    assert sched.started is False
    assert fired == [BROKER]


def test_tick_expired_mandate_runs_preemptive_sweep(live_root: Path) -> None:
    fired: list[str] = []
    runner = _build_runner(
        fired=fired,
        halt_flag_fn=lambda b: False,
        load_mandate_fn=lambda b: _make_mandate(expires_at=_past_expiry()),
    )
    result = asyncio.run(runner.run_once())

    assert result["outcome"] == TICK_EXPIRED
    assert fired == [BROKER]


# ---------------------------------------------------------------------------
# Finding 3: added sentinel while halt active must not re-sweep
# ---------------------------------------------------------------------------


def test_added_global_halt_while_broker_halt_active_does_not_resweep(
    live_root: Path,
) -> None:
    _trip_with_timestamp(BROKER, "2026-08-27T01:00:00+00:00")
    fired: list[str] = []
    asyncio.run(_build_runner(fired=fired).run_once())
    assert fired == [BROKER]

    _trip_with_timestamp(None, "2026-08-27T10:00:00+00:00")
    # Restart: newest episode is the global halt, but the older broker halt
    # was already swept and is still active — no duplicate close orders.
    asyncio.run(_build_runner(fired=fired).run_once())
    assert fired == [BROKER]
    assert sweep_latch.sweep_already_fired(BROKER, "2026-08-27T10:00:00+00:00") is True

    # Clearing the older broker halt must not re-arm the added global halt.
    clear_halt(BROKER)
    asyncio.run(_build_runner(fired=fired).run_once())
    assert fired == [BROKER]


# ---------------------------------------------------------------------------
# Finding 5: flatten aborts when the open-orders read failed
# ---------------------------------------------------------------------------


def test_flatten_aborts_when_open_orders_read_fails(live_root: Path) -> None:
    calls: list[dict[str, Any]] = []

    def submit(request: dict[str, Any]) -> dict[str, Any]:
        calls.append(request)
        return {"status": "ok"}

    def read_positions() -> list[dict[str, Any]]:
        return [{"symbol": "NVDA", "qty": 3}]

    def raising_orders() -> list[dict[str, Any]]:
        raise RuntimeError("orders read failed")

    report = flatten.flatten_and_cancel(
        BROKER, submit, read_positions, raising_orders, allow_flatten=True
    )
    assert report["flatten_orders_submitted"] == []
    assert report["side_effects_attempted"] is False
    assert calls == []
    assert "open-orders read failed" in (report["flatten_skipped_reason"] or "")

    envelope_report = flatten.flatten_and_cancel(
        BROKER,
        submit,
        read_positions,
        lambda: {"status": "error", "error": "connection reset"},
        allow_flatten=True,
    )
    assert envelope_report["flatten_orders_submitted"] == []
    assert envelope_report["side_effects_attempted"] is False
    assert calls == []


# ---------------------------------------------------------------------------
# Finding 6: scheduler advances from a fresh clock after a long on_fire
# ---------------------------------------------------------------------------


def test_scheduler_advances_from_fresh_clock_after_long_on_fire() -> None:
    now = [1_000]
    fired: list[str] = []

    async def on_fire(job: scheduler_mod.Job) -> None:
        fired.append(job.id)
        now[0] = 5_000  # on_fire outlasts the 1s interval

    async def scenario() -> None:
        sched = scheduler_mod.Scheduler(on_fire, now_fn=lambda: now[0])
        sched.add_job(
            scheduler_mod.Job(id="r", next_run_at=1_000, schedule="interval:1000")
        )
        sched.start()
        try:
            for _ in range(200):
                await asyncio.sleep(0)
                if fired:
                    break
            # Give a buggy pre-await advance time to immediately re-fire.
            await asyncio.sleep(0.02)
            assert fired == ["r"]
            assert sched.jobs()[0].next_run_at == 6_000
        finally:
            await sched.stop()

    asyncio.run(scenario())


# ---------------------------------------------------------------------------
# Finding 8: flatten accepts the shared alias fields
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("order", "position"),
    [
        ({"id": "o1"}, {"symbol": "NVDA", "quantity": 3}),
        ({"broker_order_id": "o1"}, {"symbol": "NVDA", "position": 3}),
        ({"id": "o1"}, {"ticker": "NVDA", "quantity": 3}),
    ],
)
def test_flatten_accepts_alias_fields(
    live_root: Path, order: dict[str, Any], position: dict[str, Any]
) -> None:
    calls: list[dict[str, Any]] = []

    def submit(request: dict[str, Any]) -> dict[str, Any]:
        calls.append(request)
        return {"status": "ok"}

    report = flatten.flatten_and_cancel(
        BROKER,
        submit,
        lambda: [dict(position)],
        lambda: [dict(order)],
        allow_flatten=True,
    )
    assert report["cancelled_order_ids"] == ["o1"]
    assert [s["symbol"] for s in report["flatten_orders_submitted"]] == ["NVDA"]
    assert [s["qty"] for s in report["flatten_orders_submitted"]] == [3.0]


# ---------------------------------------------------------------------------
# Finding 9: safe orphan deltas are audited by the runner as non-breaches
# ---------------------------------------------------------------------------


def test_runner_audits_safe_orphan_delta(
    live_root: Path, caplog: pytest.LogCaptureFixture
) -> None:
    audits: list[Any] = []
    report = SimpleNamespace(
        safe_to_trade=True,
        deltas=(
            SimpleNamespace(
                kind="orphan_order",
                subject="order",
                identity="o9",
                detail="confirmed order absent from broker",
            ),
        ),
    )
    runner = _build_runner(
        audits=audits,
        halt_flag_fn=lambda b: False,
        reconcile_fn=lambda *a, **k: report,
    )
    with caplog.at_level(logging.WARNING):
        result = asyncio.run(runner.run_once())

    assert result["outcome"] == TICK_INVOKED
    orphan_audits = [
        event
        for event in audits
        if "orphan_order" in (event.intent_normalized or "")
        and "o9" in (event.intent_normalized or "")
    ]
    assert len(orphan_audits) == 1
    orphan = orphan_audits[0]
    # The tick proceeds after surfacing an orphan delta, so it must not look
    # like an enforcement breach (kind="breach", outcome="blocked").
    assert orphan.kind == "tick_completed"
    assert orphan.outcome == "accepted"
    assert orphan.kind != "breach"
    assert orphan.outcome != "blocked"
    assert any(
        record.levelno == logging.WARNING
        and "orphan_order" in record.getMessage()
        and "o9" in record.getMessage()
        for record in caplog.records
    )


# ---------------------------------------------------------------------------
# Expiry sweep latch with an empty halt snapshot (trip_halt failed)
# ---------------------------------------------------------------------------


def test_expiry_sweep_latch_persists_when_trip_halt_fails(live_root: Path) -> None:
    fired: list[str] = []
    audits: list[Any] = []
    reconcile_calls: list[str] = []
    trip_attempts: list[str] = []

    def failing_trip_halt(by: str, reason: str, broker: str | None = None):
        trip_attempts.append(broker or "")
        raise OSError("halt sentinel write failed")

    def reconcile(*args, **kwargs):
        reconcile_calls.append("reconcile")
        return _SafeReport()

    def run_expired_tick() -> dict[str, Any]:
        runner = _build_runner(
            fired=fired,
            audits=audits,
            halt_flag_fn=lambda b: False,
            load_mandate_fn=lambda b: _make_mandate(expires_at=_past_expiry()),
            reconcile_fn=reconcile,
            trip_halt_fn=failing_trip_halt,
        )
        return asyncio.run(runner.run_once())

    first = run_expired_tick()
    assert first["outcome"] == TICK_EXPIRED
    assert fired == [BROKER]
    latch_dir = sweep_latch.latch_path(BROKER).parent
    assert list(latch_dir.glob("FLATTEN_FIRED-*")), (
        "an empty halt snapshot must still persist a sweep latch"
    )

    # Restart: a fresh runner has no in-memory latch and still sees no HALT
    # sentinel (trip_halt keeps failing), but the persisted latch must suppress
    # the replay rather than close positions a second time.
    second = run_expired_tick()
    assert second["outcome"] == TICK_EXPIRED
    assert trip_attempts == [BROKER, BROKER]
    assert fired == [BROKER]
    assert reconcile_calls == []

    # Per-episode re-arm is preserved: a real HALT sentinel carries its own
    # identity, distinct from the empty-snapshot fallback, and still sweeps.
    _trip_with_timestamp(BROKER, "2026-08-27T10:00:00+00:00")
    runner = _build_runner(
        fired=fired,
        audits=audits,
        halt_flag_fn=lambda b: True,
    )
    asyncio.run(runner.run_once())
    assert fired == [BROKER, BROKER]


# ---------------------------------------------------------------------------
# Finding 10: claim_sweep OSError must not escape run_once
# ---------------------------------------------------------------------------


def test_claim_sweep_oserror_is_audited_not_raised(
    live_root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.live.runtime import runner as runner_mod

    _trip_with_timestamp(BROKER, "2026-08-27T01:00:00+00:00")
    fired: list[str] = []
    audits: list[Any] = []

    def broken_claim(broker: str, episode: str) -> bool:
        raise OSError("disk full")

    monkeypatch.setattr(runner_mod, "claim_sweep", broken_claim)
    runner = _build_runner(fired=fired, audits=audits)
    result = asyncio.run(runner.run_once())

    assert result["outcome"] == TICK_HALTED
    assert fired == []
    assert any(
        event.kind == "breach"
        and event.outcome == "error"
        and "claim failed" in (event.intent_normalized or "")
        for event in audits
    )


# ---------------------------------------------------------------------------
# Finding 11: heartbeat refreshes during a long agent turn
# ---------------------------------------------------------------------------


def test_heartbeat_refreshes_during_long_agent_turn(live_root: Path) -> None:
    heartbeats: list[int] = []

    async def slow_agent(session_id: str, prompt: str) -> Mapping[str, Any]:
        await asyncio.sleep(0.12)
        return {"status": "success"}

    def record_heartbeat(runner_id: str, *, now_ms: int | None = None) -> int:
        heartbeats.append(now_ms or 0)
        return now_ms or 0

    runner = _build_runner(
        halt_flag_fn=lambda b: False,
        agent_caller=slow_agent,
        heartbeat_fn=record_heartbeat,
        heartbeat_interval_s=0.01,
    )
    result = asyncio.run(runner.run_once())

    assert result["outcome"] == TICK_INVOKED
    assert len(heartbeats) >= 2


# ---------------------------------------------------------------------------
# Finding 12: tick completion is not audited as an order
# ---------------------------------------------------------------------------


def test_tick_completion_audit_is_not_order_placed(live_root: Path) -> None:
    audits: list[Any] = []
    runner = _build_runner(audits=audits, halt_flag_fn=lambda b: False)
    result = asyncio.run(runner.run_once())

    assert result["outcome"] == TICK_INVOKED
    tick_audits = [
        event for event in audits if event.intent_normalized == "autonomous tick completed"
    ]
    assert len(tick_audits) == 1
    assert tick_audits[0].kind == "tick_completed"
