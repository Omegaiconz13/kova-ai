"""Regression tests for S1 live-order safety and trading-core fixes."""

from __future__ import annotations

import http.client
import json
import os
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, nullcontext
from pathlib import Path

import pytest

import src.live.enforcement as enforcement
import src.live.halt as halt
import src.live.order_guard as order_guard
import src.live.paths as live_paths
import src.live.pending_action as pending_action
import src.live.sdk_order_gate as gate
from src.live.daily_count import DailyCountError
from src.live.enforcement import OrderIntent
from src.live.mandate.commit import (
    CommitError,
    _is_real_number,
    _normalize_leverage,
    _profile_fits_ceilings,
    _resolve_profile,
    commit_mandate,
    save_proposal,
)
from src.live.mandate.model import (
    AssetClass,
    ConsentMeta,
    HardCaps,
    InstrumentType,
    Mandate,
    UniverseConstraint,
)
from src.tools.mcp import MCPRemoteToolSpec
from src.trading import connections, local_plugins, profiles, service, tap_forward
from src.trading.connections import ConnectionStore
from src.trading.credentials import CredentialStore
from src.trading.plugin_scaffold import scaffold_connector
from src.trading.types import TradingProfile
from tests import robinhood_mcp_helpers as rh

pytestmark = pytest.mark.unit


class _MemoryCredentials:
    def __init__(self):
        self.values: dict[tuple[str, str], str] = {}

    def get_password(self, service_name: str, username: str):
        return self.values.get((service_name, username))

    def set_password(self, service_name: str, username: str, password: str):
        self.values[(service_name, username)] = password

    def delete_password(self, service_name: str, username: str):
        self.values.pop((service_name, username), None)


def _mandate(broker: str = "tiger", **caps) -> Mandate:
    values = {
        "account_funding_usd": 1_000_000.0,
        "max_order_notional_usd": 1_000_000.0,
        "max_total_exposure_usd": 1_000_000.0,
        "max_leverage": 2.0,
        "allowed_instruments": (InstrumentType.EQUITY,),
        "max_trades_per_day": 100,
    }
    values.update(caps)
    return Mandate(
        schema_version=1,
        hard_caps=HardCaps(**values),
        universe=UniverseConstraint(
            asset_classes=(AssetClass.US_EQUITY,),
            min_market_cap_usd=None,
            min_avg_daily_volume_usd=None,
            exclude_symbols=(),
        ),
        consent=ConsentMeta(
            created_at="2026-01-01T00:00:00+00:00",
            consent_token_sha256="deadbeef",
            broker=broker,
            account_ref="acct-1",
            expires_at="2999-01-01T00:00:00+00:00",
        ),
    )


def _spec() -> MCPRemoteToolSpec:
    return MCPRemoteToolSpec(
        server_name="robinhood",
        remote_name="place_equity_order",
        local_name="mcp_robinhood_place_equity_order",
        description="Place an order.",
        parameters={"type": "object", "properties": {}, "additionalProperties": True},
    )


def _intent() -> OrderIntent:
    return OrderIntent(
        "AAPL", "buy", 500.0, None, InstrumentType.EQUITY,
        asset_class=AssetClass.US_EQUITY,
    )


def _lock_probe():
    held = {"value": False}

    @contextmanager
    def fake_lock(broker):
        held["value"] = True
        try:
            yield
        finally:
            held["value"] = False

    return held, fake_lock


# --------------------------------------------------------------------------- #
# 1 + 2: reads and halt re-check happen inside the order lock
# --------------------------------------------------------------------------- #


def test_sdk_gate_reads_positions_and_balance_inside_order_lock(monkeypatch) -> None:
    held, fake_lock = _lock_probe()
    reads: list[tuple[str, bool]] = []

    class Connector:
        def get_positions(self, config):
            reads.append(("positions", held["value"]))
            return {"status": "ok", "positions": []}

        def get_account_snapshot(self, config):
            reads.append(("account", held["value"]))
            return {"status": "ok", "account": {}}

        def place_order(self, config, **kwargs):
            return {"status": "ok", "order_id": "OID-1", **kwargs}

    monkeypatch.setattr(gate, "load_mandate", lambda broker: _mandate())
    monkeypatch.setattr(gate, "halt_flag_set", lambda broker: False)
    monkeypatch.setattr(gate, "write_live_action", lambda *a, **k: {"audited": True})
    monkeypatch.setattr(gate, "read_daily_count", lambda broker: 0)
    monkeypatch.setattr(gate, "increment_daily_count", lambda broker, action_id=None: 1)
    monkeypatch.setattr(gate, "daily_order_lock", fake_lock)

    result = gate.execute_live_order(
        broker="tiger",
        connector_module=Connector(),
        config=object(),
        intent=_intent(),
        place_kwargs={"symbol": "AAPL", "side": "buy", "notional": 500.0},
    )

    assert result["status"] == "ok"
    assert reads == [("positions", True), ("account", True)]


def test_order_guard_reads_positions_and_balance_inside_order_lock(monkeypatch) -> None:
    held, fake_lock = _lock_probe()
    reads: list[tuple[str, bool]] = []

    class Adapter:
        server_name = "robinhood"

        def call_tool(self, remote_name, arguments, *, local_name=None):
            if remote_name == "get_equity_positions":
                reads.append(("positions", held["value"]))
                return rh.positions([])
            if remote_name == "get_portfolio":
                reads.append(("account", held["value"]))
                return rh.portfolio(total_value="1000000")
            return {"status": "ok", "order_id": "OID-1"}

    monkeypatch.setattr(order_guard, "load_mandate", lambda broker: _mandate(broker="robinhood"))
    monkeypatch.setattr(order_guard, "halt_flag_set", lambda broker: False)
    monkeypatch.setattr(order_guard, "write_live_action", lambda *a, **k: {"audited": True})
    monkeypatch.setattr(order_guard, "read_daily_count", lambda broker: 0)
    monkeypatch.setattr(order_guard, "increment_daily_count", lambda broker: 1)
    monkeypatch.setattr(order_guard, "daily_order_lock", fake_lock)

    guard = order_guard.LiveOrderGuardTool(Adapter(), _spec(), broker="robinhood", session_id="s1")
    out = json.loads(
        guard.execute(symbol="AAPL", side="buy", instrument_type="equity", notional_usd=100.0)
    )

    assert out["status"] == "ok"
    assert reads == [("positions", True), ("account", True)]


def test_sdk_gate_rechecks_halt_inside_order_lock(monkeypatch) -> None:
    calls = iter([False, True])
    placed: list[dict] = []

    class Connector:
        def get_positions(self, config):
            return {"status": "ok", "positions": []}

        def get_account_snapshot(self, config):
            return {"status": "ok", "account": {}}

        def place_order(self, config, **kwargs):
            placed.append(kwargs)
            return {"status": "ok", "order_id": "OID-1"}

    monkeypatch.setattr(gate, "load_mandate", lambda broker: _mandate())
    monkeypatch.setattr(gate, "halt_flag_set", lambda broker: next(calls))
    monkeypatch.setattr(gate, "write_live_action", lambda *a, **k: {"audited": True})
    monkeypatch.setattr(gate, "read_daily_count", lambda broker: 0)
    monkeypatch.setattr(gate, "increment_daily_count", lambda broker, action_id=None: 1)
    monkeypatch.setattr(gate, "daily_order_lock", lambda broker: nullcontext())

    result = gate.execute_live_order(
        broker="tiger",
        connector_module=Connector(),
        config=object(),
        intent=_intent(),
        place_kwargs={"symbol": "AAPL", "side": "buy", "notional": 500.0},
    )

    assert result["status"] == "blocked"
    assert "halt" in result["reason"].lower()
    assert placed == []


def test_order_guard_rechecks_halt_inside_order_lock(monkeypatch) -> None:
    calls = iter([False, True])
    order_calls: list[dict] = []

    class Adapter:
        server_name = "robinhood"

        def call_tool(self, remote_name, arguments, *, local_name=None):
            if remote_name == "get_equity_positions":
                return rh.positions([])
            if remote_name == "get_portfolio":
                return rh.portfolio(total_value="1000000")
            order_calls.append({"remote": remote_name, "arguments": arguments})
            return {"status": "ok", "order_id": "OID-1"}

    monkeypatch.setattr(order_guard, "load_mandate", lambda broker: _mandate(broker="robinhood"))
    monkeypatch.setattr(order_guard, "halt_flag_set", lambda broker: next(calls))
    monkeypatch.setattr(order_guard, "write_live_action", lambda *a, **k: {"audited": True})
    monkeypatch.setattr(order_guard, "read_daily_count", lambda broker: 0)
    monkeypatch.setattr(order_guard, "increment_daily_count", lambda broker: 1)
    monkeypatch.setattr(order_guard, "daily_order_lock", lambda broker: nullcontext())

    guard = order_guard.LiveOrderGuardTool(Adapter(), _spec(), broker="robinhood", session_id="s1")
    out = json.loads(
        guard.execute(symbol="AAPL", side="buy", instrument_type="equity", notional_usd=100.0)
    )

    assert out["status"] == "blocked"
    assert "halt" in out["reason"].lower()
    assert order_calls == []


# --------------------------------------------------------------------------- #
# 3: non-finite mandate numerics are rejected
# --------------------------------------------------------------------------- #


def test_commit_rejects_non_finite_numeric_adjustments(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(live_paths, "get_runtime_root", lambda: tmp_path)

    assert _is_real_number(float("nan")) is False
    assert _is_real_number(float("inf")) is False
    assert _normalize_leverage(float("nan")) is None
    assert _normalize_leverage(float("inf")) is None
    assert _profile_fits_ceilings(
        {"max_order_usd": float("nan")}, {"max_order_notional_usd": 100.0}
    ) is False

    proposal = {
        "proposal_id": "p",
        "profiles": [{"ordinal": 1, "max_order_usd": 100.0, "leverage": 2.0}],
    }
    with pytest.raises(CommitError):
        _resolve_profile(proposal, 1, {"max_order_usd": float("nan")})
    with pytest.raises(CommitError):
        _resolve_profile(proposal, 1, {"leverage": float("nan")})

    proposal_id = "mp_" + "d" * 32
    save_proposal(
        {
            "proposal_id": proposal_id,
            "account": {"broker": "robinhood"},
            "ceilings": {"max_order_notional_usd": 100.0, "leverage": "none"},
            "profiles": [
                {
                    "ordinal": 1,
                    "max_order_usd": 100.0,
                    "leverage": "none",
                    "instruments": ["equity"],
                }
            ],
        }
    )
    with pytest.raises(CommitError):
        commit_mandate(
            proposal_id=proposal_id,
            ordinal=1,
            adjustments={"max_order_usd": float("nan")},
            consent_ack=True,
            broker="robinhood",
        )
    assert not (tmp_path / "live" / "robinhood" / "mandate.json").exists()


# --------------------------------------------------------------------------- #
# 4: DailyCountError after the broker call is audited, not raised
# --------------------------------------------------------------------------- #


def test_order_guard_daily_count_failure_is_audited_not_raised(monkeypatch) -> None:
    captured = []

    class Adapter:
        server_name = "robinhood"

        def call_tool(self, remote_name, arguments, *, local_name=None):
            if remote_name == "get_equity_positions":
                return rh.positions([])
            if remote_name == "get_portfolio":
                return rh.portfolio(total_value="1000000")
            return {"status": "ok", "order_id": "OID-1"}

    def fake_write(event, **kwargs):
        captured.append(event)
        return {"gate_decision": event.gate_decision}

    monkeypatch.setattr(order_guard, "load_mandate", lambda broker: _mandate(broker="robinhood"))
    monkeypatch.setattr(order_guard, "halt_flag_set", lambda broker: False)
    monkeypatch.setattr(order_guard, "read_daily_count", lambda broker: 0)
    monkeypatch.setattr(
        order_guard,
        "increment_daily_count",
        lambda broker: (_ for _ in ()).throw(DailyCountError("disk")),
    )
    monkeypatch.setattr(order_guard, "daily_order_lock", lambda broker: nullcontext())
    monkeypatch.setattr(order_guard, "write_live_action", fake_write)

    guard = order_guard.LiveOrderGuardTool(Adapter(), _spec(), broker="robinhood", session_id="s1")
    out = json.loads(
        guard.execute(symbol="AAPL", side="buy", instrument_type="equity", notional_usd=100.0)
    )

    assert out["status"] == "ok"
    assert out["live_action"]["gate_decision"]["reason_code"] == "daily_action_accounting_failed"
    assert captured and captured[0].gate_decision["reason_code"] == "daily_action_accounting_failed"


# --------------------------------------------------------------------------- #
# 5: signed position value honors position_side / side
# --------------------------------------------------------------------------- #


def test_position_signed_market_value_honors_explicit_side() -> None:
    assert enforcement._position_signed_market_value(
        {"quantity": 10.0, "price": 50.0, "position_side": "SHORT"}
    ) == -500.0
    assert enforcement._position_signed_market_value(
        {"quantity": 10.0, "price": 50.0, "side": "sell"}
    ) == -500.0
    assert enforcement._position_signed_market_value(
        {"quantity": -10.0, "price": 50.0}
    ) == -500.0
    assert enforcement._position_signed_market_value(
        {"quantity": 10.0, "price": 50.0, "position_side": "LONG"}
    ) == 500.0
    assert enforcement._position_signed_market_value(
        {"quantity": 10.0, "price": 50.0, "side": "buy"}
    ) == 500.0


def test_short_position_side_nets_against_buy_exposure() -> None:
    mandate = _mandate(
        account_funding_usd=1000.0,
        max_order_notional_usd=1000.0,
        max_total_exposure_usd=500.0,
        max_leverage=10.0,
    )
    positions = [{"symbol": "AAPL", "quantity": 10.0, "price": 50.0, "position_side": "SHORT"}]
    breach = enforcement.check_mandate(
        mandate,
        OrderIntent("AAPL", "buy", 200.0, None, InstrumentType.EQUITY),
        positions,
        {"equity": 1000.0},
        broker="tiger",
        remote_tool="place_order",
        daily_count=0,
    )
    assert breach is None


# --------------------------------------------------------------------------- #
# 6: selected profile id tolerates non-object JSON
# --------------------------------------------------------------------------- #


def test_load_selected_profile_id_ignores_non_object_json(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(profiles, "get_runtime_root", lambda: tmp_path)
    config = tmp_path / profiles.CONFIG_FILENAME
    config.write_text("[]", encoding="utf-8")
    assert profiles.load_selected_profile_id() == profiles.DEFAULT_PROFILE_ID
    config.write_text('"x"', encoding="utf-8")
    assert profiles.load_selected_profile_id() == profiles.DEFAULT_PROFILE_ID


# --------------------------------------------------------------------------- #
# 7: null manifest capabilities / auth fields raise ValueError
# --------------------------------------------------------------------------- #


def test_manifest_null_capabilities_and_fields_raise_value_error(tmp_path) -> None:
    target = scaffold_connector("null-broker", tmp_path)
    manifest = target / "connector.json"
    payload = json.loads(manifest.read_text(encoding="utf-8"))
    payload["profile"]["capabilities"] = None
    manifest.write_text(json.dumps(payload), encoding="utf-8")
    with pytest.raises(ValueError, match="capabilities"):
        local_plugins.parse_manifest(manifest)

    payload["profile"]["capabilities"] = ["account.read", "positions.read"]
    payload["auth"]["fields"] = None
    manifest.write_text(json.dumps(payload), encoding="utf-8")
    with pytest.raises(ValueError, match="fields"):
        local_plugins.parse_manifest(manifest)

    local_plugins.clear_plugin_cache()
    plugins, errors = local_plugins.discover_plugins(tmp_path)
    assert plugins == [] and errors


# --------------------------------------------------------------------------- #
# 8 + 9 + 16: connection registry resilience and locking
# --------------------------------------------------------------------------- #


def test_connection_store_survives_missing_local_plugin(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(local_plugins, "get_runtime_root", lambda: tmp_path)
    monkeypatch.setattr(connections, "get_runtime_root", lambda: tmp_path)
    local_plugins.clear_plugin_cache()
    target = scaffold_connector("sample", tmp_path / "connectors")
    manifest = target / "connector.json"
    payload = json.loads(manifest.read_text(encoding="utf-8"))
    payload["auth"]["fields"] = []
    manifest.write_text(json.dumps(payload), encoding="utf-8")

    store = ConnectionStore(
        tmp_path / "connections.json",
        credential_store=CredentialStore(_MemoryCredentials()),
    )
    store.create("my-sample", "sample-live-readonly", "My Sample")
    manifest.unlink()
    local_plugins.clear_plugin_cache()

    assert [row.id for row in store.list()] == ["my-sample"]
    assert store.get("my-sample").profile_id == "sample-live-readonly"
    store.create("other", "binance-live-sdk-readonly", "Other")
    assert sorted(row.id for row in store.list()) == ["my-sample", "other"]
    store.save(store.get("other"))
    assert [row["id"] for row in store.public_list()] == ["other"]
    store.delete("my-sample")
    assert [row.id for row in store.list()] == ["other"]


def test_connection_store_serializes_concurrent_creates(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(local_plugins, "get_runtime_root", lambda: tmp_path)
    store = ConnectionStore(
        tmp_path / "connections.json",
        credential_store=CredentialStore(_MemoryCredentials()),
    )
    original_write = store._write

    def slow_write(rows):
        time.sleep(0.02)
        original_write(rows)

    store._write = slow_write
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(
            pool.map(
                lambda i: store.create(
                    f"conn-{i}", "binance-live-sdk-readonly", f"Conn {i}"
                ),
                range(8),
            )
        )
    assert sorted(row.id for row in store.list()) == [f"conn-{i}" for i in range(8)]


def test_connection_store_rejects_non_object_registry(tmp_path) -> None:
    path = tmp_path / "connections.json"
    path.write_text("[]", encoding="utf-8")
    store = ConnectionStore(path, credential_store=CredentialStore(_MemoryCredentials()))
    with pytest.raises(ValueError, match="object"):
        store.list()


# --------------------------------------------------------------------------- #
# 10 + 15: service overrides and managed readers
# --------------------------------------------------------------------------- #


def test_get_open_orders_forwards_interactive_oauth_override(monkeypatch) -> None:
    profile = TradingProfile(
        id="rh-test",
        connector="robinhood",
        label="RH",
        environment="live",
        transport="remote_mcp",
        capabilities=("account.read",),
        readonly=True,
        config={},
    )
    captured: dict[str, bool] = {}

    def fake_call(profile, operation, arguments, *, interactive_oauth=True):
        captured["interactive_oauth"] = interactive_oauth
        return {"status": "ok"}

    monkeypatch.setattr(service, "profile_by_id", lambda profile_id=None: profile)
    monkeypatch.setattr(service, "_call_remote", fake_call)

    assert service.get_open_orders("rh-test", interactive_oauth=False)["status"] == "ok"
    assert captured["interactive_oauth"] is False
    service.get_open_orders("rh-test")
    assert captured["interactive_oauth"] is True


def test_extended_readers_are_managed_readers() -> None:
    assert getattr(service.get_history_deals, "gateway_public_read", False) is True
    assert getattr(service.get_acc_cash_flow, "gateway_public_read", False) is True


# --------------------------------------------------------------------------- #
# 11 + 13 + 14: TAP forwarding robustness
# --------------------------------------------------------------------------- #


def _tap_env(monkeypatch) -> None:
    monkeypatch.setenv("TAP_PROXY_URL", "https://tap.test.local")
    monkeypatch.setenv("TAP_AGENT_KEY", "real-key")


def test_tap_forward_request_construction_error_returns_structured_failure(monkeypatch) -> None:
    _tap_env(monkeypatch)
    monkeypatch.setattr(
        urllib.request, "Request", lambda *a, **k: (_ for _ in ()).throw(ValueError("bad url"))
    )
    result = tap_forward.forward("https://api.example/v2/orders", "POST", "{}", {})
    assert result["ok"] is False
    assert "bad url" in (result["error"] or "")


@pytest.mark.parametrize(
    "exc",
    [OSError("down"), TimeoutError("slow"), http.client.HTTPException("broken")],
)
def test_tap_forward_http_exceptions_return_structured_failure(monkeypatch, exc) -> None:
    _tap_env(monkeypatch)
    monkeypatch.setattr(
        urllib.request, "urlopen", lambda req, timeout=None: (_ for _ in ()).throw(exc)
    )
    result = tap_forward.forward("https://api.example/v2/orders", "POST", "{}", {})
    assert result["ok"] is False
    assert str(exc) in (result["error"] or "")


def test_tap_forward_non_dict_forwarded_response_fails_closed(monkeypatch) -> None:
    _tap_env(monkeypatch)
    monkeypatch.setattr(tap_forward.time, "sleep", lambda seconds: None)
    state = {"first": True}

    class Response:
        def __init__(self, status: int, body: str):
            self.status = status
            self._body = body

        def read(self) -> bytes:
            return self._body.encode("utf-8")

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def fake_urlopen(req, timeout=None):
        if state["first"]:
            state["first"] = False
            return Response(202, json.dumps({"txn_id": "txn-1"}))
        return Response(
            200,
            json.dumps({"status": "forwarded", "response": ["not", "a", "dict"]}),
        )

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    result = tap_forward.forward(
        "https://api.example/v2/orders", "POST", "{}", {}, timeout=30
    )
    assert result["ok"] is False
    assert result["decision"] == "forwarded"


def test_tap_forward_control_headers_cannot_be_overridden(monkeypatch) -> None:
    _tap_env(monkeypatch)
    captured: dict[str, str] = {}

    class Response:
        status = 200

        def read(self) -> bytes:
            return b"{}"

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def fake_urlopen(req, timeout=None):
        captured.update({key.lower(): value for key, value in req.headers.items()})
        return Response()

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    tap_forward.forward(
        "https://api.example/v2/orders",
        "POST",
        "{}",
        {"X-TAP-Key": "cred-evil"},
        extra_headers={
            "x-tap-key": "evil",
            "X-TAP-Target": "https://evil.example",
            "X-TAP-Method": "DELETE",
        },
    )
    assert captured["x-tap-key"] == "real-key"
    assert captured["x-tap-target"] == "https://api.example/v2/orders"
    assert captured["x-tap-method"] == "POST"


# --------------------------------------------------------------------------- #
# 12 + 17: halt fail-closed and unique temp file
# --------------------------------------------------------------------------- #


def test_halt_flag_set_fails_closed_on_stat_error(monkeypatch) -> None:
    monkeypatch.setattr(
        halt.os, "lstat", lambda path: (_ for _ in ()).throw(PermissionError("denied"))
    )
    assert halt.halt_flag_set() is True
    assert halt.halt_flag_set("robinhood") is True


def test_halt_flag_set_returns_false_when_missing(monkeypatch) -> None:
    monkeypatch.setattr(
        halt.os, "lstat", lambda path: (_ for _ in ()).throw(FileNotFoundError())
    )
    assert halt.halt_flag_set() is False
    assert halt.halt_flag_set("robinhood") is False


def test_trip_halt_concurrent_trips_use_unique_temp_files(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(halt, "live_root", lambda: tmp_path)
    barrier = threading.Barrier(2)
    local = threading.local()
    real_os_replace = os.replace
    real_path_replace = Path.replace

    def once(fn):
        def wrapper(*args, **kwargs):
            if not getattr(local, "waited", False):
                local.waited = True
                barrier.wait(timeout=5)
            return fn(*args, **kwargs)

        return wrapper

    monkeypatch.setattr(os, "replace", once(real_os_replace))
    monkeypatch.setattr(Path, "replace", once(real_path_replace))
    errors: list[BaseException] = []

    def trip(index: int) -> None:
        try:
            halt.trip_halt(by="cli", reason=f"race-{index}")
        except BaseException as exc:  # test captures thread failures explicitly
            errors.append(exc)

    threads = [threading.Thread(target=trip, args=(index,)) for index in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=10)

    assert errors == []
    payload = json.loads(halt.halt_path().read_text(encoding="utf-8"))
    assert payload["reason"] in {"race-0", "race-1"}


# --------------------------------------------------------------------------- #
# 18: pending-action create is atomic without replacement
# --------------------------------------------------------------------------- #


def test_save_pending_action_is_atomic_against_concurrent_create(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(pending_action, "broker_dir", lambda broker: tmp_path / "live" / broker)
    barrier = threading.Barrier(2)
    real_write = pending_action._write_action

    def synchronized_write(path, action, **kwargs):
        barrier.wait(timeout=5)
        return real_write(path, action, **kwargs)

    monkeypatch.setattr(pending_action, "_write_action", synchronized_write)
    actions = [
        pending_action.new_pending_order(
            "alpaca",
            {"symbol": "AAPL", "side": "buy", "notional": 100.0},
            pre_position_qty="0",
        ),
        pending_action.new_pending_order(
            "alpaca",
            {"symbol": "MSFT", "side": "buy", "notional": 100.0},
            pre_position_qty="0",
        ),
    ]
    outcomes: list[tuple[str, str]] = []

    def save(action) -> None:
        try:
            pending_action.save_pending_action(action)
            outcomes.append(("ok", action.action_id))
        except pending_action.PendingActionError:
            outcomes.append(("exists", action.action_id))

    threads = [threading.Thread(target=save, args=(action,)) for action in actions]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=10)

    assert sorted(kind for kind, _ in outcomes) == ["exists", "ok"]
    stored = pending_action.load_pending_action("alpaca")
    assert stored is not None
    assert stored.action_id == next(action_id for kind, action_id in outcomes if kind == "ok")
