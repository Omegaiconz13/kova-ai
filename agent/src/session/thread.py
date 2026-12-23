"""Fsynced conversation storage with per-session sequence numbers.

``thread.jsonl`` is append-only. A turn's first ``checkpoint`` item is appended
like any other record; later streaming flushes store the latest text in an
atomically replaced sidecar (``thread-checkpoints.json``) that ``read()``
overlays onto that checkpoint item. The log is never rewritten in place, so
committed records after a checkpoint stay append-only and crash-safe.
"""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import replace
import json
import logging
import os
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional

try:
    import fcntl
except ImportError:  # pragma: no cover - Windows has no fcntl
    fcntl = None  # type: ignore[assignment]

from src.session.thread_schema import ThreadItem, ThreadItemError, _is_int, _validate_payload

logger = logging.getLogger(__name__)
THREAD_FILENAME = "thread.jsonl"
CHECKPOINT_FILENAME = "thread-checkpoints.json"


class _PathState:
    """Writer state shared by every ThreadLog open on one file in this process."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.last_seq = 0
        # File size after this process's last append; a different size means
        # the file changed outside this state, so ``last_seq`` is re-derived.
        self.known_size: Optional[int] = None
        # Set when the owning session directory is removed so a stale writer
        # cannot recreate it.
        self.deleted = False
        # Sequence numbers of the checkpoint line appended per turn.
        self.checkpoints: Dict[str, int] = {}


_PATH_STATES: Dict[str, _PathState] = {}
_PATH_STATES_LOCK = threading.Lock()


def _path_state(path: Path) -> _PathState:
    key = os.path.normcase(os.path.abspath(path))
    with _PATH_STATES_LOCK:
        state = _PATH_STATES.get(key)
        if state is None:
            state = _PATH_STATES[key] = _PathState()
        return state


def mark_thread_deleted(path: Path) -> None:
    """Remember that a thread's directory was removed so stale writers cannot recreate it.

    Args:
        path: Path of the removed thread log.
    """
    state = _path_state(Path(path))
    with state.lock:
        state.deleted = True
        state.known_size = None
        state.checkpoints.clear()


def _encode_record(record: Mapping[str, Any]) -> bytes:
    try:
        return (json.dumps(record, ensure_ascii=False) + "\n").encode("utf-8")
    except UnicodeEncodeError:
        # A lone surrogate cannot be UTF-8 encoded; ASCII escapes keep the
        # exact string (it decodes back to the same code points).
        return (json.dumps(record, ensure_ascii=True) + "\n").encode("ascii")


class ThreadLog:
    """Append and fsync thread items with sequence numbers coordinated across processes.

    Args:
        path: Path to the append-only thread JSONL file.
        clock: Clock used to timestamp newly appended items.
    """

    def __init__(self, path: Path, *, clock: Callable[[], float] = time.time) -> None:
        """Open a thread log."""
        self.path = Path(path)
        self._clock = clock
        self._state = _path_state(self.path)

    # Writing

    def append(self, item_type: str, turn_id: str, **payload: Any) -> ThreadItem:
        """Validate, number and durably append one item.

        Args:
            item_type: Thread item type supported by the schema.
            turn_id: Nonempty turn ID the item belongs to.
            **payload: Type-specific fields.

        Returns:
            The item as written, with its assigned sequence and timestamp.

        Raises:
            ThreadItemError: If the turn ID is invalid or the item does not match the schema.
            OSError: If the log cannot be opened, written, or synced.
        """
        if not isinstance(turn_id, str) or not turn_id:
            raise ThreadItemError("turn_id must be a non-empty string")
        data = _validate_payload(item_type, payload)
        state = self._state
        with state.lock:
            if state.deleted:
                if not self.path.parent.exists():
                    raise FileNotFoundError(f"Thread directory was removed: {self.path.parent}")
                state.deleted = False
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self._writer_lock() as log:
                needs_separator = self._sync_seq(state)
                if item_type == "checkpoint" and not needs_separator:
                    updated = self._update_checkpoint_locked(log, state, turn_id, data)
                    if updated is not None:
                        return updated
                item = ThreadItem(
                    seq=state.last_seq + 1,
                    ts=float(self._clock()),
                    turn_id=turn_id,
                    type=item_type,
                    data=data,
                )
                encoded = _encode_record(item.to_dict())
                log.seek(0, os.SEEK_END)
                if needs_separator:
                    # Separate a torn tail so it cannot swallow the new record.
                    log.write(b"\n")
                log.write(encoded)
                log.flush()
                os.fsync(log.fileno())
                state.known_size = log.tell()
                state.last_seq = item.seq
                if item_type == "checkpoint":
                    state.checkpoints[turn_id] = item.seq
                    self._update_checkpoints({turn_id: None})
                elif item_type == "turn_end":
                    self._update_checkpoints({turn_id: None})
        return item

    def _update_checkpoint_locked(
        self, log, state: _PathState, turn_id: str, data: Dict[str, Any]
    ) -> Optional[ThreadItem]:
        """Store a newer checkpoint for a turn in the sidecar, preserving its sequence.

        The first checkpoint line for a turn stays in ``thread.jsonl``; later
        flushes never rewrite the log, so committed records after the line are
        untouched. The sidecar is replaced atomically (temp file, fsync, rename).
        """
        seq = state.checkpoints.get(turn_id)
        if seq is None:
            seq = self._find_checkpoint(log, turn_id)
            if seq is None:
                return None
            state.checkpoints[turn_id] = seq
        self._update_checkpoints({turn_id: data["content"]})
        return ThreadItem(
            seq=seq,
            ts=float(self._clock()),
            turn_id=turn_id,
            type="checkpoint",
            data=data,
        )

    def _find_checkpoint(self, log, turn_id: str) -> Optional[int]:
        """Locate the checkpoint line for a turn in the open log."""
        log.seek(0)
        found = None
        for raw_line in log:
            if b'"checkpoint"' not in raw_line:
                continue
            try:
                record = json.loads(raw_line.decode("utf-8"))
            except (json.JSONDecodeError, UnicodeDecodeError):
                continue
            if (
                isinstance(record, dict)
                and record.get("type") == "checkpoint"
                and record.get("turn_id") == turn_id
                and _is_int(record.get("seq"))
            ):
                found = record["seq"]
        return found

    @property
    def _checkpoint_path(self) -> Path:
        return self.path.with_name(CHECKPOINT_FILENAME)

    def _read_checkpoints(self) -> Dict[str, str]:
        try:
            parsed = json.loads(self._checkpoint_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        if not isinstance(parsed, dict):
            return {}
        return {
            key: value for key, value in parsed.items()
            if isinstance(key, str) and isinstance(value, str)
        }

    def _update_checkpoints(self, updates: Mapping[str, Optional[str]]) -> None:
        """Atomically merge checkpoint text into the sidecar file."""
        entries = self._read_checkpoints()
        changed = False
        for turn_id, content in updates.items():
            if content is None:
                if turn_id in entries:
                    del entries[turn_id]
                    changed = True
            elif entries.get(turn_id) != content:
                entries[turn_id] = content
                changed = True
        if not changed:
            return
        path = self._checkpoint_path
        if not entries:
            try:
                path.unlink()
            except FileNotFoundError:
                return
            self._fsync_directory()
            return
        tmp = path.with_name(path.name + ".tmp")
        payload = json.dumps(entries, ensure_ascii=False).encode("utf-8")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o666)
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, path)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise
        self._fsync_directory()

    def _fsync_directory(self) -> None:
        if os.name == "nt":
            return
        try:
            directory_fd = os.open(self.path.parent, os.O_RDONLY)
        except OSError:
            return
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)

    @contextmanager
    def _writer_lock(self):
        """Open the log and serialize appends across processes when supported."""
        created = not self.path.exists()
        fd = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o666)
        with os.fdopen(fd, "r+b") as log:
            if fcntl is not None:
                fcntl.flock(log.fileno(), fcntl.LOCK_EX)
            try:
                if created:
                    try:
                        self._checkpoint_path.unlink()
                    except FileNotFoundError:
                        pass
                    self._fsync_directory()
                yield log
            finally:
                if fcntl is not None:
                    fcntl.flock(log.fileno(), fcntl.LOCK_UN)

    def _sync_seq(self, state: _PathState) -> bool:
        """Re-derive ``last_seq`` when the file is not as this process left it."""
        try:
            size = self.path.stat().st_size
        except FileNotFoundError:
            state.known_size = None
            state.checkpoints.clear()
            return False
        if size == state.known_size:
            return False
        state.checkpoints.clear()
        last_seq = 0
        ends_with_newline = True
        with self.path.open("rb") as log:
            for raw_line in log:
                ends_with_newline = raw_line.endswith(b"\n")
                seq = _peek_seq(raw_line)
                if seq is not None and seq > last_seq:
                    last_seq = seq
        # Prevent sequence reuse after truncation or replacement.
        state.last_seq = max(state.last_seq, last_seq)
        state.known_size = size
        return size > 0 and not ends_with_newline

    # Reading

    def read(self, *, strict: bool = False) -> List[ThreadItem]:
        """Read valid items in file order.

        Args:
            strict: Whether to raise on corrupt records. By default, corrupt records are skipped.

        Returns:
            Items in write order, or an empty list if the log is absent.

        Raises:
            ThreadItemError: With strict enabled, the first corrupt record.
        """
        if not self.path.exists():
            return []
        checkpoints = self._read_checkpoints()
        items: List[ThreadItem] = []
        with self.path.open("rb") as log:
            for line_number, raw_line in enumerate(log, start=1):
                if not raw_line.strip():
                    continue
                try:
                    item = ThreadItem.from_line(raw_line)
                except (json.JSONDecodeError, UnicodeDecodeError, ThreadItemError) as exc:
                    if strict:
                        raise ThreadItemError(f"Corrupted thread record {line_number}") from exc
                    logger.warning(
                        "Skipping corrupted thread record %d in %s (%s)",
                        line_number,
                        self.path,
                        type(exc).__name__,
                    )
                    continue
                if item.type == "checkpoint" and item.turn_id in checkpoints:
                    item = replace(item, data={**item.data, "content": checkpoints[item.turn_id]})
                items.append(item)
        return items

    def last_compaction(self) -> Optional[ThreadItem]:
        """Find the most recent summarizing compaction.

        Returns:
            The latest layer-3 compaction item, or None.
        """
        return last_compaction(self.read())

    def open_turns(self) -> List[str]:
        """Return turns that started but have no ``turn_end``.

        Returns:
            Turn IDs in the order they started.
        """
        return open_turns(self.read())

    def turn_items(self, turn_id: str) -> List[ThreadItem]:
        """Return the items of one turn.

        Args:
            turn_id: Turn ID to match.

        Returns:
            That turn's items in write order.
        """
        return [item for item in self.read() if item.turn_id == turn_id]


def _peek_seq(raw_line: bytes) -> Optional[int]:
    try:
        record = json.loads(raw_line.decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None
    if not isinstance(record, dict):
        return None
    seq = record.get("seq")
    return seq if _is_int(seq) else None


def last_compaction(items: Iterable[ThreadItem]) -> Optional[ThreadItem]:
    """Find the most recent summarizing compaction.

    Args:
        items: Thread items in write order.

    Returns:
        The latest layer-3 compaction item, or None.
    """
    found = None
    for item in items:
        if item.type == "compaction" and item.get("layer", 3) == 3:
            found = item
    return found


def open_turns(items: Iterable[ThreadItem]) -> List[str]:
    """Return turns that have a ``turn_start`` but no ``turn_end``.

    Args:
        items: Thread items in write order.

    Returns:
        Turn IDs in start order.
    """
    started: List[str] = []
    ended = set()
    for item in items:
        if item.type == "turn_start" and item.turn_id not in started:
            started.append(item.turn_id)
        elif item.type == "turn_end":
            ended.add(item.turn_id)
    return [turn_id for turn_id in started if turn_id not in ended]
