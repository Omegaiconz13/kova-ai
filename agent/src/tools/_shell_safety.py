"""Shared safety checks for host shell commands."""

from __future__ import annotations

import re
from dataclasses import dataclass

_PYTHON_NEEDLE = re.compile(r"pyth\w*", re.IGNORECASE)
_ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
_SHELL_KEYWORDS = frozenset({
    "if", "then", "else", "elif", "do", "while", "until", "!", "{", "}",
    "fi", "done", "esac", "for", "in", "case",
})
_SHELLS = frozenset({"sh", "bash", "zsh", "dash", "ksh", "ash", "mksh", "fish"})
_POWERSHELLS = frozenset({"powershell", "powershell.exe", "pwsh", "pwsh.exe"})
_OPTION_VALUES = {
    "env": frozenset({"-u", "-C"}),
    "sudo": frozenset({"-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-T", "-U"}),
    "xargs": frozenset({"-n", "-I", "-L", "-P", "-d", "-s", "-E", "-a", "-i", "-e"}),
    "nice": frozenset({"-n"}),
    "timeout": frozenset({"-s", "-k", "--signal", "--kill-after"}),
}
_SEP, _PIPE, _PAREN, _REDIR = object(), object(), object(), object()
_BROAD_PYTHON_KILL_ERROR = (
    "Broad Python process termination is blocked because it can terminate "
    "Vibe-Trading itself. Use cancel_background with the task_id returned "
    "by background_run."
)


_LAUNCHERS = frozenset({
    "ssh", "watch", "docker", "podman", "kubectl", "nsenter", "parallel", "find",
    "flock", "chroot", "su", "runuser", "script", "strace", "ltrace", "taskset",
    "numactl", "cgexec", "setarch", "firejail", "bwrap", "torsocks", "proxychains",
    "xvfb-run", "unshare", "doas", "pkexec", "setpriv", "daemonize",
    "start-stop-daemon", "screen", "tmux", "srun", "mpirun", "ionice", "fakeroot",
    "chronic", "systemd-run",
})
_CONTAINER_CLIS = frozenset({"docker", "podman", "kubectl", "ctr", "nerdctl", "crictl"})
_FIND_EXEC_FLAGS = frozenset({"-exec", "-execdir", "-ok", "-okdir"})
_PYTHON_LOOKUP_COMMANDS = frozenset({"grep", "egrep", "fgrep", "rg"})


@dataclass
class _KillFlags:
    kill_python: bool = False
    kill_command: bool = False
    lookup_python: bool = False
    taskkill: bool = False
    taskkill_python: bool = False
    powershell: bool = False
    get_process_python: bool = False
    stop_process: bool = False
    stop_process_python: bool = False
    pipeline_lookup: bool = False
    pipeline_kill: bool = False
    pipeline_kill_python: bool = False


def _command_base(word: str) -> str:
    """Return the lower-cased executable name without a directory prefix."""
    return word.replace("\\", "/").rsplit("/", 1)[-1].lower()


def _fold_argument(value: str) -> str:
    """Fold shell escapes and bracket globs so a disguised name matches."""
    text = re.sub(r"\\(.)", r"\1", value)
    return re.sub(r"\[([^\]]+)\]", lambda match: match.group(1)[0], text)


def _is_python_name(value: str) -> bool:
    """Whether a process-name pattern or lookup target names Python."""
    return bool(_PYTHON_NEEDLE.search(_fold_argument(value)))


def _extract_dollar_paren(command: str, start: int) -> tuple[str, int]:
    """Return a ``$(...)`` body and the index after its closing parenthesis."""
    depth = 0
    quote = ""
    index = start
    while index < len(command):
        char = command[index]
        if quote == "'":
            if char == "'":
                quote = ""
            index += 1
            continue
        if quote == '"':
            if char == "\\":
                index += 2
                continue
            if char == '"':
                quote = ""
            index += 1
            continue
        if char in ("'", '"'):
            quote = char
            index += 1
            continue
        if char == "\\":
            index += 2
            continue
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth == 0:
                return command[start + 1:index], index + 1
        index += 1
    return command[start + 1:], len(command)


def _extract_backtick(command: str, start: int) -> tuple[str, int]:
    """Return a backtick command substitution body and the index after it."""
    chars: list[str] = []
    index = start
    while index < len(command):
        char = command[index]
        if char == "\\" and index + 1 < len(command):
            chars.append(command[index + 1])
            index += 2
            continue
        if char == "`":
            return "".join(chars), index + 1
        chars.append(char)
        index += 1
    return "".join(chars), len(command)


def _tokenize(command: str) -> tuple[list[object], list[str]]:
    """Split shell source into simple-command words and nested command sources.

    Quoted text stays inside its word, so a quoted pattern passed to ``rg`` or
    ``echo`` is never mistaken for a command. Command substitutions and
    ``sh -c`` scripts are returned separately for recursive analysis.
    """
    tokens: list[object] = []
    nested: list[str] = []
    current: list[str] = []
    in_word = False
    index = 0
    length = len(command)

    def flush() -> None:
        nonlocal in_word
        if in_word:
            tokens.append("".join(current))
            current.clear()
            in_word = False

    while index < length:
        char = command[index]
        if char in " \t\r":
            flush()
            index += 1
            continue
        if char in "\n;":
            flush()
            tokens.append(_SEP)
            index += 1
            continue
        if char == "|":
            flush()
            if index + 1 < length and command[index + 1] == "|":
                tokens.append(_SEP)
                index += 2
            else:
                tokens.append(_PIPE)
                index += 1
            continue
        if char == "&":
            if index + 1 < length and command[index + 1] == "&":
                flush()
                tokens.append(_SEP)
                index += 2
                continue
            if index + 1 < length and command[index + 1] == ">":
                index += 1
                continue
            flush()
            tokens.append(_SEP)
            index += 1
            continue
        if char in "()":
            flush()
            tokens.append(_PAREN)
            index += 1
            continue
        if char in "<>":
            flush()
            index += 1
            while index < length and command[index] in "<>&":
                index += 1
            if index < length and (command[index].isdigit() or command[index] == "-"):
                while index < length and (command[index].isdigit() or command[index] == "-"):
                    index += 1
            else:
                tokens.append(_REDIR)
            continue
        if char == "#" and not in_word:
            while index < length and command[index] != "\n":
                index += 1
            continue
        if char == "'":
            in_word = True
            index += 1
            start = index
            while index < length and command[index] != "'":
                index += 1
            current.append(command[start:index])
            if index < length:
                index += 1
            continue
        if char == '"':
            in_word = True
            index += 1
            while index < length:
                inner_char = command[index]
                if inner_char == '"':
                    index += 1
                    break
                if inner_char == "\\" and index + 1 < length and command[index + 1] in '"\\$`\n':
                    current.append(command[index + 1])
                    index += 2
                    continue
                if command.startswith("$(", index):
                    body, index = _extract_dollar_paren(command, index + 1)
                    nested.append(body)
                    current.append("_SUBST_")
                    continue
                if inner_char == "`":
                    body, index = _extract_backtick(command, index + 1)
                    nested.append(body)
                    current.append("_SUBST_")
                    continue
                current.append(inner_char)
                index += 1
            continue
        if char == "\\":
            in_word = True
            if index + 1 < length:
                current.append(command[index + 1])
                index += 2
            else:
                index += 1
            continue
        if char == "`":
            in_word = True
            body, index = _extract_backtick(command, index + 1)
            nested.append(body)
            current.append("_SUBST_")
            continue
        if command.startswith("$(", index):
            in_word = True
            body, index = _extract_dollar_paren(command, index + 1)
            nested.append(body)
            current.append("_SUBST_")
            continue
        in_word = True
        current.append(char)
        index += 1
    flush()
    return tokens, nested


def _skip_options(words: list[str], index: int, value_flags: frozenset[str] = frozenset()) -> int:
    """Skip a wrapper's options and the values of options that take one."""
    while index < len(words):
        word = words[index]
        if word == "--":
            return index + 1
        if not word.startswith("-") or word == "-":
            break
        index += 2 if word in value_flags else 1
    return index


def _shell_script(args: list[str]) -> str | None:
    """Return the command string passed to ``sh -c``-style invocations."""
    skip_next = False
    for index, arg in enumerate(args):
        if skip_next:
            skip_next = False
            continue
        if arg in ("-o", "+o", "-O", "+O", "--rcfile", "--init-file"):
            skip_next = True
            continue
        if arg == "--command":
            return args[index + 1] if index + 1 < len(args) else None
        if arg == "--":
            continue
        if arg.startswith("--"):
            continue
        if arg.startswith("-") or arg.startswith("+"):
            if "c" in arg[1:] and index + 1 < len(args):
                script = args[index + 1]
                if script == "--" and index + 2 < len(args):
                    return args[index + 2]
                return script
            continue
        break
    return None


def _powershell_script(args: list[str]) -> str | None:
    """Return the inner command passed to ``powershell -Command``."""
    for index, arg in enumerate(args):
        lowered = arg.lower()
        if lowered in ("-c", "/c") or lowered.startswith(("-command", "/command")):
            rest = args[index + 1:]
            return " ".join(rest) if rest else None
        if not lowered.startswith(("-", "/")):
            break
    return None


def _cmd_script(args: list[str]) -> str | None:
    """Return the inner command passed to ``cmd /c`` or ``cmd /k``."""
    for index, arg in enumerate(args):
        if arg.lower() in ("/c", "/k"):
            rest = args[index + 1:]
            return " ".join(rest) if rest else None
    return None


def _scan_ps(args: list[str], flags: _KillFlags) -> None:
    """Record a Python process lookup through ``ps -C`` or a Python filter."""
    for index, arg in enumerate(args):
        if arg == "-C" and index + 1 < len(args) and _is_python_name(args[index + 1]):
            flags.lookup_python = True
            flags.pipeline_lookup = True
        elif arg.startswith("-C") and len(arg) > 2 and _is_python_name(arg[2:]):
            flags.lookup_python = True
            flags.pipeline_lookup = True
        elif _is_python_name(arg):
            flags.pipeline_lookup = True


def _scan_indirect_kills(args: list[str], flags: _KillFlags, *, container: bool = False) -> None:
    """Record kill and lookup verbs found among a launcher's argument words."""
    for position, word in enumerate(args):
        base = _command_base(word)
        rest = args[position + 1:]
        if base in ("pkill", "killall"):
            flags.pipeline_kill = True
            if any(_is_python_name(arg) for arg in rest):
                flags.kill_python = True
        elif base == "kill" and not container:
            flags.kill_command = True
            flags.pipeline_kill = True
        elif base in ("pgrep", "pidof"):
            if any(_is_python_name(arg) for arg in rest):
                flags.lookup_python = True
                flags.pipeline_lookup = True
        elif base == "ps":
            _scan_ps(rest, flags)
        elif base in ("taskkill", "taskkill.exe"):
            flags.taskkill = True
            flags.pipeline_kill = True
            if any(_is_python_name(arg) for arg in rest):
                flags.taskkill_python = True
        elif base == "get-process":
            if any(_is_python_name(arg) for arg in rest):
                flags.get_process_python = True
        elif base == "stop-process":
            flags.stop_process = True
            if any(_is_python_name(arg) for arg in rest):
                flags.stop_process_python = True


def _analyze_command(
    words: list[str], flags: _KillFlags, powershell_mode: bool, pending: list[tuple[str, bool]],
) -> None:
    """Record whether one simple command is a broad Python process kill."""
    index = 0
    while index < len(words):
        word = words[index]
        if word in _SHELL_KEYWORDS or _ASSIGNMENT.match(word):
            index += 1
            continue
        base = _command_base(word)
        if base == "command" and index + 1 < len(words) and words[index + 1] in ("-v", "-V"):
            return
        if base in ("env", "sudo"):
            index += 1
            index = _skip_options(words, index, _OPTION_VALUES[base])
            while index < len(words) and _ASSIGNMENT.match(words[index]):
                index += 1
            continue
        if base == "xargs":
            index += 1
            index = _skip_options(words, index, _OPTION_VALUES["xargs"])
            continue
        if base in ("command", "exec", "nohup", "setsid", "time", "busybox", "stdbuf", "unbuffer", "builtin"):
            index += 1
            index = _skip_options(words, index)
            continue
        if base == "nice":
            index += 1
            index = _skip_options(words, index, _OPTION_VALUES["nice"])
            continue
        if base == "timeout":
            index += 1
            index = _skip_options(words, index, _OPTION_VALUES["timeout"])
            if index < len(words):
                index += 1
            continue
        if base == "start":
            index += 1
            while index < len(words) and (words[index].startswith("-") or words[index].startswith("/")):
                index += 1
            if index < len(words) and words[index] == "":
                index += 1
            continue
        break
    if index >= len(words):
        return

    base = _command_base(words[index])
    args = words[index + 1:]

    if base in _SHELLS:
        script = _shell_script(args)
        if script:
            pending.append((script, powershell_mode))
        return
    if base in _POWERSHELLS:
        flags.powershell = True
        script = _powershell_script(args)
        if script:
            pending.append((script, True))
        return
    if base in ("cmd", "cmd.exe"):
        script = _cmd_script(args)
        if script:
            pending.append((script, powershell_mode))
        return
    if base == "eval":
        script = " ".join(args)
        if script:
            pending.append((script, powershell_mode))
        return
    if base in _LAUNCHERS:
        _scan_indirect_kills(args, flags, container=base in _CONTAINER_CLIS)
        for position, word in enumerate(args):
            if base == "find":
                if word in _FIND_EXEC_FLAGS and position + 1 < len(args):
                    target = args[position + 1]
                    if any(char.isspace() for char in target):
                        pending.append((target, powershell_mode))
                continue
            if any(char.isspace() for char in word):
                pending.append((word, powershell_mode))
        return
    if base in ("pkill", "killall"):
        flags.pipeline_kill = True
        if any(_is_python_name(arg) for arg in args):
            flags.kill_python = True
        return
    if base == "kill":
        flags.kill_command = True
        flags.pipeline_kill = True
        if powershell_mode and any(_is_python_name(arg) for arg in args):
            flags.stop_process_python = True
        return
    if base in ("pgrep", "pidof"):
        if any(_is_python_name(arg) for arg in args):
            flags.lookup_python = True
            flags.pipeline_lookup = True
        return
    if base == "ps":
        _scan_ps(args, flags)
        return
    if base in ("taskkill", "taskkill.exe"):
        flags.taskkill = True
        flags.pipeline_kill = True
        if any(_is_python_name(arg) for arg in args):
            flags.taskkill_python = True
        return
    if base == "get-process":
        if any(_is_python_name(arg) for arg in args):
            flags.get_process_python = True
        return
    if base == "stop-process":
        flags.stop_process = True
        if any(_is_python_name(arg) for arg in args):
            flags.stop_process_python = True
        return
    if base in _PYTHON_LOOKUP_COMMANDS:
        if any(_is_python_name(arg) for arg in args):
            flags.pipeline_lookup = True


def _analyze(command: str, flags: _KillFlags, *, powershell_mode: bool = False) -> None:
    """Tokenize and analyze one shell source, including nested commands."""
    pending: list[tuple[str, bool]] = [(command, powershell_mode)]
    while pending:
        source, mode = pending.pop()
        flags.pipeline_lookup = False
        flags.pipeline_kill = False
        tokens, nested = _tokenize(source)
        for nested_source in nested:
            pending.append((nested_source, mode))
        words: list[str] = []
        skip_next = False
        for token in tokens:
            if token in (_SEP, _PIPE, _PAREN):
                if words:
                    _analyze_command(words, flags, mode, pending)
                    if flags.pipeline_lookup and flags.pipeline_kill:
                        flags.pipeline_kill_python = True
                    words = []
                if token is _SEP:
                    flags.pipeline_lookup = False
                    flags.pipeline_kill = False
                skip_next = False
                continue
            if token is _REDIR:
                skip_next = True
                continue
            if skip_next:
                skip_next = False
                continue
            words.append(token)
        if words:
            _analyze_command(words, flags, mode, pending)
            if flags.pipeline_lookup and flags.pipeline_kill:
                flags.pipeline_kill_python = True


def broad_python_kill_error(command: str) -> str | None:
    """Return an error when a shell command broadly kills Python by name.

    Args:
        command: Shell source submitted to a shell-capable tool.

    Returns:
        An actionable error for unsafe broad termination, otherwise ``None``.
    """
    flags = _KillFlags()
    _analyze(command, flags)
    if (
        flags.kill_python
        or (flags.taskkill and (flags.taskkill_python or flags.get_process_python))
        or (
            flags.powershell
            and (flags.stop_process_python or (flags.get_process_python and flags.stop_process))
        )
        or (flags.lookup_python and flags.kill_command)
        or flags.pipeline_kill_python
    ):
        return _BROAD_PYTHON_KILL_ERROR
    return None
