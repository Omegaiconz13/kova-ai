"""Port every Quant Trading Vault strategy into a SignalEngine or a reason.

``port_all`` walks the committed catalog, translates Pine strategies through
the Pine translator/codegen, ports recognizable FMZ JavaScript/Python
templates, and records a specific reason code for everything that cannot be
ported. The result is written to ``coverage.json.gz`` beside the catalog.
"""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any, Callable, Iterable

from .catalog import (
    DEFAULT_CATALOG_PATH,
    DEFAULT_COVERAGE_PATH,
    build_coverage_file,
    load_catalog,
)
from .fmz import NOT_PORTABLE_MESSAGES, port_fmz
from .pine.codegen import generate_engine_source
from .pine.translator import translate_pine

PORT_SCHEMA_VERSION = 1

_NOT_PORTABLE_LANGUAGES = {
    "MyLanguage": "mylanguage_proprietary",
    "cpp": "cpp_low_latency",
}


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _base_row(record: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": record["id"],
        "slug": record.get("slug"),
        "name": record.get("name"),
        "language": record.get("language"),
    }


def _emit_engine(emit_dir: str | Path | None, record: dict[str, Any], engine_source: str) -> None:
    if emit_dir is None:
        return
    slug = str(record.get("slug") or record["id"])
    target = Path(emit_dir) / slug / "signal_engine.py"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(engine_source, encoding="utf-8")


def port_record(
    record: dict[str, Any],
    *,
    vault_commit: str = "",
    emit_dir: str | Path | None = None,
) -> dict[str, Any]:
    """Port one catalog record and return its coverage row.

    Args:
        record: Catalog strategy record (must include ``id`` and ``language``).
        vault_commit: Pinned vault commit recorded in generated engine headers.
        emit_dir: Optional directory to write standalone ``signal_engine.py``
            files for translated strategies (``<emit_dir>/<slug>/signal_engine.py``).

    Returns:
        Coverage row with ``status`` in ``translated`` / ``unsupported`` /
        ``not_portable`` and a ``reason_code`` when not translated.
    """
    row = _base_row(record)
    language = str(record.get("language") or "")
    source = str(record.get("source") or "")
    name = str(record.get("name") or record.get("slug") or record["id"])
    author = str(record.get("author") or "")
    source_url = str(record.get("detail_url") or "")

    if language == "PineScript":
        try:
            result = translate_pine(source)
        except Exception as exc:  # pragma: no cover - defensive
            row.update(
                status="unsupported",
                reason_code="translator_error",
                reason=f"Pine translator raised {type(exc).__name__}: {exc}",
            )
            return row
        if result.status == "translated" and result.program is not None:
            try:
                engine = generate_engine_source(
                    result,
                    strategy_id=str(record["id"]),
                    name=name,
                    author=author,
                    language=language,
                    source_url=source_url,
                    vault_commit=vault_commit,
                )
            except Exception as exc:  # pragma: no cover - defensive
                row.update(
                    status="unsupported",
                    reason_code="codegen_error",
                    reason=f"Pine codegen raised {type(exc).__name__}: {exc}",
                )
                return row
            row.update(
                status="translated",
                reason_code=None,
                reason=None,
                template="pine",
                inputs=result.inputs,
                decl=result.decl,
                warnings=result.warnings,
                engine_hash=_sha256(engine),
                engine_lines=engine.count("\n") + 1,
            )
            _emit_engine(emit_dir, record, engine)
            return row
        row.update(
            status="unsupported",
            reason_code=result.reason_code or "unsupported",
            reason=result.reason or "Pine source uses unsupported features",
        )
        return row

    if language in _NOT_PORTABLE_LANGUAGES:
        code = _NOT_PORTABLE_LANGUAGES[language]
        row.update(
            status="not_portable",
            reason_code=code,
            reason=NOT_PORTABLE_MESSAGES.get(code, code),
        )
        return row

    if language in ("javascript", "python"):
        try:
            result = port_fmz(
                source,
                language,
                strategy_id=str(record["id"]),
                name=name,
                author=author,
                source_url=source_url,
                vault_commit=vault_commit,
                arguments=record.get("arguments") or [],
            )
        except Exception as exc:  # pragma: no cover - defensive
            row.update(
                status="not_portable",
                reason_code="fmz_port_error",
                reason=f"FMZ porter raised {type(exc).__name__}: {exc}",
            )
            return row
        if result.status == "translated" and result.engine_source is not None:
            row.update(
                status="translated",
                reason_code=None,
                reason=None,
                template=result.template,
                params=result.params,
                engine_hash=_sha256(result.engine_source),
                engine_lines=result.engine_source.count("\n") + 1,
            )
            _emit_engine(emit_dir, record, result.engine_source)
            return row
        row.update(
            status="not_portable",
            reason_code=result.reason_code or "fmz_exchange_bot",
            reason=result.reason or NOT_PORTABLE_MESSAGES.get(result.reason_code or "", "not portable"),
        )
        return row

    row.update(
        status="not_portable",
        reason_code="unknown_language",
        reason=f"Unsupported vault language {language!r}",
    )
    return row


def summarize(rows: Iterable[dict[str, Any]], *, vault_commit: str = "", total: int | None = None) -> dict[str, Any]:
    """Aggregate coverage rows into the summary stored in ``coverage.json.gz``."""
    status_counts: dict[str, int] = {}
    reason_counts: dict[str, int] = {}
    template_counts: dict[str, int] = {}
    language_status: dict[str, dict[str, int]] = {}
    reason_by_language: dict[str, dict[str, int]] = {}
    count = 0
    for row in rows:
        count += 1
        status = str(row.get("status") or "unknown")
        language = str(row.get("language") or "unknown")
        status_counts[status] = status_counts.get(status, 0) + 1
        language_status.setdefault(language, {})
        language_status[language][status] = language_status[language].get(status, 0) + 1
        if status == "translated":
            template = str(row.get("template") or "unknown")
            template_counts[template] = template_counts.get(template, 0) + 1
        else:
            code = str(row.get("reason_code") or "unknown")
            reason_counts[code] = reason_counts.get(code, 0) + 1
            reason_by_language.setdefault(language, {})
            reason_by_language[language][code] = reason_by_language[language].get(code, 0) + 1
    return {
        "schema_version": PORT_SCHEMA_VERSION,
        "vault_commit": vault_commit,
        "total": total if total is not None else count,
        "status_counts": dict(sorted(status_counts.items())),
        "reason_counts": dict(sorted(reason_counts.items(), key=lambda item: (-item[1], item[0]))),
        "template_counts": dict(sorted(template_counts.items(), key=lambda item: (-item[1], item[0]))),
        "language_status": {key: dict(sorted(value.items())) for key, value in sorted(language_status.items())},
        "reason_by_language": {
            key: dict(sorted(value.items(), key=lambda item: (-item[1], item[0])))
            for key, value in sorted(reason_by_language.items())
        },
    }


def port_all(
    catalog_or_path: dict[str, Any] | str | Path | None = None,
    out_path: str | Path | None = DEFAULT_COVERAGE_PATH,
    *,
    vault_commit: str | None = None,
    limit: int | None = None,
    progress: Callable[[int, int, str], None] | None = None,
    emit_dir: str | Path | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Port every strategy in the catalog and write the coverage file.

    Args:
        catalog_or_path: Loaded catalog dict or path to a catalog ``.json.gz``
            (defaults to the committed catalog).
        out_path: Destination coverage ``.json.gz`` path; pass ``None`` to skip
            writing it.
        vault_commit: Override for the vault commit recorded in the summary.
        limit: Optional cap on strategies processed (for quick runs).
        progress: Optional callback ``(index, total, strategy_id)``.
        emit_dir: Optional directory for generated ``signal_engine.py`` files.

    Returns:
        ``(rows, summary)`` where ``rows`` are per-strategy coverage rows.
    """
    if isinstance(catalog_or_path, dict):
        catalog = catalog_or_path
    else:
        catalog = load_catalog(catalog_or_path)
    commit = vault_commit or str(catalog.get("vault", {}).get("commit") or "")
    records = list(catalog.get("strategies", []))
    if limit is not None:
        records = records[:limit]
    rows: list[dict[str, Any]] = []
    total = len(records)
    for index, record in enumerate(records, start=1):
        rows.append(port_record(record, vault_commit=commit, emit_dir=emit_dir))
        if progress is not None:
            progress(index, total, str(record.get("id")))
    summary = summarize(rows, vault_commit=commit, total=total)
    if out_path is not None:
        build_coverage_file(rows, out_path, summary=summary)
    return rows, summary
