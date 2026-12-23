"""Vault agent tool and HTTP route tests."""

from __future__ import annotations

import json
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from src.api.vault_routes import register_vault_routes
from src.tools.path_utils import FileRoots
from src.tools.vault_strategy_tool import VaultStrategyTool, run_vault_strategy

PINE_ID = "2-20-exponential-moving-average-strategy"


def _roots(tmp_path: Path) -> FileRoots:
    return FileRoots(
        reads="",
        writes="",
        runs=str(tmp_path),
        runtime_root=tmp_path,
        swarm_runs_root=tmp_path,
        home=tmp_path,
        cwd=tmp_path,
    )


def test_tool_search_get_and_coverage(tmp_path: Path):
    roots = _roots(tmp_path)
    tool = VaultStrategyTool(roots=roots)
    search = json.loads(tool.execute(action="search", query="moving average", status="translated", limit=5))
    assert search["status"] == "ok"
    assert search["result"]["total"] >= 1
    assert search["result"]["count"] <= 5
    item = search["result"]["items"][0]
    assert item["status"] == "translated"

    got = json.loads(tool.execute(action="get", strategy_id=item["id"], include_source=True))
    assert got["status"] == "ok"
    assert got["result"]["id"] == item["id"]
    assert "source" in got["result"]
    assert got["result"]["source_truncated"] in (True, False)

    coverage = json.loads(tool.execute(action="coverage"))
    assert coverage["status"] == "ok"
    assert coverage["result"]["total"] == 5806
    assert coverage["result"]["status_counts"]["translated"] >= 4000


def test_tool_materialize_and_validate(tmp_path: Path):
    roots = _roots(tmp_path)
    tool = VaultStrategyTool(roots=roots)
    run_dir = tmp_path / "runs" / "vault-test"
    materialized = json.loads(tool.execute(action="materialize", strategy_id=PINE_ID, run_dir=str(run_dir)))
    assert materialized["status"] == "ok"
    assert Path(materialized["result"]["engine_path"]).is_file()
    assert materialized["result"]["engine_hash"]

    validated = json.loads(tool.execute(action="validate", strategy_id=PINE_ID, bars=120, seed=3))
    assert validated["status"] == "ok"
    assert validated["result"]["ok"] is True
    assert validated["result"]["contract_ok"] is True


def test_tool_rejects_bad_actions_and_paths(tmp_path: Path):
    roots = _roots(tmp_path)
    tool = VaultStrategyTool(roots=roots)
    bad_action = json.loads(tool.execute(action="nope"))
    assert bad_action["status"] == "error"
    outside = json.loads(tool.execute(action="materialize", strategy_id=PINE_ID, run_dir="/tmp/not-allowed-vault"))
    assert outside["status"] == "error"
    missing = json.loads(tool.execute(action="get", strategy_id="does-not-exist"))
    assert missing["status"] == "error"


def test_run_vault_strategy_module_entry(tmp_path: Path):
    envelope = run_vault_strategy(roots=_roots(tmp_path), action="search", query="rsi", limit=3)
    assert envelope["status"] == "ok"
    assert envelope["result"]["count"] <= 3


def test_vault_routes_roundtrip():
    app = FastAPI()
    register_vault_routes(app, require_auth=lambda: None)
    client = TestClient(app)

    coverage = client.get("/vault/coverage")
    assert coverage.status_code == 200
    body = coverage.json()
    assert body["total"] == 5806
    assert body["status_counts"]["translated"] >= 4000
    assert body["vault"]["commit"] == "c9d6fa49486855899a92fea65004f440533049aa"

    search = client.get("/vault/strategies", params={"q": "moving average", "status": "translated", "limit": 5})
    assert search.status_code == 200
    page = search.json()
    assert page["total"] >= 1
    assert page["count"] <= 5
    strategy_id = page["items"][0]["id"]

    detail = client.get(f"/vault/strategies/{strategy_id}", params={"include_source": True})
    assert detail.status_code == 200
    assert detail.json()["id"] == strategy_id
    assert "source" in detail.json()

    engine = client.get(f"/vault/strategies/{PINE_ID}/engine")
    assert engine.status_code == 200
    assert "class SignalEngine" in engine.json()["engine_source"]

    validated = client.post(f"/vault/strategies/{PINE_ID}/validate", params={"bars": 120, "seed": 3})
    assert validated.status_code == 200
    assert validated.json()["ok"] is True

    missing = client.get("/vault/strategies/does-not-exist")
    assert missing.status_code == 404


def test_tool_smoke_rejects_run_root_outside_allowed_roots(tmp_path: Path):
    roots = _roots(tmp_path)
    tool = VaultStrategyTool(roots=roots)
    outside = tmp_path.parent / "not-allowed-vault-smoke"
    result = json.loads(tool.execute(action="smoke", strategy_id=PINE_ID, run_root=str(outside)))
    assert result["status"] == "error"
    assert "outside allowed run roots" in result["error"]
    assert not outside.exists()


def test_tool_smoke_passes_bound_roots_to_backtest(tmp_path: Path, monkeypatch):
    import src.tools.backtest_tool as backtest_tool

    seen = {}

    def fake_run_backtest(run_dir, roots):
        seen["roots"] = roots
        return json.dumps({"status": "ok", "metrics": {"trade_count": 1}})

    monkeypatch.setattr(backtest_tool, "run_backtest", fake_run_backtest)
    roots = _roots(tmp_path)
    tool = VaultStrategyTool(roots=roots)
    result = json.loads(
        tool.execute(action="smoke", strategy_id=PINE_ID, run_root=str(tmp_path / "smoke"), bars=60, seed=2)
    )
    assert result["status"] == "ok"
    assert result["result"]["ok"] is True
    assert seen["roots"] is roots
