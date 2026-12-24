"""Structural gate: paper-capped connectors refuse a live order before anything else.

``docs/paper-trading/PLAN.md`` promised a CRITICAL grep gate called
``test_paper_adapters_no_live_endpoints.py`` over ``src/paper_trading/adapters/``.
That layer never shipped — the connector architecture replaced it — so the gate
was never written against anything real, while two other documents went on
citing it as though it existed. This is that gate, against what did ship.

The invariant under test is the red line in CLAUDE.md: a broker exposing no
runtime paper/live discriminator is capped at paper and its order entry points
refuse a non-paper config *before* reaching the broker SDK. Checking the refusal
happens early is the whole point — a guard placed after the network call would
still pass a behavioural test that only asserts "it raised".

The connector list is derived from the filesystem, so adding a broker fails this
test until someone classifies it. That is the anti-drift property; do not
replace the enumeration with a hardcoded list.
"""

from __future__ import annotations

import ast
from pathlib import Path

import pytest

_CONNECTOR_ROOT = Path(__file__).resolve().parents[1] / "src" / "trading" / "connectors"

# Brokers with no runtime paper/live discriminator. Capped at paper; every
# order entry point must refuse a non-paper config up front.
_PAPER_CAPPED = frozenset(
    {
        "longbridge",
        "dhan",
        "shoonya",
        "trading212",
        "zerodha",
        "upbit",
        "toss",
        "mstock",
    }
)

# OpenAlgo's analyzer flag can change server-wide between requests. Both
# order entry points unconditionally refuse writes, including paper writes.
_READONLY_ONLY = frozenset({"openalgo"})

# Brokers with a structural discriminator (host separation, demo flag, account
# id format, trade environment). Live placement is allowed here, but only
# through the mandate gate — which `test_backtest_runner_security.py` and the
# order-guard suites cover; this gate deliberately does not re-assert it.
_LIVE_CAPABLE = frozenset(
    {
        "alpaca",
        "binance",
        "etoro",
        "futu",
        "okx",
        "tiger",
        "robinhood",
        "ibkr",
        "mt5",
        "kis",
        # Scalable Capital publishes no paper environment at all — the same shape
        # as Robinhood — so there is no ambiguity a discriminator would protect
        # against. Tier settled as bounded live in #1367; the profile that ships
        # today is read-only and exposes no order capability.
        "scalable",
    }
)

_ORDER_ENTRY_POINTS = ("place_order", "cancel_order")

# How many leading statements may precede the guard. One is needed because most
# connectors must resolve `config or load_config()` before they can inspect it.
_MAX_STATEMENTS_BEFORE_GUARD = 1

_FORBIDDEN_GUARD_CALLS = frozenset(
    {
        "place_order",
        "cancel_order",
        "_request",
        "_call",
        "_trade_context",
        "urlopen",
        "_http",
        "_http_json",
        "_api_request",
    }
)

_CONFIG_CLASSES = {
    "longbridge": "LongbridgeConfig",
    "dhan": "DhanConfig",
    "shoonya": "ShoonyaConfig",
    "trading212": "Trading212Config",
    "zerodha": "ZerodhaConfig",
    "upbit": "UpbitConfig",
    "toss": "TossConfig",
    "mstock": "MStockConfig",
}


def _connector_names() -> list[str]:
    """Return every connector package name found on disk."""
    return sorted(path.name for path in _CONNECTOR_ROOT.iterdir() if path.is_dir() and not path.name.startswith("__"))


def _order_functions(sdk_path: Path) -> dict[str, tuple[ast.FunctionDef, str]]:
    """Return the order entry points defined in a connector's ``sdk.py``."""
    source = sdk_path.read_text(encoding="utf-8")
    tree = ast.parse(source)
    found: dict[str, tuple[ast.FunctionDef, str]] = {}
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name in _ORDER_ENTRY_POINTS:
            found[node.name] = (node, source)
    return found


def _executable_body(func: ast.FunctionDef) -> list[ast.stmt]:
    """Return the function body with the docstring removed."""
    return [stmt for stmt in func.body if not (isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Constant))]


def test_every_connector_is_classified() -> None:
    """A new broker must be classified before it can ship.

    This is the drift alarm. If it fails, decide whether the new connector has
    a runtime paper/live discriminator and add it to exactly one set above.
    """
    assert not (_PAPER_CAPPED & _LIVE_CAPABLE)
    assert not (_READONLY_ONLY & (_PAPER_CAPPED | _LIVE_CAPABLE))
    unclassified = set(_connector_names()) - _PAPER_CAPPED - _LIVE_CAPABLE - _READONLY_ONLY

    assert not unclassified, (
        f"Unclassified broker connector(s): {sorted(unclassified)}. Add each to "
        "_PAPER_CAPPED, _LIVE_CAPABLE, or _READONLY_ONLY according to its runtime order boundary."
    )


def _references_name(node: ast.AST, names: set[str]) -> bool:
    """Return whether ``node`` reads any of ``names`` as a name or attribute."""
    for child in ast.walk(node):
        if isinstance(child, ast.Name) and child.id in names:
            return True
        if isinstance(child, ast.Attribute) and child.attr in names:
            return True
    return False


def _is_non_paper_condition(node: ast.AST) -> bool:
    """Return whether ``node`` is true for a non-paper config (not inverted)."""
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
        operand = node.operand
        if _references_name(operand, {"is_paper"}):
            return True
        if isinstance(operand, ast.Compare) and _references_name(operand, {"environment"}):
            return any(
                isinstance(value, ast.Constant) and value.value == "paper"
                for value in [operand.left, *operand.comparators]
            )
        return False
    if isinstance(node, ast.Compare):
        if _references_name(node, {"environment"}):
            values = [node.left, *node.comparators]
            has_paper = any(
                isinstance(value, ast.Constant) and value.value == "paper"
                for value in values
            )
            if has_paper and any(isinstance(op, (ast.NotEq, ast.NotIn)) for op in node.ops):
                return True
        if _references_name(node, {"is_paper"}):
            if any(isinstance(op, (ast.Is, ast.Eq)) for op in node.ops) and any(
                isinstance(value, ast.Constant) and value.value is False
                for value in node.comparators
            ):
                return True
        return False
    if isinstance(node, ast.BoolOp):
        return any(_is_non_paper_condition(value) for value in node.values)
    return False


def _is_error_return(value: ast.AST | None) -> bool:
    """Return whether a return value is an error envelope or refusal helper."""
    if isinstance(value, ast.Dict):
        for key, item in zip(value.keys, value.values):
            if (
                isinstance(key, ast.Constant)
                and key.value == "status"
                and isinstance(item, ast.Constant)
                and item.value == "error"
            ):
                return True
        return False
    if isinstance(value, ast.Call):
        func = value.func
        name = func.id if isinstance(func, ast.Name) else func.attr if isinstance(func, ast.Attribute) else ""
        return "refused" in name.lower() or "refusal" in name.lower() or "error" in name.lower()
    return False


def _guard_body_refuses(body: list[ast.stmt]) -> bool:
    """Return whether the guard body raises or returns an error refusal."""
    return any(
        isinstance(stmt, ast.Raise)
        or (isinstance(stmt, ast.Return) and _is_error_return(stmt.value))
        for stmt in body
    )


def _contains_call(node: ast.AST, names: frozenset[str]) -> bool:
    """Return whether ``node`` calls any function named in ``names``."""
    for child in ast.walk(node):
        if isinstance(child, ast.Call):
            func = child.func
            name = func.id if isinstance(func, ast.Name) else func.attr if isinstance(func, ast.Attribute) else ""
            if name in names:
                return True
    return False


@pytest.mark.parametrize("broker", sorted(_PAPER_CAPPED))
def test_paper_capped_connector_refuses_non_paper_before_the_sdk(broker: str) -> None:
    """Each capped broker's order entry points guard on paper up front."""
    sdk_path = _CONNECTOR_ROOT / broker / "sdk.py"
    assert sdk_path.is_file(), f"{broker} has no sdk.py"

    functions = _order_functions(sdk_path)
    assert functions, f"{broker}/sdk.py defines no order entry point"

    for name, (func, _source) in sorted(functions.items()):
        body = _executable_body(func)
        assert body, f"{broker}.{name} has an empty body"

        guard_index = None
        guard = None
        for index, stmt in enumerate(body):
            if isinstance(stmt, ast.If) and _is_non_paper_condition(stmt.test):
                guard_index = index
                guard = stmt
                break

        assert guard is not None, (
            f"{broker}.{name} has no conditional paper/environment guard. This broker is "
            "capped at paper because it exposes no runtime paper/live "
            "discriminator, so a non-paper config must be refused here."
        )
        assert guard_index <= _MAX_STATEMENTS_BEFORE_GUARD, (
            f"{broker}.{name} checks for paper at statement {guard_index + 1}, "
            f"after {guard_index} other statement(s). The guard must come first "
            "so nothing reaches the broker SDK before the refusal."
        )
        assert _guard_body_refuses(guard.body), (
            f"{broker}.{name} has a paper/environment condition whose body does not "
            "raise or return an error refusal."
        )
        for stmt in body[:guard_index]:
            assert not _contains_call(stmt, _FORBIDDEN_GUARD_CALLS), (
                f"{broker}.{name} calls the broker/network before its paper guard."
            )
        for stmt in guard.body:
            assert not _contains_call(stmt, _FORBIDDEN_GUARD_CALLS), (
                f"{broker}.{name}'s refusal branch calls the broker/network."
            )


def _live_config(broker: str, sdk):
    config_cls = getattr(sdk, _CONFIG_CLASSES[broker])
    if broker == "mstock":
        return config_cls(environment="live")
    return config_cls.from_mapping({"profile": "live-readonly"})


@pytest.mark.parametrize("broker", sorted(_PAPER_CAPPED))
def test_paper_capped_connector_runtime_refuses_live_order(broker: str, monkeypatch) -> None:
    """A live config is refused at runtime without touching the network."""
    import importlib
    import urllib.request

    import httpx
    import requests

    def forbidden(*args, **kwargs):
        raise AssertionError("live order reached the network")

    monkeypatch.setattr(urllib.request, "urlopen", forbidden)
    monkeypatch.setattr(requests.Session, "request", forbidden)
    monkeypatch.setattr(httpx.Client, "request", forbidden)

    sdk = importlib.import_module(f"src.trading.connectors.{broker}.sdk")
    config = _live_config(broker, sdk)
    if broker == "mstock":
        for call in (
            lambda: sdk.place_order(config=config),
            lambda: sdk.cancel_order(config=config),
        ):
            with pytest.raises(sdk.MStockAPIError):
                call()
        return

    for call in (
        lambda: sdk.place_order(config, symbol="AAPL", side="buy", quantity=1),
        lambda: sdk.cancel_order(config, "order-1"),
    ):
        result = call()
        assert isinstance(result, dict) and result.get("status") == "error", (broker, result)
        message = str(result.get("error", "")).lower()
        assert any(word in message for word in ("paper", "live", "disabled")), (broker, message)


@pytest.mark.parametrize("broker", sorted(_READONLY_ONLY))
def test_readonly_connector_order_entries_raise_immediately(broker: str) -> None:
    """Read-only implementations reject either order call before any work."""
    functions = _order_functions(_CONNECTOR_ROOT / broker / "sdk.py")
    assert set(functions) == set(_ORDER_ENTRY_POINTS)
    for name, (func, _) in functions.items():
        body = _executable_body(func)
        assert len(body) == 1 and isinstance(body[0], ast.Raise), (
            f"{broker}.{name} must reject every order without running other code"
        )
