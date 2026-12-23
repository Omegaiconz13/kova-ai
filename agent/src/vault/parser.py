"""Parse Quant Trading Vault markdown specifications into normalized records.

Each vault file is a markdown document with ``> Section`` headings:

- ``> Name``
- ``> Author``
- ``> Strategy Description``
- ``> Strategy Arguments`` (optional markdown table)
- ``> Source (<language>)`` with one fenced code block
- ``> Detail`` (optional FMZ URL)
- ``> Last Modified`` (optional timestamp)

The parser is pure and deterministic: the same vault checkout always yields
the same records, ids, and content hashes.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

#: Maximum description characters kept in the committed catalog. The full
#: description remains available in the upstream vault; the catalog keeps
#: enough prose for search and detail views without carrying 20 MB of essays.
MAX_DESCRIPTION_CHARS = 800

_FENCE_RE = re.compile(r"```[^\n]*\n(.*?)\n```", re.DOTALL)
_BACKTEST_PINE_RE = re.compile(r"/\*backtest(.*?)\*/", re.DOTALL)
_BACKTEST_PY_RE = re.compile(r"(?:'''|\"\"\")backtest(.*?)(?:'''|\"\"\")", re.DOTALL)
_BACKTEST_PY_BARE_RE = re.compile(r"^\s*(?:'''|\"\"\")\s*\n(.*?)(?:'''|\"\"\")", re.DOTALL)
_BACKTEST_MY_RE = re.compile(r"\(\*backtest(.*?)\*\)", re.DOTALL)

_LANGUAGE_ALIASES = {
    "pinescript": "PineScript",
    "pine": "PineScript",
    "javascript": "javascript",
    "js": "javascript",
    "python": "python",
    "mylanguage": "MyLanguage",
    "cpp": "cpp",
    "c++": "cpp",
}

#: Canonical indicator tags extracted for search/filter. Substring checks on
#: the lowercased source are ~50x faster than 40 case-insensitive regex scans
#: over 5,800 files and are precise enough for a search tag.
_INDICATOR_TOKENS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("supertrend", ("supertrend(",)),
    ("macd", ("macd(",)),
    ("rsi", ("rsi(",)),
    ("stoch", ("stoch(", "stochastic(", "kdj(")),
    ("bollinger", ("bb(", "boll(", "bollinger")),
    ("atr", ("atr(", "trange(", "true_range(")),
    ("adx", ("adx(", "adxr(")),
    ("dmi", ("dmi(", "plus_di(", "minus_di(")),
    ("cci", ("cci(",)),
    ("mfi", ("mfi(",)),
    ("obv", ("obv(",)),
    ("vwap", ("vwap(",)),
    ("vwma", ("vwma(",)),
    ("wma", ("wma(",)),
    ("hma", ("hma(",)),
    ("alma", ("alma(",)),
    ("ema", ("ema(",)),
    ("sma", ("sma(", "ma(")),
    ("rma", ("rma(",)),
    ("sar", ("sar(",)),
    ("roc", ("roc(",)),
    ("momentum", ("mom(",)),
    ("crossover", ("crossover(", "crossunder(", "cross(", "crossup(", "crossdown(")),
    ("highest", ("highest(", "highestbars(")),
    ("lowest", ("lowest(", "lowestbars(")),
    ("stdev", ("stdev(", "stddev(", "std(")),
    ("linreg", ("linreg(",)),
    ("correlation", ("correlation(",)),
    ("pivot", ("pivothigh(", "pivotlow(")),
    ("wpr", ("wpr(",)),
    ("cmo", ("cmo(",)),
    ("tsi", ("tsi(",)),
    ("keltner", ("kc(",)),
    ("valuewhen", ("valuewhen(",)),
    ("barssince", ("barssince(",)),
    ("trix", ("trix(",)),
    ("williams", ("willr(", "wr(")),
    ("psy", ("psy(",)),
    ("vr", ("vr(",)),
    ("candlestick", ("cdl",)),
)


@dataclass(frozen=True)
class VaultArgument:
    """One row of the vault's ``Strategy Arguments`` table."""

    name: str
    default: str = ""
    description: str = ""


@dataclass(frozen=True)
class VaultBacktest:
    """The ``/*backtest ... */`` header embedded in a vault source block."""

    start: str | None = None
    end: str | None = None
    period: str | None = None
    base_period: str | None = None
    exchanges: tuple[dict[str, Any], ...] = ()
    args: tuple[Any, ...] = ()
    raw: str = ""


@dataclass(frozen=True)
class VaultSpec:
    """Normalized vault strategy specification."""

    id: str
    slug: str
    name: str
    author: str
    language: str
    description: str
    arguments: tuple[VaultArgument, ...]
    backtest: VaultBacktest | None
    source: str
    content_hash: str
    spec_hash: str
    source_path: str
    detail_url: str | None = None
    last_modified: str | None = None
    indicators: tuple[str, ...] = ()
    source_lines: int = 0
    description_truncated: bool = False
    extra: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        """Return a JSON-serializable catalog record."""
        data = asdict(self)
        data["arguments"] = [asdict(arg) for arg in self.arguments]
        if self.backtest is not None:
            data["backtest"] = {
                "start": self.backtest.start,
                "end": self.backtest.end,
                "period": self.backtest.period,
                "base_period": self.backtest.base_period,
                "exchanges": list(self.backtest.exchanges),
                "args": list(self.backtest.args),
            }
        data["indicators"] = list(self.indicators)
        return data


def slugify(value: str) -> str:
    """Return a stable lowercase ASCII slug for a vault filename stem."""
    normalized = unicodedata.normalize("NFKD", value)
    ascii_text = normalized.encode("ascii", "ignore").decode("ascii")
    slug = re.sub(r"[^a-zA-Z0-9]+", "-", ascii_text).strip("-").lower()
    slug = re.sub(r"-{2,}", "-", slug)
    if not slug:
        slug = "vault-" + hashlib.sha1(value.encode("utf-8")).hexdigest()[:8]
    return slug


def normalize_language(raw: str) -> str:
    """Map the vault's source heading to a canonical language name."""
    key = raw.strip().lower()
    return _LANGUAGE_ALIASES.get(key, raw.strip())


def _sections(markdown: str) -> dict[str, str]:
    """Split a vault document on ``> Heading`` lines in one linear pass."""
    text = markdown if markdown.startswith("> ") else "\n" + markdown
    sections: dict[str, str] = {}
    for chunk in text.split("\n> ")[1:]:
        title, _, body = chunk.partition("\n")
        sections[title.strip()] = body.strip()
    return sections


def _parse_arguments(body: str) -> tuple[VaultArgument, ...]:
    rows: list[VaultArgument] = []
    for line in body.splitlines():
        stripped = line.strip()
        if not stripped.startswith("|") or not stripped.endswith("|"):
            continue
        cells = [cell.strip() for cell in stripped.strip("|").split("|")]
        if not cells or not cells[0]:
            continue
        if cells[0].lower() == "argument":
            continue
        if all(set(cell) <= set("-: ") for cell in cells):
            continue
        name = cells[0]
        default = cells[1] if len(cells) > 1 else ""
        description = cells[2] if len(cells) > 2 else ""
        rows.append(VaultArgument(name=name, default=default, description=description))
    return tuple(rows)


def _parse_header_fields(body: str) -> dict[str, Any]:
    fields: dict[str, Any] = {}
    for line in body.splitlines():
        line = line.strip()
        if not line or ":" not in line:
            continue
        key, value = line.split(":", 1)
        key = key.strip()
        value = value.strip()
        if not key:
            continue
        if key in {"exchanges", "args"}:
            try:
                parsed = json.loads(value)
            except (ValueError, TypeError):
                parsed = value
            fields[key] = parsed
        else:
            fields[key] = value
    return fields


def parse_backtest_header(source: str, language: str) -> VaultBacktest | None:
    """Extract the embedded backtest header from a source block.

    Args:
        source: Raw source code from the vault markdown.
        language: Canonical language name.

    Returns:
        Parsed header, or ``None`` when the source carries no header.
    """
    raw = ""
    body = ""
    head = source[:4000]
    match = _BACKTEST_PINE_RE.search(head)
    if match:
        raw = match.group(0)
        body = match.group(1)
    elif language == "python":
        match = _BACKTEST_PY_RE.search(head)
        if match:
            raw = match.group(0)
            body = match.group(1)
        else:
            match = _BACKTEST_PY_BARE_RE.search(head)
            if match and ("start:" in match.group(1) or "period:" in match.group(1)):
                raw = match.group(0)
                body = match.group(1)
    elif language == "MyLanguage":
        match = _BACKTEST_MY_RE.search(head)
        if match:
            raw = match.group(0)
            body = match.group(1)
    if not body:
        return None
    fields = _parse_header_fields(body)
    exchanges = fields.get("exchanges")
    if isinstance(exchanges, dict):
        exchanges = [exchanges]
    if not isinstance(exchanges, list):
        exchanges = []
    args = fields.get("args")
    if not isinstance(args, list):
        args = []
    return VaultBacktest(
        start=fields.get("start"),
        end=fields.get("end"),
        period=fields.get("period"),
        base_period=fields.get("basePeriod") or fields.get("base_period"),
        exchanges=tuple(item for item in exchanges if isinstance(item, dict)),
        args=tuple(args),
        raw=raw,
    )


_CALL_NAME_RE = re.compile(r"([A-Za-z_][A-Za-z0-9_]*)\s*\(")
_TOKEN_TO_TAG: dict[str, str] = {}
for _tag, _tokens in _INDICATOR_TOKENS:
    for _token in _tokens:
        _TOKEN_TO_TAG[_token.rstrip("(")] = _tag


def extract_indicators(source: str) -> tuple[str, ...]:
    """Return canonical indicator tags mentioned in a source block."""
    lowered = source.lower()
    found: list[str] = []
    seen: set[str] = set()
    for match in _CALL_NAME_RE.finditer(lowered):
        tag = _TOKEN_TO_TAG.get(match.group(1))
        if tag is not None and tag not in seen:
            seen.add(tag)
            found.append(tag)
    if "bollinger" in lowered and "bollinger" not in seen:
        found.append("bollinger")
    if "cdl" in lowered and "candlestick" not in seen:
        found.append("candlestick")
    return tuple(found)


def parse_spec(markdown: str, *, filename: str | None = None) -> VaultSpec:
    """Parse one vault markdown document into a normalized specification.

    Args:
        markdown: Full markdown text of a vault strategy file.
        filename: Optional source filename (used for the stable id/slug).

    Returns:
        The parsed :class:`VaultSpec`.

    Raises:
        ValueError: If the document has no ``> Source`` code block.
    """
    sections = _sections(markdown)
    source_heading = next(
        (title for title in sections if title.lower().startswith("source")),
        None,
    )
    if source_heading is None:
        raise ValueError("vault document has no '> Source' section")
    language_match = re.search(r"\(([^)]+)\)", source_heading)
    language = normalize_language(language_match.group(1) if language_match else "unknown")
    source_body = sections[source_heading]
    fence = _FENCE_RE.search(source_body)
    if fence is None:
        raise ValueError("vault document has no fenced source block")
    source = fence.group(1)

    base = filename.rsplit("/", 1)[-1] if filename else ""
    stem = base[:-3] if base.lower().endswith(".md") else base
    name = sections.get("Name", "").strip() or (stem or "Untitled")
    author = sections.get("Author", "").strip()
    description = sections.get("Strategy Description", "").strip()
    arguments = _parse_arguments(sections.get("Strategy Arguments", ""))
    backtest = parse_backtest_header(source, language)
    detail = sections.get("Detail", "").strip() or None
    last_modified = sections.get("Last Modified", "").strip() or None

    slug = slugify(stem or name)
    content_hash = hashlib.sha256(source.encode("utf-8")).hexdigest()
    spec_hash = hashlib.sha256(markdown.encode("utf-8")).hexdigest()
    indicators = extract_indicators(source)

    truncated = len(description) > MAX_DESCRIPTION_CHARS
    stored_description = description[:MAX_DESCRIPTION_CHARS] if truncated else description

    return VaultSpec(
        id=slug,
        slug=slug,
        name=name,
        author=author,
        language=language,
        description=stored_description,
        arguments=arguments,
        backtest=backtest,
        source=source,
        content_hash=content_hash,
        spec_hash=spec_hash,
        source_path=f"strategies/{filename}" if filename else "",
        detail_url=detail,
        last_modified=last_modified,
        indicators=indicators,
        source_lines=source.count("\n") + 1,
        description_truncated=truncated,
    )


def parse_vault(vault_dir: str | Path) -> list[VaultSpec]:
    """Parse every ``strategies/*.md`` file in a vault checkout.

    ``strategies/README.md`` is the vault's index, not a strategy, and is
    skipped. Files are processed in sorted order so ids and hashes are stable.

    Args:
        vault_dir: Path to the vault repository root.

    Returns:
        Parsed specifications sorted by source path.
    """
    root = Path(vault_dir)
    strategies_dir = root / "strategies"
    if not strategies_dir.is_dir():
        raise ValueError(f"vault strategies directory not found: {strategies_dir}")
    specs: list[VaultSpec] = []
    seen_ids: dict[str, int] = {}
    for path in sorted(strategies_dir.glob("*.md")):
        if path.name.lower() == "readme.md":
            continue
        markdown = path.read_text(encoding="utf-8", errors="replace")
        spec = parse_spec(markdown, filename=path.name)
        if spec.id in seen_ids:
            # Defensive: keep ids unique even if two filenames slugify alike.
            digest = hashlib.sha1(path.name.encode("utf-8")).hexdigest()[:8]
            spec = VaultSpec(**{**spec.__dict__, "id": f"{spec.id}-{digest}"})
        seen_ids[spec.id] = 1
        specs.append(spec)
    return specs
