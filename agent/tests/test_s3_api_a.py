"""Regression tests for the S3 API-A review findings.

Covers scheduled-run PATCH/POST/playbook validation, session auto-title and
HTTP status codes, swarm SSE cursor/threadpool behavior, SPA fallback status
codes, and alpha request-id dedupe atomicity.
"""

from __future__ import annotations

import asyncio
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import api_server
from src.api import alpha_routes, scheduled_routes, swarm_routes
from src.api.spa import SPAStaticFiles
from src.config.accessor import get_env_config
from src.product.tool_policy import ToolPolicy
from src.scheduled_research.models import (
    DeliveryRecord,
    DeliveryStatus,
    JobStatus,
    ScheduledResearchJob,
)
from src.scheduled_research.store import ScheduledResearchJobStore
from src.session.events import EventBus
from src.session.models import Message
from src.session.search import SessionSearchIndex
from src.session.service import SessionService
from src.session.store import SessionStore
from src.run_store.models import RunStatus, SwarmEvent, SwarmRun
from src.run_store.store import SwarmStore
from tests.recording_helpers import seed_message


# ---------------------------------------------------------------------------
# Scheduled runs
# ---------------------------------------------------------------------------


@pytest.fixture
def scheduled_store(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> ScheduledResearchJobStore:
    isolated = ScheduledResearchJobStore(path=tmp_path / "scheduled_jobs.json")
    monkeypatch.setattr(scheduled_routes, "_scheduled_research_store", isolated)
    return isolated


@pytest.fixture
def scheduled_client(
    scheduled_store: ScheduledResearchJobStore, monkeypatch: pytest.MonkeyPatch
) -> TestClient:
    monkeypatch.delenv("API_AUTH_KEY", raising=False)
    monkeypatch.setattr(api_server, "_API_KEY", "")
    return TestClient(api_server.app, client=("127.0.0.1", 50000))


def _seed_job(store: ScheduledResearchJobStore, **overrides: object) -> ScheduledResearchJob:
    defaults: dict[str, object] = {
        "id": "job-seed",
        "prompt": "scan momentum names",
        "schedule": "60000",
        "next_run_at": 1_700_000_000_000,
        "status": JobStatus.PENDING,
        "created_at": 1_700_000_000_000,
    }
    defaults.update(overrides)
    job = ScheduledResearchJob(**defaults)  # type: ignore[arg-type]
    store.upsert(job)
    return job


def test_patch_protect_pdf_or_noop_channel_preserves_delivery_ref(
    scheduled_client: TestClient,
    scheduled_store: ScheduledResearchJobStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    job = _seed_job(
        scheduled_store,
        id="ref-job",
        delivery_channel="email",
        delivery_target="reader@example.test",
        delivery_target_ref="mail-reader",
        delivery_target_label="Reader",
        delivery_format="pdf",
    )
    monkeypatch.setattr(scheduled_routes, "_email_pdf_password_configured", lambda: True)

    protected = scheduled_client.patch(
        f"/scheduled-runs/{job.id}", json={"protect_pdf": True}
    )
    assert protected.status_code == 200, protected.text
    assert protected.json()["delivery_target_ref"] == "mail-reader"
    assert protected.json()["delivery_target_label"] == "Reader"

    noop = scheduled_client.patch(
        f"/scheduled-runs/{job.id}", json={"delivery_channel": "email"}
    )
    assert noop.status_code == 200, noop.text
    assert noop.json()["delivery_target_ref"] == "mail-reader"
    assert noop.json()["delivery_target_label"] == "Reader"


def test_playbook_create_rejects_pdf_password_config_with_422(
    scheduled_store: ScheduledResearchJobStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("API_AUTH_KEY", raising=False)
    monkeypatch.setattr(api_server, "_API_KEY", "")
    client = TestClient(
        api_server.app, client=("127.0.0.1", 50000), raise_server_exceptions=False
    )

    response = client.post(
        "/scheduled-runs/playbooks/premarket-brief",
        json={
            "id": "playbook-unsafe",
            "config": {"nested": [{"pdf_password": "do-not-save"}]},
        },
    )

    assert response.status_code == 422
    assert "do-not-save" not in response.text
    assert scheduled_store.get("playbook-unsafe") is None


def test_patch_expired_job_allows_unrelated_edit(
    scheduled_client: TestClient, scheduled_store: ScheduledResearchJobStore
) -> None:
    job = _seed_job(
        scheduled_store,
        id="expired-job",
        status=JobStatus.EXPIRED,
        end_at=1_700_000_000_000,
        next_run_at=1_700_000_001_000,
    )

    response = scheduled_client.patch(
        f"/scheduled-runs/{job.id}", json={"title": "renamed"}
    )

    assert response.status_code == 200, response.text
    assert response.json()["title"] == "renamed"


def test_post_existing_running_or_sending_job_returns_409(
    scheduled_client: TestClient, scheduled_store: ScheduledResearchJobStore
) -> None:
    running = _seed_job(scheduled_store, id="busy-run", status=JobStatus.RUNNING)
    sending = _seed_job(
        scheduled_store,
        id="busy-send",
        delivery=DeliveryRecord(status=DeliveryStatus.SENDING, session_id="s1", key="k1"),
    )

    for job in (running, sending):
        response = scheduled_client.post(
            "/scheduled-runs",
            json={"id": job.id, "prompt": "replacement", "schedule": "60000"},
        )
        assert response.status_code == 409, response.text
        stored = scheduled_store.get(job.id)
        assert stored is not None
        assert stored.prompt == job.prompt
        assert stored.status == job.status


def test_post_existing_job_preserves_runtime_fields(
    scheduled_client: TestClient, scheduled_store: ScheduledResearchJobStore
) -> None:
    _seed_job(
        scheduled_store,
        id="replace-me",
        status=JobStatus.COMPLETED,
        last_run_at=1_700_000_100_000,
        consecutive_failures=2,
        last_error="TimeoutError: provider timed out",
        failure_kind="dispatch",
        delivery=DeliveryRecord(
            status=DeliveryStatus.SENT, provider_message_id="provider-1"
        ),
        project_note_id="note_abc123",
    )

    response = scheduled_client.post(
        "/scheduled-runs",
        json={"id": "replace-me", "prompt": "new prompt", "schedule": "60000"},
    )

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["prompt"] == "new prompt"
    assert body["status"] == "pending"
    assert body["paused"] is False
    assert body["last_run_at"] == 1_700_000_100_000
    assert body["consecutive_failures"] == 0
    assert body["last_error"] is None
    assert body["failure_kind"] is None
    assert body["delivery_status"] == "sent"
    assert body["delivery_provider_message_id"] == "provider-1"
    assert body["project_note_id"] == "note_abc123"


def test_post_rearms_failed_and_paused_terminal_job(
    scheduled_client: TestClient, scheduled_store: ScheduledResearchJobStore
) -> None:
    from src.scheduled_research.executor import is_due

    failed = _seed_job(
        scheduled_store,
        id="retry-failed",
        status=JobStatus.FAILED,
        paused=True,
        next_run_at=1,
        consecutive_failures=3,
        last_error="TimeoutError: provider timed out",
        failure_kind="dispatch",
    )

    response = scheduled_client.post(
        "/scheduled-runs",
        json={"id": failed.id, "prompt": "replacement", "schedule": "60000"},
    )

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["status"] == "pending"
    assert body["paused"] is False
    assert body["consecutive_failures"] == 0
    assert body["last_error"] is None
    assert body["failure_kind"] is None
    stored = scheduled_store.get(failed.id)
    assert stored is not None
    assert stored.status == JobStatus.PENDING
    assert stored.paused is False
    assert stored.consecutive_failures == 0
    assert stored.last_error is None
    assert stored.failure_kind is None
    assert is_due(stored, stored.next_run_at) is True


# ---------------------------------------------------------------------------
# Sessions
# ---------------------------------------------------------------------------


@pytest.fixture
def session_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    index = SessionSearchIndex(tmp_path / "search.db")
    monkeypatch.setattr("src.session.service.get_shared_index", lambda: index)
    monkeypatch.setattr("src.session.search.get_shared_index", lambda: index)
    service = SessionService(
        policy=ToolPolicy.from_config(get_env_config()),
        store=SessionStore(tmp_path / "sessions"),
        event_bus=EventBus(),
        runs_dir=tmp_path / "runs",
    )
    monkeypatch.delenv("API_AUTH_KEY", raising=False)
    monkeypatch.setattr(api_server, "_API_KEY", "")
    monkeypatch.setattr(api_server, "_get_session_service", lambda: service)
    client = TestClient(api_server.app, client=("127.0.0.1", 50000))
    try:
        yield service, client
    finally:
        index.close()


def test_auto_title_uses_first_exchange_not_newest_messages(
    session_env, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, client = session_env
    captured: dict[str, str] = {}

    class FakeLLM:
        def __init__(self, *, policy):
            self.policy = policy

        def chat(self, messages, timeout):
            captured["prompt"] = messages[0]["content"]
            return SimpleNamespace(content="First exchange title")

        def close(self):
            pass

    monkeypatch.setattr("src.providers.chat.ChatLLM", FakeLLM)
    session = service.create_session(title="first question")
    seed_message(
        service.store,
        Message(session_id=session.session_id, role="user", content="first question"),
    )
    seed_message(
        service.store,
        Message(session_id=session.session_id, role="assistant", content="first answer"),
    )
    for index in range(3):
        seed_message(
            service.store,
            Message(
                session_id=session.session_id,
                role="user",
                content=f"follow up {index}",
            ),
        )
        seed_message(
            service.store,
            Message(
                session_id=session.session_id,
                role="assistant",
                content=f"follow answer {index}",
            ),
        )

    response = client.post(f"/sessions/{session.session_id}/title/auto")

    assert response.status_code == 200, response.text
    assert response.json()["status"] == "updated"
    assert "first question" in captured["prompt"]
    assert "first answer" in captured["prompt"]
    assert "follow up" not in captured["prompt"]


def test_fork_non_completed_turn_returns_409(session_env) -> None:
    service, client = session_env
    session = service.create_session(title="fork source")
    log = service.store.thread_log(session.session_id)
    log.append("turn_start", "turn-failed", prompt="prompt")
    log.append("user", "turn-failed", content="prompt", llm_content="prompt")
    log.append("assistant", "turn-failed", content="partial", phase="final")
    log.append("turn_end", "turn-failed", status="failed")

    response = client.post(
        f"/sessions/{session.session_id}/fork", json={"turn_id": "turn-failed"}
    )

    assert response.status_code == 409, response.text


def test_cancel_missing_session_returns_404(session_env) -> None:
    _, client = session_env

    response = client.post("/sessions/does-not-exist/cancel")

    assert response.status_code == 404


def test_get_messages_missing_session_returns_404(session_env) -> None:
    _, client = session_env

    response = client.get("/sessions/does-not-exist/messages")

    assert response.status_code == 404


# ---------------------------------------------------------------------------
# Swarm
# ---------------------------------------------------------------------------


@pytest.fixture
def swarm_store(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> SwarmStore:
    store = SwarmStore(base_dir=tmp_path / "runs")
    monkeypatch.delenv("API_AUTH_KEY", raising=False)
    monkeypatch.setattr(api_server, "_API_KEY", "")
    monkeypatch.setattr(swarm_routes, "_get_swarm_store", lambda: store)
    return store


def _swarm_client() -> TestClient:
    return TestClient(api_server.app, client=("127.0.0.1", 50000))


def test_swarm_sse_uses_line_index_cursor_across_blank_lines(
    swarm_store: SwarmStore,
) -> None:
    run = SwarmRun(
        id="run-blank-lines",
        preset_name="contract-test",
        status=RunStatus.completed,
        created_at="2026-07-16T00:00:00+00:00",
        completed_at="2026-07-16T00:00:01+00:00",
        tasks=[],
    )
    swarm_store.create_run(run)
    events_file = swarm_store.run_dir(run.id) / "events.jsonl"
    first = SwarmEvent(type="step_1", timestamp="2026-07-16T00:00:01+00:00")
    second = SwarmEvent(type="step_2", timestamp="2026-07-16T00:00:02+00:00")
    events_file.write_text(
        first.model_dump_json() + "\n\n" + second.model_dump_json() + "\n",
        encoding="utf-8",
    )

    response = _swarm_client().get(f"/swarm/runs/{run.id}/events")

    assert response.status_code == 200
    assert "id: 1\nevent: step_1" in response.text
    assert "id: 3\nevent: step_2" in response.text
    assert "id: 2\nevent: step_2" not in response.text

    resumed = _swarm_client().get(
        f"/swarm/runs/{run.id}/events", headers={"Last-Event-ID": "1"}
    )
    assert "id: 3\nevent: step_2" in resumed.text
    assert "event: step_1" not in resumed.text


def test_swarm_run_store_calls_run_off_the_event_loop(
    swarm_store: SwarmStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    run = SwarmRun(
        id="run-threadpool",
        preset_name="contract-test",
        status=RunStatus.completed,
        created_at="2026-07-16T00:00:00+00:00",
        completed_at="2026-07-16T00:00:01+00:00",
        tasks=[],
    )
    swarm_store.create_run(run)
    seen: dict[str, int] = {}
    original_list = swarm_store.list_runs
    original_load = swarm_store.load_run

    def list_runs(limit: int = 50):
        seen["list"] = threading.get_ident()
        return original_list(limit=limit)

    def load_run(run_id: str):
        seen["load"] = threading.get_ident()
        return original_load(run_id)

    monkeypatch.setattr(swarm_store, "list_runs", list_runs)
    monkeypatch.setattr(swarm_store, "load_run", load_run)

    async def scenario() -> int:
        loop_thread = threading.get_ident()
        transport = httpx.ASGITransport(app=api_server.app)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://127.0.0.1:8899"
        ) as client:
            listed = await client.get("/swarm/runs")
            assert listed.status_code == 200
            detail = await client.get(f"/swarm/runs/{run.id}")
            assert detail.status_code == 200
            events = await client.get(f"/swarm/runs/{run.id}/events")
            assert events.status_code == 200
        return loop_thread

    loop_thread = asyncio.run(scenario())

    assert seen["list"] != loop_thread
    assert seen["load"] != loop_thread


# ---------------------------------------------------------------------------
# SPA fallback
# ---------------------------------------------------------------------------


def test_spa_fallback_returns_404_for_api_and_missing_assets(tmp_path: Path) -> None:
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<div>SPA</div>", encoding="utf-8")
    (dist / "assets" / "app.js").write_text("console.log('ok')", encoding="utf-8")
    app = FastAPI()
    app.mount("/", SPAStaticFiles(directory=str(dist), html=True), name="frontend")
    client = TestClient(app)

    assert client.get("/runs/abc").status_code == 200
    dotted = client.get("/runs/release-1.2")
    assert dotted.status_code == 200
    assert "<div>SPA</div>" in dotted.text
    assert client.get("/assets/app.js").status_code == 200
    assert client.get("/assets/missing.js").status_code == 404
    assert client.get("/api/unknown").status_code == 404
    assert client.get("/missing.png").status_code == 404


# ---------------------------------------------------------------------------
# Alpha request-id dedupe
# ---------------------------------------------------------------------------


def test_alpha_compare_request_id_dedupe_is_atomic(monkeypatch: pytest.MonkeyPatch) -> None:
    alpha_routes.ALPHA_COMPARE_JOBS.clear()
    request_id = "a" * 32
    body = {
        "request_id": request_id,
        "alpha_ids": ["alpha101_1", "alpha101_2"],
        "universe": "sp500",
        "period": "2024-2025",
        "sort": "ir",
    }
    validated = alpha_routes.CompareRequest(**body).model_dump()
    existing_job = {
        "job_id": request_id,
        "status": "running",
        "_request": validated,
        "progress": {"n_done": 0, "n_total": 2, "current_alpha_id": None},
        "result": None,
        "error": None,
    }

    def fake_prune() -> None:
        alpha_routes.ALPHA_COMPARE_JOBS[request_id] = existing_job

    monkeypatch.setattr(alpha_routes, "_prune_old_jobs", fake_prune)
    monkeypatch.setattr(alpha_routes, "_run_compare_blocking", lambda *a, **k: None)
    try:
        response = _swarm_client().post("/alpha/compare", json=body)
        assert response.status_code == 202, response.text
        assert response.json()["job_id"] == request_id
        assert alpha_routes.ALPHA_COMPARE_JOBS[request_id] is existing_job
        assert alpha_routes.ALPHA_COMPARE_JOBS[request_id]["status"] == "running"

        changed = _swarm_client().post(
            "/alpha/compare", json={**body, "period": "2023-2025"}
        )
        assert changed.status_code == 409
    finally:
        alpha_routes.ALPHA_COMPARE_JOBS.clear()


def test_alpha_bench_request_id_dedupe_is_atomic(monkeypatch: pytest.MonkeyPatch) -> None:
    alpha_routes.ALPHA_BENCH_JOBS.clear()
    request_id = "b" * 32
    body = {
        "request_id": request_id,
        "zoo": "alpha101",
        "alpha_id": "alpha101_001",
        "universe": "sp500",
        "period": "2024-2025",
        "top": 20,
    }
    validated = alpha_routes.BenchRequest(**body).model_dump()
    existing_job = {
        "job_id": request_id,
        "status": "running",
        "_request": validated,
        "progress": {"n_done": 0, "n_total": 1, "current_alpha_id": None},
        "result": None,
        "error": None,
    }

    class FakeRegistry:
        def get(self, alpha_id: str):
            return SimpleNamespace(zoo="alpha101")

        def list(self, zoo: str | None = None):
            return []

    def fake_prune() -> None:
        alpha_routes.ALPHA_BENCH_JOBS[request_id] = existing_job

    monkeypatch.setattr(alpha_routes, "_prune_old_jobs", fake_prune)
    monkeypatch.setattr(alpha_routes, "_run_bench_blocking", lambda *a, **k: None)
    monkeypatch.setattr("src.factors.registry.get_default_registry", lambda: FakeRegistry())
    try:
        response = _swarm_client().post("/alpha/bench", json=body)
        assert response.status_code == 202, response.text
        assert response.json()["job_id"] == request_id
        assert alpha_routes.ALPHA_BENCH_JOBS[request_id] is existing_job
        assert alpha_routes.ALPHA_BENCH_JOBS[request_id]["status"] == "running"

        changed = _swarm_client().post(
            "/alpha/bench", json={**body, "period": "2023-2025"}
        )
        assert changed.status_code == 409
    finally:
        alpha_routes.ALPHA_BENCH_JOBS.clear()
