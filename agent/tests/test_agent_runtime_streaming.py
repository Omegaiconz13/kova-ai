"""Regression tests for streamed text, reasoning, and retry state."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

from src.agent.loop_streaming import TurnStream
from src.agent.runtime import AgentRuntime
from src.agent.tools import BaseTool, ToolRegistry
from src.config.accessor import get_env_config
from src.kernel.contracts import LLMResponse, ToolCallRequest
from src.product.tool_policy import ToolPolicy
from tests.recording_helpers import records_at


class _ProbeTool(BaseTool):
    name = "probe_tool"
    description = "Offline test tool."
    parameters = {"type": "object", "properties": {}}
    is_readonly = True
    repeatable = True

    def execute(self, **kwargs: object) -> str:
        return '{"status":"ok","value":1}'


class _ToolCallLLM:
    def __init__(self, *, reasoning: str | None = None) -> None:
        self.reasoning = reasoning
        self.calls = 0
        self.seen_messages: list[list[dict[str, Any]]] = []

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
    ) -> LLMResponse:
        self.calls += 1
        self.seen_messages.append([dict(message) for message in messages])
        if self.calls == 1:
            if on_text_chunk:
                on_text_chunk("Let me check the price data.")
            return LLMResponse(
                content="Let me check the price data.",
                tool_calls=[
                    ToolCallRequest(id="tc_1", name="probe_tool", arguments={})
                ],
                reasoning_content=self.reasoning,
            )
        return LLMResponse(content="Final answer.")

    def chat(self, messages: list[dict[str, Any]], **_: Any) -> LLMResponse:
        return LLMResponse(content="")


def _agent(llm: _ToolCallLLM, tmp_path: Path) -> tuple[AgentRuntime, Path]:
    registry = ToolRegistry(policy=ToolPolicy.from_config(get_env_config()))
    registry.register(_ProbeTool())
    agent = AgentRuntime(registry=registry, llm=llm, max_iterations=3)
    run_dir = tmp_path / "run"
    run_dir.mkdir()
    agent.memory.run_dir = str(run_dir)
    return agent, run_dir


def _assistant_tool_message(llm: _ToolCallLLM) -> dict[str, Any]:
    return next(
        message
        for message in llm.seen_messages[1]
        if message.get("role") == "assistant" and message.get("tool_calls")
    )


def test_visible_text_is_not_replayed_as_reasoning_content(tmp_path: Path) -> None:
    """Streamed answer text must not become reasoning_content or a thinking trace."""
    llm = _ToolCallLLM(reasoning=None)
    agent, run_dir = _agent(llm, tmp_path)

    result = agent.run(user_message="check the price")

    assert result["status"] == "success"
    assert llm.calls == 2
    assistant = _assistant_tool_message(llm)
    assert "reasoning_content" not in assistant
    records = list(records_at(run_dir))
    assert not any(record.get("type") == "thinking" for record in records)


def test_provider_reasoning_content_is_preserved_for_tool_calls(tmp_path: Path) -> None:
    """Real provider reasoning still reaches the tool-call message and trace."""
    llm = _ToolCallLLM(reasoning="actual reasoning")
    agent, run_dir = _agent(llm, tmp_path)

    result = agent.run(user_message="check the price")

    assert result["status"] == "success"
    assistant = _assistant_tool_message(llm)
    assert assistant["reasoning_content"] == "actual reasoning"
    records = list(records_at(run_dir))
    thinking = [record for record in records if record.get("type") == "thinking"]
    assert thinking and thinking[0]["content"] == "actual reasoning"


def test_reset_for_retry_clears_reasoning_tail_and_waiting_clock() -> None:
    """A retried attempt must not inherit the failed attempt's reasoning or waiting state."""
    events: list[tuple[str, dict[str, Any]]] = []
    stream = TurnStream(
        emit=lambda event_type, data: events.append((event_type, data)),
        iteration=1,
        heartbeat_interval=lambda: 100.0,
        reasoning_interval=lambda: 100.0,
    )
    stream.on_reasoning("stale reasoning")
    stream.on_waiting()
    stream.on_text("partial")

    stream.reset_for_retry()

    assert stream.reasoning_tail == ""
    assert stream.reasoning_chars == 0
    assert stream.last_waiting_emit is None
    stream.on_reasoning("fresh")
    assert events[-1][1]["tail"] == "fresh"
    stream.on_waiting()
    assert events[-1][1]["kind"] == "run.waiting"
