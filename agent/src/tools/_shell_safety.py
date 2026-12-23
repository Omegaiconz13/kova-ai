"""Shared safety checks for host shell commands."""

from __future__ import annotations

import re

_PYTHON_PROCESS = r"python(?:w|\d+(?:\.\d+)*)?(?:\.exe)?\b"
_TASKKILL_PYTHON = re.compile(
    rf"\btaskkill(?:\.exe)?\b"
    rf"[^;&\r\n]*(?:/im\s+{_PYTHON_PROCESS}|get-process\s+"
    rf"(?:-name\s+)?{_PYTHON_PROCESS})",
    re.IGNORECASE,
)
_UNIX_PYTHON_KILL = re.compile(
    rf"\b(?:pkill|killall)\b[^;&\r\n|]*{_PYTHON_PROCESS}",
    re.IGNORECASE,
)
_PGREP_PYTHON = re.compile(
    rf"\b(?:p?grep)\b[^;&\r\n|]*{_PYTHON_PROCESS}",
    re.IGNORECASE,
)
_KILL_COMMAND = re.compile(r"\bkill\b", re.IGNORECASE)
_POWERSHELL_PREFIX = re.compile(
    r"^(?:powershell|pwsh)(?:\.exe)?\b",
    re.IGNORECASE,
)
_POWERSHELL_PYTHON_BY_NAME = re.compile(
    rf"\bstop-process\b[^;&\r\n]*-name\s+{_PYTHON_PROCESS}",
    re.IGNORECASE,
)
_POWERSHELL_GET_PYTHON = re.compile(
    rf"\bget-process\s+(?:-name\s+)?{_PYTHON_PROCESS}",
    re.IGNORECASE,
)
_POWERSHELL_STOP = re.compile(r"\bstop-process\b", re.IGNORECASE)
_SEGMENT_SPLIT = re.compile(r"[;\r\n|()`]|(?<![<>])&(?![<>])|\$\(")
_BROAD_PYTHON_KILL_ERROR = (
    "Broad Python process termination is blocked because it can terminate "
    "Vibe-Trading itself. Use cancel_background with the task_id returned "
    "by background_run."
)


def _normalize_segment(segment: str) -> str:
    """Unquote and fold glob spellings so a disguised process name matches."""
    text = segment.replace('"', "").replace("'", "")
    text = re.sub(r"\\(.)", r"\1", text)
    text = re.sub(r"\[([^\]]+)\]", lambda match: match.group(1)[0], text)
    return re.sub(r"\s+", " ", text).strip()


def broad_python_kill_error(command: str) -> str | None:
    """Return an error when a shell command broadly kills Python by name.

    Args:
        command: Shell source submitted to a shell-capable tool.

    Returns:
        An actionable error for unsafe broad termination, otherwise ``None``.
    """
    segments = [
        normalized
        for normalized in (_normalize_segment(part) for part in _SEGMENT_SPLIT.split(command))
        if normalized
    ]
    whole = " ".join(segments)
    if _TASKKILL_PYTHON.search(whole):
        return _BROAD_PYTHON_KILL_ERROR
    if any(_POWERSHELL_PREFIX.search(segment) for segment in segments) and (
        _POWERSHELL_PYTHON_BY_NAME.search(whole)
        or (_POWERSHELL_GET_PYTHON.search(whole) and _POWERSHELL_STOP.search(whole))
    ):
        return _BROAD_PYTHON_KILL_ERROR
    for normalized in segments:
        if _UNIX_PYTHON_KILL.search(normalized):
            return _BROAD_PYTHON_KILL_ERROR
    if any(_PGREP_PYTHON.search(segment) for segment in segments) and any(
        _KILL_COMMAND.search(segment) for segment in segments
    ):
        return _BROAD_PYTHON_KILL_ERROR
    return None
