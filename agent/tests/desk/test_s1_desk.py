"""Regression tests for S1 Desk review fixes."""

import json
from dataclasses import replace
from datetime import datetime, timezone
from decimal import Decimal
from time import monotonic

import pytest

from src.config.accessor import get_env_config
from src.desk.contracts import EvidenceKind, EvidenceRecord
from src.desk.markdown import verify_markdown
from src.product.tool_policy import ToolPolicy

_WHEN = datetime(2026, 10, 6, tzinfo=timezone.utc)


def _row(key, value, **kwargs):
    defaults = {
        "evidence_id": key, "kind": EvidenceKind.OBSERVATION, "subject": "NVDA.US",
        "source": "get_market_data", "locator": "tool:get_market_data", "value": value,
        "retrieved_at": _WHEN, "content_hash": "", "currency": "USD", "visibility": {"lead"},
    }
    return EvidenceRecord(**(defaults | kwargs))


def _daily_page():
    return {
        "NVDA.US": [{"trade_date": "2026-10-05", "close": "100"}, {"trade_date": "2026-10-06", "close": "105"}],
        "_paging": {"complete": True, "offset": 0},
        "_provenance": {"NVDA.US": {"quote_currency": "USD", "source": "fixture", "adjustment": "raw"}},
    }


def _run_script(tmp_path, code):
    from src.desk.script_execution import LegacyPythonTool

    work = tmp_path / "run/nodes/worker"
    work.mkdir(parents=True, exist_ok=True)
    (work / "compute.py").write_text(code)
    policy = replace(ToolPolicy.from_config(get_env_config()), shell_tools_enabled=True)
    result = json.loads(LegacyPythonTool(work, policy, monotonic() + 60, 1024).execute(command="python compute.py"))
    return work, result


def test_script_output_does_not_follow_sandbox_symlinks(tmp_path):
    secret = tmp_path / "host-secret.txt"
    secret.write_text("HOST-SECRET-CONTENT")
    code = f'''import os, sys
os.unlink(".stdout")
os.symlink({str(secret)!r}, ".stdout")
os.unlink(".stderr")
os.symlink({str(secret)!r}, ".stderr")
print("script-stdout")
print("script-stderr", file=sys.stderr)
'''
    _, result = _run_script(tmp_path, code)
    assert result["status"] == "ok", result
    assert "script-stdout" in result["stdout"]
    assert "HOST-SECRET-CONTENT" not in result["stdout"]
    assert "script-stderr" in result["stderr"]
    assert "HOST-SECRET-CONTENT" not in result["stderr"]


def test_script_audit_hook_blocks_spawn_and_forkpty(tmp_path):
    code = '''import json, os, sys
checks = {}
try:
    os.spawnvp(os.P_WAIT, sys.executable, [sys.executable, "-c", "pass"])
    checks["spawn"] = False
except (PermissionError, OSError):
    checks["spawn"] = True
try:
    pid, fd = os.forkpty()
except (PermissionError, OSError):
    checks["forkpty"] = True
else:
    if pid == 0:
        os._exit(0)
    os.close(fd)
    os.waitpid(pid, 0)
    checks["forkpty"] = False
open("checks.json", "w").write(json.dumps(checks))
'''
    work, result = _run_script(tmp_path, code)
    assert result["status"] == "ok", result
    assert json.loads((work / "checks.json").read_text()) == {"spawn": True, "forkpty": True}


def test_verify_markdown_without_presented_treats_evidence_as_delivered_for_close_pairs():
    from src.desk.markdown import _close_pairs

    text = (
        "```figures\n"
        "5.00% | derived | return of NVDA.US.close, NVDA.US.prior_close | gain\n"
        "105 USD | observed | value of NVDA.US.close | price\n"
        "```"
    )
    records = {"E1": _row("E1", _daily_page())}
    assert _close_pairs(records, None, {"E1": "1D"})
    checked = verify_markdown(text, records, market_intervals={"E1": "1D"})
    assert checked.unverified_count == 0
    assert [figure.role for figure in checked.paragraphs[0].figures] == ["derived-verified", "verified"]


def test_comparison_note_subtracts_changes_at_high_precision():
    from src.desk.close_evidence import close_pairs, comparison_note

    pair = close_pairs({"E1": ("1D", _daily_page())}, {"E1": {()}})["NVDA.US"]
    left = replace(pair, symbol="A", prices=(Decimal("1"), Decimal("123456789012345678901234567.8901")))
    right = replace(pair, symbol="B", prices=(Decimal("1"), Decimal("123456789012345678901234567.8900")))
    note = comparison_note({"A": left, "B": right}, 1000)
    assert "A minus B: +0.0100pp." in note


def test_zero_display_accepts_negative_observed_value_within_tolerance():
    evidence = {"E1": _row("E1", {"change": -0.0004, "_units": {"change": "ratio"}})}
    assert verify_markdown("Change was 0.0% [E1].", evidence).unverified_count == 0
    assert verify_markdown("Change was -0.0% [E1].", evidence).unverified_count == 0
    assert verify_markdown("Change was 0.1% [E1].", evidence).unverified_count == 1


def test_zero_derived_claim_accepts_negative_result_within_tolerance():
    evidence = {"E1": _row("E1", {"low": 100, "high": 99.96})}
    checked = verify_markdown("from 100.00 USD {E1:low} to 99.96 USD {E1:high} (0.0%)", evidence)
    assert checked.derived_count == 1
    assert checked.unverified_count == 0


def test_markdown_arithmetic_unsigned_zero_and_sign_mismatch():
    from src.desk.figures import _Figure
    from src.desk.markdown import _arithmetic

    evidence = {"E1": _row("E1", {"low": 100, "high": 99.96})}
    rounded = verify_markdown("99.96 USD {E1:high} / 100.00 USD {E1:low} - 1 = 0.0%", evidence)
    assert rounded.derived_count == 1
    assert rounded.unverified_count == 0
    claim = _Figure(Decimal("0.1"), Decimal("0.5"), "%", 0, 0)
    left = _Figure(Decimal("99.96"), Decimal("0"), "usd", 0, 0)
    right = _Figure(Decimal("100"), Decimal("0"), "usd", 0, 0)
    assert _arithmetic(claim, left, right, "change") is None


def test_script_execution_tolerates_missing_o_nofollow(tmp_path, monkeypatch):
    import os

    monkeypatch.delattr(os, "O_NOFOLLOW", raising=False)
    _, result = _run_script(tmp_path, 'print("ok")\n')
    assert result["status"] == "ok", result
    assert result["stdout"].strip() == "ok"


@pytest.mark.parametrize("text", [
    "in H1 2025",
    "in Q3 2025",
    "FY 2025",
    "## 2025 Outlook",
    "2025 Outlook",
])
def test_bare_calendar_years_are_not_figures(text):
    from src.desk.figures import _displayed_figures

    assert list(_displayed_figures(text)) == []


def test_calendar_years_do_not_become_proposals_in_decision_sections():
    report = "## Decision\n\nRevenue in H1 2025 grew.\n\n2025 Outlook remains positive."
    checked = verify_markdown(report, {}, decision_sections=("Decision",))
    assert checked.proposed_count == 0
    assert checked.unverified_count == 0
