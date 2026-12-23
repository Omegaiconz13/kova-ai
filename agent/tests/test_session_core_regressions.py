"""Regression coverage for the S2 session-core fixes."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from src.config.accessor import get_env_config
from src.product.tool_policy import ToolPolicy
from src.providers.response import ProviderStreamError
from src.session.attempts import STOPPED_MARKER, AttemptRunner
from src.session.checkpoint import ResponseCheckpoint
from src.session.compaction import ContextCompactor
from src.session.context_budget import (
    MIN_CONVERSATION_TOKENS,
    CompactionBudget,
    parse_context_limit,
)
from src.session.events import EventBus
from src.session.migration import migrate_session
from src.session.models import Attempt, AttemptStatus, AuthMethod, Principal, Session, SessionBusyError
from src.session.pending_inputs import (
    PENDING_INPUTS_FILENAME,
    PendingInputCorruptError,
    PendingInputQueue,
)
from src.session.recovery import recover_interrupted_attempts
from src.session.replay import diagnostic_records
from src.session.request import SessionRequest
from src.session.runtime import SessionRuntime
from src.session.service import SessionService
from src.session.store import SessionStore
from src.session.thread import ThreadLog
from src.session.thread_display import display_page


class _DummyIndex:
    def index_session(self, session_id: str, title: str) -> None:
        del session_id, title

    def index_message(self, session_id: str, role: str, content: str) -> None:
        del session_id, role, content

    def remove_session(self, session_id: str) -> None:
        del session_id


def _service(tmp_path: Path, monkeypatch) -> SessionService:
    monkeypatch.setattr("src.session.service.get_shared_index", lambda: _DummyIndex())
    return SessionService(
        policy=ToolPolicy.from_config(get_env_config()),
        store=SessionStore(tmp_path / "sessions"),
        event_bus=EventBus(),
        runs_dir=tmp_path / "runs",
    )


def _compactor(*, hook=None, llm=None, replay=None, conversation=None) -> ContextCompactor:
    return ContextCompactor(
        llm=llm or SimpleNamespace(model_name="m", chat=lambda *a, **k: SimpleNamespace(content="", usage_metadata=None)),
        provider="test",
        conversation=conversation or SimpleNamespace(thread=None, records_into=lambda messages: False),
        replay=replay or SimpleNamespace(
            _readonly_replay_visibility_pending=set(),
            _readable_success_keys=lambda messages: set(),
            _unblock_lost_readonly_results=lambda messages, keys: [],
        ),
        state_summary=lambda: "",
        should_stop=lambda: False,
        record_usage=lambda *a, **k: None,
        verification_ledger=lambda messages: "",
        timeout_seconds=lambda: 5,
        threshold_override=lambda: None,
        hook=hook or (lambda name, payload: None),
        emit=lambda *a: None,
    )


# K8-H4: assistant-less trailing record must not reuse an attempt linked to an earlier assistant.
def test_migration_does_not_duplicate_linked_attempt_turn(tmp_path: Path) -> None:
    rows = [
        {"role": "user", "content": "hello", "created_at": "2026-10-26T23:00:00+00:00"},
        {"role": "assistant", "content": "answer", "linked_attempt_id": "att1",
         "created_at": "2026-10-26T23:01:00+00:00", "metadata": {"status": "completed"}},
        {"role": "user", "content": "hello", "created_at": "2026-10-26T23:02:00+00:00"},
    ]
    (tmp_path / "messages.jsonl").write_text("\n".join(json.dumps(row) for row in rows))
    attempt_dir = tmp_path / "attempts" / "att1"
    attempt_dir.mkdir(parents=True)
    (attempt_dir / "attempt.json").write_text(json.dumps({"prompt": "hello", "status": "completed"}))

    result = migrate_session(tmp_path)

    items = ThreadLog(tmp_path / "thread.jsonl").read()
    starts = [item for item in items if item.type == "turn_start"]
    ends = [item for item in items if item.type == "turn_end"]
    assert result.turns == 2
    assert len(starts) == len(ends) == 2
    assert len({item.turn_id for item in starts}) == 2


# K8-M12: ISO and seconds tool-trail timestamps must not be divided by 1000.
def test_migration_normalizes_tool_trail_timestamps(tmp_path: Path) -> None:
    rows = [
        {"role": "user", "content": "q", "created_at": "2026-10-26T23:00:00+00:00"},
        {"role": "assistant", "content": "a", "linked_attempt_id": "att1",
         "created_at": "2026-10-26T23:01:00+00:00",
         "metadata": {"status": "completed"},
         "tool_trail": [
             {"tool": "t1", "call_id": "c1", "timestamp": "2026-10-26T23:00:10+00:00", "status": "ok"},
             {"tool": "t2", "call_id": "c2", "timestamp": 1793055610, "status": "ok"},
             {"tool": "t3", "call_id": "c3", "timestamp": 1793055620000, "status": "ok"},
         ]},
    ]
    (tmp_path / "messages.jsonl").write_text("\n".join(json.dumps(row) for row in rows))

    migrate_session(tmp_path)

    items = ThreadLog(tmp_path / "thread.jsonl").read()
    calls = [item for item in items if item.type == "assistant" and item.get("tool_calls")]
    assert [item.ts for item in calls] == [1793055610.0, 1793055610.0, 1793055620.0]


# K8-M11: the model-budget PreCompact hook receives the real session ID.
def test_precompact_hook_receives_session_id_on_model_budget_path(tmp_path: Path) -> None:
    seen: list[dict] = []

    def hook(name, payload):
        seen.append({"name": name, **payload})
        return SimpleNamespace(denied=True, reason="test")

    compactor = _compactor(hook=hook)
    compactor._context_budget = lambda messages: CompactionBudget(
        window=1000, source="test", max_tokens=1000, static_tokens=0,
    )
    messages = [{"role": "system", "content": "s"}, {"role": "user", "content": "x" * 4000}]

    compactor.compact_if_needed(messages, tmp_path, SimpleNamespace(write=lambda *a: None), 1, 1, session_id="sess-123")

    assert seen and seen[0]["name"] == "PreCompact"
    assert seen[0]["session_id"] == "sess-123"


# K8-M16: compacted_to_tokens must not be set when auto_compact does nothing.
def test_compacted_to_tokens_only_set_when_compaction_reduces(tmp_path: Path) -> None:
    compactor = _compactor()
    compactor._context_budget = lambda messages: CompactionBudget(
        window=1000, source="test", max_tokens=1000, static_tokens=0,
    )
    messages = [{"role": "system", "content": "s"}, {"role": "user", "content": "hi"}]
    compactor.auto_compact = lambda *a, **k: None

    compactor._compact_to_budget(messages, tmp_path, SimpleNamespace(write=lambda *a: None), 1, 1, force=True)
    assert compactor.compacted_to_tokens is None

    def reduce(messages, *args, **kwargs):
        messages[:] = [messages[0]]

    compactor.auto_compact = reduce
    compactor._compact_to_budget(messages, tmp_path, SimpleNamespace(write=lambda *a: None), 1, 1, force=True)
    assert compactor.compacted_to_tokens is not None


# K11-AF4: a summary that does not shrink the prompt must not be retried every iteration.
def test_compaction_retry_waits_for_regrowth_after_a_noop_summary(tmp_path: Path) -> None:
    compactor = _compactor()
    compactor._context_budget = lambda messages: SimpleNamespace(
        micro_at=10**9, collapse_at=10**9, compact_at=1000, window=10_000, source="test",
    )
    tokens = {"value": 5000}
    compactor._prompt_tokens = lambda messages: tokens["value"]
    attempts: list[int] = []
    compactor.auto_compact = lambda *args, **kwargs: attempts.append(tokens["value"])
    trace = SimpleNamespace(write=lambda *a: None)
    messages = [{"role": "user", "content": "x"}]

    compactor._compact_to_budget(messages, tmp_path, trace, 1, 1)
    assert attempts == [5000]
    assert compactor.compacted_to_tokens is None
    assert compactor._last_compact_attempt_tokens == 5000

    tokens["value"] = 5000 + MIN_CONVERSATION_TOKENS
    compactor._compact_to_budget(messages, tmp_path, trace, 1, 2)
    assert attempts == [5000]

    tokens["value"] = 5000 + MIN_CONVERSATION_TOKENS + 1
    compactor._compact_to_budget(messages, tmp_path, trace, 1, 3)
    assert attempts == [5000, 5000 + MIN_CONVERSATION_TOKENS + 1]


# K11-M1: an empty summary update must leave the fold marked degraded.
def test_empty_summary_update_is_marked_degraded(tmp_path: Path, monkeypatch) -> None:
    import src.session.compaction as compaction
    from src.session.compaction_ops import _summary_chunks

    monkeypatch.setattr(compaction, "_summary_chunks", lambda msgs: _summary_chunks(msgs, limit=400))
    replies = ["FIRST CHUNK SUMMARY", ""]

    def chat(messages, **kwargs):
        reply = replies[min(len(calls), len(replies) - 1)]
        calls.append(messages[0]["content"])
        return SimpleNamespace(content=reply, usage_metadata=None)

    calls: list[str] = []
    compactor = _compactor(llm=SimpleNamespace(model_name="m", chat=chat))
    messages = [{"role": "system", "content": "system"}, {"role": "user", "content": "goal"}]
    for i in range(12):
        messages.append({"role": "assistant", "content": f"step {i}: " + "x" * 300})
        messages.append({"role": "user", "content": f"continue {i}"})

    compactor.auto_compact(messages, tmp_path, SimpleNamespace(write=lambda *a: None))

    assert "FIRST CHUNK SUMMARY" in messages[1]["content"]
    assert "[compaction degraded:" in messages[1]["content"]


# K8-M13: compaction holds the session claim; a stale thread writer cannot recreate a deleted dir.
def test_compaction_reserves_claim_and_stale_writer_cannot_recreate_deleted_dir(tmp_path: Path, monkeypatch) -> None:
    service = _service(tmp_path, monkeypatch)
    session = service.create_session(title="compact")
    sid = session.session_id
    log = service.store.thread_log(sid)
    log.append("turn_start", "t1", prompt="q")
    log.append("user", "t1", content="q", llm_content="q")
    log.append("turn_end", "t1", status="completed")

    started = asyncio.Event()
    release = asyncio.Event()

    async def slow_compact(*args, **kwargs):
        started.set()
        await release.wait()
        return SimpleNamespace(get=lambda key: "summary", seq=1)

    monkeypatch.setattr("src.session.service.compact_history", slow_compact)

    async def scenario() -> None:
        task = asyncio.create_task(service.compact_session(sid))
        await started.wait()
        with pytest.raises(SessionBusyError):
            service.delete_session(sid)
        release.set()
        await task

    asyncio.run(scenario())
    assert service.delete_session(sid) is True
    with pytest.raises(OSError):
        log.append("inject", "t1", content="late")
    assert not (tmp_path / "sessions" / sid).exists()


# K8-M14: a failed rmtree must report failure instead of claiming deletion.
def test_store_delete_session_returns_false_when_rmtree_fails(tmp_path: Path, monkeypatch) -> None:
    store = SessionStore(tmp_path / "sessions")
    session = store.create_session(Session(title="keep"))
    session_dir = tmp_path / "sessions" / session.session_id

    def boom(path, *args, **kwargs):
        raise OSError("busy")

    monkeypatch.setattr(shutil, "rmtree", boom)

    assert store.delete_session(session.session_id) is False
    assert session_dir.exists()


# K8-M15: error/cancel paths must still write the reply summary and failure reason.
def test_quiet_finish_passes_summary_and_error() -> None:
    captured: list[dict] = []

    class FakeRuntime:
        def partial_response(self, turn_id):
            return "partial text"

        def finish_turn(self, turn_id, **kwargs):
            captured.append({"turn_id": turn_id, **kwargs})

    runner = AttemptRunner(
        store=SimpleNamespace(),
        runtime=lambda session_id: FakeRuntime(),
        thread_events=SimpleNamespace(),
        search_index=SimpleNamespace(),
        list_pending_inputs=lambda session_id: [],
        user_cancel_requests=set(),
    )
    failed = Attempt(session_id="s", prompt="p")
    failed.mark_failed(error="boom")
    runner._finish_thread_turn_quietly("s", failed)
    assert captured[-1]["summary"] == "Execution failed: boom"
    assert captured[-1]["error"] == "boom"

    cancelled = Attempt(session_id="s", prompt="p")
    cancelled.mark_cancelled(reason="cancelled by user")
    runner._finish_thread_turn_quietly("s", cancelled)
    assert captured[-1]["summary"] == f"partial text\n\n{STOPPED_MARKER}"
    assert captured[-1]["error"] == "cancelled by user"


# K8-M17 / K11-AF6: diagnostic records handle the event shape Recorder writes and
# keep tool-call rows distinct from the events that annotate them.
def test_diagnostic_records_keep_tool_call_type(tmp_path: Path) -> None:
    log = ThreadLog(tmp_path / "thread.jsonl")
    log.append("assistant", "t", content="", tool_calls=[{
        "id": "c1", "type": "function", "function": {"name": "lookup", "arguments": "{}"},
    }])
    log.append("event", "t", name="tool_execution",
               data={"call_id": "c1", "iter": 2, "tool": "lookup"})
    log.append("event", "t", name="identity_dependency",
               data={"iter": 2, "parent_call_id": "c1", "call_id": "c1:identity",
                     "tool": "search_symbol", "query": "AAPL"})
    log.append("event", "t", name="note", data={"detail": "kept"})

    records = diagnostic_records(log.read())

    tool_call = next(record for record in records if record.get("call_id") == "c1")
    assert tool_call["type"] == "tool_call"
    assert tool_call["iter"] == 2
    dependency = next(
        record for record in records
        if record.get("call_id") == "c1:identity" and record["type"] == "tool_call"
    )
    assert dependency["args"] == {"query": "AAPL"}
    assert any(record["type"] == "note" and record["detail"] == "kept" for record in records)
    assert not any(record["type"] == "tool_execution" for record in records)


# K8-M18: recovery indexes a terminal reply that was already committed to the thread.
def test_recovery_indexes_already_committed_reply(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions")
    session = store.create_session(Session(title="recover"))
    attempt = Attempt(session_id=session.session_id, prompt="answer")
    attempt.mark_running()
    store.create_attempt(attempt)
    runtime = SessionRuntime(store.thread_log(session.session_id), session.session_id)
    runtime.finish_turn(attempt.attempt_id, prompt=attempt.prompt, status="completed", summary="Complete answer")
    indexed: list[tuple[str, str, str]] = []

    class RecordingIndex:
        def index_message(self, session_id: str, role: str, content: str) -> None:
            indexed.append((session_id, role, content))

    recover_interrupted_attempts(
        store, lambda session_id: SessionRuntime(store.thread_log(session_id), session_id), RecordingIndex(),
    )

    assert indexed == [(session.session_id, "assistant", "Complete answer")]


# K8-M19: unrelated request IDs must not be learned as the context window.
def test_parse_context_limit_rejects_unrelated_ids() -> None:
    assert parse_context_limit("context window exceeded for request 12345") is None
    assert parse_context_limit("token limit exceeded for request 12345") is None
    assert parse_context_limit("maximum context length is 131072 tokens.") == 131_072
    assert parse_context_limit("exceeds the maximum number of tokens allowed (131072).") == 131_072


# K8-M20 / K11-M2: a corrupt queue file is quarantined and never overwritten by a failed read.
def test_corrupt_pending_inputs_are_quarantined_and_refuse_mutation(tmp_path: Path) -> None:
    path = tmp_path / "s.json"
    path.write_text("{not json", encoding="utf-8")
    queue = PendingInputQueue(lambda session_id: tmp_path / f"{session_id}.json")

    with pytest.raises(PendingInputCorruptError):
        queue.add("s", "new message", queued_during=None, include_shell_tools=False)

    quarantined = tmp_path / "s.json.corrupt"
    assert quarantined.read_text(encoding="utf-8") == "{not json"
    assert not path.exists()

    queue.add("s", "new message", queued_during=None, include_shell_tools=False)
    assert [item.content for item in queue.list("s")] == ["new message"]
    assert quarantined.read_text(encoding="utf-8") == "{not json"


# K11-AF2: a transient read error must not quarantine a healthy queue.
def test_pending_input_read_error_does_not_quarantine(tmp_path: Path, monkeypatch) -> None:
    path = tmp_path / "s.json"
    queue = PendingInputQueue(lambda session_id: tmp_path / f"{session_id}.json")
    queue.add("s", "keep me", queued_during=None, include_shell_tools=False)
    real_read_text = Path.read_text

    def fail_read(self, *args, **kwargs):
        if self == path:
            raise PermissionError("transient read error")
        return real_read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", fail_read)
    with pytest.raises(PermissionError) as excinfo:
        queue.list("s")
    assert not isinstance(excinfo.value, PendingInputCorruptError)
    assert path.exists()
    assert not (tmp_path / "s.json.corrupt").exists()

    monkeypatch.setattr(Path, "read_text", real_read_text)
    assert [item.content for item in queue.list("s")] == ["keep me"]


# K11-AF1: every route that reads the durable queue maps corrupt content to 409.
def test_corrupt_pending_queue_routes_return_conflict(tmp_path: Path, monkeypatch) -> None:
    from fastapi.testclient import TestClient
    import api_server

    service = _service(tmp_path, monkeypatch)
    monkeypatch.setattr(api_server, "_get_session_service", lambda: service)
    session = service.create_session(title="corrupt queue")
    sid = session.session_id
    queue_path = tmp_path / "sessions" / sid / PENDING_INPUTS_FILENAME
    client = TestClient(api_server.app, client=("127.0.0.1", 50000))
    checks = [
        ("GET", f"/sessions/{sid}/pending-inputs", {}),
        ("DELETE", f"/sessions/{sid}/pending-inputs/missing12345", {}),
        ("PUT", f"/sessions/{sid}/project", {"json": {"project_id": None}}),
        ("POST", f"/sessions/{sid}/compact", {}),
    ]
    for method, url, kwargs in checks:
        queue_path.write_text("{not json", encoding="utf-8")
        response = client.request(method, url, **kwargs)
        assert response.status_code == 409, (method, url, response.text)
        assert "damaged and moved aside" in response.json()["detail"].lower()

    service._inflight.add(sid)
    try:
        queue_path.write_text("{not json", encoding="utf-8")
        response = client.post(f"/sessions/{sid}/messages", json={"content": "hello"})
        assert response.status_code == 409, response.text
        assert "damaged and moved aside" in response.json()["detail"].lower()
    finally:
        service._inflight.discard(sid)
    assert not queue_path.exists()
    assert (tmp_path / "sessions" / sid / f"{PENDING_INPUTS_FILENAME}.corrupt").exists()


# K11-P3-M6: a corrupt pending queue must not turn a successful cancel into a 409.
def test_cancel_succeeds_when_pending_queue_is_corrupt(tmp_path: Path, monkeypatch) -> None:
    from fastapi.testclient import TestClient
    import api_server

    service = _service(tmp_path, monkeypatch)
    monkeypatch.setattr(api_server, "_get_session_service", lambda: service)
    session = service.create_session(title="cancel corrupt queue")
    sid = session.session_id
    queue_path = tmp_path / "sessions" / sid / PENDING_INPUTS_FILENAME
    queue_path.write_text("{not json", encoding="utf-8")
    client = TestClient(api_server.app, client=("127.0.0.1", 50000))
    cancelled = []
    service._active_loops[sid] = SimpleNamespace(cancel=lambda: cancelled.append(True))
    try:
        response = client.post(f"/sessions/{sid}/cancel")
    finally:
        service._active_loops.pop(sid, None)

    assert cancelled == [True]
    assert response.status_code == 200, response.text
    assert response.json() == {"status": "cancelled"}
    assert not queue_path.exists()
    assert (tmp_path / "sessions" / sid / f"{PENDING_INPUTS_FILENAME}.corrupt").exists()


# K11-P3-L3: a staged copy left by a failed rmtree is reaped by the next store.
def test_stale_trash_copy_is_reaped_on_next_store_init(tmp_path: Path, monkeypatch) -> None:
    store = SessionStore(tmp_path / "sessions")
    session = store.create_session(Session(title="trash"))
    real_rmtree = shutil.rmtree

    def fail_staged(path, *args, **kwargs):
        if ".trash" in Path(path).parts:
            raise OSError("device busy")
        return real_rmtree(path, *args, **kwargs)

    monkeypatch.setattr(shutil, "rmtree", fail_staged)
    assert store.delete_session(session.session_id, before_destroy=lambda: None) is True
    monkeypatch.setattr(shutil, "rmtree", real_rmtree)
    trash = tmp_path / "sessions" / ".trash"
    (leftover,) = list(trash.iterdir())
    assert leftover.name.startswith(session.session_id)

    old = time.time() - 120
    os.utime(leftover, (old, old))
    SessionStore(tmp_path / "sessions")
    assert list(trash.iterdir()) == []


def test_recent_trash_copy_from_live_process_is_kept(tmp_path: Path) -> None:
    SessionStore(tmp_path / "sessions")
    trash = tmp_path / "sessions" / ".trash"
    trash.mkdir()
    staged = trash / f"abc-{os.getpid()}-deadbeef"
    staged.mkdir()
    (staged / "session.json").write_text("{}", encoding="utf-8")
    dead = trash / "def-99999999-deadbeef"
    dead.mkdir()

    SessionStore(tmp_path / "sessions")

    assert staged.exists()
    assert not dead.exists()


def test_staging_an_old_session_dir_resets_its_trash_age(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions")
    session = store.create_session(Session(title="old"))
    session_dir = tmp_path / "sessions" / session.session_id
    old = time.time() - 3600
    os.utime(session_dir, (old, old))

    def sweep_and_fail() -> None:
        SessionStore(tmp_path / "sessions")
        staged = [entry for entry in (tmp_path / "sessions" / ".trash").iterdir() if not entry.name.startswith(".")]
        assert len(staged) == 1
        raise RuntimeError("index purge failed")

    with pytest.raises(RuntimeError, match="index purge failed"):
        store.delete_session(session.session_id, before_destroy=sweep_and_fail)

    assert (session_dir / "session.json").exists()


def test_slow_purge_keeps_its_staged_session_protected(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions")
    session = store.create_session(Session(title="slow"))
    session_dir = tmp_path / "sessions" / session.session_id

    def slow_purge_and_fail() -> None:
        trash = tmp_path / "sessions" / ".trash"
        (staged,) = [entry for entry in trash.iterdir() if not entry.name.startswith(".")]
        old = time.time() - 3600
        os.utime(staged, (old, old))
        SessionStore(tmp_path / "sessions")
        assert staged.exists()
        raise RuntimeError("index purge failed")

    with pytest.raises(RuntimeError, match="index purge failed"):
        store.delete_session(session.session_id, before_destroy=slow_purge_and_fail)

    assert (session_dir / "session.json").exists()
    assert list((tmp_path / "sessions" / ".trash").iterdir()) == []


# K11-AF5: a deleted session must not be resurrected by migration or a full thread read.
def test_deleted_session_is_not_resurrected_by_migration(tmp_path: Path, monkeypatch) -> None:
    service = _service(tmp_path, monkeypatch)
    session = service.create_session(title="gone")
    sid = session.session_id
    session_dir = tmp_path / "sessions" / sid
    assert service.delete_session(sid) is True
    assert not session_dir.exists()

    assert service.store.thread_log(sid).read() == []
    assert migrate_session(session_dir, session_id=sid).migrated is False
    assert not session_dir.exists()

    with pytest.raises(OSError):
        ThreadLog(session_dir / "thread.jsonl").append("turn_start", "late", prompt="x")
    assert not session_dir.exists()

    archive = tmp_path / "archive"
    archive.mkdir()
    (archive / "messages.jsonl").write_text(
        json.dumps({"role": "user", "content": "legacy"}) + "\n", encoding="utf-8",
    )
    assert migrate_session(archive).migrated is True


# K8-L69: a successful retry resets the stream failure streak.
def test_request_retry_success_resets_failure_streak(tmp_path: Path) -> None:
    attempts = {"n": 0}

    class FakeLLM:
        def stream_chat(self, messages, **kwargs):
            attempts["n"] += 1
            if attempts["n"] == 1:
                raise ProviderStreamError(provider="p", model="m", original=RuntimeError("retry me"))
            return SimpleNamespace(content="ok")

    request = SessionRequest(
        llm=FakeLLM(),
        cancel=threading.Event(),
        should_stop=lambda: False,
        record_usage=lambda *a, **k: None,
        recover_overflow=lambda *a: None,
        timeout_seconds=lambda: 1,
        backoff=lambda streak: 0,
        max_delay=lambda: 0,
    )
    stream = SimpleNamespace(
        on_text=None, on_reasoning=None, on_waiting=None,
        emit=lambda *a: None, reset_for_retry=lambda: None,
    )

    result = request.send(
        [{"role": "user", "content": "hi"}], None, stream,
        run_dir=tmp_path, trace=None, iteration=1, current_iter=1,
    )

    assert result is not None and result[0].content == "ok"
    assert request._failure_streak == 0


# K8-L70: Principal rejects non-string subjects.
@pytest.mark.parametrize("subject", [None, 0, "", "   "])
def test_principal_rejects_non_string_or_blank_subject(subject) -> None:
    with pytest.raises(ValueError):
        Principal(subject=subject, auth_method=AuthMethod.SHARED_KEY)


# K8-L71: limit=0 with before must return no items, not the whole history.
def test_display_page_limit_zero_with_before_returns_empty(tmp_path: Path) -> None:
    log = ThreadLog(tmp_path / "thread.jsonl")
    log.append("turn_start", "t", prompt="q")
    log.append("user", "t", content="q", llm_content="q")
    items = log.read()

    page = display_page(items, before=items[-1].seq + 1, limit=0)

    assert page["items"] == []
    assert page["has_more"] is True


# K11-L3: repeated streaming flushes keep one replaceable checkpoint.
def test_streaming_checkpoints_replace_instead_of_growing_quadratically(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions")
    session = store.create_session(Session(title="checkpoint"))
    attempt = Attempt(session_id=session.session_id, prompt="write")
    store.create_attempt(attempt)
    checkpoint = ResponseCheckpoint(store, attempt, min_interval_seconds=0)

    for _ in range(50):
        checkpoint.handle_event("item.delta", {"kind": "text.delta", "delta": "x" * 100})
    checkpoint.flush()

    runtime = SessionRuntime(store.thread_log(session.session_id), session.session_id)
    assert runtime.partial_response(attempt.attempt_id) == "x" * 5000
    checkpoints = [item for item in runtime.thread.read() if item.type == "checkpoint"]
    assert len(checkpoints) == 1
    assert runtime.thread.path.stat().st_size < 12_000


def test_checkpoint_updates_never_rewrite_committed_records(tmp_path: Path) -> None:
    log = ThreadLog(tmp_path / "thread.jsonl")
    log.append("turn_start", "t1", prompt="go")
    log.append("checkpoint", "t1", content="first")
    log.append("tool_result", "t1", tool_call_id="c1", name="bash", content="ok", status="ok")
    committed = log.path.read_bytes()

    log.append("checkpoint", "t1", content="second, longer checkpoint text")
    assert log.path.read_bytes() == committed

    items = log.read()
    checkpoints = [item for item in items if item.type == "checkpoint"]
    assert len(checkpoints) == 1
    assert checkpoints[0].get("content") == "second, longer checkpoint text"
    assert [item.type for item in items] == ["turn_start", "checkpoint", "tool_result"]
    assert items[2].get("content") == "ok"

    log.append("turn_end", "t1", status="completed")
    assert not (tmp_path / "thread-checkpoints.json").exists()
    assert [item.get("content") for item in log.read() if item.type == "checkpoint"] == ["first"]


def test_corrupt_checkpoint_sidecar_falls_back_to_the_log(tmp_path: Path) -> None:
    log = ThreadLog(tmp_path / "thread.jsonl")
    log.append("checkpoint", "t1", content="first")
    log.append("checkpoint", "t1", content="second")
    (tmp_path / "thread-checkpoints.json").write_text("{not json", encoding="utf-8")

    assert [item.get("content") for item in log.read() if item.type == "checkpoint"] == ["first"]
