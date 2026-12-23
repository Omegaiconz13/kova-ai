"""Shadow Account persistence under the configured runtime root.

Layout:
    <runtime-root>/shadow_accounts/<shadow_id>.json   ShadowProfile
    <runtime-root>/shadow_runs/<shadow_id>/           backtest run dir
    <runtime-root>/shadow_reports/<shadow_id>.pdf     rendered report
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from src.config.paths import get_runtime_root
from src.shadow_account.models import ShadowProfile, ShadowRule

_SHADOW_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")


def _validate_shadow_id(shadow_id: str) -> str:
    """Reject ids that could escape the Shadow Account directories."""
    if not isinstance(shadow_id, str) or not _SHADOW_ID_RE.fullmatch(shadow_id):
        raise ValueError(f"invalid shadow_id: {shadow_id!r}")
    return shadow_id


def _contained_path(base: Path, name: str) -> Path:
    """Resolve ``base / name`` and refuse anything outside ``base``."""
    root = base.resolve()
    candidate = (base / name).resolve()
    if candidate != root and root not in candidate.parents:
        raise ValueError("shadow_id escapes the shadow account directory")
    return base / name


def _root() -> Path:
    """Return the Shadow Account root directory (auto-created)."""
    root = get_runtime_root()
    root.mkdir(parents=True, exist_ok=True)
    return root


def profiles_dir() -> Path:
    d = _root() / "shadow_accounts"
    d.mkdir(parents=True, exist_ok=True)
    return d


def runs_dir(shadow_id: str) -> Path:
    _validate_shadow_id(shadow_id)
    d = _contained_path(_root() / "shadow_runs", shadow_id)
    d.mkdir(parents=True, exist_ok=True)
    return d


def reports_dir() -> Path:
    d = _root() / "shadow_reports"
    d.mkdir(parents=True, exist_ok=True)
    return d


def load_profile(shadow_id: str) -> ShadowProfile:
    """Load a ShadowProfile back from disk.

    Raises:
        FileNotFoundError: No profile with that id.
    """
    _validate_shadow_id(shadow_id)
    path = _contained_path(profiles_dir(), f"{shadow_id}.json")
    if not path.exists():
        raise FileNotFoundError(f"Shadow profile not found: {shadow_id}")
    data: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    rules = tuple(
        ShadowRule(
            rule_id=r["rule_id"],
            human_text=r["human_text"],
            entry_condition=r["entry_condition"],
            exit_condition=r["exit_condition"],
            holding_days_range=tuple(r["holding_days_range"]),
            support_count=r["support_count"],
            coverage_rate=r["coverage_rate"],
            sample_trades=tuple(r["sample_trades"]),
            weight=r.get("weight", 1.0),
        )
        for r in data["rules"]
    )
    return ShadowProfile(
        shadow_id=data["shadow_id"],
        created_at=data["created_at"],
        journal_hash=data["journal_hash"],
        source_market=data["source_market"],
        profitable_roundtrips=data["profitable_roundtrips"],
        total_roundtrips=data["total_roundtrips"],
        date_range=tuple(data["date_range"]),
        profile_text=data["profile_text"],
        rules=rules,
        preferred_markets=tuple(data["preferred_markets"]),
        typical_holding_days=tuple(data["typical_holding_days"]),
    )
