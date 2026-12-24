"""Translate parsed Pine Script into a compiled program for the runtime.

The translator validates that a strategy stays inside the supported subset,
extracts ``input*`` parameters and the ``strategy(...)`` declaration, hoists
user-defined functions, and records which AST nodes need history buffers.
Anything outside the subset is rejected with a stable ``reason_code`` and a
human-readable explanation instead of being silently mistranslated.
"""

from __future__ import annotations

import datetime as _dt
import math
import re
from dataclasses import dataclass, field
from typing import Any

from .parser import PineParseError, parse_pine

#: Indicator functions implemented by ``pine_runtime``.
SUPPORTED_TA_FUNCTIONS = frozenset(
    {
        "ema",
        "sma",
        "wma",
        "rma",
        "hma",
        "vwma",
        "rsi",
        "macd",
        "tr",
        "atr",
        "bb",
        "stoch",
        "crossover",
        "crossunder",
        "cross",
        "highest",
        "lowest",
        "highestbars",
        "lowestbars",
        "change",
        "roc",
        "mom",
        "stdev",
        "dev",
        "variance",
        "linreg",
        "correlation",
        "percentile_linear_interpolation",
        "percentile_nearest_rank",
        "median",
        "valuewhen",
        "barssince",
        "cum",
        "rising",
        "falling",
        "vwap",
        "obv",
        "mfi",
        "cci",
        "wpr",
        "cmo",
        "tsi",
        "kc",
        "dmi",
        "sar",
        "supertrend",
        "alma",
        "swma",
        "pvt",
        "pivothigh",
        "pivotlow",
        "fixnan",
        "nz",
        "na",
        "iff",
        "avg",
        "sum",
        "percentrank",
    }
)

#: Legacy unprefixed indicator/math names accepted as bare calls.
SUPPORTED_BARE_FUNCTIONS = frozenset(
    {
        "ema",
        "sma",
        "wma",
        "rma",
        "hma",
        "vwma",
        "rsi",
        "macd",
        "tr",
        "atr",
        "bb",
        "stoch",
        "crossover",
        "crossunder",
        "cross",
        "highest",
        "lowest",
        "highestbars",
        "lowestbars",
        "change",
        "roc",
        "mom",
        "stdev",
        "dev",
        "variance",
        "linreg",
        "correlation",
        "percentile_linear_interpolation",
        "percentile_nearest_rank",
        "median",
        "valuewhen",
        "barssince",
        "cum",
        "rising",
        "falling",
        "vwap",
        "obv",
        "mfi",
        "cci",
        "wpr",
        "cmo",
        "tsi",
        "kc",
        "dmi",
        "sar",
        "supertrend",
        "alma",
        "swma",
        "pvt",
        "pivothigh",
        "pivotlow",
        "fixnan",
        "nz",
        "na",
        "iff",
        "avg",
        "sum",
        "percentrank",
        "abs",
        "max",
        "min",
        "round",
        "floor",
        "ceil",
        "pow",
        "sqrt",
        "log",
        "log10",
        "exp",
        "sign",
        "sin",
        "cos",
        "tan",
        "asin",
        "acos",
        "atan",
        "todegrees",
        "toradians",
        "tostring",
        "tonumber",
        "timestamp",
        "round_to_mintick",
        "time_close",
        "year",
        "month",
        "dayofmonth",
        "hour",
        "minute",
        "second",
        "dayofweek",
        "weekofyear",
        "time",
        "plot",
        "plotshape",
        "plotchar",
        "plotcandle",
        "plotbar",
        "plotarrow",
        "bgcolor",
        "barcolor",
        "fill",
        "hline",
        "alertcondition",
        "alert",
        "strategy",
        "study",
        "indicator",
        "library",
        "input",
        "int",
        "float",
        "bool",
        "string",
        "color",
        "line",
        "label",
        "box",
        "table",
        "array",
        "matrix",
        "map",
    }
)

SUPPORTED_STRATEGY_FUNCTIONS = frozenset(
    {
        "strategy.entry",
        "strategy.order",
        "strategy.exit",
        "strategy.close",
        "strategy.close_all",
        "strategy.cancel",
        "strategy.cancel_all",
        "strategy.alert",
        "strategy.convert",
        "strategy.opentrades.entry_price",
        "strategy.opentrades.entry_time",
        "strategy.opentrades.entry_bar_index",
        "strategy.opentrades.entry_id",
        "strategy.opentrades.size",
        "strategy.opentrades.profit",
        "strategy.closedtrades.entry_price",
        "strategy.closedtrades.exit_price",
        "strategy.closedtrades.entry_time",
        "strategy.closedtrades.exit_time",
        "strategy.closedtrades.entry_bar_index",
        "strategy.closedtrades.exit_bar_index",
        "strategy.closedtrades.profit",
        "strategy.closedtrades.size",
        "strategy.closedtrades.entry_id",
        "strategy.closedtrades.exit_id",
        "strategy.risk.allow_entry_in",
    }
)

SUPPORTED_STRATEGY_ATTRS = frozenset(
    {
        "strategy.position_size",
        "strategy.position_avg_price",
        "strategy.opentrades",
        "strategy.closedtrades",
        "strategy.wintrades",
        "strategy.losstrades",
        "strategy.eventrades",
        "strategy.grossprofit",
        "strategy.grossloss",
        "strategy.netprofit",
        "strategy.openprofit",
        "strategy.equity",
        "strategy.cash",
        "strategy.initial_capital",
        "strategy.direction",
        "strategy.market_position",
        "strategy.max_drawdown",
        "strategy.long",
        "strategy.short",
        "strategy.flat",
        "strategy.percent_of_equity",
        "strategy.fixed",
        "strategy.cash_qty",
        "strategy.commission.percent",
        "strategy.commission.cash_per_contract",
        "strategy.commission.cash_per_order",
        "strategy.direction.long",
        "strategy.direction.short",
        "strategy.direction.all",
    }
)

SUPPORTED_STR_FUNCTIONS = frozenset(
    {
        "str.tostring",
        "str.tonumber",
        "str.length",
        "str.contains",
        "str.startswith",
        "str.endswith",
        "str.replace",
        "str.replace_all",
        "str.lower",
        "str.upper",
        "str.substring",
        "str.split",
        "str.format",
    }
)

SUPPORTED_MATH_FUNCTIONS = frozenset(
    {
        "math.abs",
        "math.max",
        "math.min",
        "math.round",
        "math.floor",
        "math.ceil",
        "math.sqrt",
        "math.pow",
        "math.log",
        "math.log10",
        "math.exp",
        "math.sign",
        "math.avg",
        "math.sum",
        "math.variance",
        "math.stdev",
        "math.sin",
        "math.cos",
        "math.tan",
        "math.asin",
        "math.acos",
        "math.atan",
        "math.todegrees",
        "math.toradians",
        "math.round_to_mintick",
        "math.percentrank",
    }
)

SUPPORTED_ARRAY_FUNCTIONS = frozenset(
    {
        "array.new_float",
        "array.new_int",
        "array.new_bool",
        "array.new_string",
        "array.new",
        "array.from",
        "array.push",
        "array.pop",
        "array.shift",
        "array.unshift",
        "array.get",
        "array.set",
        "array.size",
        "array.remove",
        "array.clear",
        "array.insert",
        "array.sum",
        "array.avg",
        "array.min",
        "array.max",
        "array.copy",
        "array.fill",
        "array.slice",
        "array.concat",
        "array.join",
        "array.includes",
        "array.indexof",
        "array.sort",
        "array.abs",
        "array.percentrank",
    }
)

NOOP_NAMESPACES = (
    "label.",
    "line.",
    "box.",
    "table.",
    "log.",
    "chart.",
    "runtime.",
    "color.",
    "strategy.oca.",
    "strategy.risk.",
)

NOOP_BARE = frozenset(
    {
        "plot",
        "plotshape",
        "plotchar",
        "plotcandle",
        "plotbar",
        "plotarrow",
        "bgcolor",
        "barcolor",
        "fill",
        "hline",
        "alertcondition",
        "alert",
        "strategy",
        "study",
        "indicator",
        "library",
    }
)

SOURCE_COLUMNS = frozenset({"open", "high", "low", "close", "volume", "hl2", "hlc3", "ohlc4", "hlcc4"})

_INPUT_KINDS = {
    "input": "auto",
    "input.int": "int",
    "input.integer": "int",
    "input.float": "float",
    "input.bool": "bool",
    "input.string": "string",
    "input.source": "source",
    "input.timeframe": "timeframe",
    "input.resolution": "timeframe",
    "input.session": "session",
    "input.symbol": "symbol",
    "input.color": "color",
    "input.time": "time",
    "input.price": "price",
}


@dataclass
class TranslationResult:
    """Outcome of translating one Pine source block."""

    status: str  # "translated" | "unsupported"
    reason_code: str | None = None
    reason: str | None = None
    program: dict[str, Any] | None = None
    inputs: list[dict[str, Any]] = field(default_factory=list)
    decl: dict[str, Any] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)


class _Unsupported(Exception):
    def __init__(self, code: str, reason: str) -> None:
        self.code = code
        self.reason = reason
        super().__init__(reason)


def _number_nodes(node: Any, counter: list[int]) -> None:
    if isinstance(node, dict):
        if "t" in node:
            counter[0] += 1
            node["id"] = counter[0]
        for value in node.values():
            _number_nodes(value, counter)
    elif isinstance(node, list):
        for item in node:
            _number_nodes(item, counter)


def _dotted(node: dict[str, Any]) -> str | None:
    parts: list[str] = []
    current = node
    while current.get("t") == "attr":
        parts.append(str(current["a"]))
        current = current["o"]
    if current.get("t") == "name":
        parts.append(str(current["n"]))
        return ".".join(reversed(parts))
    return None


def _const_eval(node: dict[str, Any]) -> tuple[bool, Any]:
    kind = node.get("t")
    if kind == "num":
        return True, node["v"]
    if kind == "str":
        return True, node["v"]
    if kind == "bool":
        return True, node["v"]
    if kind == "na":
        return True, None
    if kind == "un":
        ok, value = _const_eval(node["e"])
        if not ok:
            return False, None
        if node["op"] == "not":
            return True, not bool(value)
        if value is None:
            return True, None
        if node["op"] == "-":
            return True, -value
        return True, value
    if kind == "bin":
        ok_l, left = _const_eval(node["l"])
        ok_r, right = _const_eval(node["r"])
        if not ok_l or not ok_r:
            return False, None
        op = node["op"]
        if op == "and":
            return True, bool(left) and bool(right)
        if op == "or":
            return True, bool(left) or bool(right)
        if left is None or right is None:
            return True, None
        if op == "+":
            return True, left + right
        if op == "-":
            return True, left - right
        if op == "*":
            return True, left * right
        if op == "/":
            return True, (left / right) if right != 0 else None
        if op == "%":
            return True, (left % right) if right != 0 else None
        if op == "==":
            return True, left == right
        if op == "!=":
            return True, left != right
        if op == "<":
            return True, left < right
        if op == "<=":
            return True, left <= right
        if op == ">":
            return True, left > right
        if op == ">=":
            return True, left >= right
        return False, None
    if kind == "tern":
        ok_c, cond = _const_eval(node["c"])
        if not ok_c:
            return False, None
        return _const_eval(node["a"] if cond else node["b"])
    if kind == "name":
        name = str(node["n"])
        if name in SOURCE_COLUMNS:
            return True, name
        return False, None
    if kind == "attr":
        dotted = _dotted(node)
        if dotted and dotted.startswith("color."):
            return True, dotted.split(".", 1)[1]
        if dotted == "math.pi":
            return True, math.pi
        if dotted == "math.phi":
            return True, (1 + math.sqrt(5)) / 2
        if dotted == "math.rphi":
            return True, (1 - math.sqrt(5)) / 2
        if dotted == "strategy.long":
            return True, 1
        if dotted == "strategy.short":
            return True, -1
        if dotted == "strategy.percent_of_equity":
            return True, "percent_of_equity"
        if dotted == "strategy.fixed":
            return True, "fixed"
        if dotted == "strategy.cash":
            return True, "cash"
        if dotted == "strategy.commission.percent":
            return True, "percent"
        return False, None
    if kind == "call":
        dotted = _dotted(node["f"])
        if dotted in ("color.new", "color.rgb", "color.from_gradient"):
            return True, "color"
        if dotted == "timestamp":
            args = node.get("a") or []
            values: list[Any] = []
            for arg in args:
                ok, value = _const_eval(arg)
                if not ok:
                    return False, None
                values.append(value)
            if len(values) == 1 and isinstance(values[0], str):
                text = values[0].strip()
                try:
                    if "T" in text or " " in text:
                        dt = _dt.datetime.fromisoformat(text.replace("Z", "+00:00"))
                    else:
                        dt = _dt.datetime.fromisoformat(text + "T00:00:00")
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=_dt.timezone.utc)
                    return True, int(dt.timestamp() * 1000)
                except ValueError:
                    return False, None
            if len(values) >= 3:
                if isinstance(values[0], str):
                    values = values[1:]
                while len(values) < 6:
                    values.append(0)
                try:
                    dt = _dt.datetime(
                        int(values[0]), int(values[1]), int(values[2]),
                        int(values[3]), int(values[4]), int(values[5]),
                        tzinfo=_dt.timezone.utc,
                    )
                    return True, int(dt.timestamp() * 1000)
                except (ValueError, OverflowError, TypeError):
                    return False, None
        return False, None
    if kind == "tuple":
        values = []
        for item in node["e"]:
            ok, value = _const_eval(item)
            if not ok:
                return False, None
            values.append(value)
        return True, values
    return False, None


def _sanitize_param(name: str) -> str:
    cleaned = re.sub(r"\W", "_", name)
    if not cleaned:
        cleaned = "param"
    if cleaned[0].isdigit():
        cleaned = "_" + cleaned
    if cleaned in {
        "self", "def", "class", "return", "import", "from", "as", "if", "else", "for", "while",
        "in", "is", "not", "and", "or", "pass", "lambda", "None", "True", "False", "global",
        "nonlocal", "try", "except", "finally", "with", "yield", "raise", "assert", "del",
        "break", "continue", "elif", "async", "await",
    }:
        cleaned += "_"
    return cleaned


class _Analyzer:
    def __init__(self, program: dict[str, Any]) -> None:
        self.program = program
        self.functions: dict[str, dict[str, Any]] = {}
        self.inputs: list[dict[str, Any]] = []
        self.inputs_by_call: dict[int, dict[str, Any]] = {}
        self.history_nodes: set[int] = set()
        self.decl: dict[str, Any] = {}
        self.has_entries = False
        self.has_strategy_decl = False
        self.has_indicator_decl = False
        self.unsupported: tuple[str, str] | None = None
        self.warnings: list[str] = []
        self._input_names: set[str] = set()

    def fail(self, code: str, reason: str) -> None:
        if self.unsupported is None:
            self.unsupported = (code, reason)

    def analyze(self) -> None:
        body = self.program.get("body") or []
        # First pass: hoist function definitions and collect input specs.
        self._collect_functions(body)
        self._walk_statements(body, context="top")
        # Second pass: validate calls/attrs now that user functions are known.
        self._validate_statements(body, context="top")

    def _collect_functions(self, statements: list[dict[str, Any]]) -> None:
        for statement in statements:
            kind = statement.get("t")
            if kind == "func":
                self.functions[str(statement["n"])] = {
                    "p": statement.get("p") or [],
                    "b": statement.get("b") or [],
                }
            elif kind == "if":
                self._collect_functions(statement.get("b") or [])
                self._collect_functions(statement.get("o") or [])
            elif kind == "for":
                self._collect_functions(statement.get("b") or [])
            elif kind == "while":
                self._collect_functions(statement.get("b") or [])
            elif kind == "switch":
                for case in statement.get("cases") or []:
                    self._collect_functions(case.get("b") or [])
            elif kind == "block":
                self._collect_functions(statement.get("b") or [])

    # ------------------------------------------------------------- pass one
    def _walk_statements(self, statements: list[dict[str, Any]], *, context: str) -> None:
        for statement in statements:
            self._walk_statement(statement, context=context)

    def _walk_statement(self, statement: dict[str, Any], *, context: str) -> None:
        kind = statement.get("t")
        if kind == "assign":
            target = statement.get("target")
            rhs = statement.get("e")
            if isinstance(target, str) and rhs is not None and rhs.get("t") == "call":
                dotted = _dotted(rhs["f"])
                if dotted in _INPUT_KINDS:
                    self._register_input(rhs, target, dotted)
            if isinstance(target, list) and rhs is not None:
                self._walk_expr(rhs, context=context)
            elif rhs is not None:
                self._walk_expr(rhs, context=context)
        elif kind == "expr":
            self._walk_expr(statement["e"], context=context)
        elif kind == "if":
            self._walk_expr(statement["c"], context=context)
            self._walk_statements(statement.get("b") or [], context=context)
            self._walk_statements(statement.get("o") or [], context=context)
        elif kind == "for":
            if statement.get("iter") is not None:
                self._walk_expr(statement["iter"], context=context)
            else:
                self._walk_expr(statement["s"], context=context)
                self._walk_expr(statement["e"], context=context)
                if statement.get("step") is not None:
                    self._walk_expr(statement["step"], context=context)
            self._walk_statements(statement.get("b") or [], context=context)
        elif kind == "while":
            self._walk_expr(statement["c"], context=context)
            self._walk_statements(statement.get("b") or [], context=context)
        elif kind == "switch":
            if statement.get("e") is not None:
                self._walk_expr(statement["e"], context=context)
            for case in statement.get("cases") or []:
                for value in case.get("v") or []:
                    self._walk_expr(value, context=context)
                self._walk_statements(case.get("b") or [], context=context)
        elif kind == "func":
            self._walk_statements(statement.get("b") or [], context="func")
        elif kind == "block":
            self._walk_statements(statement.get("b") or [], context=context)
        elif kind == "type":
            self.fail("user_defined_types", "uses Pine user-defined types (type ...)")
        elif kind == "method":
            self.fail("methods", "uses Pine methods (method ...)")
        elif kind == "import":
            self.fail("imports", "uses Pine library imports (import ...)")

    def _walk_expr(self, node: dict[str, Any], *, context: str) -> None:
        kind = node.get("t")
        if kind == "call":
            dotted = _dotted(node["f"])
            if dotted in _INPUT_KINDS:
                self._register_input(node, None, dotted)
            if dotted in ("strategy.entry", "strategy.order"):
                self.has_entries = True
            if dotted == "strategy":
                self.has_strategy_decl = True
                self._extract_decl(node)
            if dotted in ("study", "indicator"):
                self.has_indicator_decl = True
            for arg in node.get("a") or []:
                self._walk_expr(arg, context=context)
            for value in (node.get("k") or {}).values():
                self._walk_expr(value, context=context)
            return
        if kind == "index":
            obj = node["o"]
            if obj.get("t") != "name":
                self.history_nodes.add(int(obj.get("id", 0)))
            self._walk_expr(obj, context=context)
            self._walk_expr(node["i"], context=context)
            return
        if kind == "attr":
            self._walk_expr(node["o"], context=context)
            return
        if kind == "bin":
            self._walk_expr(node["l"], context=context)
            self._walk_expr(node["r"], context=context)
            return
        if kind == "un":
            self._walk_expr(node["e"], context=context)
            return
        if kind == "tern":
            self._walk_expr(node["c"], context=context)
            self._walk_expr(node["a"], context=context)
            self._walk_expr(node["b"], context=context)
            return
        if kind == "tuple":
            for item in node["e"]:
                self._walk_expr(item, context=context)
            return
        if kind == "ifexpr":
            self._walk_expr(node["c"], context=context)
            self._walk_statements(node.get("b") or [], context=context)
            self._walk_statements(node.get("o") or [], context=context)
            return
        if kind == "switch":
            if node.get("e") is not None:
                self._walk_expr(node["e"], context=context)
            for case in node.get("cases") or []:
                for value in case.get("v") or []:
                    self._walk_expr(value, context=context)
                self._walk_statements(case.get("b") or [], context=context)
            return

    def _register_input(self, call: dict[str, Any], target: str | None, dotted: str) -> None:
        call_id = int(call.get("id", 0))
        if call_id in self.inputs_by_call:
            return
        kind = _INPUT_KINDS.get(dotted, "float")
        args = call.get("a") or []
        kwargs = call.get("k") or {}
        default_node = args[0] if args else kwargs.get("defval")
        if default_node is None:
            default_node = kwargs.get("default")
        ok, default_value = _const_eval(default_node) if default_node is not None else (True, None)
        if kind == "auto":
            if default_node is not None and default_node.get("t") == "name" and default_node.get("n") in SOURCE_COLUMNS:
                kind = "source"
                default_value = str(default_node["n"])
                ok = True
            elif isinstance(default_value, bool):
                kind = "bool"
            elif isinstance(default_value, int):
                kind = "int"
            elif isinstance(default_value, float):
                kind = "float"
            elif isinstance(default_value, str):
                kind = "string"
            else:
                kind = "float"
        if kind == "source" and ok and isinstance(default_value, str) and default_value not in SOURCE_COLUMNS:
            # A source default that is not a known column: fall back to close.
            default_value = "close"
        title = None
        title_node = kwargs.get("title")
        if title_node is not None:
            ok_title, title_value = _const_eval(title_node)
            if ok_title and isinstance(title_value, str):
                title = title_value
        if title is None and len(args) > 1:
            ok_title, title_value = _const_eval(args[1])
            if ok_title and isinstance(title_value, str):
                title = title_value
        name = target or f"input_{call_id}"
        param = _sanitize_param(name)
        spec: dict[str, Any] = {
            "id": call_id,
            "name": name,
            "param": param,
            "kind": kind,
            "title": title or name,
            "default": default_value if ok else None,
        }
        if not ok and default_node is not None:
            spec["default_expr"] = default_node
        for key in ("minval", "maxval", "step", "group", "tooltip"):
            if key in kwargs:
                ok_key, value = _const_eval(kwargs[key])
                if ok_key:
                    spec[key] = value
        if "options" in kwargs:
            ok_opts, options = _const_eval(kwargs["options"])
            if ok_opts and isinstance(options, list):
                spec["options"] = options
        self.inputs.append(spec)
        self.inputs_by_call[call_id] = spec

    def _extract_decl(self, call: dict[str, Any]) -> None:
        kwargs = call.get("k") or {}
        args = call.get("a") or []
        if args:
            ok, title = _const_eval(args[0])
            if ok and isinstance(title, str):
                self.decl.setdefault("title", title)
        for key in (
            "title",
            "shorttitle",
            "initial_capital",
            "default_qty_type",
            "default_qty_value",
            "commission_type",
            "commission_value",
            "slippage",
            "pyramiding",
            "process_orders_on_close",
            "calc_on_every_tick",
            "calc_on_order_fills",
            "overlay",
            "margin_long",
            "margin_short",
            "close_entries_rule",
        ):
            if key in kwargs:
                ok, value = _const_eval(kwargs[key])
                if ok and value is not None:
                    self.decl[key] = value

    # ------------------------------------------------------------- pass two
    def _validate_statements(self, statements: list[dict[str, Any]], *, context: str) -> None:
        for statement in statements:
            self._validate_statement(statement, context=context)

    def _validate_statement(self, statement: dict[str, Any], *, context: str) -> None:
        kind = statement.get("t")
        if kind == "assign":
            self._validate_expr(statement["e"], context=context)
        elif kind == "expr":
            self._validate_expr(statement["e"], context=context)
        elif kind == "if":
            self._validate_expr(statement["c"], context=context)
            self._validate_statements(statement.get("b") or [], context=context)
            self._validate_statements(statement.get("o") or [], context=context)
        elif kind == "for":
            if statement.get("iter") is not None:
                self._validate_expr(statement["iter"], context=context)
            else:
                self._validate_expr(statement["s"], context=context)
                self._validate_expr(statement["e"], context=context)
                if statement.get("step") is not None:
                    self._validate_expr(statement["step"], context=context)
            self._validate_statements(statement.get("b") or [], context=context)
        elif kind == "while":
            self._validate_expr(statement["c"], context=context)
            self._validate_statements(statement.get("b") or [], context=context)
        elif kind == "switch":
            if statement.get("e") is not None:
                self._validate_expr(statement["e"], context=context)
            for case in statement.get("cases") or []:
                for value in case.get("v") or []:
                    self._validate_expr(value, context=context)
                self._validate_statements(case.get("b") or [], context=context)
        elif kind == "func":
            self._validate_statements(statement.get("b") or [], context="func")
        elif kind == "block":
            self._validate_statements(statement.get("b") or [], context=context)

    def _validate_expr(self, node: dict[str, Any], *, context: str) -> None:
        kind = node.get("t")
        if kind == "call":
            dotted = _dotted(node["f"])
            if dotted is None:
                if node["f"].get("t") == "name":
                    dotted = str(node["f"]["n"])
                else:
                    self.fail("dynamic_call", "calls a function value that is not a named function")
                    return
            self._validate_call(dotted, node, context=context)
            for arg in node.get("a") or []:
                self._validate_expr(arg, context=context)
            for value in (node.get("k") or {}).values():
                self._validate_expr(value, context=context)
            return
        if kind == "attr":
            dotted = _dotted(node)
            if dotted is not None:
                self._validate_attr(dotted)
            else:
                self._validate_expr(node["o"], context=context)
            return
        if kind == "index":
            self._validate_expr(node["o"], context=context)
            self._validate_expr(node["i"], context=context)
            return
        if kind == "bin":
            self._validate_expr(node["l"], context=context)
            self._validate_expr(node["r"], context=context)
            return
        if kind == "un":
            self._validate_expr(node["e"], context=context)
            return
        if kind == "tern":
            self._validate_expr(node["c"], context=context)
            self._validate_expr(node["a"], context=context)
            self._validate_expr(node["b"], context=context)
            return
        if kind == "tuple":
            for item in node["e"]:
                self._validate_expr(item, context=context)
            return
        if kind == "ifexpr":
            self._validate_expr(node["c"], context=context)
            self._validate_statements(node.get("b") or [], context=context)
            self._validate_statements(node.get("o") or [], context=context)
            return
        if kind == "switch":
            if node.get("e") is not None:
                self._validate_expr(node["e"], context=context)
            for case in node.get("cases") or []:
                for value in case.get("v") or []:
                    self._validate_expr(value, context=context)
                self._validate_statements(case.get("b") or [], context=context)
            return

    def _validate_call(self, dotted: str, node: dict[str, Any], *, context: str) -> None:
        if dotted in _INPUT_KINDS:
            return
        if dotted in self.functions:
            return
        if dotted in SUPPORTED_STRATEGY_FUNCTIONS:
            return
        if dotted.startswith("strategy.risk."):
            self.fail("strategy_risk_rules", f"uses {dotted} risk rules that the bar engine cannot enforce")
            return
        if dotted.startswith("strategy."):
            if dotted.startswith(("strategy.oca.", "strategy.alert", "strategy.convert")):
                return
            self.fail("unsupported_strategy_api", f"uses unsupported strategy API {dotted}")
            return
        if dotted in ("request.security", "security"):
            self.fail("multi_timeframe_security", "uses request.security multi-timeframe data")
            return
        if dotted.startswith("request."):
            self.fail("request_data", f"uses external data request {dotted}")
            return
        if dotted.startswith("ticker."):
            self.fail("ticker_functions", f"uses ticker helper {dotted}")
            return
        if dotted.startswith("matrix.") or dotted.startswith("map."):
            self.fail("matrix_or_map", f"uses {dotted.split('.', 1)[0]} state")
            return
        if dotted.startswith("array."):
            if dotted not in SUPPORTED_ARRAY_FUNCTIONS:
                self.fail("unsupported_array_function", f"uses unsupported array function {dotted}")
            return
        if dotted.startswith("ta."):
            name = dotted[3:]
            if name not in SUPPORTED_TA_FUNCTIONS:
                self.fail("unsupported_ta_function", f"uses unsupported indicator {dotted}")
            return
        if dotted.startswith("str."):
            if dotted not in SUPPORTED_STR_FUNCTIONS:
                self.fail("unsupported_str_function", f"uses unsupported string function {dotted}")
            return
        if dotted.startswith("math."):
            if dotted == "math.random":
                self.fail("nondeterministic_random", "uses math.random (non-deterministic)")
                return
            if dotted not in SUPPORTED_MATH_FUNCTIONS:
                self.fail("unsupported_math_function", f"uses unsupported math function {dotted}")
            return
        if dotted.startswith(NOOP_NAMESPACES):
            return
        if dotted in NOOP_BARE:
            return
        if dotted in ("strategy.entry", "strategy.order"):
            return
        if "." in dotted:
            namespace = dotted.split(".", 1)[0]
            if namespace in {
                "syminfo", "timeframe", "barstate", "barmerge", "dayofweek", "currency",
                "location", "shape", "size", "plot", "hline", "display", "format", "text",
                "position", "xloc", "yloc", "extend", "scale", "font", "order", "alert",
                "session", "adjustment", "dividends", "earnings", "splits", "backadjustment",
                "input", "color",
            }:
                return
            self.fail("unknown_function", f"calls unknown function {dotted}")
            return
        if dotted in SUPPORTED_BARE_FUNCTIONS:
            return
        self.fail("unknown_function", f"calls unknown function {dotted}")

    def _validate_attr(self, dotted: str) -> None:
        if dotted.startswith("strategy."):
            if dotted in SUPPORTED_STRATEGY_ATTRS:
                return
            if dotted.startswith(("strategy.oca.", "strategy.risk.", "strategy.direction.")):
                if dotted.startswith("strategy.risk."):
                    self.fail("strategy_risk_rules", f"uses {dotted} risk rules that the bar engine cannot enforce")
                return
            self.fail("unsupported_strategy_api", f"reads unsupported strategy attribute {dotted}")
            return
        if dotted == "barstate.islast":
            self.fail("barstate_islast", "gates logic on barstate.islast (repainting/alert-only)")
            return
        if dotted.startswith("request."):
            self.fail("request_data", f"uses external data request {dotted}")
            return
        if dotted.startswith("ticker."):
            self.fail("ticker_functions", f"uses ticker helper {dotted}")
            return


def translate_pine(source: str) -> TranslationResult:
    """Translate Pine source into a compiled program for ``pine_runtime``.

    Args:
        source: Pine Script v4/v5 source code.

    Returns:
        A :class:`TranslationResult`; ``status`` is ``translated`` when
        ``program`` is populated, otherwise ``unsupported`` with a reason.
    """
    try:
        program = parse_pine(source)
    except PineParseError as exc:
        return TranslationResult(status="unsupported", reason_code="parse_error", reason=str(exc))
    except Exception as exc:  # noqa: BLE001 - parser bugs must not crash the port
        return TranslationResult(
            status="unsupported",
            reason_code="parse_error",
            reason=f"{type(exc).__name__}: {exc}",
        )

    _number_nodes(program, [0])
    analyzer = _Analyzer(program)
    try:
        analyzer.analyze()
    except _Unsupported as exc:
        return TranslationResult(status="unsupported", reason_code=exc.code, reason=exc.reason)

    if analyzer.unsupported is not None:
        code, reason = analyzer.unsupported
        return TranslationResult(status="unsupported", reason_code=code, reason=reason)
    if not analyzer.has_entries:
        if analyzer.has_indicator_decl or analyzer.has_strategy_decl:
            return TranslationResult(
                status="unsupported",
                reason_code="indicator_only",
                reason="indicator/study with no strategy.entry or strategy.order calls",
            )
        return TranslationResult(
            status="unsupported",
            reason_code="no_strategy_entries",
            reason="no strategy.entry or strategy.order calls",
        )

    compiled = {
        "version": program.get("version", 5),
        "body": program.get("body") or [],
        "functions": analyzer.functions,
        "inputs": analyzer.inputs,
        "history_nodes": sorted(analyzer.history_nodes),
        "decl": analyzer.decl,
    }
    return TranslationResult(
        status="translated",
        program=compiled,
        inputs=analyzer.inputs,
        decl=analyzer.decl,
        warnings=analyzer.warnings,
    )
