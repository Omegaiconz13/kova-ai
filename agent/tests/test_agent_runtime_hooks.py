"""Regression tests for AgentRuntime lifecycle hook accounting."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

from src.agent.runtime import AgentRuntime
from src.agent.tools import ToolRegistry
from src.config.accessor import get_env_config
from src.product.resources.hooks import HookDecision
from src.product.tool_policy import ToolPolicy


class _UsageLLM:
    model_name = "stub-model"

    def stream_chat(
        self,
        messages: list[dict[str, Any]],
        tools: list[Any] | None = None,
        on_text_chunk=None,
        on_reasoning_chunk=None,
        timeout: int | None = None,
        idle_timeout_s: float | None = None,
        should_cancel=None,
        on_waiting_chunk=None,
    ) -> SimpleNamespace:
        return SimpleNamespace(
            content="done",
            tool_calls=[],
            reasoning_content=None,
            has_tool_calls=False,
            usage_metadata={"input_tokens": 10, "output_tokens": 5, "total_tokens": 15},
        )

    def chat(self, messages: list[dict[str, Any]], **_: Any) -> SimpleNamespace:
        return SimpleNamespace(
            content="", tool_calls=[], reasoning_content=None, has_tool_calls=False
        )


class _PromptHook:
    def __init__(self) -> None:
        self.deny = False

    def set_audit_sink(self, sink) -> None:
        pass

    def run(self, event: str, payload: dict[str, Any]) -> HookDecision | None:
        if event == "UserPromptSubmit" and self.deny:
            return HookDecision(event=event, decision="deny", reason="blocked by policy")
        return None


def _agent(tmp_path: Path) -> AgentRuntime:
    agent = AgentRuntime(
        registry=ToolRegistry(policy=ToolPolicy.from_config(get_env_config())),
        llm=_UsageLLM(),
        max_iterations=2,
    )
    run_dir = tmp_path / "run"
    run_dir.mkdir()
    agent.memory.run_dir = str(run_dir)
    return agent


def test_hook_denied_turn_does_not_reuse_previous_turn_usage(tmp_path: Path) -> None:
    """A denied prompt must record zero usage, not the prior turn's totals."""
    agent = _agent(tmp_path)
    hook = _PromptHook()
    agent._hooks = hook

    first = agent.run(user_message="first")
    assert first["status"] == "success"
    assert agent._conversation.thread.usage["total_tokens"] == 15

    hook.deny = True
    second = agent.run(user_message="second")

    assert second["status"] == "failed"
    assert second["error_code"] == "hook_denied"
    assert agent._conversation.thread.usage == {
        "input_tokens": 0,
        "output_tokens": 0,
        "total_tokens": 0,
        "calls": 0,
    }
