"""Regression tests for the S3 projects store and decay fixes."""

from __future__ import annotations

import json
import sqlite3
from dataclasses import replace
from pathlib import Path

import pytest

from src.config.accessor import get_env_config
from src.projects import ProjectRefused, ProjectStore
from src.projects.index import ProjectIndex
from src.projects.sdm_models import BenchResult
from src.tools.path_utils import FileRoots
from src.tools.project_tool import ProjectTool, ProjectWriteTool


@pytest.fixture()
def store(tmp_path: Path):
    s = ProjectStore(tmp_path / "projects")
    yield s
    s.close()


def _write_tool(store: ProjectStore, *, source: str = "agent") -> ProjectWriteTool:
    return ProjectWriteTool(roots=FileRoots.from_config(get_env_config().api), store=store, source=source)


def _record_benches(store: ProjectStore, idea_id: str, values: list[float]) -> None:
    for day, value in enumerate(values, start=1):
        store.record_bench(BenchResult(
            artifact_id=idea_id,
            bench_type="initial" if day == 1 else "periodic",
            ic_mean=value,
            created_at=f"2026-01-{day:02d}T00:00:00",
        ))


def _decaying_factor(store: ProjectStore, *, source: str = "agent"):
    project = store.create_project("decay", "Does the factor decay?")
    idea = store.create_idea(project.project_id, kind="factor", title="decay_factor",
                             universe="CSI300", lifecycle="active", source=source)
    return idea


# -- H2: failed index rebuild keeps the old index and stale marker -----------------


def test_a_failed_index_rebuild_keeps_the_old_index_and_stale_marker(store, monkeypatch):
    project = store.create_project("NVDA research", "Is NVDA's margin durable?")
    idea = store.create_idea(project.project_id, kind="factor", title="Momentum", universe="CSI300")
    assert [row["idea_id"] for row in store.search("ideas")] == [idea.idea_id]
    (store.root / "index.stale").touch()

    def fail(*_args, **_kwargs):
        raise sqlite3.OperationalError("database is locked")

    with monkeypatch.context() as patch:
        patch.setattr(ProjectIndex, "put_idea", fail)
        assert [row["idea_id"] for row in store.search("ideas")] == [idea.idea_id]
    assert (store.root / "index.stale").exists()
    assert [row["idea_id"] for row in store.index.search("ideas")] == [idea.idea_id]

    store.close()
    reopened = ProjectStore(store.root)
    try:
        assert not (store.root / "index.stale").exists()
        assert [row["idea_id"] for row in reopened.search("ideas")] == [idea.idea_id]
    finally:
        reopened.close()


def test_a_failed_manual_rebuild_marks_the_index_stale(store, monkeypatch):
    project = store.create_project("NVDA research", "Is NVDA's margin durable?")
    idea = store.create_idea(project.project_id, kind="factor", title="Momentum", universe="CSI300")

    def fail(*_args, **_kwargs):
        raise sqlite3.OperationalError("database is locked")

    with monkeypatch.context() as patch:
        patch.setattr(ProjectIndex, "put_idea", fail)
        with pytest.raises(sqlite3.OperationalError):
            store.rebuild_index()
    assert (store.root / "index.stale").exists()
    assert [row["idea_id"] for row in store.index.search("ideas")] == [idea.idea_id]


# -- K12-H2 + M17: check and scan share the window and the absolute baseline -------


def test_check_and_scan_agree_on_twenty_benches(store):
    idea = _decaying_factor(store)
    _record_benches(store, idea.idea_id,
                    [0.10] * 5 + [0.05] * 5 + [0.03, 0.03, 0.025, 0.025, 0.025] + [0.02] * 5)

    check = json.loads(ProjectTool(store=store).execute(action="decay_check", id=idea.idea_id))
    scan = json.loads(_write_tool(store).execute(action="scan", dry_run=True))

    [entry] = scan["ideas"]
    assert check["signal"] == entry["signal"] == "critical"
    assert check["metrics"] == entry["metrics"]
    assert check["metrics"]["baseline_ic_mean"] == pytest.approx(0.1)
    assert check["metrics"]["rolling_ic_mean"] == pytest.approx(0.02)
    assert check["metrics"]["ic_ratio"] == pytest.approx(0.2)


def test_baseline_is_the_oldest_benches_of_the_full_history(store):
    idea = _decaying_factor(store)
    _record_benches(store, idea.idea_id, [0.10] * 5 + [0.05] * 15 + [0.02] * 5)

    check = json.loads(ProjectTool(store=store).execute(action="decay_check", id=idea.idea_id))
    scan = json.loads(_write_tool(store).execute(action="scan"))

    [entry] = scan["ideas"]
    assert check["metrics"] == entry["metrics"]
    assert check["metrics"]["baseline_ic_mean"] == pytest.approx(0.1)
    assert check["metrics"]["rolling_ic_mean"] == pytest.approx(0.02)
    detail = json.loads(store.decay_history(idea.idea_id)[0].detail)
    assert detail["baseline_ic_mean"] == pytest.approx(0.1)
    assert detail["baseline_window"] == 5


# -- M18: a user scan passes source="user" -----------------------------------------


def test_a_user_scan_applies_a_user_owned_idea_transition(store):
    idea = _decaying_factor(store, source="user")
    _record_benches(store, idea.idea_id, [0.10] * 5 + [0.02] * 5)
    tool = _write_tool(store, source="user")

    for _ in range(3):
        reply = json.loads(tool.execute(action="scan"))
        assert reply["status"] == "ok"

    assert store.get_idea(idea.idea_id).lifecycle == "monitoring"


# -- M22: replace_idea re-reads the record under the lock --------------------------


def test_replace_idea_uses_the_fresh_record_under_the_lock(store, monkeypatch):
    project = store.create_project("NVDA research", "Is NVDA's margin durable?")
    idea = store.create_idea(project.project_id, kind="factor", title="Mine", universe="U", source="user")
    stale = replace(idea, source="agent")
    real_get_idea = store.get_idea
    calls = {"n": 0}

    def stale_first(idea_id):
        calls["n"] += 1
        return stale if calls["n"] == 1 else real_get_idea(idea_id)

    monkeypatch.setattr(store, "get_idea", stale_first)
    with pytest.raises(ProjectRefused):
        store.replace_idea(replace(idea, title="AgentRenamed"), source="agent")
    assert real_get_idea(idea.idea_id).title == "Mine"


def test_replace_idea_checks_the_validation_transition_against_the_fresh_record(store, monkeypatch):
    project = store.create_project("NVDA research", "Is NVDA's margin durable?")
    idea = store.create_idea(project.project_id, kind="factor", title="Mine", universe="U")
    stale = replace(idea, validation_status="validated")
    real_get_idea = store.get_idea
    calls = {"n": 0}

    def stale_first(idea_id):
        calls["n"] += 1
        return stale if calls["n"] == 1 else real_get_idea(idea_id)

    monkeypatch.setattr(store, "get_idea", stale_first)
    with pytest.raises(ValueError, match="VALIDATED first"):
        store.replace_idea(replace(idea, validation_status="approved"), source="agent")
    assert real_get_idea(idea.idea_id).validation_status == "unvalidated"


# -- KOVA-12 P3: rebuild replaces rows on the live connection, never swaps the file


def test_rebuild_index_keeps_live_connection_open_and_visible_to_other_processes(store):
    project = store.create_project("NVDA research", "Is NVDA's margin durable?")
    idea = store.create_idea(project.project_id, kind="factor", title="Momentum", universe="CSI300")
    live_index = store.index
    second_connection = ProjectIndex(store.root / "index.db")
    try:
        counts = store.rebuild_index()

        assert counts == {"projects": 1, "ideas": 1, "notes": 0, "edges": 0}
        assert store.index is live_index
        assert [row["idea_id"] for row in live_index.search("ideas")] == [idea.idea_id]

        created = store.create_project("Second", "Visible to the second process?")
        projects = second_connection.search("projects", limit=50)
        assert created.project_id in {row["project_id"] for row in projects}
    finally:
        second_connection.close()


def test_rebuild_index_heals_drifted_live_schema(store):
    project = store.create_project("NVDA research", "Is NVDA's margin durable?")
    idea = store.create_idea(project.project_id, kind="factor", title="Momentum", universe="CSI300")
    with sqlite3.connect(store.root / "index.db") as conn:
        conn.execute("ALTER TABLE projects ADD COLUMN drifted TEXT")
    (store.root / "index.stale").touch()
    store.close()

    reopened = ProjectStore(store.root)
    try:
        assert not (store.root / "index.stale").exists()
        assert [row["project_id"] for row in reopened.search("projects")] == [project.project_id]
        assert [row["idea_id"] for row in reopened.search("ideas")] == [idea.idea_id]
        with sqlite3.connect(store.root / "index.db") as conn:
            columns = [row[1] for row in conn.execute("PRAGMA table_info(projects)")]
        assert columns == ["project_id", "name", "question", "status", "updated_at"]
    finally:
        reopened.close()
