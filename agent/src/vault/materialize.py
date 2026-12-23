"""Materialize a vault strategy into a standalone ``signal_engine.py``.

The committed catalog stores metadata and source code, not thousands of
generated engines. This module regenerates the engine on demand from the
pinned source and verifies it against the hash recorded in ``coverage.json.gz``.
"""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any

from .catalog import VaultCatalog, get_catalog
from .fmz import port_fmz
from .pine.codegen import generate_engine_source
from .pine.translator import translate_pine


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def materialize(strategy_id: str, *, catalog: VaultCatalog | None = None) -> dict[str, Any]:
    """Regenerate the engine source for a translated vault strategy.

    Args:
        strategy_id: Vault strategy id or slug.
        catalog: Optional catalog facade (defaults to the committed catalog).

    Returns:
        Dict with metadata, port status, template/params, and ``engine_source``.

    Raises:
        KeyError: If the strategy is not in the catalog.
        ValueError: If the strategy is not translated or the regenerated engine
            does not match the hash recorded in the coverage file.
    """
    cat = catalog or get_catalog()
    record = cat.find(strategy_id)
    if record is None:
        raise KeyError(f"vault strategy not found: {strategy_id}")
    status = record.get("status")
    if status != "translated":
        reason = record.get("reason") or record.get("reason_code") or "not translated"
        raise ValueError(f"vault strategy {record['id']} is {status}: {reason}")

    language = str(record.get("language") or "")
    name = str(record.get("name") or record.get("slug") or record["id"])
    author = str(record.get("author") or "")
    source_url = str(record.get("detail_url") or "")
    vault_commit = str(cat.header.get("vault", {}).get("commit") or "")
    port = record.get("port") or {}

    inputs: list[dict[str, Any]] = []
    decl: dict[str, Any] = {}
    warnings: list[str] = []
    params: dict[str, Any] = {}
    template = port.get("template")

    if language == "PineScript":
        result = translate_pine(str(record.get("source") or ""))
        if result.status != "translated" or result.program is None:
            raise ValueError(
                f"vault strategy {record['id']} no longer translates: {result.reason_code}: {result.reason}"
            )
        engine_source = generate_engine_source(
            result,
            strategy_id=str(record["id"]),
            name=name,
            author=author,
            language=language,
            source_url=source_url,
            vault_commit=vault_commit,
        )
        inputs = result.inputs
        decl = result.decl
        warnings = result.warnings
        template = "pine"
    elif language in ("javascript", "python"):
        fmz = port_fmz(
            str(record.get("source") or ""),
            language,
            strategy_id=str(record["id"]),
            name=name,
            author=author,
            source_url=source_url,
            vault_commit=vault_commit,
            arguments=record.get("arguments") or [],
        )
        if fmz.status != "translated" or fmz.engine_source is None:
            raise ValueError(
                f"vault strategy {record['id']} no longer ports: {fmz.reason_code}: {fmz.reason}"
            )
        engine_source = fmz.engine_source
        template = fmz.template
        params = fmz.params
    else:
        raise ValueError(f"vault strategy {record['id']} has unsupported language {language!r}")

    engine_hash = _sha256(engine_source)
    expected = port.get("engine_hash")
    if expected and expected != engine_hash:
        raise ValueError(
            f"regenerated engine hash for {record['id']} does not match coverage ({engine_hash} != {expected})"
        )

    return {
        "id": record["id"],
        "slug": record.get("slug"),
        "name": name,
        "author": author,
        "language": language,
        "status": status,
        "template": template,
        "params": params,
        "inputs": inputs,
        "decl": decl,
        "warnings": warnings,
        "engine_source": engine_source,
        "engine_hash": engine_hash,
        "engine_lines": engine_source.count("\n") + 1,
        "backtest": record.get("backtest"),
        "arguments": record.get("arguments") or [],
        "indicators": record.get("indicators") or [],
        "detail_url": source_url,
        "description": record.get("description") or "",
        "source_lines": record.get("source_lines") or 0,
    }


def write_engine(run_dir: str | Path, strategy_id: str, *, catalog: VaultCatalog | None = None) -> dict[str, Any]:
    """Write ``code/signal_engine.py`` inside ``run_dir`` for a vault strategy.

    Args:
        run_dir: Backtest run directory (created if missing).
        strategy_id: Vault strategy id or slug.
        catalog: Optional catalog facade.

    Returns:
        Materialization metadata without the engine source text.
    """
    materialized = materialize(strategy_id, catalog=catalog)
    target_dir = Path(run_dir).expanduser().resolve() / "code"
    target_dir.mkdir(parents=True, exist_ok=True)
    target = target_dir / "signal_engine.py"
    target.write_text(materialized["engine_source"], encoding="utf-8")
    result = {key: value for key, value in materialized.items() if key != "engine_source"}
    result["engine_path"] = str(target)
    return result
