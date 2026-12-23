"""Recursive-descent parser for the Pine Script v4/v5 subset in the vault.

The parser produces a compact JSON-serializable AST (plain dicts/lists) that
the translator embeds in generated ``signal_engine.py`` files and the runtime
interprets bar by bar.
"""

from __future__ import annotations

from typing import Any

from .lexer import (
    KEYWORDS,
    LogicalLine,
    PineLexError,
    Token,
    _TYPE_KEYWORDS,
    extract_version,
    split_logical_lines,
    tokenize,
)


class PineParseError(ValueError):
    """Raised when Pine source uses syntax outside the supported grammar."""

    def __init__(self, message: str, line_no: int | None = None) -> None:
        self.line_no = line_no
        prefix = f"line {line_no}: " if line_no else ""
        super().__init__(prefix + message)


class _Stream:
    """Token cursor for one logical line."""

    def __init__(self, tokens: tuple[Token, ...], line_no: int) -> None:
        self.tokens = tokens
        self.pos = 0
        self.line_no = line_no

    def peek(self, offset: int = 0) -> Token:
        index = self.pos + offset
        if index >= len(self.tokens):
            return self.tokens[-1]
        return self.tokens[index]

    def next(self) -> Token:
        token = self.peek()
        if token.kind != "EOF":
            self.pos += 1
        return token

    def at_end(self) -> bool:
        return self.peek().kind == "EOF"

    def match(self, kind: str, value: Any = None) -> Token | None:
        token = self.peek()
        if token.kind == kind and (value is None or token.value == value):
            self.pos += 1
            return token
        return None

    def expect(self, kind: str, value: Any = None) -> Token:
        token = self.match(kind, value)
        if token is None:
            got = self.peek()
            want = value if value is not None else kind
            raise PineParseError(f"expected {want!r}, got {got.value!r}", self.line_no)
        return token

    def remaining(self) -> list[Token]:
        return list(self.tokens[self.pos :])


def _node(kind: str, **fields: Any) -> dict[str, Any]:
    return {"t": kind, **fields}


def _is_type_start(token: Token) -> bool:
    return token.kind == "KEYWORD" and token.value in _TYPE_KEYWORDS


def _is_type_annotation(stream: _Stream) -> bool:
    token = stream.peek()
    if token.kind != "KEYWORD" or token.value not in _TYPE_KEYWORDS:
        return False
    nxt = stream.peek(1)
    if nxt.kind == "IDENT":
        return True
    if nxt.kind == "KEYWORD" and nxt.value in _TYPE_KEYWORDS:
        return True
    if nxt.kind == "OP" and nxt.value == "<":
        return True
    if nxt.kind == "OP" and nxt.value == "[":
        after = stream.peek(2)
        name = stream.peek(3)
        if after.kind == "OP" and after.value == "]" and name.kind in ("IDENT", "KEYWORD"):
            return True
    return False


def _consume_type(stream: _Stream) -> str:
    """Consume a type annotation such as ``float``, ``array<float>``, ``simple int``, ``float[]``."""
    parts: list[str] = []
    while stream.peek().kind == "KEYWORD" and stream.peek().value in ("series", "simple", "const"):
        parts.append(str(stream.next().value))
    token = stream.peek()
    if token.kind == "KEYWORD" and token.value in _TYPE_KEYWORDS:
        parts.append(str(stream.next().value))
        if stream.peek().kind == "OP" and stream.peek().value == "<":
            parts.append(_consume_generics(stream))
        while (
            stream.peek().kind == "OP"
            and stream.peek().value == "["
            and stream.peek(1).kind == "OP"
            and stream.peek(1).value == "]"
        ):
            stream.next()
            stream.next()
            parts.append("[]")
    return " ".join(parts)


def _consume_generics(stream: _Stream) -> str:
    stream.expect("OP", "<")
    parts = ["<"]
    depth = 1
    while depth > 0 and not stream.at_end():
        token = stream.next()
        if token.kind == "OP" and token.value == "<":
            depth += 1
        elif token.kind == "OP" and token.value == ">":
            depth -= 1
        parts.append(str(token.value))
    return "".join(parts)


class _Parser:
    def __init__(self, source: str) -> None:
        self.source = source
        self.version = extract_version(source)
        self.lines: list[LogicalLine] = split_logical_lines(source)
        self.index = 0
        self.current_indent = 0

    # ------------------------------------------------------------------ blocks
    def parse_program(self) -> dict[str, Any]:
        body = self.parse_block(-1)
        return _node("program", version=self.version, body=body)

    def parse_block(self, parent_indent: int) -> list[dict[str, Any]]:
        statements: list[dict[str, Any]] = []
        if self.index >= len(self.lines):
            return statements
        block_indent = self.lines[self.index].indent
        if block_indent <= parent_indent:
            return statements
        while self.index < len(self.lines):
            line = self.lines[self.index]
            if line.indent < block_indent:
                break
            statements.append(self.parse_statement())
        return statements

    def parse_statement(self) -> dict[str, Any]:
        line = self.lines[self.index]
        self.index += 1
        self.current_indent = line.indent
        stream = _Stream(line.tokens, line.line_no)
        try:
            statements = [self._parse_statement_stream(stream, line.indent, line.text)]
            while stream.peek().kind == "OP" and stream.peek().value == ",":
                stream.next()
                if stream.at_end():
                    break
                statements.append(self._parse_statement_stream(stream, line.indent, line.text))
            if len(statements) == 1:
                return statements[0]
            return _node("block", b=statements)
        except PineParseError:
            raise
        except PineLexError as exc:
            raise PineParseError(str(exc), line.line_no) from exc

    def _parse_statement_stream(self, stream: _Stream, indent: int, text: str) -> dict[str, Any]:
        first = stream.peek()
        if first.kind == "KEYWORD":
            keyword = first.value
            if keyword == "if":
                return self._parse_if_statement(stream, indent)
            if keyword == "else":
                raise PineParseError("unexpected 'else'", stream.line_no)
            if keyword == "for":
                return self._parse_for(stream, indent)
            if keyword == "while":
                return self._parse_while(stream, indent)
            if keyword == "switch":
                return self._parse_switch(stream, indent)
            if keyword == "break":
                stream.next()
                return _node("break")
            if keyword == "continue":
                stream.next()
                return _node("continue")
            if keyword == "import":
                return _node("import", raw=text)
            if keyword == "export":
                stream.next()
                return self._parse_statement_after_prefix(stream, indent)
            if keyword in ("var", "varip"):
                return self._parse_var_decl(stream, indent, is_var=True)
            if keyword in _TYPE_KEYWORDS and _is_type_annotation(stream):
                return self._parse_typed_decl(stream, indent)
            if keyword in _TYPE_KEYWORDS:
                second = stream.peek(1)
                if second.kind == "OP" and second.value in ("=", ":=", "+=", "-=", "*=", "/=", "%="):
                    return self._parse_assignment(stream, indent)
        if first.kind == "IDENT":
            second = stream.peek(1)
            if first.value == "type" and second.kind == "IDENT":
                third = stream.peek(2)
                if not (third.kind == "OP" and third.value in ("=", ":=", "==", ".", "(")):
                    return self._parse_type_def(stream, indent)
            if first.value == "method" and second.kind == "IDENT":
                return self._parse_method_def(stream, indent)
            if self._looks_like_function_def(stream):
                return self._parse_function_def(stream, indent)
            if second.kind == "OP" and second.value in ("=", ":=", "+=", "-=", "*=", "/=", "%="):
                return self._parse_assignment(stream, indent)
            if second.kind == "OP" and second.value == "." and self._looks_like_dotted_assignment(stream):
                return self._parse_dotted_assignment(stream, indent)
        if first.kind == "OP" and first.value == "[" and self._looks_like_tuple_assignment(stream):
            return self._parse_tuple_assignment(stream, indent)
        return self._parse_expression_statement(stream, indent)

    def _looks_like_tuple_assignment(self, stream: _Stream) -> bool:
        depth = 0
        offset = 0
        while True:
            token = stream.peek(offset)
            if token.kind == "EOF":
                return False
            if token.kind == "OP" and token.value == "[":
                depth += 1
            elif token.kind == "OP" and token.value == "]":
                depth -= 1
                if depth == 0:
                    after = stream.peek(offset + 1)
                    return after.kind == "OP" and after.value in ("=", ":=")
            offset += 1

    def _parse_statement_after_prefix(self, stream: _Stream, indent: int) -> dict[str, Any]:
        first = stream.peek()
        if first.kind == "IDENT" and self._looks_like_function_def(stream):
            return self._parse_function_def(stream, indent)
        if first.kind == "KEYWORD" and first.value in ("var", "varip"):
            return self._parse_var_decl(stream, indent, is_var=True)
        if first.kind == "KEYWORD" and first.value in _TYPE_KEYWORDS and _is_type_annotation(stream):
            return self._parse_typed_decl(stream, indent)
        return self._parse_expression_statement(stream, indent)

    # ------------------------------------------------------------- statements
    def _parse_if_statement(self, stream: _Stream, indent: int) -> dict[str, Any]:
        stream.expect("KEYWORD", "if")
        cond = self._parse_expr(stream)
        if not stream.at_end():
            raise PineParseError(f"unexpected token {stream.peek().value!r} after if condition", stream.line_no)
        body = self.parse_block(indent)
        orelse: list[dict[str, Any]] = []
        if self.index < len(self.lines):
            nxt = self.lines[self.index]
            if nxt.indent == indent and nxt.tokens and nxt.tokens[0].kind == "KEYWORD" and nxt.tokens[0].value == "else":
                self.index += 1
                else_stream = _Stream(nxt.tokens, nxt.line_no)
                else_stream.expect("KEYWORD", "else")
                if else_stream.peek().kind == "KEYWORD" and else_stream.peek().value == "if":
                    orelse = [self._parse_if_statement(else_stream, indent)]
                elif else_stream.at_end():
                    orelse = self.parse_block(indent)
                else:
                    orelse = [_node("expr", e=self._parse_expr(else_stream))]
        return _node("if", c=cond, b=body, o=orelse)

    def _parse_if_expr(self, stream: _Stream, indent: int) -> dict[str, Any]:
        stream.expect("KEYWORD", "if")
        cond = self._parse_expr(stream)
        if not stream.at_end():
            raise PineParseError(f"unexpected token {stream.peek().value!r} after if condition", stream.line_no)
        body = self.parse_block(indent)
        orelse: list[dict[str, Any]] = []
        if self.index < len(self.lines):
            nxt = self.lines[self.index]
            if nxt.indent == indent and nxt.tokens and nxt.tokens[0].kind == "KEYWORD" and nxt.tokens[0].value == "else":
                self.index += 1
                else_stream = _Stream(nxt.tokens, nxt.line_no)
                else_stream.expect("KEYWORD", "else")
                if else_stream.peek().kind == "KEYWORD" and else_stream.peek().value == "if":
                    orelse = [self._parse_if_expr(else_stream, indent)]
                elif else_stream.at_end():
                    orelse = self.parse_block(indent)
                else:
                    orelse = [_node("expr", e=self._parse_expr(else_stream))]
        return _node("ifexpr", c=cond, b=body, o=orelse)

    def _parse_for(self, stream: _Stream, indent: int) -> dict[str, Any]:
        stream.expect("KEYWORD", "for")
        target: Any
        if stream.peek().kind == "OP" and stream.peek().value == "[":
            stream.next()
            names: list[str] = []
            while not stream.at_end():
                token = stream.next()
                if token.kind == "OP" and token.value == "]":
                    break
                if token.kind in ("IDENT", "KEYWORD") and token.value != ",":
                    names.append(str(token.value))
            target = names
        else:
            token = stream.next()
            if token.kind not in ("IDENT", "KEYWORD"):
                raise PineParseError("expected loop variable", stream.line_no)
            target = str(token.value)
        if stream.peek().value == "in":
            stream.next()
            iterable = self._parse_expr(stream)
            if not stream.at_end():
                raise PineParseError("unexpected tokens in for-in loop", stream.line_no)
            body = self.parse_block(indent)
            return _node("for", v=target, iter=iterable, b=body)
        stream.expect("OP", "=")
        start = self._parse_expr(stream, stop_values={"to"})
        stream.expect("KEYWORD", "to")
        end = self._parse_expr(stream, stop_values={"by"})
        step = None
        if stream.peek().kind == "KEYWORD" and stream.peek().value == "by":
            stream.next()
            step = self._parse_expr(stream)
        if not stream.at_end():
            raise PineParseError("unexpected tokens in for loop", stream.line_no)
        body = self.parse_block(indent)
        return _node("for", v=target, s=start, e=end, step=step, b=body)

    def _parse_while(self, stream: _Stream, indent: int) -> dict[str, Any]:
        stream.expect("KEYWORD", "while")
        cond = self._parse_expr(stream)
        if not stream.at_end():
            raise PineParseError("unexpected tokens after while condition", stream.line_no)
        body = self.parse_block(indent)
        return _node("while", c=cond, b=body)

    def _parse_switch(self, stream: _Stream, indent: int) -> dict[str, Any]:
        stream.expect("KEYWORD", "switch")
        subject = None
        if not stream.at_end():
            subject = self._parse_expr(stream)
        cases: list[dict[str, Any]] = []
        if self.index < len(self.lines) and self.lines[self.index].indent > indent:
            case_indent = self.lines[self.index].indent
            while self.index < len(self.lines) and self.lines[self.index].indent == case_indent:
                case_line = self.lines[self.index]
                self.index += 1
                case_stream = _Stream(case_line.tokens, case_line.line_no)
                values: list[dict[str, Any]] | None = None
                if case_stream.peek().kind == "OP" and case_stream.peek().value == "=>":
                    case_stream.next()
                else:
                    values = []
                    while True:
                        values.append(self._parse_expr(case_stream, stop_values={",", "=>"}))
                        if case_stream.peek().kind == "OP" and case_stream.peek().value == ",":
                            case_stream.next()
                            continue
                        break
                    case_stream.expect("OP", "=>")
                if case_stream.at_end():
                    case_body = self.parse_block(case_indent)
                else:
                    case_body = [_node("expr", e=self._parse_expr(case_stream))]
                cases.append({"v": values, "b": case_body})
        return _node("switch", e=subject, cases=cases)

    def _parse_type_def(self, stream: _Stream, indent: int) -> dict[str, Any]:
        stream.expect("IDENT", "type")
        name = stream.expect("IDENT").value
        self.parse_block(indent)
        return _node("type", n=name)

    def _parse_method_def(self, stream: _Stream, indent: int) -> dict[str, Any]:
        stream.expect("IDENT", "method")
        name = stream.next().value
        # Consume the rest of the signature and its indented body.
        while not stream.at_end():
            stream.next()
        self.parse_block(indent)
        return _node("method", n=name)

    def _parse_var_decl(self, stream: _Stream, indent: int, *, is_var: bool) -> dict[str, Any]:
        stream.next()  # var / varip
        type_name = None
        if _is_type_annotation(stream):
            type_name = _consume_type(stream)
        if stream.peek().kind == "OP" and stream.peek().value == "[":
            return self._parse_tuple_assignment(stream, indent, is_var=is_var, decl=type_name)
        name_token = stream.next()
        if name_token.kind not in ("IDENT", "KEYWORD"):
            raise PineParseError("expected variable name after var", stream.line_no)
        op_token = stream.next()
        if op_token.kind != "OP" or op_token.value not in ("=", ":=", "+=", "-=", "*=", "/=", "%="):
            raise PineParseError("expected assignment operator in var declaration", stream.line_no)
        rhs = self._parse_rhs(stream, indent)
        return _node("assign", target=str(name_token.value), e=rhs, op=str(op_token.value), var=is_var, decl=type_name)

    def _parse_typed_decl(self, stream: _Stream, indent: int) -> dict[str, Any]:
        type_name = _consume_type(stream)
        if stream.peek().kind == "OP" and stream.peek().value == "[":
            return self._parse_tuple_assignment(stream, indent, is_var=False, decl=type_name)
        name_token = stream.next()
        if name_token.kind not in ("IDENT", "KEYWORD"):
            raise PineParseError("expected variable name in typed declaration", stream.line_no)
        op_token = stream.next()
        if op_token.kind != "OP" or op_token.value not in ("=", ":=", "+=", "-=", "*=", "/=", "%="):
            raise PineParseError("expected assignment operator in typed declaration", stream.line_no)
        rhs = self._parse_rhs(stream, indent)
        return _node("assign", target=str(name_token.value), e=rhs, op=str(op_token.value), var=False, decl=type_name)

    def _parse_assignment(self, stream: _Stream, indent: int) -> dict[str, Any]:
        name_token = stream.next()
        op_token = stream.next()
        rhs = self._parse_rhs(stream, indent)
        return _node("assign", target=str(name_token.value), e=rhs, op=str(op_token.value), var=False, decl=None)

    def _looks_like_dotted_assignment(self, stream: _Stream) -> bool:
        offset = 0
        if stream.peek(0).kind != "IDENT":
            return False
        offset = 1
        while stream.peek(offset).kind == "OP" and stream.peek(offset).value == ".":
            if stream.peek(offset + 1).kind not in ("IDENT", "KEYWORD"):
                return False
            offset += 2
        token = stream.peek(offset)
        return token.kind == "OP" and token.value in ("=", ":=", "+=", "-=", "*=", "/=", "%=")

    def _parse_dotted_assignment(self, stream: _Stream, indent: int) -> dict[str, Any]:
        parts = [str(stream.next().value)]
        while stream.peek().kind == "OP" and stream.peek().value == ".":
            stream.next()
            parts.append(str(stream.next().value))
        op_token = stream.next()
        rhs = self._parse_rhs(stream, indent)
        return _node("assign", target=".".join(parts), e=rhs, op=str(op_token.value), var=False, decl=None)

    def _parse_tuple_assignment(
        self, stream: _Stream, indent: int, *, is_var: bool = False, decl: str | None = None
    ) -> dict[str, Any]:
        stream.expect("OP", "[")
        names: list[str] = []
        while not stream.at_end():
            token = stream.next()
            if token.kind == "OP" and token.value == "]":
                break
            if token.kind == "OP" and token.value == ",":
                continue
            if token.kind in ("IDENT", "KEYWORD"):
                names.append(str(token.value))
        op_token = stream.next()
        if op_token.kind != "OP" or op_token.value not in ("=", ":="):
            raise PineParseError("expected '=' after tuple target", stream.line_no)
        rhs = self._parse_rhs(stream, indent)
        return _node("assign", target=names, e=rhs, op=str(op_token.value), var=is_var, decl=decl)

    def _parse_rhs(self, stream: _Stream, indent: int) -> dict[str, Any]:
        if stream.peek().kind == "KEYWORD" and stream.peek().value == "if":
            return self._parse_if_expr(stream, indent)
        if stream.peek().kind == "KEYWORD" and stream.peek().value == "switch":
            return self._parse_switch(stream, indent)
        if stream.peek().kind == "KEYWORD" and stream.peek().value == "for":
            return self._parse_for(stream, indent)
        expr = self._parse_expr(stream)
        if not stream.at_end() and not (stream.peek().kind == "OP" and stream.peek().value == ","):
            raise PineParseError(f"unexpected token {stream.peek().value!r} after expression", stream.line_no)
        return expr

    def _looks_like_function_def(self, stream: _Stream) -> bool:
        if stream.peek().kind != "IDENT" or stream.peek(1).kind != "OP" or stream.peek(1).value != "(":
            return False
        depth = 0
        offset = 1
        while True:
            token = stream.peek(offset)
            if token.kind == "EOF":
                return False
            if token.kind == "OP" and token.value == "(":
                depth += 1
            elif token.kind == "OP" and token.value == ")":
                depth -= 1
                if depth == 0:
                    after = stream.peek(offset + 1)
                    return after.kind == "OP" and after.value == "=>"
            offset += 1

    def _parse_function_def(self, stream: _Stream, indent: int) -> dict[str, Any]:
        name = stream.expect("IDENT").value
        stream.expect("OP", "(")
        params: list[dict[str, Any]] = []
        while not stream.at_end():
            if stream.peek().kind == "OP" and stream.peek().value == ")":
                stream.next()
                break
            if stream.peek().kind == "OP" and stream.peek().value == ",":
                stream.next()
                continue
            param_type = None
            if _is_type_annotation(stream):
                param_type = _consume_type(stream)
            param_token = stream.next()
            if param_token.kind not in ("IDENT", "KEYWORD"):
                raise PineParseError("expected parameter name", stream.line_no)
            default = None
            if stream.peek().kind == "OP" and stream.peek().value == "=":
                stream.next()
                default = self._parse_expr(stream, stop_values={",", ")"})
            params.append({"n": str(param_token.value), "type": param_type, "default": default})
        stream.expect("OP", "=>")
        if stream.at_end():
            body = self.parse_block(indent)
        elif stream.peek().kind == "KEYWORD" and stream.peek().value == "switch":
            body = [self._parse_switch(stream, indent)]
        elif stream.peek().kind == "KEYWORD" and stream.peek().value == "if":
            body = [self._parse_if_expr(stream, indent)]
        else:
            body = [_node("expr", e=self._parse_expr(stream))]
        return _node("func", n=str(name), p=params, b=body)

    def _parse_expression_statement(self, stream: _Stream, indent: int) -> dict[str, Any]:
        if stream.peek().kind == "KEYWORD" and stream.peek().value == "if":
            return _node("expr", e=self._parse_if_expr(stream, indent))
        if stream.peek().kind == "KEYWORD" and stream.peek().value == "switch":
            return self._parse_switch(stream, indent)
        expr = self._parse_expr(stream)
        if stream.peek().kind == "KEYWORD" and stream.peek().value == "if":
            stream.next()
            cond = self._parse_expr(stream)
            if not stream.at_end():
                raise PineParseError(f"unexpected token {stream.peek().value!r} after expression", stream.line_no)
            return _node("if", c=cond, b=[_node("expr", e=expr)], o=[])
        if not stream.at_end() and not (stream.peek().kind == "OP" and stream.peek().value == ","):
            raise PineParseError(f"unexpected token {stream.peek().value!r} after expression", stream.line_no)
        return _node("expr", e=expr)

    # ------------------------------------------------------------ expressions
    def _parse_expr(self, stream: _Stream, stop_values: set[str] | None = None) -> dict[str, Any]:
        return self._parse_ternary(stream, stop_values or set())

    def _at_stop(self, stream: _Stream, stop_values: set[str]) -> bool:
        token = stream.peek()
        if token.kind == "EOF":
            return True
        if token.kind == "OP" and token.value in stop_values:
            return True
        if token.kind == "KEYWORD" and token.value in stop_values:
            return True
        return False

    def _parse_ternary(self, stream: _Stream, stop_values: set[str]) -> dict[str, Any]:
        cond = self._parse_or(stream, stop_values)
        if stream.peek().kind == "OP" and stream.peek().value == "?":
            stream.next()
            true_branch = self._parse_ternary(stream, stop_values | {":"})
            stream.expect("OP", ":")
            false_branch = self._parse_ternary(stream, stop_values)
            return _node("tern", c=cond, a=true_branch, b=false_branch)
        return cond

    def _parse_or(self, stream: _Stream, stop_values: set[str]) -> dict[str, Any]:
        left = self._parse_and(stream, stop_values)
        while stream.peek().kind == "KEYWORD" and stream.peek().value == "or":
            stream.next()
            right = self._parse_and(stream, stop_values)
            left = _node("bin", op="or", l=left, r=right)
        return left

    def _parse_and(self, stream: _Stream, stop_values: set[str]) -> dict[str, Any]:
        left = self._parse_not(stream, stop_values)
        while stream.peek().kind == "KEYWORD" and stream.peek().value == "and":
            stream.next()
            right = self._parse_not(stream, stop_values)
            left = _node("bin", op="and", l=left, r=right)
        return left

    def _parse_not(self, stream: _Stream, stop_values: set[str]) -> dict[str, Any]:
        if stream.peek().kind == "KEYWORD" and stream.peek().value == "not":
            stream.next()
            return _node("un", op="not", e=self._parse_not(stream, stop_values))
        return self._parse_comparison(stream, stop_values)

    def _parse_comparison(self, stream: _Stream, stop_values: set[str]) -> dict[str, Any]:
        left = self._parse_additive(stream, stop_values)
        while stream.peek().kind == "OP" and stream.peek().value in ("==", "!=", "<", "<=", ">", ">="):
            op = stream.next().value
            right = self._parse_additive(stream, stop_values)
            left = _node("bin", op=op, l=left, r=right)
        return left

    def _parse_additive(self, stream: _Stream, stop_values: set[str]) -> dict[str, Any]:
        left = self._parse_multiplicative(stream, stop_values)
        while stream.peek().kind == "OP" and stream.peek().value in ("+", "-"):
            op = stream.next().value
            right = self._parse_multiplicative(stream, stop_values)
            left = _node("bin", op=op, l=left, r=right)
        return left

    def _parse_multiplicative(self, stream: _Stream, stop_values: set[str]) -> dict[str, Any]:
        left = self._parse_unary(stream, stop_values)
        while stream.peek().kind == "OP" and stream.peek().value in ("*", "/", "%"):
            op = stream.next().value
            right = self._parse_unary(stream, stop_values)
            left = _node("bin", op=op, l=left, r=right)
        return left

    def _parse_unary(self, stream: _Stream, stop_values: set[str]) -> dict[str, Any]:
        token = stream.peek()
        if token.kind == "OP" and token.value in ("-", "+"):
            stream.next()
            operand = self._parse_unary(stream, stop_values)
            return _node("un", op=str(token.value), e=operand)
        if token.kind == "KEYWORD" and token.value == "not":
            stream.next()
            return _node("un", op="not", e=self._parse_unary(stream, stop_values))
        return self._parse_postfix(stream, stop_values)

    def _parse_postfix(self, stream: _Stream, stop_values: set[str]) -> dict[str, Any]:
        expr = self._parse_primary(stream, stop_values)
        while True:
            token = stream.peek()
            if token.kind == "OP" and token.value == ".":
                stream.next()
                member = stream.next()
                if member.kind not in ("IDENT", "KEYWORD"):
                    raise PineParseError("expected member name after '.'", stream.line_no)
                expr = _node("attr", o=expr, a=str(member.value))
                continue
            if (
                token.kind == "OP"
                and token.value == "<"
                and expr.get("t") in ("name", "attr")
                and self._try_generic_args(stream)
            ):
                continue
            if token.kind == "OP" and token.value == "(":
                stream.next()
                args: list[dict[str, Any]] = []
                kwargs: dict[str, dict[str, Any]] = {}
                while not stream.at_end():
                    if stream.peek().kind == "OP" and stream.peek().value == ")":
                        stream.next()
                        break
                    if stream.peek().kind == "OP" and stream.peek().value == ",":
                        stream.next()
                        continue
                    if (
                        stream.peek().kind in ("IDENT", "KEYWORD")
                        and stream.peek(1).kind == "OP"
                        and stream.peek(1).value == "="
                    ):
                        key = str(stream.next().value)
                        stream.next()
                        kwargs[key] = self._parse_expr(stream, stop_values={",", ")"})
                    else:
                        args.append(self._parse_expr(stream, stop_values={",", ")"}))
                expr = _node("call", f=expr, a=args, k=kwargs)
                continue
            if token.kind == "OP" and token.value == "[":
                stream.next()
                index = self._parse_expr(stream, stop_values={"]"})
                stream.expect("OP", "]")
                expr = _node("index", o=expr, i=index)
                continue
            break
        return expr

    def _try_generic_args(self, stream: _Stream) -> bool:
        saved = stream.pos
        if not (stream.peek().kind == "OP" and stream.peek().value == "<"):
            return False
        depth = 0
        offset = 0
        while True:
            token = stream.peek(offset)
            if token.kind == "EOF":
                stream.pos = saved
                return False
            if token.kind == "OP" and token.value == "<":
                depth += 1
            elif token.kind == "OP" and token.value == ">":
                depth -= 1
                if depth == 0:
                    after = stream.peek(offset + 1)
                    if after.kind == "OP" and after.value == "(":
                        stream.pos += offset + 1
                        return True
                    stream.pos = saved
                    return False
            elif token.kind in ("IDENT", "KEYWORD"):
                pass
            elif token.kind == "OP" and token.value in (",", "[", "]", "."):
                pass
            else:
                stream.pos = saved
                return False
            offset += 1

    def _parse_primary(self, stream: _Stream, stop_values: set[str]) -> dict[str, Any]:
        token = stream.peek()
        if token.kind == "NUMBER":
            stream.next()
            return _node("num", v=token.value)
        if token.kind == "STRING":
            stream.next()
            return _node("str", v=token.value)
        if token.kind == "COLOR":
            stream.next()
            return _node("str", v=token.value)
        if token.kind == "KEYWORD":
            value = token.value
            if value == "true":
                stream.next()
                return _node("bool", v=True)
            if value == "false":
                stream.next()
                return _node("bool", v=False)
            if value == "na":
                stream.next()
                if stream.peek().kind == "OP" and stream.peek().value == "(":
                    return _node("name", n="na")
                return _node("na")
            if value in _TYPE_KEYWORDS:
                stream.next()
                return _node("name", n=str(value))
            if value == "if":
                raise PineParseError("'if' expression is only supported as an assignment value", stream.line_no)
            if value == "switch":
                raise PineParseError("'switch' expression is only supported as an assignment value", stream.line_no)
            raise PineParseError(f"unexpected keyword {value!r} in expression", stream.line_no)
        if token.kind == "IDENT":
            stream.next()
            return _node("name", n=str(token.value))
        if token.kind == "OP" and token.value == "(":
            stream.next()
            expr = self._parse_expr(stream, stop_values={")"})
            stream.expect("OP", ")")
            return expr
        if token.kind == "OP" and token.value == "[":
            stream.next()
            items: list[dict[str, Any]] = []
            while not stream.at_end():
                if stream.peek().kind == "OP" and stream.peek().value == "]":
                    stream.next()
                    break
                if stream.peek().kind == "OP" and stream.peek().value == ",":
                    stream.next()
                    continue
                items.append(self._parse_expr(stream, stop_values={",", "]"}))
            return _node("tuple", e=items)
        raise PineParseError(f"unexpected token {token.value!r} in expression", stream.line_no)


def parse_pine(source: str) -> dict[str, Any]:
    """Parse Pine source into a JSON-serializable AST.

    Args:
        source: Pine Script v4/v5 source code.

    Returns:
        Program AST dict with ``version`` and ``body``.

    Raises:
        PineParseError: If the source uses syntax outside the supported subset.
    """
    parser = _Parser(source)
    return parser.parse_program()
