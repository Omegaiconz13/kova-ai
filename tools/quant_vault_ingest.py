#!/usr/bin/env python3
"""Build the Quant Trading Vault catalog and port/validation coverage report.

Usage:
    python tools/quant_vault_ingest.py --vault /path/to/quant-vault \
        --commit c9d6fa49486855899a92fea65004f440533049aa

The script is reproducible: it parses every ``strategies/*.md`` file, writes
``agent/src/vault/data/catalog.json.gz``, then runs the translator over every
strategy and writes ``agent/src/vault/data/coverage.json.gz``. Pass
``--skip-port`` to rebuild only the catalog, or ``--emit-engines DIR`` to write
every translated engine as a standalone ``signal_engine.py`` for inspection.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AGENT_DIR = ROOT / "agent"
if str(AGENT_DIR) not in sys.path:
    sys.path.insert(0, str(AGENT_DIR))

from src.vault.catalog import (  # noqa: E402
    DEFAULT_CATALOG_PATH,
    DEFAULT_COVERAGE_PATH,
    build_catalog,
)
from src.vault.port import port_all  # noqa: E402


def _git_commit(vault_dir: Path) -> str | None:
    try:
        out = subprocess.run(
            ["git", "-C", str(vault_dir), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            check=True,
        )
        return out.stdout.strip() or None
    except (OSError, subprocess.CalledProcessError):
        return None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--vault", required=True, help="Path to the vault checkout")
    parser.add_argument("--commit", default=None, help="Pinned vault commit hash")
    parser.add_argument("--catalog", default=str(DEFAULT_CATALOG_PATH))
    parser.add_argument("--coverage", default=str(DEFAULT_COVERAGE_PATH))
    parser.add_argument("--skip-port", action="store_true")
    parser.add_argument("--emit-engines", default=None, help="Directory for generated engines")
    parser.add_argument("--report", default=None, help="Optional JSON report path")
    args = parser.parse_args()

    vault_dir = Path(args.vault)
    commit = args.commit or _git_commit(vault_dir)
    header = build_catalog(vault_dir, args.catalog, commit=commit)
    print(json.dumps({"catalog": header}, indent=2))
    if args.skip_port:
        return 0

    results, summary = port_all(args.catalog, args.coverage, emit_dir=args.emit_engines)
    print(json.dumps({"coverage": summary}, indent=2))
    if args.report:
        Path(args.report).write_text(
            json.dumps({"catalog": header, "coverage": summary}, indent=2),
            encoding="utf-8",
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
