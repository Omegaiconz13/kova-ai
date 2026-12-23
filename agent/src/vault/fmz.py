"""Pattern-based porter for FMZ JavaScript and Python vault strategies.

The vault's non-Pine strategies are mostly exchange bots (websocket loops,
grid/martingale sizing, arbitrage, account tools). Only bar-based indicator
templates that map cleanly onto a kova-ai ``SignalEngine`` are ported; every
other strategy gets a specific ``not_portable`` reason code so the coverage
report stays honest.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any

NOT_PORTABLE_MESSAGES: dict[str, str] = {
    "mylanguage_proprietary": "FMZ MyLanguage (PowerLanguage-style) source; catalog only, no portable bar-based template",
    "cpp_low_latency": "C++ low-latency execution template; catalog only",
    "fmz_websocket": "Event-driven websocket bot; no bar-based signal template",
    "fmz_http_tool": "HTTP/notification helper script; no bar-based signal template",
    "fmz_grid": "Grid trading bot; requires exchange order management that a target-position SignalEngine cannot express",
    "fmz_martingale": "Martingale/averaging position sizing; not expressible as a target-position SignalEngine",
    "fmz_arbitrage": "Arbitrage/hedging bot across venues; not expressible as a single-symbol SignalEngine",
    "fmz_account_tool": "Account/order management tool with no strategy signals",
    "fmz_ticker_bot": "Ticker/order-book driven bot without bar records; no bar-based signal template",
    "fmz_indicator_only": "Indicator/plotting script with no buy/sell orders",
    "fmz_exchange_bot": "Exchange bot without a recognized bar-based indicator template",
    "fmz_unrecognized_pattern": "Bar-based bot whose indicator/entry logic does not match a supported template",
    "fmz_unresolved_parameters": "Recognized template but indicator periods could not be resolved from source",
}

_MA_FUNCS = ("MA", "SMA", "EMA", "WMA", "RMA", "HMA", "VWMA")
_MA_TYPES = {
    "MA": "sma",
    "SMA": "sma",
    "EMA": "ema",
    "WMA": "wma",
    "RMA": "rma",
    "HMA": "hma",
    "VWMA": "vwma",
}

_INDICATOR_RE = re.compile(r"(?:TA|talib)\.([A-Za-z_][A-Za-z0-9_]*)\s*\(")
_ASSIGN_NUM_RE = re.compile(
    r"(?:^|[;\n])\s*(?:var|let|const)?\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(-?\d+(?:\.\d+)?)\b"
)
_ASSIGN_EXPR_RE = re.compile(
    r"(?:^|[;\n])\s*(?:var|let|const)?\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([^\n;]+)"
)


@dataclass
class FmzResult:
    """Outcome of porting one FMZ JavaScript/Python strategy."""

    status: str  # "translated" | "not_portable"
    reason_code: str | None = None
    reason: str | None = None
    template: str | None = None
    params: dict[str, Any] = field(default_factory=dict)
    engine_source: str | None = None


def _not_portable(code: str) -> FmzResult:
    return FmzResult(status="not_portable", reason_code=code, reason=NOT_PORTABLE_MESSAGES.get(code, code))


def _strip_comments(source: str, language: str) -> str:
    text = source
    if language == "javascript":
        text = re.sub(r"/\*.*?\*/", " ", text, flags=re.S)
        text = re.sub(r"(?m)//[^\n]*$", "", text)
    else:
        text = re.sub(r'""".*?"""|\'\'\'.*?\'\'\'', " ", text, flags=re.S)
        text = re.sub(r"(?m)#[^\n]*$", "", text)
    return text


def _split_args(raw: str) -> list[str]:
    args: list[str] = []
    depth = 0
    current: list[str] = []
    in_string: str | None = None
    i = 0
    while i < len(raw):
        ch = raw[i]
        if in_string:
            current.append(ch)
            if ch == "\\" and i + 1 < len(raw):
                current.append(raw[i + 1])
                i += 2
                continue
            if ch == in_string:
                in_string = None
        elif ch in ('"', "'"):
            in_string = ch
            current.append(ch)
        elif ch in "([{":
            depth += 1
            current.append(ch)
        elif ch in ")]}":
            depth -= 1
            current.append(ch)
        elif ch == "," and depth == 0:
            args.append("".join(current).strip())
            current = []
        else:
            current.append(ch)
        i += 1
    tail = "".join(current).strip()
    if tail:
        args.append(tail)
    return args


def _call_arguments(source: str, start: int) -> str:
    """Return the raw text inside the parentheses starting at ``source[start] == '('``."""
    depth = 0
    in_string: str | None = None
    i = start
    while i < len(source):
        ch = source[i]
        if in_string:
            if ch == "\\":
                i += 2
                continue
            if ch == in_string:
                in_string = None
        elif ch in ('"', "'"):
            in_string = ch
        elif ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                return source[start + 1 : i]
        i += 1
    return source[start + 1 :]


def _find_calls(source: str, names: tuple[str, ...]) -> list[tuple[str, list[str], dict[str, str]]]:
    """Find ``TA.NAME(...)`` / ``talib.NAME(...)`` calls with positional and keyword args."""
    calls: list[tuple[str, list[str], dict[str, str]]] = []
    pattern = re.compile(r"(?:TA|talib)\.(" + "|".join(names) + r")\s*\(")
    for match in pattern.finditer(source):
        name = match.group(1)
        raw = _call_arguments(source, match.end() - 1)
        positional: list[str] = []
        kwargs: dict[str, str] = {}
        for arg in _split_args(raw):
            kw = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$", arg)
            if kw:
                kwargs[kw.group(1)] = kw.group(2).strip()
            else:
                positional.append(arg)
        calls.append((name, positional, kwargs))
    return calls


def _resolve_number(expr: str | None, constants: dict[str, float]) -> float | None:
    if expr is None:
        return None
    text = expr.strip()
    if not text:
        return None
    try:
        return float(text)
    except ValueError:
        pass
    if text in constants:
        return constants[text]
    # Simple arithmetic over constants, e.g. ``FastPeriod * 2``.
    if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", text):
        return None
    tokens = re.findall(r"[A-Za-z_][A-Za-z0-9_]*|\d+(?:\.\d+)?|[+\-*/() ]+", text)
    if "".join(tokens) != text:
        return None
    env = dict(constants)
    try:
        value = eval(  # noqa: S307 - expression is restricted to numbers/constants/operators
            "".join(str(env.get(tok, tok)) for tok in tokens),
            {"__builtins__": {}},
            {},
        )
    except Exception:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    return None


def _numeric_value(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        try:
            return float(value.strip())
        except ValueError:
            return None
    return None


def _seed_constants(source: str, arguments: list[dict[str, Any]] | None) -> dict[str, float]:
    constants: dict[str, float] = {}
    header = re.search(r"/\*backtest.*?\*/", source, re.S)
    if header:
        args_match = re.search(r"args:\s*(\[[^\n]*\])", header.group(0))
        if args_match:
            try:
                parsed = json.loads(args_match.group(1))
            except Exception:
                parsed = []
            if isinstance(parsed, list):
                for item in parsed:
                    if isinstance(item, (list, tuple)) and len(item) >= 2:
                        value = _numeric_value(item[1])
                        if value is not None:
                            constants[str(item[0])] = value
    for arg in arguments or []:
        if not isinstance(arg, dict):
            continue
        name = arg.get("name")
        value = _numeric_value(arg.get("default"))
        if name and value is not None:
            constants.setdefault(str(name), value)
    return constants


def _collect_constants(source: str, seed: dict[str, float] | None = None) -> dict[str, float]:
    constants: dict[str, float] = dict(seed or {})
    for match in _ASSIGN_NUM_RE.finditer(source):
        constants[match.group(1)] = float(match.group(2))
    # Second pass for simple expressions that reference earlier constants.
    for match in _ASSIGN_EXPR_RE.finditer(source):
        name = match.group(1)
        if name in constants:
            continue
        value = _resolve_number(match.group(2), constants)
        if value is not None:
            constants[name] = value
    return constants


def _has_short_logic(source: str) -> bool:
    return bool(
        re.search(
            r"PD_SHORT|SetDirection\s*\(\s*[\"']sell|SetDirection\s*\(\s*[\"']closesell|"
            r"position\s*-=|position\s*<\s*0|shortPosition|short_position|open_short|openShort",
            source,
            re.I,
        )
    )


def _detect_ma_type(name: str, source: str) -> str:
    if name in _MA_TYPES:
        return _MA_TYPES[name]
    if re.search(r"talib\.EMA|TA\.EMA|\bEMA\s*\(", source):
        return "ema"
    return "sma"


def _ma_period(call: tuple[str, list[str], dict[str, str]], constants: dict[str, float]) -> float | None:
    _, positional, kwargs = call
    candidates: list[str | None] = []
    if "length" in kwargs:
        candidates.append(kwargs["length"])
    if "timeperiod" in kwargs:
        candidates.append(kwargs["timeperiod"])
    if len(positional) >= 2:
        candidates.append(positional[1])
    elif len(positional) == 1:
        candidates.append(positional[0])
    for candidate in candidates:
        value = _resolve_number(candidate, constants)
        if value is not None and value > 0:
            return value
    return None


def _rsi_period(call: tuple[str, list[str], dict[str, str]], constants: dict[str, float]) -> float | None:
    _, positional, kwargs = call
    candidates: list[str | None] = []
    if "timeperiod" in kwargs:
        candidates.append(kwargs["timeperiod"])
    if "length" in kwargs:
        candidates.append(kwargs["length"])
    if len(positional) >= 2:
        candidates.append(positional[1])
    elif len(positional) == 1:
        candidates.append(positional[0])
    for candidate in candidates:
        value = _resolve_number(candidate, constants)
        if value is not None and value > 0:
            return value
    return None


def _threshold(source: str, constants: dict[str, float], op: str) -> float | None:
    pattern = re.compile(
        r"rsi(?:\s*\[\s*-1\s*\])?\s*" + re.escape(op) + r"\s*([A-Za-z_][A-Za-z0-9_]*|\d+(?:\.\d+)?)",
        re.I,
    )
    for match in pattern.finditer(source):
        value = _resolve_number(match.group(1), constants)
        if value is not None:
            return value
    return None


def _is_current_records(arg: str) -> bool:
    text = arg.strip()
    return bool(
        re.fullmatch(
            r"(?:records|records\.Close|close|close_prices|klines|r|Records|getTAFormat\(Records\)|records\.close)",
            text,
        )
    )


def _ma_variables(source: str, constants: dict[str, float]) -> dict[str, tuple[float, str]]:
    """Map variables assigned from an MA call to ``(period, ma_type)``."""
    result: dict[str, tuple[float, str]] = {}
    pattern = re.compile(
        r"(?:var|let|const)?\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:TA|talib)\.("
        + "|".join(_MA_FUNCS)
        + r")\s*\("
    )
    for match in pattern.finditer(source):
        name = match.group(1)
        func = match.group(2)
        raw = _call_arguments(source, match.end() - 1)
        positional: list[str] = []
        kwargs: dict[str, str] = {}
        for arg in _split_args(raw):
            kw = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$", arg)
            if kw:
                kwargs[kw.group(1)] = kw.group(2).strip()
            else:
                positional.append(arg)
        period = _ma_period((func, positional, kwargs), constants)
        if period is not None:
            result[name] = (period, _detect_ma_type(func, source))
    return result


def _alias_map(source: str) -> dict[str, str]:
    aliases: dict[str, str] = {}
    for match in re.finditer(r"(?:var|let|const)?\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\s*\[", source):
        aliases[match.group(1)] = match.group(2)
    return aliases


def _resolve_alias(name: str, aliases: dict[str, str]) -> str:
    seen: set[str] = set()
    current = name
    while current in aliases and current not in seen:
        seen.add(current)
        current = aliases[current]
    return current


def _extract_template(
    source: str, constants: dict[str, float]
) -> tuple[str | None, dict[str, Any], str | None]:
    """Return ``(template, params, failure_reason_code)`` for a bar-based bot."""
    indicator_names = set(_INDICATOR_RE.findall(source))
    ma_calls = _find_calls(source, _MA_FUNCS)
    rsi_calls = _find_calls(source, ("RSI",))
    macd_calls = _find_calls(source, ("MACD",))
    boll_calls = _find_calls(source, ("BOLL", "BBANDS"))

    ma_family = set(_MA_FUNCS)
    if indicator_names and indicator_names <= ma_family and ma_calls:
        for call in ma_calls:
            positional = call[1]
            if positional and not _is_current_records(positional[0]):
                return None, {}, "fmz_unrecognized_pattern"
        periods: list[tuple[float, str]] = []
        for call in ma_calls:
            period = _ma_period(call, constants)
            if period is None:
                return None, {}, "fmz_unresolved_parameters"
            periods.append((period, _detect_ma_type(call[0], source)))
        unique_periods = sorted({p for p, _ in periods})
        ma_type = periods[0][1]
        long_short = _has_short_logic(source)
        ma_vars = _ma_variables(source, constants)
        aliases = _alias_map(source)
        names = list(ma_vars.keys())
        has_cross = bool(re.search(r"_Cross\s*\(", source))
        cross_pair: tuple[float, float] | None = None
        if has_cross:
            cross_match = re.search(r"_Cross\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*,\s*([A-Za-z_][A-Za-z0-9_]*)", source)
            if cross_match:
                left = _resolve_alias(cross_match.group(1), aliases)
                right = _resolve_alias(cross_match.group(2), aliases)
                if left in ma_vars and right in ma_vars:
                    cross_pair = (ma_vars[left][0], ma_vars[right][0])
        if cross_pair is None:
            for left in names:
                for right in names:
                    if left == right:
                        continue
                    pattern = (
                        re.escape(left)
                        + r"\s*(?:\[[^\]]*\])?\s*(?:>|<|>=|<=)\s*"
                        + re.escape(right)
                        + r"\s*(?:\[[^\]]*\])?"
                    )
                    if re.search(pattern, source):
                        cross_pair = (ma_vars[left][0], ma_vars[right][0])
                        break
                if cross_pair is not None:
                    break
        if cross_pair is not None and cross_pair[0] != cross_pair[1]:
            fast, slow = sorted(cross_pair)
            return (
                "ma_cross",
                {"fast_period": int(round(fast)), "slow_period": int(round(slow)), "ma_type": ma_type, "long_short": long_short},
                None,
            )
        close_pattern = re.compile(
            r"(?:Bar\.Close|lastK\.Close|lastSecondBar\.Close|records\.Close\s*\[\s*-1\s*\]|"
            r"klines\s*\[\s*-1\s*\]\s*\[\s*[\"']Close[\"']\s*\]|"
            r"records\s*\[\s*records\.length\s*-\s*1\s*\]\.Close|Close|close)\s*(>=|>|<=|<)\s*([A-Za-z_][A-Za-z0-9_]*)"
        )
        close_matches: list[tuple[int, str, str]] = []
        for match in close_pattern.finditer(source):
            target = _resolve_alias(match.group(2), aliases)
            if target in ma_vars:
                close_matches.append((match.start(), match.group(1), target))
        distinct_targets = {target for _, _, target in close_matches}
        if len(distinct_targets) >= 2:
            joined = False
            for index in range(len(close_matches) - 1):
                between = source[close_matches[index][0] : close_matches[index + 1][0]]
                if "&&" in between or re.search(r"\band\b", between):
                    joined = True
                    break
            if joined:
                stack_periods = sorted({ma_vars[target][0] for target in distinct_targets})
                return (
                    "ma_stack",
                    {
                        "fast_period": int(round(stack_periods[0])),
                        "slow_period": int(round(stack_periods[-1])),
                        "ma_type": ma_type,
                        "long_short": long_short,
                    },
                    None,
                )
        if close_matches:
            preferred = [item for item in close_matches if item[1] in (">", ">=")] or close_matches
            best = max(preferred, key=lambda item: ma_vars[item[2]][0])
            period, target_type = ma_vars[best[2]]
            return (
                "ma_trend",
                {"period": int(round(period)), "ma_type": target_type, "long_short": long_short},
                None,
            )
        if re.search(r"\bma_inc\b|\b\w*MA\w*\s*\[\s*[^\]]*\]\s*/\s*\w*MA\w*\s*\[", source):
            if len(unique_periods) == 1:
                return (
                    "ma_slope",
                    {"period": int(round(unique_periods[0])), "ma_type": ma_type, "long_short": long_short},
                    None,
                )
        return None, {}, "fmz_unrecognized_pattern"

    if indicator_names and indicator_names <= {"RSI"} and rsi_calls:
        positional = rsi_calls[0][1]
        if positional and not _is_current_records(positional[0]):
            return None, {}, "fmz_unrecognized_pattern"
        period = _rsi_period(rsi_calls[0], constants)
        if period is None:
            return None, {}, "fmz_unresolved_parameters"
        buy = _threshold(source, constants, "<")
        sell = _threshold(source, constants, ">")
        if buy is None or sell is None or buy >= sell:
            return None, {}, "fmz_unrecognized_pattern"
        return (
            "rsi_reversion",
            {
                "period": int(round(period)),
                "buy_threshold": buy,
                "sell_threshold": sell,
                "long_short": _has_short_logic(source),
            },
            None,
        )

    if indicator_names and indicator_names <= {"MACD"} and macd_calls:
        _, positional, kwargs = macd_calls[0]
        if positional and not _is_current_records(positional[0]):
            return None, {}, "fmz_unrecognized_pattern"
        has_macd_cross = bool(
            re.search(
                r"(?:macd\s*\[\s*0\s*\]|dif)\s*(?:\[[^\]]*\])?\s*(?:>|<|>=|<=)\s*(?:macd\s*\[\s*1\s*\]|dea)"
                r"|_Cross\s*\(\s*(?:macd|dif)",
                source,
            )
        )
        if not has_macd_cross:
            return None, {}, "fmz_unrecognized_pattern"
        fast = _resolve_number(kwargs.get("fastperiod") or (positional[1] if len(positional) > 1 else None), constants)
        slow = _resolve_number(kwargs.get("slowperiod") or (positional[2] if len(positional) > 2 else None), constants)
        signal = _resolve_number(kwargs.get("signalperiod") or (positional[3] if len(positional) > 3 else None), constants)
        if fast is None or slow is None or signal is None:
            return None, {}, "fmz_unresolved_parameters"
        return (
            "macd_cross",
            {
                "fast_period": int(round(fast)),
                "slow_period": int(round(slow)),
                "signal_period": int(round(signal)),
                "long_short": _has_short_logic(source),
            },
            None,
        )

    if indicator_names and indicator_names <= {"BOLL", "BBANDS"} and boll_calls:
        if len(boll_calls) != 1:
            return None, {}, "fmz_unrecognized_pattern"
        name, positional, kwargs = boll_calls[0]
        if positional and not _is_current_records(positional[0]):
            return None, {}, "fmz_unrecognized_pattern"
        if not re.search(r"(?:bb\s*\[\s*[012]\s*\]|\bup\b|\bdown\b|\bupper\b|\blower\b)", source):
            return None, {}, "fmz_unrecognized_pattern"
        period = _resolve_number(
            kwargs.get("timeperiod") or kwargs.get("length") or (positional[1] if len(positional) > 1 else None),
            constants,
        )
        dev = _resolve_number(
            kwargs.get("nbdevup") or kwargs.get("dev") or (positional[2] if len(positional) > 2 else None),
            constants,
        )
        if period is None:
            return None, {}, "fmz_unresolved_parameters"
        if dev is None:
            dev = 2.0
        up_match = re.search(
            r"(?:Close|close|lastK\.Close|records\.Close\s*\[\s*-1\s*\]|klines\s*\[\s*-1\s*\]\s*\[\s*['\"]Close['\"]\s*\])"
            r"\s*>\s*(?:bb\s*\[\s*0\s*\]|upper|bbUpper|\bup\b)",
            source,
            re.I,
        )
        down_match = re.search(
            r"(?:Close|close|lastK\.Close|records\.Close\s*\[\s*-1\s*\]|klines\s*\[\s*-1\s*\]\s*\[\s*['\"]Close['\"]\s*\])"
            r"\s*[<>]\s*(?:bb\s*\[\s*2\s*\]|lower|bbLower|\bdown\b)",
            source,
            re.I,
        )
        cross_buy = re.search(
            r"Close\s*>\s*(?:down|bb\s*\[\s*2\s*\]|lower|bbLower)(?:\s*\[[^\]]*\])*\s*&&[^\n;]*Close\s*<\s*(?:down|bb\s*\[\s*2\s*\]|lower|bbLower)",
            source,
            re.I,
        )
        cross_sell = re.search(
            r"Close\s*>\s*(?:up|bb\s*\[\s*0\s*\]|upper|bbUpper)(?:\s*\[[^\]]*\])*\s*&&[^\n;]*Close\s*<\s*(?:up|bb\s*\[\s*0\s*\]|upper|bbUpper)",
            source,
            re.I,
        )
        if cross_buy or cross_sell:
            if not (cross_buy and cross_sell):
                return None, {}, "fmz_unrecognized_pattern"
            cross = True
        else:
            cross = False
        breakout = bool(up_match and (down_match is None or up_match.start() < down_match.start()))
        return (
            "bollinger_reversion",
            {
                "period": int(round(period)),
                "dev": float(dev),
                "breakout": breakout,
                "cross": cross,
                "long_short": _has_short_logic(source),
            },
            None,
        )

    if indicator_names and indicator_names <= (ma_family | {"RSI"}) and ma_calls and rsi_calls:
        periods = []
        for call in ma_calls:
            period = _ma_period(call, constants)
            if period is None:
                return None, {}, "fmz_unresolved_parameters"
            periods.append(period)
        rsi_period = _rsi_period(rsi_calls[0], constants)
        if rsi_period is None:
            return None, {}, "fmz_unresolved_parameters"
        unique_periods = sorted(set(periods))
        if len(unique_periods) < 2:
            return None, {}, "fmz_unrecognized_pattern"
        rsi_buy = _threshold(source, constants, "<")
        rsi_sell = _threshold(source, constants, ">")
        if rsi_buy is None or rsi_sell is None or rsi_buy >= rsi_sell:
            return None, {}, "fmz_unrecognized_pattern"
        return (
            "ma_cross_rsi",
            {
                "fast_period": int(round(unique_periods[0])),
                "slow_period": int(round(unique_periods[-1])),
                "ma_type": _detect_ma_type(ma_calls[0][0], source),
                "rsi_period": int(round(rsi_period)),
                "rsi_buy": rsi_buy,
                "rsi_sell": rsi_sell,
                "long_short": _has_short_logic(source),
            },
            None,
        )

    return None, {}, "fmz_unrecognized_pattern"


def _docstring(name: str, strategy_id: str, author: str, language: str, template: str, source_url: str, vault_commit: str) -> str:
    lines = [
        f"Quant Trading Vault strategy: {name}",
        f"Vault id: {strategy_id}",
        f"Author: {author or 'unknown'}",
        f"Language: {language} (FMZ template port: {template})",
    ]
    if source_url:
        lines.append(f"Source: {source_url}")
    if vault_commit:
        lines.append(f"Vault commit: {vault_commit}")
    lines.extend(
        [
            "",
            "Generated by agent/src/vault/fmz.py. Do not edit by hand;",
            "re-materialize from the vault catalog instead.",
            "",
            "Execution notes: orders fill at the next bar open (the backtest",
            "engine's convention); signals are target positions in {-1, 0, 1}.",
        ]
    )
    return '"""' + "\n".join(lines).replace('"""', '\\"\\"\\"') + '"""'


def _engine_source(
    template: str,
    params: dict[str, Any],
    *,
    strategy_id: str,
    name: str,
    author: str,
    language: str,
    source_url: str,
    vault_commit: str,
) -> str:
    doc = _docstring(name, strategy_id, author, language, template, source_url, vault_commit)
    if template == "ma_trend":
        return f'''{doc}

from __future__ import annotations

import numpy as np
import pandas as pd


def _moving_average(series: pd.Series, period: int, ma_type: str) -> pd.Series:
    period = max(1, int(period))
    if ma_type == "ema":
        return series.ewm(span=period, adjust=False).mean()
    if ma_type == "rma":
        return series.ewm(alpha=1.0 / period, adjust=False).mean()
    if ma_type == "wma":
        weights = np.arange(1, period + 1, dtype=float)
        return series.rolling(period).apply(lambda window: float(np.dot(window, weights) / weights.sum()), raw=True)
    if ma_type == "hma":
        half = max(1, period // 2)
        root = max(1, int(round(period ** 0.5)))
        wma_half = series.rolling(half).apply(lambda w: float(np.dot(w, np.arange(1, half + 1)) / np.arange(1, half + 1).sum()), raw=True)
        wma_full = series.rolling(period).apply(lambda w: float(np.dot(w, np.arange(1, period + 1)) / np.arange(1, period + 1).sum()), raw=True)
        return (2.0 * wma_half - wma_full).rolling(root).mean()
    if ma_type == "vwma":
        return series.rolling(period).mean()
    return series.rolling(period).mean()


class SignalEngine:
    """Single moving-average trend template ported from FMZ."""

    def __init__(self, period={params["period"]!r}, ma_type={params["ma_type"]!r}, long_short={params["long_short"]!r}) -> None:
        self.period = int(period)
        self.ma_type = str(ma_type).lower()
        self.long_short = bool(long_short)
        self.params = {{"period": self.period, "ma_type": self.ma_type, "long_short": self.long_short}}

    def generate(self, data_map):
        out = {{}}
        for symbol, df in data_map.items():
            close = df["close"].astype(float)
            ma = _moving_average(close, self.period, self.ma_type)
            above = close >= ma
            if self.long_short:
                signal = above.astype(float) * 2.0 - 1.0
            else:
                signal = above.astype(float)
            signal = signal.where(ma.notna(), 0.0).fillna(0.0)
            out[symbol] = signal
        return out
'''
    if template == "ma_stack":
        return f'''{doc}

from __future__ import annotations

import numpy as np
import pandas as pd


def _moving_average(series: pd.Series, period: int, ma_type: str) -> pd.Series:
    period = max(1, int(period))
    if ma_type == "ema":
        return series.ewm(span=period, adjust=False).mean()
    if ma_type == "rma":
        return series.ewm(alpha=1.0 / period, adjust=False).mean()
    if ma_type == "wma":
        weights = np.arange(1, period + 1, dtype=float)
        return series.rolling(period).apply(lambda window: float(np.dot(window, weights) / weights.sum()), raw=True)
    return series.rolling(period).mean()


class SignalEngine:
    """Close-above/below stacked moving averages template ported from FMZ."""

    def __init__(self, fast_period={params["fast_period"]!r}, slow_period={params["slow_period"]!r}, ma_type={params["ma_type"]!r}, long_short={params["long_short"]!r}) -> None:
        self.fast_period = int(fast_period)
        self.slow_period = int(slow_period)
        self.ma_type = str(ma_type).lower()
        self.long_short = bool(long_short)
        self.params = {{
            "fast_period": self.fast_period,
            "slow_period": self.slow_period,
            "ma_type": self.ma_type,
            "long_short": self.long_short,
        }}

    def generate(self, data_map):
        out = {{}}
        for symbol, df in data_map.items():
            close = df["close"].astype(float)
            fast = _moving_average(close, self.fast_period, self.ma_type)
            slow = _moving_average(close, self.slow_period, self.ma_type)
            state = 0.0
            values = []
            for price, f, s in zip(close.tolist(), fast.tolist(), slow.tolist()):
                if pd.isna(f) or pd.isna(s):
                    values.append(0.0)
                    continue
                if price > f and price > s:
                    state = 1.0
                elif price < f and price < s:
                    state = -1.0 if self.long_short else 0.0
                values.append(state)
            out[symbol] = pd.Series(values, index=df.index, dtype=float)
        return out
'''
    if template == "ma_slope":
        return f'''{doc}

from __future__ import annotations

import numpy as np
import pandas as pd


def _moving_average(series: pd.Series, period: int, ma_type: str) -> pd.Series:
    period = max(1, int(period))
    if ma_type == "ema":
        return series.ewm(span=period, adjust=False).mean()
    if ma_type == "rma":
        return series.ewm(alpha=1.0 / period, adjust=False).mean()
    if ma_type == "wma":
        weights = np.arange(1, period + 1, dtype=float)
        return series.rolling(period).apply(lambda window: float(np.dot(window, weights) / weights.sum()), raw=True)
    return series.rolling(period).mean()


class SignalEngine:
    """Moving-average slope template ported from FMZ."""

    def __init__(self, period={params["period"]!r}, ma_type={params["ma_type"]!r}, long_short={params["long_short"]!r}) -> None:
        self.period = int(period)
        self.ma_type = str(ma_type).lower()
        self.long_short = bool(long_short)
        self.params = {{"period": self.period, "ma_type": self.ma_type, "long_short": self.long_short}}

    def generate(self, data_map):
        out = {{}}
        for symbol, df in data_map.items():
            close = df["close"].astype(float)
            ma = _moving_average(close, self.period, self.ma_type)
            rising = ma > ma.shift(1)
            if self.long_short:
                signal = rising.astype(float) * 2.0 - 1.0
            else:
                signal = rising.astype(float)
            signal = signal.where(ma.notna() & ma.shift(1).notna(), 0.0).fillna(0.0)
            out[symbol] = signal
        return out
'''
    if template == "ma_cross":
        return f'''{doc}

from __future__ import annotations

import numpy as np
import pandas as pd


def _moving_average(series: pd.Series, period: int, ma_type: str) -> pd.Series:
    period = max(1, int(period))
    if ma_type == "ema":
        return series.ewm(span=period, adjust=False).mean()
    if ma_type == "rma":
        return series.ewm(alpha=1.0 / period, adjust=False).mean()
    if ma_type == "wma":
        weights = np.arange(1, period + 1, dtype=float)
        return series.rolling(period).apply(lambda window: float(np.dot(window, weights) / weights.sum()), raw=True)
    if ma_type == "hma":
        half = max(1, period // 2)
        root = max(1, int(round(period ** 0.5)))
        wma_half = series.rolling(half).apply(lambda w: float(np.dot(w, np.arange(1, half + 1)) / np.arange(1, half + 1).sum()), raw=True)
        wma_full = series.rolling(period).apply(lambda w: float(np.dot(w, np.arange(1, period + 1)) / np.arange(1, period + 1).sum()), raw=True)
        return (2.0 * wma_half - wma_full).rolling(root).mean()
    if ma_type == "vwma":
        return series.rolling(period).mean()
    return series.rolling(period).mean()


class SignalEngine:
    """Moving-average crossover template ported from FMZ."""

    def __init__(self, fast_period={params["fast_period"]!r}, slow_period={params["slow_period"]!r}, ma_type={params["ma_type"]!r}, long_short={params["long_short"]!r}) -> None:
        self.fast_period = int(fast_period)
        self.slow_period = int(slow_period)
        self.ma_type = str(ma_type).lower()
        self.long_short = bool(long_short)
        self.params = {{
            "fast_period": self.fast_period,
            "slow_period": self.slow_period,
            "ma_type": self.ma_type,
            "long_short": self.long_short,
        }}

    def generate(self, data_map):
        out = {{}}
        for symbol, df in data_map.items():
            close = df["close"].astype(float)
            fast = _moving_average(close, self.fast_period, self.ma_type)
            slow = _moving_average(close, self.slow_period, self.ma_type)
            above = fast > slow
            if self.long_short:
                signal = above.astype(float) * 2.0 - 1.0
            else:
                signal = above.astype(float)
            signal = signal.where(fast.notna() & slow.notna(), 0.0).fillna(0.0)
            out[symbol] = signal
        return out
'''
    if template == "rsi_reversion":
        return f'''{doc}

from __future__ import annotations

import numpy as np
import pandas as pd


def _rsi(series: pd.Series, period: int) -> pd.Series:
    period = max(1, int(period))
    delta = series.diff()
    gain = delta.clip(lower=0.0)
    loss = (-delta).clip(lower=0.0)
    avg_gain = gain.ewm(alpha=1.0 / period, adjust=False).mean()
    avg_loss = loss.ewm(alpha=1.0 / period, adjust=False).mean()
    rs = avg_gain / avg_loss.replace(0.0, np.nan)
    rsi = 100.0 - (100.0 / (1.0 + rs))
    rsi = rsi.mask(avg_loss == 0.0, 100.0)
    rsi = rsi.mask((avg_loss == 0.0) & (avg_gain == 0.0), 50.0)
    return rsi.fillna(50.0)


class SignalEngine:
    """RSI overbought/oversold template ported from FMZ."""

    def __init__(self, period={params["period"]!r}, buy_threshold={params["buy_threshold"]!r}, sell_threshold={params["sell_threshold"]!r}, long_short={params["long_short"]!r}) -> None:
        self.period = int(period)
        self.buy_threshold = float(buy_threshold)
        self.sell_threshold = float(sell_threshold)
        self.long_short = bool(long_short)
        self.params = {{
            "period": self.period,
            "buy_threshold": self.buy_threshold,
            "sell_threshold": self.sell_threshold,
            "long_short": self.long_short,
        }}

    def generate(self, data_map):
        out = {{}}
        for symbol, df in data_map.items():
            close = df["close"].astype(float)
            rsi = _rsi(close, self.period)
            state = 0.0
            values = []
            for value in rsi.tolist():
                if value < self.buy_threshold:
                    state = 1.0
                elif value > self.sell_threshold:
                    state = -1.0 if self.long_short else 0.0
                values.append(state)
            out[symbol] = pd.Series(values, index=df.index, dtype=float)
        return out
'''
    if template == "macd_cross":
        return f'''{doc}

from __future__ import annotations

import pandas as pd


class SignalEngine:
    """MACD line/signal crossover template ported from FMZ."""

    def __init__(self, fast_period={params["fast_period"]!r}, slow_period={params["slow_period"]!r}, signal_period={params["signal_period"]!r}, long_short={params["long_short"]!r}) -> None:
        self.fast_period = int(fast_period)
        self.slow_period = int(slow_period)
        self.signal_period = int(signal_period)
        self.long_short = bool(long_short)
        self.params = {{
            "fast_period": self.fast_period,
            "slow_period": self.slow_period,
            "signal_period": self.signal_period,
            "long_short": self.long_short,
        }}

    def generate(self, data_map):
        out = {{}}
        for symbol, df in data_map.items():
            close = df["close"].astype(float)
            ema_fast = close.ewm(span=max(1, self.fast_period), adjust=False).mean()
            ema_slow = close.ewm(span=max(1, self.slow_period), adjust=False).mean()
            macd = ema_fast - ema_slow
            signal_line = macd.ewm(span=max(1, self.signal_period), adjust=False).mean()
            above = macd > signal_line
            if self.long_short:
                signal = above.astype(float) * 2.0 - 1.0
            else:
                signal = above.astype(float)
            signal = signal.where(macd.notna() & signal_line.notna(), 0.0).fillna(0.0)
            out[symbol] = signal
        return out
'''
    if template == "bollinger_reversion":
        return f'''{doc}

from __future__ import annotations

import pandas as pd


class SignalEngine:
    """Bollinger-band template ported from FMZ."""

    def __init__(self, period={params["period"]!r}, dev={params["dev"]!r}, breakout={params["breakout"]!r}, cross={params["cross"]!r}, long_short={params["long_short"]!r}) -> None:
        self.period = int(period)
        self.dev = float(dev)
        self.breakout = bool(breakout)
        self.cross = bool(cross)
        self.long_short = bool(long_short)
        self.params = {{
            "period": self.period,
            "dev": self.dev,
            "breakout": self.breakout,
            "cross": self.cross,
            "long_short": self.long_short,
        }}

    def generate(self, data_map):
        out = {{}}
        for symbol, df in data_map.items():
            close = df["close"].astype(float)
            mid = close.rolling(max(1, self.period)).mean()
            std = close.rolling(max(1, self.period)).std(ddof=0)
            upper = mid + self.dev * std
            lower = mid - self.dev * std
            state = 0.0
            values = []
            prev_price = None
            prev_lo = None
            prev_hi = None
            for price, lo, hi in zip(close.tolist(), lower.tolist(), upper.tolist()):
                if pd.isna(lo) or pd.isna(hi):
                    values.append(0.0)
                    prev_price, prev_lo, prev_hi = price, None, None
                    continue
                if self.cross:
                    if prev_price is not None and prev_lo is not None and price > lo and prev_price < prev_lo:
                        state = 1.0
                    elif prev_price is not None and prev_hi is not None and price > hi and prev_price < prev_hi:
                        state = -1.0 if self.long_short else 0.0
                elif self.breakout:
                    if price > hi:
                        state = 1.0
                    elif price < lo:
                        state = -1.0 if self.long_short else 0.0
                else:
                    if price < lo:
                        state = 1.0
                    elif price > hi:
                        state = -1.0 if self.long_short else 0.0
                values.append(state)
                prev_price, prev_lo, prev_hi = price, lo, hi
            out[symbol] = pd.Series(values, index=df.index, dtype=float)
        return out
'''
    if template == "ma_cross_rsi":
        return f'''{doc}

from __future__ import annotations

import numpy as np
import pandas as pd


def _moving_average(series: pd.Series, period: int, ma_type: str) -> pd.Series:
    period = max(1, int(period))
    if ma_type == "ema":
        return series.ewm(span=period, adjust=False).mean()
    if ma_type == "rma":
        return series.ewm(alpha=1.0 / period, adjust=False).mean()
    if ma_type == "wma":
        weights = np.arange(1, period + 1, dtype=float)
        return series.rolling(period).apply(lambda window: float(np.dot(window, weights) / weights.sum()), raw=True)
    return series.rolling(period).mean()


def _rsi(series: pd.Series, period: int) -> pd.Series:
    period = max(1, int(period))
    delta = series.diff()
    gain = delta.clip(lower=0.0)
    loss = (-delta).clip(lower=0.0)
    avg_gain = gain.ewm(alpha=1.0 / period, adjust=False).mean()
    avg_loss = loss.ewm(alpha=1.0 / period, adjust=False).mean()
    rs = avg_gain / avg_loss.replace(0.0, np.nan)
    rsi = 100.0 - (100.0 / (1.0 + rs))
    rsi = rsi.mask(avg_loss == 0.0, 100.0)
    rsi = rsi.mask((avg_loss == 0.0) & (avg_gain == 0.0), 50.0)
    return rsi.fillna(50.0)


class SignalEngine:
    """MA crossover with RSI filter template ported from FMZ."""

    def __init__(self, fast_period={params["fast_period"]!r}, slow_period={params["slow_period"]!r}, ma_type={params["ma_type"]!r}, rsi_period={params["rsi_period"]!r}, rsi_buy={params["rsi_buy"]!r}, rsi_sell={params["rsi_sell"]!r}, long_short={params["long_short"]!r}) -> None:
        self.fast_period = int(fast_period)
        self.slow_period = int(slow_period)
        self.ma_type = str(ma_type).lower()
        self.rsi_period = int(rsi_period)
        self.rsi_buy = float(rsi_buy)
        self.rsi_sell = float(rsi_sell)
        self.long_short = bool(long_short)
        self.params = {{
            "fast_period": self.fast_period,
            "slow_period": self.slow_period,
            "ma_type": self.ma_type,
            "rsi_period": self.rsi_period,
            "rsi_buy": self.rsi_buy,
            "rsi_sell": self.rsi_sell,
            "long_short": self.long_short,
        }}

    def generate(self, data_map):
        out = {{}}
        for symbol, df in data_map.items():
            close = df["close"].astype(float)
            fast = _moving_average(close, self.fast_period, self.ma_type)
            slow = _moving_average(close, self.slow_period, self.ma_type)
            rsi = _rsi(close, self.rsi_period)
            state = 0.0
            values = []
            prev_fast = None
            prev_slow = None
            for f, s, r in zip(fast.tolist(), slow.tolist(), rsi.tolist()):
                if pd.isna(f) or pd.isna(s) or pd.isna(r):
                    values.append(0.0)
                    prev_fast, prev_slow = f, s
                    continue
                if prev_fast is not None and not pd.isna(prev_fast) and not pd.isna(prev_slow):
                    cross_up = prev_fast <= prev_slow and f > s
                    cross_down = prev_fast >= prev_slow and f < s
                    if cross_up and r < self.rsi_buy:
                        state = 1.0
                    elif cross_down and r > self.rsi_sell:
                        state = -1.0 if self.long_short else 0.0
                values.append(state)
                prev_fast, prev_slow = f, s
            out[symbol] = pd.Series(values, index=df.index, dtype=float)
        return out
'''
    raise ValueError(f"unknown FMZ template {template!r}")


def port_fmz(
    source: str,
    language: str,
    *,
    strategy_id: str,
    name: str = "",
    author: str = "",
    source_url: str = "",
    vault_commit: str = "",
    arguments: list[dict[str, Any]] | None = None,
) -> FmzResult:
    """Port one FMZ JavaScript/Python strategy or explain why it is not portable.

    Args:
        source: Strategy source code from the vault markdown block.
        language: ``javascript`` or ``python`` (``MyLanguage``/``cpp`` are
            rejected as catalog-only).
        strategy_id: Stable vault strategy id.
        name: Strategy display name.
        author: Strategy author.
        source_url: Vault detail URL.
        vault_commit: Pinned vault commit hash.
        arguments: Optional vault argument table rows (name/default/description).

    Returns:
        :class:`FmzResult` with either a generated ``signal_engine.py`` source
        or a specific ``not_portable`` reason code.
    """
    if language == "MyLanguage":
        return _not_portable("mylanguage_proprietary")
    if language == "cpp":
        return _not_portable("cpp_low_latency")
    if language not in ("javascript", "python"):
        return _not_portable("fmz_exchange_bot")

    code = _strip_comments(source, language)
    lower = code.lower()
    has_records = bool(re.search(r"GetRecords|GetBars|GetKline|GetCandles|GetHistory", code))
    has_buy = bool(re.search(r"\.Buy\s*\(|\bBuy\s*\(", code))
    has_sell = bool(re.search(r"\.Sell\s*\(|\bSell\s*\(", code))
    has_orders = has_buy and has_sell
    has_ticker = bool(re.search(r"GetTicker|GetDepth|GetTrades|GetOrderBook", code))
    has_account = bool(re.search(r"GetAccount|GetOrders|CancelOrder|GetPosition|GetAssets|GetBalance|GetPositions", code))
    has_websocket = bool(re.search(r"WebSocket|new\s+WebSocket|ws\.on|\.on\s*\(\s*[\"']message|subscribe\s*\(", code, re.I))
    has_http = bool(re.search(r"HttpQuery|https?://|Mail\s*\(|SMS\s*\(|Telegram|DingTalk|WeChat", code, re.I))
    has_indicator = bool(_INDICATOR_RE.search(code) or re.search(r"\b(?:Plot|plot|indicator)\s*\(", code))
    has_grid = bool(re.search(r"\bgrid\b|网格", code, re.I) or re.search(r"grid", name, re.I))
    has_martingale = bool(re.search(r"martingale|倍投|加仓|马丁", code, re.I) or re.search(r"martingale", name, re.I))
    has_arbitrage = bool(re.search(r"arbitrage|套利|hedge|对冲", code, re.I))

    if has_grid:
        return _not_portable("fmz_grid")
    if has_martingale:
        return _not_portable("fmz_martingale")
    if has_arbitrage:
        return _not_portable("fmz_arbitrage")

    if has_records and has_orders:
        constants = _collect_constants(code, _seed_constants(source, arguments))
        template, params, failure = _extract_template(code, constants)
        if template is not None:
            engine = _engine_source(
                template,
                params,
                strategy_id=strategy_id,
                name=name,
                author=author,
                language=language,
                source_url=source_url,
                vault_commit=vault_commit,
            )
            return FmzResult(
                status="translated",
                template=template,
                params=params,
                engine_source=engine,
            )
        if failure == "fmz_unresolved_parameters":
            return _not_portable("fmz_unresolved_parameters")
        if has_indicator:
            return _not_portable("fmz_unrecognized_pattern")
        return _not_portable("fmz_exchange_bot")

    if has_websocket:
        return _not_portable("fmz_websocket")
    if has_http and not has_orders:
        return _not_portable("fmz_http_tool")
    if not has_orders:
        if has_account:
            return _not_portable("fmz_account_tool")
        if has_indicator:
            return _not_portable("fmz_indicator_only")
        return _not_portable("fmz_account_tool")
    if not has_records:
        if has_ticker:
            return _not_portable("fmz_ticker_bot")
        return _not_portable("fmz_exchange_bot")
    if has_indicator:
        return _not_portable("fmz_unrecognized_pattern")
    return _not_portable("fmz_exchange_bot")
