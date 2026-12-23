"""One project store per runtime root for the process.

Tools, the backtest bench hook, adaptation and the catalog all open the store
here, so they share one index connection. Tests that move the runtime root
(``VIBE_TRADING_HOME``) get a fresh store for the new root.
"""

from __future__ import annotations

import json
import logging
import threading

from .store import ProjectStore, default_root

_stores: dict[str, ProjectStore] = {}
_lock = threading.RLock()  # re-entrant: the first-start import may itself open the store
logger = logging.getLogger(__name__)


def get_store() -> ProjectStore:
    """Return the process's store for the current runtime root.

    Returns:
        The shared :class:`ProjectStore`.
    """
    root = default_root().resolve()
    key = str(root)
    with _lock:
        store = _stores.get(key)
        if store is None or not store.root.exists():
            store = _stores[key] = ProjectStore(root)
            _import_once(store)
        return store


def _import_complete(store: ProjectStore) -> bool:
    """Whether the recorded import finished without errors.

    A report with ``complete: false`` (or an unreadable/legacy report) is
    retried on the next open; the id map and ``once=True`` writers make a
    re-run safe.

    Args:
        store: The store whose import report is checked.

    Returns:
        True only when ``_import/report.json`` records a complete import.
    """
    path = store.root / "_import" / "report.json"
    if not path.exists():
        return False
    try:
        report = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return False
    return isinstance(report, dict) and report.get("complete") is True


def _import_once(store: ProjectStore) -> None:
    """Import the old stores the first time a root is opened (#2518 migration).

    ``_import/report.json`` marks a finished import when ``complete`` is
    true; a run killed before it, or one that finished with errors, retries
    on the next start and the id map keeps it from importing twice. A
    failure is logged and never blocks the store.

    Args:
        store: The store just opened.
    """
    if _import_complete(store):
        return
    from .importer import Importer

    try:
        report = Importer(store).run()
    except Exception:  # noqa: BLE001 - an import failure must not take the store down
        logger.exception("importing the old research stores failed; retrying on next start")
        return
    if report.errors:
        logger.warning("research store import finished with %d errors; will retry on next start; see %s",
                       len(report.errors), store.root / "_import" / "report.json")


def reset() -> None:
    """Close and forget every shared store (tests that remove a root)."""
    with _lock:
        for store in _stores.values():
            store.close()
        _stores.clear()
