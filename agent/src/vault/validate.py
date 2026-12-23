"""Validation harness for generated vault SignalEngines.

Two layers:

* :func:`validate_engine_source` checks syntax, the backtest runner's AST
  security guard, instantiation with default parameters, and the
  ``generate(data_map)`` contract on deterministic synthetic OHLCV bars.
* :func:`run_smoke_backtest` writes a frozen synthetic snapshot and runs the
  real backtest tool subprocess on the generated engine, returning the metrics
  it produced. Synthetic data is used only for contract smoke tests; it is
  labeled ``synthetic`` in the manifest and never presented as market results.
"""

from __future__ import annotations

import hashlib
import json
import tempfile
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from .materialize import materialize

SYNTHETIC_SYMBOL = "AAPL.US"
DEFAULT_BARS = 300
DEFAULT_SEED = 7


def synthetic_ohlcv(
    bars: int = DEFAULT_BARS,
    *,
    seed: int = DEFAULT_SEED,
    start: str = "2024-01-02",
    freq: str = "B",
) -> pd.DataFrame:
    """Return deterministic synthetic OHLCV bars for contract smoke tests.

    Args:
        bars: Number of bars.
        seed: NumPy random seed.
        start: First timestamp.
        freq: Pandas date_range frequency (business days by default).

    Returns:
        DataFrame with ``open``, ``high``, ``low``, ``close``, ``volume`` and a
        DatetimeIndex.
    """
    index = pd.date_range(start, periods=bars, freq=freq)
    rng = np.random.default_rng(seed)
    steps = rng.normal(0.0, 0.8, bars)
    close = pd.Series(100.0 + np.cumsum(steps), index=index)
    close = close.clip(lower=1.0)
    open_ = close.shift(1).fillna(close.iloc[0])
    high = pd.concat([open_, close], axis=1).max(axis=1) + 0.5
    low = pd.concat([open_, close], axis=1).min(axis=1) - 0.5
    volume = pd.Series(100_000.0, index=index)
    return pd.DataFrame(
        {"open": open_, "high": high, "low": low, "close": close, "volume": volume},
        index=index,
    )


def _check_ast_guard(source: str) -> tuple[bool, str | None]:
    try:
        from backtest.runner import _validate_signal_engine_source
    except Exception as exc:  # pragma: no cover - import path depends on caller
        return True, f"ast_guard_skipped: {type(exc).__name__}: {exc}"
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "signal_engine.py"
        path.write_text(source, encoding="utf-8")
        try:
            _validate_signal_engine_source(path)
        except Exception as exc:
            return False, f"{type(exc).__name__}: {exc}"
    return True, None


def validate_engine_source(
    source: str,
    *,
    strategy_id: str = "",
    name: str = "",
    language: str = "",
    template: str = "",
    bars: int = DEFAULT_BARS,
    seed: int = DEFAULT_SEED,
) -> dict[str, Any]:
    """Run syntax, AST-guard, load, and signal-contract checks on an engine.

    Args:
        source: Generated ``signal_engine.py`` text.
        strategy_id: Vault strategy id (for reporting).
        name: Strategy name (for reporting).
        language: Vault language (for reporting).
        template: Port template (for reporting).
        bars: Synthetic bar count.
        seed: Synthetic data seed.

    Returns:
        Dict with ``ok``, per-check booleans, signal activity counts, and an
        ``error`` string when a check failed.
    """
    result: dict[str, Any] = {
        "id": strategy_id,
        "name": name,
        "language": language,
        "template": template,
        "ok": False,
        "syntax_ok": False,
        "ast_guard_ok": False,
        "load_ok": False,
        "contract_ok": False,
        "signal_changes": 0,
        "nonzero_bars": 0,
        "error": None,
    }
    try:
        code = compile(source, f"<vault:{strategy_id or 'engine'}>", "exec")
        result["syntax_ok"] = True
    except SyntaxError as exc:
        result["error"] = f"syntax: {exc}"
        return result

    ast_ok, ast_note = _check_ast_guard(source)
    result["ast_guard_ok"] = ast_ok
    if ast_note:
        result["ast_guard_note"] = ast_note
    if not ast_ok:
        result["error"] = f"ast_guard: {ast_note}"
        return result

    namespace: dict[str, Any] = {}
    try:
        exec(code, namespace)
        engine_cls = namespace.get("SignalEngine")
        if engine_cls is None:
            result["error"] = "SignalEngine class not found"
            return result
        engine = engine_cls()
        result["load_ok"] = True
    except Exception as exc:
        result["error"] = f"load: {type(exc).__name__}: {exc}"
        return result

    frame = synthetic_ohlcv(bars, seed=seed)
    try:
        signals = engine.generate({SYNTHETIC_SYMBOL: frame})
    except Exception as exc:
        result["error"] = f"generate: {type(exc).__name__}: {exc}"
        return result

    if not isinstance(signals, dict) or SYNTHETIC_SYMBOL not in signals:
        result["error"] = "generate() did not return a mapping containing the input symbol"
        return result
    series = signals[SYNTHETIC_SYMBOL]
    if not isinstance(series, pd.Series):
        result["error"] = f"generate() returned {type(series).__name__}, expected pandas.Series"
        return result
    if len(series) != len(frame):
        result["error"] = f"signal length {len(series)} != bar count {len(frame)}"
        return result
    values = pd.to_numeric(series, errors="coerce")
    finite = values.dropna()
    if finite.empty:
        result["error"] = "signal series is empty or all-NaN"
        return result
    if not np.isfinite(finite.to_numpy()).all():
        result["error"] = "signal contains non-finite values"
        return result
    if float(finite.min()) < -1.0 - 1e-9 or float(finite.max()) > 1.0 + 1e-9:
        result["error"] = f"signal outside [-1, 1]: min={finite.min()} max={finite.max()}"
        return result
    result["contract_ok"] = True
    result["signal_changes"] = int((finite.diff().fillna(0.0) != 0.0).sum())
    result["nonzero_bars"] = int((finite != 0.0).sum())
    result["ok"] = True
    return result


def validate_strategy(
    strategy_id: str,
    *,
    bars: int = DEFAULT_BARS,
    seed: int = DEFAULT_SEED,
) -> dict[str, Any]:
    """Materialize a vault strategy and validate its generated engine."""
    try:
        materialized = materialize(strategy_id)
    except Exception as exc:
        return {
            "id": strategy_id,
            "ok": False,
            "error": f"materialize: {type(exc).__name__}: {exc}",
        }
    return validate_engine_source(
        materialized["engine_source"],
        strategy_id=materialized["id"],
        name=materialized["name"],
        language=materialized["language"],
        template=str(materialized.get("template") or ""),
        bars=bars,
        seed=seed,
    )


def prepare_smoke_run(
    strategy_id: str,
    run_root: str | Path | None = None,
    *,
    bars: int = DEFAULT_BARS,
    seed: int = DEFAULT_SEED,
    roots: Any = None,
) -> dict[str, Any]:
    """Write a run directory with a frozen synthetic snapshot and engine.

    Args:
        strategy_id: Vault strategy id or slug.
        run_root: Root directory for smoke runs (defaults to
            ``~/.vibe-trading/runs/vault-smoke``).
        bars: Synthetic bar count.
        seed: Synthetic data seed.
        roots: Optional host file roots; when supplied, ``run_root`` must
            resolve inside an allowed run root before any files are written.

    Returns:
        Dict with ``run_dir``, ``manifest``, ``config``, and materialization
        metadata.
    """
    if run_root is not None:
        root = Path(run_root).expanduser()
    elif roots is not None and getattr(roots, "home", None) is not None:
        root = Path(roots.home) / ".vibe-trading" / "runs" / "vault-smoke"
    else:
        root = Path.home() / ".vibe-trading" / "runs" / "vault-smoke"
    if roots is not None:
        from src.tools.path_utils import safe_run_dir

        root = safe_run_dir(str(root), roots=roots)
    materialized = materialize(strategy_id)
    slug = str(materialized.get("slug") or materialized["id"])
    run_dir = root / slug
    code_dir = run_dir / "code"
    code_dir.mkdir(parents=True, exist_ok=True)
    (code_dir / "signal_engine.py").write_text(materialized["engine_source"], encoding="utf-8")
    snapshot = run_dir / "snapshot"
    snapshot.mkdir(parents=True, exist_ok=True)
    frame = synthetic_ohlcv(bars, seed=seed)
    csv_path = snapshot / "frame-0.csv"
    frame.to_csv(csv_path)
    sha = hashlib.sha256(csv_path.read_bytes()).hexdigest()
    manifest = {
        "schema_version": 1,
        "interval": "1D",
        "frames": {
            SYNTHETIC_SYMBOL: {"path": "frame-0.csv", "sha256": sha, "rows": len(frame)}
        },
        "sources": ["synthetic"],
    }
    manifest_path = snapshot / "manifest.json"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    config = {
        "source": "auto",
        "codes": [SYNTHETIC_SYMBOL],
        "start_date": frame.index[0].date().isoformat(),
        "end_date": frame.index[-1].date().isoformat(),
        "interval": "1D",
        "initial_cash": 100_000,
        "frozen_data_manifest": str(manifest_path),
    }
    config_path = run_dir / "config.json"
    config_path.write_text(json.dumps(config), encoding="utf-8")
    return {
        "run_dir": str(run_dir),
        "manifest": str(manifest_path),
        "config": str(config_path),
        "materialized": materialized,
        "synthetic": True,
    }


def run_smoke_backtest(
    strategy_id: str,
    run_root: str | Path | None = None,
    *,
    bars: int = DEFAULT_BARS,
    seed: int = DEFAULT_SEED,
    roots: Any = None,
) -> dict[str, Any]:
    """Run the real backtest tool on a synthetic frozen snapshot.

    Args:
        strategy_id: Vault strategy id or slug.
        run_root: Root directory for smoke runs.
        bars: Synthetic bar count.
        seed: Synthetic data seed.
        roots: Optional host file roots; when supplied, the smoke run is
            validated against and executed with those roots.

    Returns:
        Dict with ``ok``, ``run_dir``, ``synthetic``, ``metrics``, and the raw
        backtest tool response.
    """
    from src.tools.backtest_tool import run_backtest
    from src.tools.path_utils import FileRoots

    prepared = prepare_smoke_run(strategy_id, run_root, bars=bars, seed=seed, roots=roots)
    run_dir = Path(prepared["run_dir"])
    if roots is None:
        root = run_dir.parent
        roots = FileRoots(
            reads="",
            writes="",
            runs=str(root),
            runtime_root=Path.home() / ".vibe-trading",
            swarm_runs_root=Path.home() / ".vibe-trading" / "runs",
            home=Path.home(),
            cwd=Path.cwd(),
        )
    response = json.loads(run_backtest(str(run_dir), roots=roots))
    metrics = response.get("metrics") or response.get("summary") or {}
    return {
        "ok": response.get("status") == "ok",
        "id": prepared["materialized"]["id"],
        "name": prepared["materialized"]["name"],
        "run_dir": str(run_dir),
        "synthetic": True,
        "metrics": metrics,
        "response": response,
    }
