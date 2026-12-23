"""eToro copy/search tools return JSON errors for missing or malformed args."""

from __future__ import annotations

import json
from typing import Any

import pytest

import src.tools.trading_connector_tool as tool_mod


@pytest.mark.parametrize(
    "tool_cls",
    [
        tool_mod.EtoroCopyPrecheckTool,
        tool_mod.EtoroCopyStartTool,
        tool_mod.EtoroCopyCloseTool,
    ],
)
def test_missing_required_args_return_json_error(tool_cls: type) -> None:
    payload = json.loads(tool_cls().execute())
    assert payload["status"] == "error"
    assert payload["error"]


def test_missing_parent_cid_returns_json_error() -> None:
    payload = json.loads(tool_mod.EtoroCopyPrecheckTool().execute(amount=100.0))
    assert payload["status"] == "error"
    assert "parent_cid" in payload["error"]


def test_missing_mirror_id_returns_json_error() -> None:
    payload = json.loads(tool_mod.EtoroCopyCloseTool().execute())
    assert payload["status"] == "error"
    assert "mirror_id" in payload["error"]


@pytest.mark.parametrize("flag,expected", [("false", False), ("true", True), (False, False), (True, True)])
def test_include_rates_string_false_is_false(
    monkeypatch: pytest.MonkeyPatch, flag: Any, expected: bool
) -> None:
    seen: dict[str, Any] = {}

    def fake_search(query: str, _conn: Any, **kw: Any) -> dict:
        seen.update(kw)
        return {"status": "ok"}

    monkeypatch.setattr(tool_mod, "search_instruments", fake_search)
    payload = json.loads(
        tool_mod.EtoroSearchInstrumentsTool().execute(query="crypto", include_rates=flag)
    )
    assert payload["status"] == "ok"
    assert seen["include_rates"] is expected


def test_include_rates_malformed_returns_json_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        tool_mod,
        "search_instruments",
        lambda *a, **k: (_ for _ in ()).throw(AssertionError("must not call service")),
    )
    payload = json.loads(
        tool_mod.EtoroSearchInstrumentsTool().execute(query="crypto", include_rates="maybe")
    )
    assert payload["status"] == "error"
    assert "include_rates" in payload["error"]
