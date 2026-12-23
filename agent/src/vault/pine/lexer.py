"""Lexer and logical-line splitter for the Pine Script subset used by the vault.

Pine is indentation-sensitive and allows expressions to wrap across physical
lines. This module turns raw source into logical lines (indent + tokens) so the
recursive-descent parser can work on statements and blocks without worrying
about line wrapping.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

KEYWORDS = frozenset(
    {
        "and",
        "or",
        "not",
        "if",
        "else",
        "for",
        "to",
        "by",
        "while",
        "switch",
        "var",
        "varip",
        "import",
        "export",
        "true",
        "false",
        "na",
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
        "series",
        "simple",
        "const",
        "break",
        "continue",
    }
)

_TYPE_KEYWORDS = frozenset(
    {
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
        "series",
        "simple",
        "const",
    }
)

_MULTI_OPS = (":=", "==", "!=", "<=", ">=", "=>", "+=", "-=", "*=", "/=", "%=")
_SINGLE_OPS = set("+-*/%<>=()[],.?:{};")
_CONTINUATION_END = ("+", "-", "*", "/", "%", ",", "=", ":=", "=>", "?", ":", ".", "and", "or", "not")
_CONTINUATION_START = ("+", "-", "*", "/", "%", "?", ":", ",", ")", "]", ".", "and", "or")
_BLOCK_OPENERS = ("if ", "if(", "else", "for ", "for(", "while ", "while(", "switch", "type ", "method ", "export ")


class PineLexError(ValueError):
    """Raised when a Pine source line cannot be tokenized."""


@dataclass(frozen=True)
class Token:
    kind: str
    value: Any
    pos: int = 0


@dataclass(frozen=True)
class LogicalLine:
    indent: int
    tokens: tuple[Token, ...]
    line_no: int
    text: str


def extract_version(source: str) -> int:
    """Return the declared Pine version (4 or 5), defaulting to 5."""
    match = re.search(r"//\s*@version\s*=\s*(\d+)", source)
    if match:
        try:
            return int(match.group(1))
        except ValueError:
            return 5
    return 5


def strip_comments(source: str) -> str:
    """Remove ``//`` and ``/* ... */`` comments while preserving strings/newlines."""
    out: list[str] = []
    i = 0
    n = len(source)
    while i < n:
        ch = source[i]
        if ch in ('"', "'"):
            quote = ch
            out.append(ch)
            i += 1
            while i < n:
                c = source[i]
                out.append(c)
                if c == "\\" and i + 1 < n:
                    out.append(source[i + 1])
                    i += 2
                    continue
                i += 1
                if c == quote:
                    break
            continue
        if ch == "/" and i + 1 < n and source[i + 1] == "/":
            while i < n and source[i] != "\n":
                i += 1
            continue
        if ch == "/" and i + 1 < n and source[i + 1] == "*":
            i += 2
            while i + 1 < n and not (source[i] == "*" and source[i + 1] == "/"):
                if source[i] == "\n":
                    out.append("\n")
                i += 1
            i = min(i + 2, n)
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def _strip_backtest_header(source: str) -> str:
    return re.sub(r"/\*backtest.*?\*/", "", source, count=1, flags=re.DOTALL)


def _paren_delta(text: str) -> int:
    depth = 0
    in_string: str | None = None
    i = 0
    while i < len(text):
        ch = text[i]
        if in_string:
            if ch == "\\":
                i += 2
                continue
            if ch == in_string:
                in_string = None
        elif ch in ('"', "'"):
            j = i + 1
            closed = False
            while j < len(text):
                c = text[j]
                if c == "\\" and j + 1 < len(text):
                    j += 2
                    continue
                if c == ch:
                    closed = True
                    break
                j += 1
            if closed:
                in_string = ch
        elif ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
        i += 1
    return depth


def _ends_with_continuation(text: str) -> bool:
    stripped = text.rstrip()
    if not stripped:
        return False
    if stripped.endswith("=>"):
        return False
    if stripped.endswith(("(", "[", "{")):
        return True
    for token in _CONTINUATION_END:
        if stripped.endswith(token):
            before = stripped[: -len(token)]
            if token.isalpha():
                if before and (before[-1].isalnum() or before[-1] == "_"):
                    continue
            if token == "." and before and before[-1].isdigit():
                continue
            return True
    return False


def _starts_with_continuation(text: str) -> bool:
    stripped = text.lstrip()
    if not stripped:
        return False
    for token in _CONTINUATION_START:
        if stripped.startswith(token):
            if token.isalpha():
                after = stripped[len(token) :]
                if after and (after[0].isalnum() or after[0] == "_"):
                    continue
            return True
    return False


def _is_block_opener(text: str) -> bool:
    stripped = text.strip()
    if not stripped:
        return False
    if stripped.endswith("=>"):
        return True
    for prefix in _BLOCK_OPENERS:
        if stripped == prefix.strip() or stripped.startswith(prefix):
            return True
    if re.search(r"(?:^|=>|[=:])\s*(?:if|for|while|switch)\b", stripped):
        return True
    return False


def _indent_width(line: str) -> int:
    width = 0
    for ch in line:
        if ch == " ":
            width += 1
        elif ch == "\t":
            width += 4
        elif ch.isspace():
            width += 1
        else:
            break
    return width


def tokenize(text: str) -> list[Token]:
    """Tokenize one logical line of Pine source."""
    tokens: list[Token] = []
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch.isspace():
            i += 1
            continue
        if ch in ('"', "'"):
            quote = ch
            j = i + 1
            closed = False
            while j < n:
                c = text[j]
                if c == "\\" and j + 1 < n:
                    j += 2
                    continue
                if c == quote:
                    closed = True
                    break
                j += 1
            if not closed:
                i += 1
                continue
            i += 1
            chars: list[str] = []
            while i < n:
                c = text[i]
                if c == "\\" and i + 1 < n:
                    nxt = text[i + 1]
                    chars.append({"n": "\n", "t": "\t", "r": "\r", "\\": "\\", '"': '"', "'": "'"}.get(nxt, nxt))
                    i += 2
                    continue
                if c == quote:
                    i += 1
                    break
                chars.append(c)
                i += 1
            tokens.append(Token("STRING", "".join(chars), i))
            continue
        if ch == "#":
            j = i + 1
            while j < n and (text[j].isalnum() or text[j] in "_"):
                j += 1
            tokens.append(Token("COLOR", text[i:j], i))
            i = j
            continue
        if ch.isdigit() or (ch == "." and i + 1 < n and text[i + 1].isdigit()):
            j = i
            seen_dot = False
            seen_exp = False
            while j < n:
                c = text[j]
                if c.isdigit():
                    j += 1
                elif c == "." and not seen_dot and not seen_exp:
                    seen_dot = True
                    j += 1
                elif c in "eE" and not seen_exp and j + 1 < n and (text[j + 1].isdigit() or text[j + 1] in "+-"):
                    seen_exp = True
                    j += 2
                else:
                    break
            raw = text[i:j]
            try:
                value: Any = float(raw) if ("." in raw or "e" in raw.lower()) else int(raw)
            except ValueError as exc:
                raise PineLexError(f"invalid number {raw!r}") from exc
            tokens.append(Token("NUMBER", value, i))
            i = j
            continue
        if ch.isalpha() or ch == "_":
            j = i + 1
            while j < n and (text[j].isalnum() or text[j] == "_"):
                j += 1
            word = text[i:j]
            tokens.append(Token("KEYWORD" if word in KEYWORDS else "IDENT", word, i))
            i = j
            continue
        matched = False
        for op in _MULTI_OPS:
            if text.startswith(op, i):
                tokens.append(Token("OP", op, i))
                i += len(op)
                matched = True
                break
        if matched:
            continue
        if ch in _SINGLE_OPS:
            tokens.append(Token("OP", ch, i))
            i += 1
            continue
        if ch == "`":
            i += 1
            continue
        raise PineLexError(f"unexpected character {ch!r} at column {i}")
    tokens.append(Token("EOF", None, n))
    return tokens


def split_logical_lines(source: str) -> list[LogicalLine]:
    """Split Pine source into indented logical lines with tokens."""
    cleaned = strip_comments(_strip_backtest_header(source))
    physical = cleaned.splitlines()
    logical: list[tuple[int, str, int]] = []
    current_indent: int | None = None
    current_text = ""
    current_line_no = 0
    paren_depth = 0

    def flush() -> None:
        nonlocal current_indent, current_text, current_line_no, paren_depth
        if current_indent is not None and current_text.strip():
            logical.append((current_indent, current_text.strip(), current_line_no))
        current_indent = None
        current_text = ""
        paren_depth = 0

    for line_no, raw in enumerate(physical, start=1):
        if not raw.strip():
            continue
        indent = _indent_width(raw)
        stripped = raw.strip()
        if current_indent is None:
            current_indent = indent
            current_text = stripped
            current_line_no = line_no
            paren_depth = _paren_delta(stripped)
            continue
        if paren_depth > 0:
            current_text += " " + stripped
            paren_depth += _paren_delta(stripped)
            continue
        if _ends_with_continuation(current_text):
            current_text += " " + stripped
            paren_depth += _paren_delta(stripped)
            continue
        if _starts_with_continuation(stripped):
            current_text += " " + stripped
            paren_depth += _paren_delta(stripped)
            continue
        if indent > current_indent and not _is_block_opener(current_text):
            current_text += " " + stripped
            paren_depth += _paren_delta(stripped)
            continue
        flush()
        current_indent = indent
        current_text = stripped
        current_line_no = line_no
        paren_depth = _paren_delta(stripped)
    flush()

    result: list[LogicalLine] = []
    for indent, text, line_no in logical:
        tokens = tokenize(text)
        # Split top-level semicolon-separated statements into separate lines.
        if any(tok.kind == "OP" and tok.value == ";" for tok in tokens):
            segment: list[Token] = []
            depth = 0
            for tok in tokens:
                if tok.kind == "OP" and tok.value in "([{":
                    depth += 1
                elif tok.kind == "OP" and tok.value in ")]}":
                    depth -= 1
                if tok.kind == "OP" and tok.value == ";" and depth == 0:
                    if segment:
                        segment.append(Token("EOF", None))
                        result.append(LogicalLine(indent, tuple(segment), line_no, text))
                    segment = []
                    continue
                segment.append(tok)
            if segment:
                segment.append(Token("EOF", None))
                result.append(LogicalLine(indent, tuple(segment), line_no, text))
        else:
            result.append(LogicalLine(indent, tuple(tokens), line_no, text))
    return result
