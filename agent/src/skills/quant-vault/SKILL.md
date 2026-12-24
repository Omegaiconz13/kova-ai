---
name: quant-vault
description: "Search, inspect, materialize and validate the bundled Quant Trading Vault (5,806 community strategies) as kova-ai SignalEngines. Use when the user asks for a vault strategy or wants to backtest one."
category: strategy
tools: [vault_strategy, backtest]
---

# Quant Trading Vault

## Purpose

The Quant Trading Vault (brainbrick-trades/The-Quant-Trading-Vault, MIT, pinned
commit `c9d6fa49486855899a92fea65004f440533049aa`) ships 5,806 community
strategies: 5,283 Pine Script, 362 JavaScript, 131 Python, 27 MyLanguage and 3
C++ files. kova-ai carries a compact catalog plus a reproducible port:

- **Pine Script** is parsed and translated into a JSON AST interpreted by
  `src.vault.pine_runtime`; the generated `signal_engine.py` embeds the AST and
  returns target positions in `[-1, 1]`.
- **FMZ JavaScript/Python** bar-based templates (MA trend/cross/slope/stack,
  RSI reversion, MACD cross, Bollinger reversion, MA cross + RSI filter) are
  ported by pattern; exchange bots, grid, martingale, arbitrage, websocket and
  account tools are recorded as `not_portable` with a specific reason code.
- **MyLanguage / C++** are catalog-only.

Coverage lives in `agent/src/vault/data/coverage.json.gz`; every non-translated
strategy has a `reason_code` and a human-readable `reason`.

## Tools Available

| Tool | When to use |
|------|-------------|
| `vault_strategy` | `action=search` to find strategies by query/language/author/indicator/status/reason_code; `action=get` for metadata, port status and an optional source preview; `action=materialize` to write `code/signal_engine.py` into a run directory; `action=validate` for syntax, AST-guard and synthetic contract checks; `action=smoke` to run the real backtest tool on a synthetic frozen snapshot; `action=coverage` for port counts and reasons. |
| `backtest` | Run the materialized engine on a real run directory (`config.json` plus `code/signal_engine.py`). |

## Workflow

1. **Find a strategy**: `vault_strategy(action="search", query="ema cross", status="translated", limit=10)`. Use `status="translated"` unless the user wants to see why something is unsupported.
2. **Inspect it**: `vault_strategy(action="get", strategy_id="<id or slug>", include_source=true)` to read the vault source preview, backtest header, arguments, indicators and port status.
3. **Prepare a run directory**: create `run_dir/config.json` (source, codes, dates, interval) and call `vault_strategy(action="materialize", strategy_id="...", run_dir="...")`. The tool writes `code/signal_engine.py` and returns the engine hash and template/params.
4. **Validate before backtesting**: `vault_strategy(action="validate", strategy_id="...")` checks syntax, the backtest runner's AST guard, default instantiation, and the `generate(data_map)` contract on synthetic bars. `action="smoke"` runs the real backtest tool on a frozen synthetic snapshot (clearly labeled synthetic; never report it as market performance).
5. **Backtest on real data**: call `backtest(run_dir=...)` with the user's requested codes, dates and source. Report the actual metrics and data source; do not present synthetic smoke results as market results.
6. **If the strategy is unsupported or not portable**: report the `reason_code` and `reason` from `get` or `coverage` instead of guessing. The largest gap is `multi_timeframe_security` (`request.security`), followed by `strategy_risk_rules`, `barstate_islast`, and FMZ exchange-bot categories.

## Execution Semantics

- Orders fill at the next bar open (the backtest engine's convention).
- `strategy.exit(loss=..., profit=...)` uses a 0.01 tick size; stop/limit exits
  are checked against each bar's high/low and execute at the next bar open.
- `request.security` is not supported; strategies that need higher-timeframe
  data are marked `multi_timeframe_security`.
- FMZ template ports are approximations of the original bot's entry/exit
  logic; they do not reproduce exchange-specific order management, leverage or
  stop overlays.

## Constraints

- **No live trading, broker credentials, or exchange order placement.** The
  vault tool only reads the committed catalog and writes generated engine files
  inside allowed run roots.
- **Do not fabricate backtest numbers.** Use the `backtest` tool's returned
  metrics and name the data source and date window.
- **Synthetic data is for contract smoke tests only.** `action="smoke"` uses a
  deterministic synthetic snapshot and labels it `synthetic: true`.
- **Respect the upstream license.** The vault is MIT; keep the vault commit and
  source URL in generated engine headers.

## Reference

- Catalog and coverage: `agent/src/vault/data/catalog.json.gz`, `coverage.json.gz`
- Parser/translator: `agent/src/vault/parser.py`, `agent/src/vault/pine/`
- Runtime: `agent/src/vault/pine_runtime.py`
- FMZ porter: `agent/src/vault/fmz.py`
- Materializer and validation: `agent/src/vault/materialize.py`, `agent/src/vault/validate.py`
- Ingest CLI: `tools/quant_vault_ingest.py`
