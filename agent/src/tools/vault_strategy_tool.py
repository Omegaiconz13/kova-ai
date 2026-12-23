"""Quant Trading Vault tool: search, inspect, materialize, validate, coverage.

The vault catalog is committed as a compact gzip file; generated engines are
materialized on demand into a backtest run directory and validated against the
backtest runner's AST guard and the SignalEngine contract.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from src.agent.tools import BaseTool, FileBoundTool
from src.tools.path_utils import safe_run_dir

_DEFAULT_LIMIT = 20
_MAX_LIMIT = 100
_SOURCE_PREVIEW_CHARS = 8000


def _ok(result: Any) -> dict[str, Any]:
    return {"status": "ok", "result": result}


def _err(message: str) -> dict[str, Any]:
    return {"status": "error", "error": message}


def _summary_item(record: dict[str, Any]) -> dict[str, Any]:
    description = str(record.get("description") or "")
    return {
        "id": record.get("id"),
        "slug": record.get("slug"),
        "name": record.get("name"),
        "author": record.get("author"),
        "language": record.get("language"),
        "status": record.get("status"),
        "reason_code": record.get("reason_code"),
        "indicators": record.get("indicators") or [],
        "backtest": record.get("backtest"),
        "arguments_count": len(record.get("arguments") or []),
        "description": description[:240] + ("..." if len(description) > 240 else ""),
    }


def _action_search(catalog: Any, kwargs: dict[str, Any]) -> dict[str, Any]:
    limit_raw = kwargs.get("limit", _DEFAULT_LIMIT)
    try:
        limit = int(limit_raw)
    except (TypeError, ValueError, OverflowError):
        return _err(f"limit must be int, got {limit_raw!r}")
    if limit <= 0:
        return _err("limit must be > 0")
    limit = min(limit, _MAX_LIMIT)
    offset_raw = kwargs.get("offset", 0)
    try:
        offset = max(0, int(offset_raw))
    except (TypeError, ValueError, OverflowError):
        return _err(f"offset must be int, got {offset_raw!r}")
    page = catalog.search(
        kwargs.get("query"),
        language=kwargs.get("language"),
        author=kwargs.get("author"),
        indicator=kwargs.get("indicator"),
        status=kwargs.get("status"),
        reason_code=kwargs.get("reason_code"),
        limit=limit,
        offset=offset,
    )
    return {
        "total": page["total"],
        "count": page["count"],
        "offset": page["offset"],
        "items": [_summary_item(item) for item in page["items"]],
    }


def _action_get(catalog: Any, kwargs: dict[str, Any]) -> dict[str, Any]:
    strategy_id = kwargs.get("strategy_id")
    if not strategy_id or not isinstance(strategy_id, str):
        return _err("get requires strategy_id (id or slug)")
    record = catalog.find(strategy_id)
    if record is None:
        return _err(f"vault strategy not found: {strategy_id}")
    result = {key: value for key, value in record.items() if key != "source"}
    source = str(record.get("source") or "")
    result["source_lines"] = record.get("source_lines") or source.count("\n") + 1
    if kwargs.get("include_source"):
        truncated = len(source) > _SOURCE_PREVIEW_CHARS
        result["source"] = source[:_SOURCE_PREVIEW_CHARS]
        result["source_truncated"] = truncated
    else:
        result["source_hint"] = "pass include_source=true to preview the vault source"
    return result


def _action_materialize(catalog: Any, kwargs: dict[str, Any], *, roots: Any) -> dict[str, Any]:
    strategy_id = kwargs.get("strategy_id")
    if not strategy_id or not isinstance(strategy_id, str):
        return _err("materialize requires strategy_id (id or slug)")
    run_dir = kwargs.get("run_dir")
    if not run_dir or not isinstance(run_dir, str):
        return _err("materialize requires run_dir (inside an allowed run root)")
    try:
        run_path = safe_run_dir(run_dir, roots=roots)
    except ValueError as exc:
        return _err(str(exc))
    from src.vault.materialize import write_engine

    try:
        result = write_engine(run_path, strategy_id, catalog=catalog)
    except KeyError as exc:
        return _err(str(exc))
    except ValueError as exc:
        return _err(str(exc))
    return result


def _action_validate(kwargs: dict[str, Any]) -> dict[str, Any]:
    strategy_id = kwargs.get("strategy_id")
    if not strategy_id or not isinstance(strategy_id, str):
        return _err("validate requires strategy_id (id or slug)")
    bars_raw = kwargs.get("bars", 300)
    try:
        bars = int(bars_raw)
    except (TypeError, ValueError, OverflowError):
        return _err(f"bars must be int, got {bars_raw!r}")
    if bars < 30 or bars > 5000:
        return _err("bars must be between 30 and 5000")
    seed_raw = kwargs.get("seed", 7)
    try:
        seed = int(seed_raw)
    except (TypeError, ValueError, OverflowError):
        return _err(f"seed must be int, got {seed_raw!r}")
    from src.vault.validate import validate_strategy

    return validate_strategy(strategy_id, bars=bars, seed=seed)


def _action_smoke(kwargs: dict[str, Any], *, roots: Any) -> dict[str, Any]:
    strategy_id = kwargs.get("strategy_id")
    if not strategy_id or not isinstance(strategy_id, str):
        return _err("smoke requires strategy_id (id or slug)")
    if roots is None:
        return _err("smoke requires file roots")
    run_root = kwargs.get("run_root")
    if run_root is not None and not isinstance(run_root, str):
        return _err("run_root must be a string path")
    if run_root is not None:
        try:
            safe_run_dir(run_root, roots=roots)
        except ValueError as exc:
            return _err(str(exc))
    from src.vault.validate import run_smoke_backtest

    try:
        result = run_smoke_backtest(strategy_id, run_root, roots=roots)
    except Exception as exc:
        return _err(f"smoke backtest failed: {type(exc).__name__}: {exc}")
    return {
        "ok": result["ok"],
        "id": result["id"],
        "name": result["name"],
        "run_dir": result["run_dir"],
        "synthetic": True,
        "metrics": result["metrics"],
        "response_status": result["response"].get("status"),
        "error": result["response"].get("error"),
    }


def _action_coverage(catalog: Any) -> dict[str, Any]:
    summary = catalog.coverage_summary
    return {
        "vault": catalog.header.get("vault"),
        "total": len(catalog),
        "summary": summary,
        "status_counts": catalog.status_counts(),
        "reason_counts": catalog.reason_counts(),
    }


def run_vault_strategy(*, roots: Any = None, **kwargs: Any) -> dict[str, Any]:
    """Module-level entry returning a parsed envelope (dict, not JSON string)."""
    action = kwargs.get("action")
    if action not in {"search", "get", "materialize", "validate", "smoke", "coverage"}:
        return _err(f"action must be search|get|materialize|validate|smoke|coverage, got {action!r}")
    try:
        from src.vault.catalog import get_catalog

        catalog = get_catalog()
    except Exception as exc:
        return _err(f"vault catalog init failed: {type(exc).__name__}: {exc}")
    try:
        if action == "search":
            result = _action_search(catalog, kwargs)
        elif action == "get":
            result = _action_get(catalog, kwargs)
        elif action == "materialize":
            if roots is None:
                return _err("materialize requires file roots")
            result = _action_materialize(catalog, kwargs, roots=roots)
        elif action == "validate":
            result = _action_validate(kwargs)
        elif action == "smoke":
            if roots is None:
                return _err("smoke requires file roots")
            result = _action_smoke(kwargs, roots=roots)
        else:
            result = _action_coverage(catalog)
    except Exception as exc:
        return _err(f"{action} failed: {type(exc).__name__}: {exc}")
    if isinstance(result, dict) and result.get("status") == "error" and "error" in result:
        return result
    return _ok(result)


class VaultStrategyTool(FileBoundTool, BaseTool):
    """Search, inspect, materialize, and validate Quant Trading Vault strategies."""

    name = "vault_strategy"
    description = (
        "Work with the bundled Quant Trading Vault (5,806 community strategies). "
        "action=search filters by query/language/author/indicator/status/reason_code; "
        "action=get returns one strategy's metadata and port status (include_source=true previews source); "
        "action=materialize writes code/signal_engine.py into run_dir for a translated strategy; "
        "action=validate runs syntax, AST-guard, and synthetic signal-contract checks; "
        "action=smoke runs the real backtest tool on a synthetic frozen snapshot; "
        "action=coverage returns port coverage counts and reasons."
    )
    catalog_summary = "Search, inspect, materialize, and validate Quant Trading Vault strategies as kova-ai SignalEngines."
    parameters = {
        "type": "object",
        "properties": {
            "action": {
                "type": "string",
                "enum": ["search", "get", "materialize", "validate", "smoke", "coverage"],
                "description": "Which vault operation to run.",
            },
            "strategy_id": {
                "type": "string",
                "description": "Vault strategy id or slug (required for get, materialize, validate, smoke).",
            },
            "query": {
                "type": "string",
                "description": "Free-text search terms for search (all terms must match).",
            },
            "language": {
                "type": "string",
                "description": "Optional language filter for search (PineScript, javascript, python, MyLanguage, cpp).",
            },
            "author": {
                "type": "string",
                "description": "Optional author substring filter for search.",
            },
            "indicator": {
                "type": "string",
                "description": "Optional indicator tag filter for search (e.g. RSI, MACD, EMA).",
            },
            "status": {
                "type": "string",
                "enum": ["translated", "unsupported", "not_portable"],
                "description": "Optional port-status filter for search.",
            },
            "reason_code": {
                "type": "string",
                "description": "Optional exact reason-code filter for search (e.g. multi_timeframe_security).",
            },
            "limit": {
                "type": "integer",
                "default": _DEFAULT_LIMIT,
                "description": f"Maximum search rows returned (default {_DEFAULT_LIMIT}, max {_MAX_LIMIT}).",
            },
            "offset": {
                "type": "integer",
                "default": 0,
                "description": "Pagination offset for search.",
            },
            "include_source": {
                "type": "boolean",
                "default": False,
                "description": "For get: include an 8,000-character preview of the vault source.",
            },
            "run_dir": {
                "type": "string",
                "description": "For materialize: backtest run directory inside an allowed run root; code/signal_engine.py is written there.",
            },
            "bars": {
                "type": "integer",
                "default": 300,
                "description": "For validate: synthetic bar count (30-5000).",
            },
            "seed": {
                "type": "integer",
                "default": 7,
                "description": "For validate: synthetic data random seed.",
            },
            "run_root": {
                "type": "string",
                "description": "For smoke: optional root directory for the synthetic smoke run (defaults to ~/.vibe-trading/runs/vault-smoke).",
            },
        },
        "required": ["action"],
    }
    repeatable = True
    is_readonly = False
    background_safe = True

    def execute(self, **kwargs: Any) -> str:
        envelope = run_vault_strategy(roots=self.roots, **kwargs)
        return json.dumps(envelope, ensure_ascii=False)
