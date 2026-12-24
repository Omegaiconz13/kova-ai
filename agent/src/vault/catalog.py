"""Compact catalog for the Quant Trading Vault.

The committed catalog lives at ``agent/src/vault/data/catalog.json.gz`` and is
built reproducibly from a pinned vault commit by
``tools/quant_vault_ingest.py``. It carries every strategy's metadata and
source code (gzip-compressed) so the translator and materializer work without
the 57 MB upstream checkout.

Port results (translated / unsupported / not-portable) live beside it in
``coverage.json.gz``; the catalog merges them on read so search can filter by
status without duplicating the source code.
"""

from __future__ import annotations

import gzip
import json
import os
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterable

from .parser import VaultSpec, parse_vault

DATA_DIR = Path(__file__).resolve().parent / "data"
DEFAULT_CATALOG_PATH = DATA_DIR / "catalog.json.gz"
DEFAULT_COVERAGE_PATH = DATA_DIR / "coverage.json.gz"

VAULT_REPO = "https://github.com/brainbrick-trades/The-Quant-Trading-Vault"
VAULT_LICENSE = "MIT"
CATALOG_SCHEMA_VERSION = 1

_SUMMARY_FIELDS = (
    "id",
    "slug",
    "name",
    "author",
    "language",
    "description",
    "arguments",
    "backtest",
    "indicators",
    "source_lines",
    "content_hash",
    "detail_url",
    "last_modified",
    "description_truncated",
)


def _write_gzip_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    tmp = path.with_name(path.name + ".tmp")
    with tmp.open("wb") as handle:
        with gzip.GzipFile(filename="", mode="wb", fileobj=handle, compresslevel=9, mtime=0) as gz:
            gz.write(raw)
    os.replace(tmp, path)


def _read_gzip_json(path: Path) -> Any:
    with gzip.open(path, "rt", encoding="utf-8") as handle:
        return json.load(handle)


def build_catalog(
    vault_dir: str | Path,
    out_path: str | Path = DEFAULT_CATALOG_PATH,
    *,
    commit: str | None = None,
    repo: str = VAULT_REPO,
    license_name: str = VAULT_LICENSE,
) -> dict[str, Any]:
    """Parse a vault checkout and write the compact gzip catalog.

    Args:
        vault_dir: Path to the vault repository root.
        out_path: Destination ``.json.gz`` path.
        commit: Pinned vault commit hash recorded in the catalog header.
        repo: Upstream repository URL.
        license_name: Upstream license name.

    Returns:
        The catalog header (without the strategy list).
    """
    specs = parse_vault(vault_dir)
    language_counts: dict[str, int] = {}
    for spec in specs:
        language_counts[spec.language] = language_counts.get(spec.language, 0) + 1
    payload = {
        "schema_version": CATALOG_SCHEMA_VERSION,
        "vault": {
            "repo": repo,
            "commit": commit,
            "license": license_name,
        },
        "count": len(specs),
        "language_counts": dict(sorted(language_counts.items())),
        "strategies": [spec.to_dict() for spec in specs],
    }
    _write_gzip_json(Path(out_path), payload)
    return {key: value for key, value in payload.items() if key != "strategies"}


def build_coverage_file(
    results: Iterable[dict[str, Any]],
    out_path: str | Path = DEFAULT_COVERAGE_PATH,
    *,
    summary: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Write the port/validation results keyed by strategy id.

    Args:
        results: Iterable of per-strategy result dicts (must carry ``id``).
        out_path: Destination ``.json.gz`` path.
        summary: Optional aggregate summary stored alongside the rows.

    Returns:
        The written payload.
    """
    rows: dict[str, dict[str, Any]] = {}
    for row in results:
        strategy_id = row["id"]
        rows[strategy_id] = {key: value for key, value in row.items() if key != "id"}
    payload = {
        "schema_version": CATALOG_SCHEMA_VERSION,
        "summary": summary or {},
        "results": rows,
    }
    _write_gzip_json(Path(out_path), payload)
    return payload


@lru_cache(maxsize=4)
def _load_gzip_cached(path_str: str, mtime_ns: int) -> dict[str, Any]:
    del mtime_ns
    return _read_gzip_json(Path(path_str))


def load_coverage(path: str | Path | None = None) -> dict[str, Any]:
    """Load the coverage file, returning an empty mapping when absent."""
    target = Path(path) if path is not None else DEFAULT_COVERAGE_PATH
    if not target.is_file():
        return {"schema_version": CATALOG_SCHEMA_VERSION, "summary": {}, "results": {}}
    return _load_gzip_cached(str(target), target.stat().st_mtime_ns)


def load_catalog(path: str | Path | None = None) -> dict[str, Any]:
    """Load the committed catalog (cached by path and mtime)."""
    target = Path(path) if path is not None else DEFAULT_CATALOG_PATH
    if not target.is_file():
        raise FileNotFoundError(
            f"vault catalog not found at {target}; run tools/quant_vault_ingest.py"
        )
    return _load_gzip_cached(str(target), target.stat().st_mtime_ns)


def _summary(record: dict[str, Any], coverage: dict[str, Any] | None) -> dict[str, Any]:
    out = {key: record.get(key) for key in _SUMMARY_FIELDS if key in record}
    if coverage is not None:
        out["status"] = coverage.get("status", "unknown")
        out["reason_code"] = coverage.get("reason_code")
        out["reason"] = coverage.get("reason")
    return out


def _search_blob(record: dict[str, Any]) -> str:
    parts = [
        record.get("name") or "",
        record.get("id") or "",
        record.get("author") or "",
        record.get("description") or "",
        " ".join(record.get("indicators") or []),
        record.get("source") or "",
    ]
    return "\n".join(parts).lower()


class VaultCatalog:
    """Read-only search/filter facade over the vault catalog."""

    def __init__(
        self,
        catalog: dict[str, Any] | None = None,
        coverage: dict[str, Any] | None = None,
    ) -> None:
        self._catalog = catalog if catalog is not None else load_catalog()
        self._coverage_payload = coverage if coverage is not None else load_coverage()
        self._coverage: dict[str, dict[str, Any]] = self._coverage_payload.get("results", {})
        self._records: list[dict[str, Any]] = self._catalog.get("strategies", [])
        self._by_id: dict[str, dict[str, Any]] = {row["id"]: row for row in self._records}

    @property
    def header(self) -> dict[str, Any]:
        return {key: value for key, value in self._catalog.items() if key != "strategies"}

    @property
    def coverage_summary(self) -> dict[str, Any]:
        return self._coverage_payload.get("summary", {})

    def __len__(self) -> int:
        return len(self._records)

    def ids(self) -> list[str]:
        return [row["id"] for row in self._records]

    def languages(self) -> list[str]:
        return sorted({row.get("language", "") for row in self._records if row.get("language")})

    def authors(self, limit: int = 100) -> list[dict[str, Any]]:
        counts: dict[str, int] = {}
        for row in self._records:
            author = row.get("author") or ""
            if author:
                counts[author] = counts.get(author, 0) + 1
        ranked = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
        return [{"author": name, "count": count} for name, count in ranked[:limit]]

    def indicators(self, limit: int = 100) -> list[dict[str, Any]]:
        counts: dict[str, int] = {}
        for row in self._records:
            for tag in row.get("indicators") or []:
                counts[tag] = counts.get(tag, 0) + 1
        ranked = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
        return [{"indicator": name, "count": count} for name, count in ranked[:limit]]

    def status_counts(self) -> dict[str, int]:
        counts: dict[str, int] = {}
        for row in self._records:
            status = self._coverage.get(row["id"], {}).get("status", "unknown")
            counts[status] = counts.get(status, 0) + 1
        return dict(sorted(counts.items()))

    def reason_counts(self) -> dict[str, int]:
        counts: dict[str, int] = {}
        for row in self._records:
            entry = self._coverage.get(row["id"], {})
            if entry.get("status") == "translated":
                continue
            code = entry.get("reason_code") or "unknown"
            counts[code] = counts.get(code, 0) + 1
        return dict(sorted(counts.items(), key=lambda item: (-item[1], item[0])))

    def find(self, key: str) -> dict[str, Any] | None:
        """Return the full record (including source) plus port status by id or slug."""
        record = self._by_id.get(key)
        if record is None:
            slug = str(key).strip().lower()
            for row in self._records:
                if row.get("slug") == slug:
                    record = row
                    break
        if record is None:
            return None
        strategy_id = record["id"]
        out = dict(record)
        entry = self._coverage.get(strategy_id)
        if entry is not None:
            out["status"] = entry.get("status", "unknown")
            out["reason_code"] = entry.get("reason_code")
            out["reason"] = entry.get("reason")
            out["port"] = entry
        else:
            out["status"] = "unknown"
            out["reason_code"] = None
            out["reason"] = None
        return out

    def get(self, strategy_id: str) -> dict[str, Any] | None:
        """Return the full record (including source) plus port status."""
        return self.find(strategy_id)

    def search(
        self,
        query: str | None = None,
        *,
        language: str | None = None,
        author: str | None = None,
        indicator: str | None = None,
        status: str | None = None,
        reason_code: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        """Search and filter the catalog.

        Args:
            query: Free-text terms; all terms must appear in the record
                (name, author, description, indicators, or source).
            language: Exact language filter (case-insensitive).
            author: Author substring filter (case-insensitive).
            indicator: Indicator tag filter (exact tag or substring).
            status: Port status filter (``translated``, ``unsupported``,
                ``not_portable``).
            reason_code: Exact reason-code filter.
            limit: Maximum rows returned.
            offset: Pagination offset.

        Returns:
            ``{"total": int, "count": int, "offset": int, "items": [...]}``.
        """
        terms = [term for term in re.split(r"\s+", (query or "").strip().lower()) if term]
        language_filter = language.strip().lower() if language else None
        author_filter = author.strip().lower() if author else None
        indicator_filter = indicator.strip().lower() if indicator else None
        status_filter = status.strip().lower() if status else None
        reason_filter = reason_code.strip() if reason_code else None

        scored: list[tuple[int, int, dict[str, Any]]] = []
        blobs: dict[str, str] = {}
        for index, record in enumerate(self._records):
            if language_filter and (record.get("language") or "").lower() != language_filter:
                continue
            if author_filter and author_filter not in (record.get("author") or "").lower():
                continue
            if indicator_filter:
                tags = [tag.lower() for tag in (record.get("indicators") or [])]
                if not any(indicator_filter == tag or indicator_filter in tag for tag in tags):
                    continue
            entry = self._coverage.get(record["id"], {})
            if status_filter and (entry.get("status") or "unknown").lower() != status_filter:
                continue
            if reason_filter and entry.get("reason_code") != reason_filter:
                continue
            score = 0
            if terms:
                blob = blobs.get(record["id"])
                if blob is None:
                    blob = _search_blob(record)
                    blobs[record["id"]] = blob
                if not all(term in blob for term in terms):
                    continue
                name = (record.get("name") or "").lower()
                author_name = (record.get("author") or "").lower()
                tags = " ".join(record.get("indicators") or []).lower()
                for term in terms:
                    if term in name:
                        score += 5
                    if term in (record.get("id") or ""):
                        score += 4
                    if term in tags:
                        score += 3
                    if term in author_name:
                        score += 2
                    score += 1
            scored.append((-score, index, record))

        scored.sort(key=lambda item: (item[0], item[1]))
        total = len(scored)
        window = scored[offset : offset + limit] if limit > 0 else []
        items = [_summary(record, self._coverage.get(record["id"])) for _, _, record in window]
        return {"total": total, "count": len(items), "offset": offset, "items": items}


def _file_mtime_ns(path: Path) -> int:
    try:
        return path.stat().st_mtime_ns
    except OSError:
        return 0


@lru_cache(maxsize=1)
def _cached_catalog(catalog_mtime_ns: int, coverage_mtime_ns: int) -> VaultCatalog:
    del catalog_mtime_ns, coverage_mtime_ns
    return VaultCatalog()


def get_catalog() -> VaultCatalog:
    """Return the shared read-only catalog facade over the committed data files.

    Keyed on both data files' mtimes so rebuilding either file is picked up
    without a server restart.
    """
    return _cached_catalog(
        _file_mtime_ns(DEFAULT_CATALOG_PATH),
        _file_mtime_ns(DEFAULT_COVERAGE_PATH),
    )
