"""Regression tests for S3 product review findings."""

from __future__ import annotations

import copy
import json
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from src.agent.runtime import AgentRuntime
from src.agent.tools import BaseTool, ToolRegistry
from src.config.accessor import get_env_config, reset_env_config
from src.config.limits import TOOL_RESULT_LIMIT
from src.product.context import ContextBuilder
from src.product.identity.constraints import ResolutionContext
from src.product.identity.ledger import IdentityLedger
from src.product.identity.normalize import (
    _infer_currency,
    _infer_instrument_type,
    _infer_venue,
    _pair_type,
    _scan_symbols,
)
from src.product.pacing import TurnPacing
from src.product.resources.skills import SkillsLoader, split_sections
from src.product.result_artifacts import deliver_tool_result, persist_calculation_result
from src.product.tool_loading import DeferredToolRegistry
from src.product.tool_policy import ToolPolicy, _relative_path, check_bash_command
from src.tools.bash_tool import BashTool
from src.tools.load_skill_tool import LoadSkillTool
from src.tools.path_utils import FileRoots
from src.tools.read_file_tool import ReadFileTool
from tests.recording_helpers import recorder_at, run_recorded_tools

AGENT_DIR = Path(__file__).resolve().parents[1]


def _write_skill(directory: Path, name: str, body: str = "Body") -> None:
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "SKILL.md").write_text(
        f"---\nname: {name}\ndescription: {name}\n---\n{body}",
        encoding="utf-8",
    )


def _registry_with_reader() -> ToolRegistry:
    registry = ToolRegistry(policy=ToolPolicy.from_config(get_env_config()))
    registry.register(ReadFileTool(roots=FileRoots.from_config(get_env_config().api)))
    return registry


class _NamedTool(BaseTool):
    description = "Named test tool."
    parameters = {"type": "object", "properties": {}}

    def __init__(self, name: str) -> None:
        self.name = name

    def execute(self, **kwargs: object) -> str:
        return json.dumps({"status": "ok"})


class _ProbeTool(BaseTool):
    name = "probe"
    description = "Probe deterministic tool."
    parameters = {"type": "object", "properties": {"x": {"type": "integer"}}}
    deterministic = True
    repeatable = True
    is_readonly = True

    def __init__(self) -> None:
        self.calls: list[int] = []

    def execute(self, x: int = 0, **kwargs: object) -> str:
        self.calls.append(x)
        return json.dumps({"status": "ok", "x": x})


# ---------------------------------------------------------------------------
# H5 / K12-low: SkillsLoader path traversal
# ---------------------------------------------------------------------------


def test_get_content_rejects_traversal_and_absolute_paths(tmp_path: Path) -> None:
    bundled = tmp_path / "bundled"
    bundled.mkdir()
    user = tmp_path / "user"
    user.mkdir()
    outside = tmp_path / "outside"
    _write_skill(outside, "outside", "SECRET BODY")
    loader = SkillsLoader(skills_dir=bundled, user_skills_dir=user)

    for name in ("../outside", str(outside), "nested/../../outside"):
        content = loader.get_content(name)
        assert content.startswith("Error:"), name
        assert "SECRET BODY" not in content

    assert loader.skills == []
    assert loader.get_resources("../outside") is None


def test_get_content_loads_valid_user_skill_with_skill_name(tmp_path: Path) -> None:
    bundled = tmp_path / "bundled"
    bundled.mkdir()
    user = tmp_path / "user"
    user.mkdir()
    _write_skill(user / "fresh", "fresh", "Fresh body")
    loader = SkillsLoader(skills_dir=bundled, user_skills_dir=user)

    content = loader.get_content("fresh")
    assert content == '<skill name="fresh">\nFresh body\n</skill>'
    assert [skill.name for skill in loader.skills] == ["fresh"]
    assert loader.get_content("fresh") == content
    assert len(loader.skills) == 1

    _write_skill(user / "slug", "RealName", "Named body")
    assert loader.get_content("slug") == '<skill name="RealName">\nNamed body\n</skill>'


def test_load_skill_tool_rejects_traversal_without_allowlist(tmp_path: Path) -> None:
    bundled = tmp_path / "bundled"
    bundled.mkdir()
    user = tmp_path / "user"
    user.mkdir()
    _write_skill(tmp_path / "outside", "outside", "SECRET BODY")
    loader = SkillsLoader(skills_dir=bundled, user_skills_dir=user)
    tool = LoadSkillTool(loader)

    payload = json.loads(tool.execute(name="../outside"))

    assert payload["status"] == "error"
    assert "SECRET BODY" not in payload["content"]


# ---------------------------------------------------------------------------
# M75: malformed skill frontmatter types
# ---------------------------------------------------------------------------


def test_malformed_frontmatter_types_do_not_crash(tmp_path: Path) -> None:
    bundled = tmp_path / "bundled"
    user = tmp_path / "user"
    user.mkdir()
    bad_desc = bundled / "bad-desc"
    bad_desc.mkdir(parents=True)
    (bad_desc / "SKILL.md").write_text(
        "---\nname: bad-desc\ndescription: [a, b]\ncategory: [strategy]\n---\nBody",
        encoding="utf-8",
    )
    bad_name = bundled / "bad-name"
    bad_name.mkdir()
    (bad_name / "SKILL.md").write_text(
        "---\nname: [x, y]\ndescription: ok\ncategory: strategy\n---\nBody",
        encoding="utf-8",
    )

    loader = SkillsLoader(skills_dir=bundled, user_skills_dir=user)

    names = {skill.name for skill in loader.skills}
    assert "bad-desc" in names
    assert "bad-name" not in names
    skill = next(skill for skill in loader.skills if skill.name == "bad-desc")
    assert skill.description == ""
    assert skill.category == "other"
    assert "bad-desc" in loader.get_descriptions()


# ---------------------------------------------------------------------------
# L53: heading regex closing hashes
# ---------------------------------------------------------------------------


def test_heading_regex_requires_whitespace_before_closing_hashes() -> None:
    sections = split_sections("# C#\nbody\n## Title ##\nmore\n### Title#\n")

    assert [section.title for section in sections] == ["C#", "Title", "Title#"]


# ---------------------------------------------------------------------------
# L54: USER_SKILLS_DIR honors VIBE_TRADING_HOME
# ---------------------------------------------------------------------------


def test_user_skills_dir_honors_vibe_trading_home(tmp_path: Path) -> None:
    root = tmp_path / "custom-home"
    env = dict(os.environ, VIBE_TRADING_HOME=str(root))
    proc = subprocess.run(
        [
            sys.executable,
            "-c",
            "from src.product.resources.skills import USER_SKILLS_DIR; print(USER_SKILLS_DIR)",
        ],
        cwd=AGENT_DIR,
        env=env,
        capture_output=True,
        text=True,
        check=True,
    )

    assert proc.stdout.strip() == str(root / "skills" / "user")


# ---------------------------------------------------------------------------
# M69: canonical symbol scanning excludes URLs, domains and filenames
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("https://example.us/path", set()),
        ("open file 123456.sh", set()),
        ("visit example.us", set()),
        ("https://EXAMPLE.US/path", set()),
        ("www.EXAMPLE.US", set()),
        ("user@EXAMPLE.US", set()),
        ("EXAMPLE.US:8080", set()),
        ("/tmp/foo.us", set()),
        ("dir/file.us", set()),
        ("AAPL.US", {"AAPL.US"}),
        ("600519.SH", {"600519.SH"}),
        ("Compare TD.TO with PNG.V", {"TD.TO", "PNG.V"}),
        ("use GBP/USD spot", {"GBPUSD=X"}),
        ("quote ^SPX", {"^SPX"}),
        ("分析港股 HK.06693 的走势", {"06693.HK"}),
        (
            "https://www.boerse-frankfurt.de/etf and finanzen.de, 1COV.DE rose",
            {"1COV.DE"},
        ),
    ],
)
def test_scan_symbols_excludes_urls_domains_and_filenames(
    text: str, expected: set[str]
) -> None:
    assert _scan_symbols(text) == expected


# ---------------------------------------------------------------------------
# M70: hyphenated tickers are not forex pairs
# ---------------------------------------------------------------------------


def test_pair_type_checks_exchange_suffix_before_hyphen() -> None:
    assert _pair_type("BRK-B.US") is None
    assert _infer_instrument_type("BRK-B.US") == "listed_security"
    assert _infer_venue("BRK-B.US") == "us"
    assert _infer_currency("BRK-B.US") == "USD"
    assert _pair_type("BTC-USD") == "crypto"
    assert _pair_type("EUR-USD") == "forex"


# ---------------------------------------------------------------------------
# M71: deliver_tool_result validates run_dir even when bash is registered
# ---------------------------------------------------------------------------


def test_deliver_tool_result_validates_run_dir_with_bash_registered(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    monkeypatch.setenv("VIBE_TRADING_ALLOWED_RUN_ROOTS", str(allowed))
    registry = _registry_with_reader()
    registry.register(BashTool(sandbox=registry.policy.sandbox))
    raw = json.dumps({"status": "ok", "data": [{"i": i} for i in range(2000)]})

    result = deliver_tool_result(raw, outside, registry)

    assert "TRUNCATED:" in result
    assert not (outside / "tool-results").exists()


# ---------------------------------------------------------------------------
# L50: persist_calculation_result bounds its receipt
# ---------------------------------------------------------------------------


def test_persist_calculation_result_receipt_is_bounded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("VIBE_TRADING_ALLOWED_RUN_ROOTS", str(tmp_path))
    roots = FileRoots.from_config(get_env_config().api)
    payload = {"k" * 20_000: 1}

    response = persist_calculation_result(json.dumps(payload), tmp_path, roots=roots)

    assert len(response) <= TOOL_RESULT_LIMIT


# ---------------------------------------------------------------------------
# M72: successful data result requires a success status
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("content", "expected"),
    [
        ('{"status":"error","error":"boom"}', False),
        ('{"status":"failed"}', False),
        ('{"ok":false}', False),
        ('{"success":false}', False),
        ('{"status":"error","ok":true}', False),
        ('["not","a","dict"]', False),
        ("not json", False),
        ('{"status":"ok","data":1}', True),
        ('{"ok":true,"data":1}', True),
        ('{"success":true}', True),
    ],
)
def test_has_successful_data_result_requires_success_status(
    content: str, expected: bool
) -> None:
    messages = [{"role": "tool", "name": "get_market_data", "content": content}]

    assert TurnPacing._has_successful_data_result(messages) is expected


# ---------------------------------------------------------------------------
# L49: pending-write directive is injected once
# ---------------------------------------------------------------------------


def test_write_directives_injects_pending_write_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("src.product.pacing._wrap_up_nudge_remaining", lambda: 1)
    messages: list[dict] = []
    conversation = SimpleNamespace(
        inject=lambda target, content: target.append({"role": "user", "content": content})
    )
    pacing = TurnPacing(conversation, "test", None, max_iterations=3, goals=SimpleNamespace())
    state = SimpleNamespace(
        iteration=2,
        current_iter=2,
        user_message="update plan.md",
        run_started_wall=0.0,
        trace=SimpleNamespace(write=lambda event: None),
        view=SimpleNamespace(messages=messages),
    )
    writes = SimpleNamespace(pending=lambda message, wall: "WRITE plan.md")

    pacing.write_directives(state, writes)

    assert sum("WRITE plan.md" in message["content"] for message in messages) == 1


# ---------------------------------------------------------------------------
# M73: tool results follow provider call order
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("repeatable", [True, False], ids=["cached", "skipped"])
def test_tool_results_follow_provider_call_order(
    tmp_path: Path, repeatable: bool
) -> None:
    tool = _ProbeTool()
    tool.repeatable = repeatable
    registry = ToolRegistry(policy=ToolPolicy.from_config(get_env_config()))
    registry.register(tool)
    agent = AgentRuntime(registry=registry, llm=SimpleNamespace(), max_iterations=3)
    agent.memory.run_dir = str(tmp_path)
    trace = recorder_at(tmp_path)
    seed_messages: list[dict] = []
    run_recorded_tools(
        agent,
        [SimpleNamespace(id="seed", name="probe", arguments={"x": 1})],
        ContextBuilder,
        seed_messages,
        trace,
        1,
    )
    messages: list[dict] = []
    calls = [
        SimpleNamespace(id="c1", name="probe", arguments={"x": 2}),
        SimpleNamespace(id="c2", name="probe", arguments={"x": 1}),
    ]

    run_recorded_tools(agent, calls, ContextBuilder, messages, trace, 2)
    trace.close()

    assert tool.calls == [1, 2]
    assert [
        message["tool_call_id"]
        for message in messages
        if message.get("role") == "tool"
    ] == ["c1", "c2"]


# ---------------------------------------------------------------------------
# M74: Windows absolute and UNC paths are not relative
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "token",
    [
        r"C:\Windows\System32\cmd.exe",
        r"C:script.py",
        r"\\server\share\script.py",
        "//server/share/script.py",
        "/etc/passwd",
        "~/script.py",
        "../script.py",
        r"..\script.py",
    ],
)
def test_relative_path_rejects_absolute_and_traversal(token: str) -> None:
    assert _relative_path(token) is False


@pytest.mark.parametrize("token", ["script.py", "sub/script.py", r"sub\script.py"])
def test_relative_path_accepts_relative_scripts(token: str) -> None:
    assert _relative_path(token) is True


def test_python_only_bash_rejects_windows_absolute_script() -> None:
    for command in ('python "C:\\Windows\\evil.py"', "python C:/Windows/evil.py"):
        _, reason = check_bash_command(command)
        assert reason is not None, command


# ---------------------------------------------------------------------------
# K12-low: denied tools are not advertised or exposed
# ---------------------------------------------------------------------------


def test_denied_tools_are_filtered_from_catalog_and_expose(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("VIBE_TRADING_DENY_TOOL_PREFIXES", "secret_")
    reset_env_config()
    source = ToolRegistry(policy=ToolPolicy.from_config(get_env_config()))
    source.register(_NamedTool("secret_tool"))
    source.register(_NamedTool("public_tool"))
    deferred = DeferredToolRegistry(source)

    catalog = deferred.catalog(None)
    assert "secret_tool" not in catalog
    assert "public_tool" in catalog
    assert deferred.search("secret") == []

    rejected = deferred.expose(["secret_tool"])
    assert rejected["status"] == "error"
    assert "secret_tool" not in deferred.exposed_names()

    assert deferred.expose(["public_tool"])["status"] == "ok"
    assert "public_tool" in deferred.exposed_names()
    assert all(
        definition["function"]["name"] != "secret_tool"
        for definition in deferred.request_definitions()
    )

    deferred.restore_exposure(["secret_tool", "public_tool"])
    assert "secret_tool" not in deferred.exposed_names()
    assert "public_tool" in deferred.exposed_names()


# ---------------------------------------------------------------------------
# L47: constraint subject matching uses token boundaries
# ---------------------------------------------------------------------------


def test_constraint_subject_matching_uses_token_boundaries() -> None:
    us_context = ResolutionContext.from_messages("只看美股AAPL")
    assert us_context.constraints_for("AAPL")
    assert us_context.constraints_for("A") == ()
    assert us_context.constraints_for("AAP") == ()

    cn_context = ResolutionContext.from_messages("只看A股恒瑞医药")
    assert cn_context.constraints_for("恒瑞医药")
    assert cn_context.constraints_for("A") == ()


# ---------------------------------------------------------------------------
# L48: 非 in 非常 is not negation
# ---------------------------------------------------------------------------


def test_negation_does_not_treat_fei_in_feichang_as_negation() -> None:
    assert {c.value for c in ResolutionContext.from_messages("非常看好美股").constraints} == {"us"}
    assert {c.value for c in ResolutionContext.from_messages("非农数据利好美股").constraints} == {"us"}
    assert ResolutionContext.from_messages("非美股").constraints == ()
    assert ResolutionContext.from_messages("不要看港股恒瑞医药").constraints == ()


# ---------------------------------------------------------------------------
# L51: ledger restore validates field types
# ---------------------------------------------------------------------------


def test_restore_state_rejects_malformed_field_types(tmp_path: Path) -> None:
    first = IdentityLedger(run_dir=tmp_path / "a", user_message="Quote AAPL.US")
    base = first.export_state()
    malformed = [
        ("symbol", 123),
        ("venue", 5),
        ("instrument_type", []),
        ("currency", {}),
        ("source_tool_call_id", 7),
        ("source", "user_message"),
        ("source", [1]),
        ("candidates", {"x": 1}),
        ("candidates", ["x"]),
        ("resolution_constraints", "x"),
        ("version", "1"),
        ("updated_at", 123),
    ]
    for field, value in malformed:
        tampered = copy.deepcopy(base)
        tampered["records"][0][field] = value
        restored = IdentityLedger(
            run_dir=tmp_path / "b", user_message="x", restored_state=tampered
        )
        assert restored.authorized_symbols == set(), field

    tampered = copy.deepcopy(base)
    tampered["identity_required"] = "false"
    restored = IdentityLedger(
        run_dir=tmp_path / "c", user_message="x", restored_state=tampered
    )
    assert restored._identity_required is False


# ---------------------------------------------------------------------------
# L52: exchange-prefixed spellings are scanned and guarded
# ---------------------------------------------------------------------------


def test_scan_symbols_detects_exchange_prefix_without_dot() -> None:
    assert _scan_symbols("分析 SH600519") == {"600519.SH"}
    assert _scan_symbols("SZ000001") == {"000001.SZ"}
    assert _scan_symbols("BJ430047") == {"430047.BJ"}


def test_conflict_guard_normalizes_exchange_prefix(tmp_path: Path) -> None:
    ledger = IdentityLedger(run_dir=tmp_path, user_message="分析 SH600519")
    ledger.ingest_tool_result(
        tool_name="search_symbol",
        arguments={"query": "SH600519"},
        result=json.dumps(
            {
                "ok": True,
                "data": {
                    "query": "SH600519",
                    "candidates": [
                        {"symbol": "600519.SZ", "market": "cn", "source": "eastmoney"}
                    ],
                    "sources": {"eastmoney": "ok"},
                },
            }
        ),
        call_id="r1",
        success=True,
    )

    assert ledger.identity_status == "conflicting"
