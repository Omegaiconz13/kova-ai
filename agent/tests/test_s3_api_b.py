"""Regression tests for the S3 API-B review findings."""

from __future__ import annotations

import csv
import json
import sys
from dataclasses import asdict
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import api_server
from src.api import connection_routes, uploads_routes
from src.api.attribution_core import (
    _attribution_brinson_asset_class_mode,
    _attribution_brinson_symbol_mode,
    _build_attribution_payload,
)
from src.api.attribution_routes import register_attribution_routes
from src.api.run_artifacts import load_backtest_metrics
from src.desk.definitions import load_definition
from src.portfolio.config import PortfolioSettingsStore
from src.run_store.models import SwarmRun
from src.run_store.store import SwarmStore, swarm_runs_root
from src.trading.connections import ConnectionStore
from src.trading.credentials import CredentialStore


def _write_csv(path: Path, header: list[str], rows: list[list[object]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(header)
        writer.writerows(rows)


def _business_days(count: int, start: date = date(2024, 1, 1)) -> list[str]:
    days: list[str] = []
    current = start
    while len(days) < count:
        if current.weekday() < 5:
            days.append(current.isoformat())
        current += timedelta(days=1)
    return days


# ---------------------------------------------------------------------------
# Live routes: M11, L4, K12-low
# ---------------------------------------------------------------------------


def _write_mandate(home: Path, broker: str = "robinhood", expires_at: str = "2099-01-01T00:00:00Z") -> None:
    path = home / ".vibe-trading" / "live" / broker / "mandate.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "hard_caps": {
                    "account_funding_usd": 5000.0,
                    "max_order_notional_usd": 750.0,
                    "max_total_exposure_usd": 5000.0,
                    "max_leverage": 1.0,
                    "allowed_instruments": ["equity"],
                    "max_trades_per_day": 5,
                },
                "universe": {
                    "asset_classes": ["us_equity"],
                    "min_market_cap_usd": None,
                    "min_avg_daily_volume_usd": None,
                    "exclude_symbols": [],
                },
                "consent": {
                    "created_at": "2026-01-01T00:00:00Z",
                    "consent_token_sha256": "0" * 64,
                    "broker": broker,
                    "account_ref": "acct_test",
                    "expires_at": expires_at,
                },
            }
        ),
        encoding="utf-8",
    )


def _live_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path), raising=False)
    monkeypatch.setattr(api_server, "_runner_tasks", {}, raising=False)
    monkeypatch.setattr(api_server, "_runner_factory", None, raising=False)
    return TestClient(api_server.app, client=("127.0.0.1", 50000))


def test_active_mandate_state_fails_closed_on_unparseable_expiry(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path), raising=False)
    _write_mandate(tmp_path, expires_at="not-a-timestamp")

    state = api_server._active_mandate_state("robinhood")

    assert state is not None
    assert state.expired is True


def test_runner_start_rejects_mandate_with_unparseable_expiry(tmp_path, monkeypatch):
    client = _live_client(tmp_path, monkeypatch)
    _write_mandate(tmp_path, expires_at="not-a-timestamp")
    started: list[str] = []
    monkeypatch.setattr(api_server, "_build_live_runner", lambda broker: started.append(broker))

    response = client.post("/live/runner/start", json={"broker": "robinhood"})

    assert response.status_code == 409
    assert "expired" in response.json()["detail"].lower()
    assert started == []


def test_commit_mandate_normalizes_broker(tmp_path, monkeypatch):
    client = _live_client(tmp_path, monkeypatch)
    from src.live.mandate import commit as commit_module
    from src.trading import service

    captured: dict[str, object] = {}
    monkeypatch.setattr(service, "runner_requires_account", lambda broker: False)

    def fake_ceilings(broker, account_ref=""):
        captured["ceilings_broker"] = broker
        return None

    monkeypatch.setattr(api_server, "_fetch_broker_ceilings", fake_ceilings)

    def fake_commit(**kwargs):
        captured["commit_broker"] = kwargs["broker"]
        return {
            "mandate_id": "mandate_test",
            "consent_record_id": "cr_test",
            "broker": kwargs["broker"],
            "expires_at": "2099-01-01T00:00:00Z",
            "resolved_profile": {},
        }

    monkeypatch.setattr(commit_module, "commit_mandate", fake_commit)

    response = client.post(
        "/mandate/commit",
        json={
            "broker": " Robinhood ",
            "proposal_id": "mp_" + "a" * 32,
            "selected_ordinal": 1,
            "consent_ack": True,
        },
    )

    assert response.status_code == 200, response.text
    assert captured["ceilings_broker"] == "robinhood"
    assert captured["commit_broker"] == "robinhood"


def test_runner_start_scrubs_construction_exception(tmp_path, monkeypatch):
    client = _live_client(tmp_path, monkeypatch)
    _write_mandate(tmp_path)

    def boom(broker):
        raise RuntimeError("secret-token-abc123")

    monkeypatch.setattr(api_server, "_runner_factory", boom)

    response = client.post("/live/runner/start", json={"broker": "robinhood"})

    assert response.status_code == 500
    assert "secret-token-abc123" not in response.text
    assert response.json()["detail"] == "could not construct runner"


# ---------------------------------------------------------------------------
# Attribution: M12, K12-M19, L11
# ---------------------------------------------------------------------------


def test_auto_equal_weight_benchmark_matches_timestamped_ohlcv_dates(tmp_path):
    run_dir = tmp_path / "run"
    dates = _business_days(20)
    returns = [0.0] + [0.001 if index % 2 else -0.0005 for index in range(1, len(dates))]
    closes = [100.0]
    for value in returns[1:]:
        closes.append(closes[-1] * (1.0 + value))
    equity = 100_000.0
    equity_rows = []
    for day, value in zip(dates, returns):
        equity *= 1.0 + value
        equity_rows.append([day, f"{value:.12f}", f"{equity:.6f}", "0.0", f"{value:.12f}"])
    _write_csv(
        run_dir / "artifacts" / "equity.csv",
        ["timestamp", "ret", "equity", "drawdown", "active_ret"],
        equity_rows,
    )
    _write_csv(
        run_dir / "artifacts" / "ohlcv_SYM.US.csv",
        ["trade_date", "open", "high", "low", "close", "volume"],
        [[f"{day} 09:30:00", f"{close:.12f}", f"{close:.12f}", f"{close:.12f}", f"{close:.12f}", "1000"]
         for day, close in zip(dates, closes)],
    )
    (run_dir / "config.json").write_text(
        json.dumps({"codes": ["SYM.US"], "interval": "1D"}), encoding="utf-8"
    )

    payload = _build_attribution_payload(run_dir)

    assert payload["benchmark"] == {"ticker": None, "mode": "auto_equal_weight"}
    factor = payload["factor"]
    assert factor is not None
    assert factor["n_obs"] == len(dates)
    assert factor["beta"] == pytest.approx(1.0, abs=1e-6)


def _write_two_day_ohlcv(run_dir: Path, symbol: str = "SYM.US") -> None:
    _write_csv(
        run_dir / "artifacts" / f"ohlcv_{symbol}.csv",
        ["trade_date", "open", "high", "low", "close", "volume"],
        [
            ["2024-01-02", "100", "100", "100", "100", "1000"],
            ["2024-01-03", "110", "110", "110", "110", "1000"],
        ],
    )


@pytest.mark.parametrize(("weight", "expected_cash"), [(0.9999995, 5e-7), (1.25, -0.25)])
def test_symbol_brinson_attaches_residual_cash(tmp_path, weight, expected_cash):
    _write_two_day_ohlcv(tmp_path)
    notes: list[str] = []

    result = _attribution_brinson_symbol_mode(tmp_path, ["SYM.US"], {"SYM.US": weight}, notes)

    assert result is not None
    assert result["mode"] == "symbol"
    sectors = {sector["sector"]: sector for sector in result["sectors"]}
    assert "Cash" in sectors
    assert sectors["Cash"]["portfolio_weight"] == pytest.approx(expected_cash, abs=1e-12)
    assert abs(result["allocation"] + result["selection"] + result["interaction"] - result["active_return"]) < 1e-9


@pytest.mark.parametrize(("weight", "expected_cash"), [(0.9999995, 5e-7), (1.25, -0.25)])
def test_asset_class_brinson_attaches_residual_cash(tmp_path, weight, expected_cash):
    _write_two_day_ohlcv(tmp_path, "AAPL.US")
    notes: list[str] = []

    result = _attribution_brinson_asset_class_mode(
        tmp_path,
        "SPY.US",
        {"AAPL.US": weight},
        [0.0, 0.0],
        "ok",
        [100.0, 101.0],
        notes,
        opening_return=0.0,
    )

    assert result is not None
    assert result["mode"] == "asset_class"
    sectors = {sector["sector"]: sector for sector in result["sectors"]}
    assert "Cash" in sectors
    assert sectors["Cash"]["portfolio_weight"] == pytest.approx(expected_cash, abs=1e-12)
    assert abs(result["allocation"] + result["selection"] + result["interaction"] - result["active_return"]) < 1e-9


def test_register_attribution_routes_accepts_explicit_auth_without_host(monkeypatch):
    monkeypatch.delitem(sys.modules, "api_server", raising=False)
    monkeypatch.delitem(sys.modules, "agent.api_server", raising=False)
    app = FastAPI()

    register_attribution_routes(app, require_auth=lambda: None)

    client = TestClient(app)
    assert client.get("/runs/missing/attribution").status_code == 404
    assert client.get("/runs/foo.bar/attribution").status_code == 400


# ---------------------------------------------------------------------------
# Connection routes: L6, L7, K12-M20
# ---------------------------------------------------------------------------


class _MemoryCredentials:
    def __init__(self, *, fail_save: Exception | None = None) -> None:
        self.values: dict[tuple[str, str], str] = {}
        self.fail_save = fail_save

    def get_password(self, service_name: str, username: str):
        return self.values.get((service_name, username))

    def set_password(self, service_name: str, username: str, password: str):
        if self.fail_save is not None:
            raise self.fail_save
        self.values[(service_name, username)] = password

    def delete_password(self, service_name: str, username: str):
        self.values.pop((service_name, username), None)


def _connection_client(monkeypatch, store: ConnectionStore, settings=None) -> TestClient:
    monkeypatch.setattr(connection_routes, "ConnectionStore", lambda: store)
    if settings is not None:
        monkeypatch.setattr(connection_routes, "PortfolioSettingsStore", lambda: settings)
    app = FastAPI()
    connection_routes.register_connection_routes(app)
    return TestClient(app, raise_server_exceptions=False)


def test_connection_check_unknown_returns_404(tmp_path, monkeypatch):
    store = ConnectionStore(
        tmp_path / "connections.json",
        credential_store=CredentialStore(_MemoryCredentials()),
    )
    client = _connection_client(monkeypatch, store)

    response = client.post("/api/connections/missing/check")

    assert response.status_code == 404


def test_connection_credential_save_maps_vault_runtime_error_to_503(tmp_path, monkeypatch):
    credentials = _MemoryCredentials(fail_save=RuntimeError("credential vault is locked"))
    store = ConnectionStore(
        tmp_path / "connections.json",
        credential_store=CredentialStore(credentials),
    )
    store.create("main-binance", "binance-live-sdk-readonly", "Main Binance")
    client = _connection_client(monkeypatch, store)

    response = client.post(
        "/api/connections/main-binance/credentials",
        json={"values": {"api_key": "key", "api_secret": "secret"}},
    )

    assert response.status_code == 503
    assert response.json()["detail"] == "credential vault is locked"


def _write_raw_connections(path: Path, rows: list[dict[str, object]]) -> None:
    path.write_text(
        json.dumps({"schema_version": 1, "connections": rows}), encoding="utf-8"
    )


def test_connection_list_degrades_per_row_and_delete_skips_unrelated_rows(tmp_path, monkeypatch):
    credentials = _MemoryCredentials()
    store = ConnectionStore(
        tmp_path / "connections.json",
        credential_store=CredentialStore(credentials),
    )
    good = {
        "id": "good",
        "profile_id": "alpaca-live-sdk-readonly",
        "label": "Good",
        "credential_ref": "keyring://vibe-trading/good",
        "created_at": "2026-01-01T00:00:00+00:00",
    }
    broken = {
        "id": "broken",
        "profile_id": "removed-profile",
        "label": "Broken",
        "credential_ref": "keyring://vibe-trading/broken",
        "created_at": "2026-01-02T00:00:00+00:00",
    }
    _write_raw_connections(store.path, [good, broken])
    settings = PortfolioSettingsStore(tmp_path / "portfolio.json", connection_store=store)
    client = _connection_client(monkeypatch, store, settings)

    listed = client.get("/api/connections")

    assert listed.status_code == 200
    rows = {row["id"]: row for row in listed.json()["connections"]}
    assert set(rows) == {"good", "broken"}
    assert rows["good"]["connector"] == "alpaca"
    assert "error" not in rows["good"]
    assert rows["broken"]["profile_id"] == "removed-profile"
    assert "error" in rows["broken"]

    deleted_broken = client.delete("/api/connections/broken")
    assert deleted_broken.status_code == 200
    remaining = json.loads(store.path.read_text(encoding="utf-8"))["connections"]
    assert [row["id"] for row in remaining] == ["good"]

    _write_raw_connections(store.path, [good, broken])
    deleted_good = client.delete("/api/connections/good")
    assert deleted_good.status_code == 200
    remaining = json.loads(store.path.read_text(encoding="utf-8"))["connections"]
    assert [row["id"] for row in remaining] == ["broken"]


def test_connection_writes_and_accounts_degrade_around_broken_rows(
    tmp_path, monkeypatch
):
    store = ConnectionStore(
        tmp_path / "connections.json",
        credential_store=CredentialStore(_MemoryCredentials()),
    )
    rows = [
        {
            "id": "good",
            "profile_id": "alpaca-live-sdk-readonly",
            "label": "Good",
            "credential_ref": "keyring://vibe-trading/good",
            "created_at": "2026-01-01T00:00:00+00:00",
        },
        {
            "id": "ibkr-paper",
            "profile_id": "ibkr-paper-local",
            "label": "Paper",
            "credential_ref": "local-session://ibkr",
            "created_at": "2026-01-02T00:00:00+00:00",
        },
        {
            "id": "robinhood-main",
            "profile_id": "robinhood-live-mcp-readonly",
            "label": "Robinhood",
            "credential_ref": "oauth-cache://robinhood",
            "created_at": "2026-01-03T00:00:00+00:00",
        },
        {
            "id": "broken",
            "profile_id": "removed-profile",
            "label": "Broken",
            "credential_ref": "keyring://vibe-trading/broken",
            "created_at": "2026-01-04T00:00:00+00:00",
        },
    ]
    _write_raw_connections(store.path, rows)
    monkeypatch.setattr(
        connection_routes,
        "connection_accounts",
        lambda connection: [{"account_ref": "acct-1", "label": "Main"}],
    )
    client = _connection_client(monkeypatch, store)

    created = client.post(
        "/api/connections",
        json={
            "id": "new-alpaca",
            "profile_id": "alpaca-live-sdk-readonly",
            "label": "New Alpaca",
        },
    )
    assert created.status_code == 200, created.text
    assert created.json()["connection"]["id"] == "new-alpaca"
    duplicate = client.post(
        "/api/connections",
        json={
            "id": "new-alpaca",
            "profile_id": "alpaca-live-sdk-readonly",
            "label": "Again",
        },
    )
    assert duplicate.status_code == 400

    renamed = client.put(
        "/api/connections/good",
        json={
            "id": "good",
            "profile_id": "alpaca-live-sdk-readonly",
            "label": "Renamed",
        },
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["connection"]["label"] == "Renamed"

    endpoint = client.put(
        "/api/connections/ibkr-paper/endpoint",
        json={"host": "host.docker.internal", "port": 4002},
    )
    assert endpoint.status_code == 200, endpoint.text
    assert endpoint.json()["connection"]["endpoint"] == {
        "host": "host.docker.internal",
        "port": 4002,
    }

    accounts = client.get("/api/connections/robinhood-main/accounts")
    assert accounts.status_code == 200, accounts.text
    assert accounts.json()["accounts"] == [{"account_ref": "acct-1", "label": "Main"}]

    selected = client.put(
        "/api/connections/robinhood-main/account",
        json={"account_ref": "acct-1"},
    )
    assert selected.status_code == 200, selected.text
    assert selected.json()["connection"]["account_ref"] == "acct-1"

    remaining = json.loads(store.path.read_text(encoding="utf-8"))["connections"]
    assert {row["id"] for row in remaining} == {
        "good",
        "ibkr-paper",
        "robinhood-main",
        "broken",
        "new-alpaca",
    }
    assert next(row for row in remaining if row["id"] == "broken")[
        "profile_id"
    ] == "removed-profile"


# ---------------------------------------------------------------------------
# Run artifacts: L5
# ---------------------------------------------------------------------------


def test_load_backtest_metrics_handles_overflowing_integer_field(tmp_path):
    _write_csv(
        tmp_path / "artifacts" / "metrics.csv",
        ["final_value", "total_return", "annual_return", "max_drawdown", "sharpe", "win_rate", "trade_count"],
        [["100000", "0.1", "0.1", "-0.05", "1.0", "0.5", "1e400"]],
    )

    assert load_backtest_metrics(tmp_path) is None


def test_load_backtest_metrics_skips_overflowing_optional_field(tmp_path):
    _write_csv(
        tmp_path / "artifacts" / "metrics.csv",
        ["final_value", "total_return", "annual_return", "max_drawdown", "sharpe", "win_rate", "trade_count", "max_consecutive_loss"],
        [["100000", "0.1", "0.1", "-0.05", "1.0", "0.5", "10", "1e400"]],
    )

    metrics = load_backtest_metrics(tmp_path)

    assert metrics is not None
    assert metrics.trade_count == 10
    assert "max_consecutive_loss" not in metrics.model_dump()


# ---------------------------------------------------------------------------
# Uploads: L8, K12-low
# ---------------------------------------------------------------------------


def test_shadow_report_rejects_trailing_newline_in_id():
    app = FastAPI()
    uploads_routes.register_uploads_routes(app, require_auth=lambda: None)
    client = TestClient(app)

    response = client.get("/shadow-reports/shadow_0123abcd%0A")

    assert response.status_code == 400


def test_upload_body_limit_rejects_before_handler(tmp_path, monkeypatch):
    host = SimpleNamespace(UPLOADS_DIR=tmp_path, MAX_UPLOAD_SIZE=1024, _UPLOAD_CHUNK_SIZE=4)
    monkeypatch.setitem(sys.modules, "api_server", host)
    app = FastAPI()
    uploads_routes.register_uploads_routes(app, require_auth=lambda: None)
    client = TestClient(app)

    response = client.post(
        "/upload",
        files={"file": ("malware.exe", b"x" * (128 * 1024), "application/octet-stream")},
    )

    assert response.status_code == 413
    assert list(tmp_path.iterdir()) == []


# ---------------------------------------------------------------------------
# Desk routes: L10, K12-low
# ---------------------------------------------------------------------------


def _desk_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    monkeypatch.delenv("VIBE_TRADING_HOME", raising=False)
    monkeypatch.delenv("API_AUTH_KEY", raising=False)
    monkeypatch.setattr(api_server, "_API_KEY", "")
    return TestClient(api_server.app, client=("127.0.0.1", 50000), raise_server_exceptions=False)


def test_desk_run_malformed_definition_artifact_returns_422(tmp_path, monkeypatch):
    client = _desk_client(tmp_path, monkeypatch)
    store = SwarmStore(swarm_runs_root())
    run_dir = store.create_run(
        SwarmRun(id="broken-desk", preset_name="legacy", kind="desk", created_at="2026-12-10T00:00:00+00:00")
    )
    (run_dir / "desk").mkdir()
    (run_dir / "desk" / "definition.json").write_text("{", encoding="utf-8")

    assert client.get("/api/desk/runs/broken-desk/evidence").status_code == 422
    assert client.get("/api/desk/runs/broken-desk/debates").status_code == 422


def test_desk_run_malformed_node_artifacts_return_422(tmp_path, monkeypatch):
    client = _desk_client(tmp_path, monkeypatch)
    store = SwarmStore(swarm_runs_root())
    run_dir = store.create_run(
        SwarmRun(id="bad-node", preset_name="legacy", kind="desk", created_at="2026-12-10T00:00:00+00:00")
    )
    (run_dir / "desk").mkdir()
    (run_dir / "desk" / "definition.json").write_text(
        json.dumps(asdict(load_definition("builtin/investment_committee"))), encoding="utf-8"
    )
    nodes = run_dir / "desk" / "nodes"
    nodes.mkdir()
    (nodes / "collect.json").write_text("{", encoding="utf-8")
    assert client.get("/api/desk/runs/bad-node/evidence?node_id=collect").status_code == 422

    (nodes / "collect.json").write_text('{"result": {}}', encoding="utf-8")
    assert client.get("/api/desk/runs/bad-node/evidence?node_id=collect").status_code == 422

    (nodes / "bull_bear_debate.json").write_text('{"debate": "not-a-mapping"}', encoding="utf-8")
    assert client.get("/api/desk/runs/bad-node/debates").status_code == 422

    (nodes / "collect.json").unlink()
    assert client.get("/api/desk/runs/bad-node/evidence?node_id=collect").status_code == 404


def test_desk_list_does_not_parse_every_run(tmp_path, monkeypatch):
    client = _desk_client(tmp_path, monkeypatch)
    store = SwarmStore(swarm_runs_root())
    store.create_run(
        SwarmRun(id="desk-run", preset_name="legacy", kind="desk", created_at="2026-12-10T00:00:00+00:00")
    )
    for index in range(3):
        store.create_run(
            SwarmRun(id=f"classic-{index}", preset_name="legacy", created_at="2026-12-10T00:00:00+00:00")
        )
    limits: list[int] = []
    original = SwarmStore.list_runs

    def recording(self, limit=50):
        limits.append(limit)
        return original(self, limit)

    monkeypatch.setattr(SwarmStore, "list_runs", recording)

    response = client.get("/api/desk/runs")

    assert response.status_code == 200
    assert [item["id"] for item in response.json()] == ["desk-run"]
    assert sys.maxsize not in limits


# ---------------------------------------------------------------------------
# Runs list: K12-M8
# ---------------------------------------------------------------------------


def test_runs_list_does_not_infer_success_when_state_json_is_unparseable(tmp_path, monkeypatch):
    runs_dir = tmp_path / "runs"
    monkeypatch.setattr(api_server, "RUNS_DIR", runs_dir)
    client = TestClient(api_server.app, client=("127.0.0.1", 50000))

    def make(run_id: str, *, state: str | None = None, equity: bool = False, review: bool = False) -> None:
        run_dir = runs_dir / run_id
        (run_dir / "artifacts").mkdir(parents=True)
        if state is not None:
            (run_dir / "state.json").write_text(state, encoding="utf-8")
        if equity:
            (run_dir / "artifacts" / "equity.csv").write_text("timestamp,equity\n", encoding="utf-8")
        if review:
            (run_dir / "review_report.json").write_text("{}", encoding="utf-8")

    make("run_broken", state="{invalid", equity=True)
    make("run_empty", state="{}", review=True)
    make("run_missing", equity=True)
    make("run_failed", state='{"status": "failed"}', equity=True)

    response = client.get("/runs")

    assert response.status_code == 200
    statuses = {row["run_id"]: row["status"] for row in response.json()}
    assert statuses["run_broken"] == "unknown"
    assert statuses["run_empty"] == "unknown"
    assert statuses["run_missing"] == "success"
    assert statuses["run_failed"] == "failed"
