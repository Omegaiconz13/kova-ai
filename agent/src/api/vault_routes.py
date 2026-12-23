"""Quant Trading Vault HTTP routes for the Web UI.

Mounted by ``agent/api_server.py`` via ``register_vault_routes(app)``.

Routes (auth via the caller-supplied ``require_auth`` dependency):

- ``GET  /vault/coverage``                       — port coverage summary and counts
- ``GET  /vault/strategies``                     — search/filter the catalog
- ``GET  /vault/strategies/{strategy_id}``       — one strategy's metadata and port status
- ``GET  /vault/strategies/{strategy_id}/engine`` — materialized SignalEngine source
- ``POST /vault/strategies/{strategy_id}/validate`` — syntax/AST/contract validation
"""

from __future__ import annotations

import logging
from typing import Any, Callable

from fastapi import Depends, FastAPI, HTTPException, Query

logger = logging.getLogger(__name__)


def register_vault_routes(
    app: FastAPI,
    require_auth: Callable[..., Any] | None = None,
) -> None:
    """Mount the vault routes onto ``app``.

    Args:
        app: The host FastAPI app.
        require_auth: Header-auth dependency for JSON endpoints. When omitted,
            it is resolved from the host ``api_server`` module.
    """
    if require_auth is None:
        import sys as _sys

        host = _sys.modules.get("api_server") or _sys.modules.get("agent.api_server")
        if host is None:  # pragma: no cover - only triggers on unusual import setups
            raise RuntimeError(
                "register_vault_routes: api_server module not in sys.modules; pass require_auth explicitly"
            )
        require_auth = host.require_auth

    def _catalog():
        from src.vault.catalog import get_catalog

        return get_catalog()

    @app.get("/vault/coverage", dependencies=[Depends(require_auth)])
    async def vault_coverage():
        """Return the committed port coverage summary and catalog facets."""
        catalog = _catalog()
        return {
            "vault": catalog.header.get("vault"),
            "total": len(catalog),
            "summary": catalog.coverage_summary,
            "status_counts": catalog.status_counts(),
            "reason_counts": catalog.reason_counts(),
            "languages": catalog.languages(),
            "top_authors": catalog.authors(20),
            "top_indicators": catalog.indicators(30),
        }

    @app.get("/vault/strategies", dependencies=[Depends(require_auth)])
    async def vault_search(
        q: str | None = Query(None, max_length=200),
        language: str | None = Query(None, max_length=32),
        author: str | None = Query(None, max_length=120),
        indicator: str | None = Query(None, max_length=64),
        status: str | None = Query(None, max_length=32),
        reason_code: str | None = Query(None, max_length=64),
        limit: int = Query(20, ge=1, le=100),
        offset: int = Query(0, ge=0),
    ):
        """Search the vault catalog with optional filters."""
        catalog = _catalog()
        return catalog.search(
            q,
            language=language,
            author=author,
            indicator=indicator,
            status=status,
            reason_code=reason_code,
            limit=limit,
            offset=offset,
        )

    @app.get("/vault/strategies/{strategy_id}", dependencies=[Depends(require_auth)])
    async def vault_get(strategy_id: str, include_source: bool = Query(False)):
        """Return one strategy's metadata, port status, and optional source."""
        catalog = _catalog()
        record = catalog.find(strategy_id)
        if record is None:
            raise HTTPException(status_code=404, detail=f"vault strategy not found: {strategy_id}")
        out = {key: value for key, value in record.items() if key != "source"}
        source = str(record.get("source") or "")
        out["source_lines"] = record.get("source_lines") or source.count("\n") + 1
        if include_source:
            out["source"] = source
        return out

    @app.get("/vault/strategies/{strategy_id}/engine", dependencies=[Depends(require_auth)])
    async def vault_engine(strategy_id: str):
        """Materialize and return the generated ``signal_engine.py`` source."""
        from src.vault.materialize import materialize

        try:
            materialized = materialize(strategy_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return materialized

    @app.post("/vault/strategies/{strategy_id}/validate", dependencies=[Depends(require_auth)])
    async def vault_validate(
        strategy_id: str,
        bars: int = Query(300, ge=30, le=5000),
        seed: int = Query(7),
    ):
        """Run syntax, AST-guard, and synthetic signal-contract checks."""
        from src.vault.validate import validate_strategy

        return validate_strategy(strategy_id, bars=bars, seed=seed)
