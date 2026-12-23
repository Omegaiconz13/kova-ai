"""The OpenAI retry-wait guard tracks the SDK's retry signature."""

from __future__ import annotations

import threading

import pytest

from src.providers.request_guards import _guard_openai_retry_wait
from src.providers.stream_guard import StreamInterrupted, supervised_pulls


class _FakeSDK:
    def __init__(self) -> None:
        self.forwarded: list[dict] = []
        self.timeouts: list[tuple] = []

    def _sleep_for_retry(
        self, *, retries_taken, max_retries, options, response, observation, reason, **extra,
    ) -> None:
        self.forwarded.append({
            "retries_taken": retries_taken,
            "max_retries": max_retries,
            "options": options,
            "response": response,
            "observation": observation,
            "reason": reason,
            **extra,
        })

    def _calculate_retry_timeout(self, remaining_retries, options, response_headers=None) -> float:
        self.timeouts.append((remaining_retries, options, response_headers))
        return 0.25


def test_guard_forwards_current_and_future_sdk_retry_keywords() -> None:
    sdk = _FakeSDK()
    _guard_openai_retry_wait(sdk)
    options = object()
    response = object()
    observation = object()

    sdk._sleep_for_retry(
        retries_taken=1, max_retries=3, options=options, response=response,
        observation=observation, reason="timeout", future_option="kept",
    )

    assert sdk.forwarded == [{
        "retries_taken": 1,
        "max_retries": 3,
        "options": options,
        "response": response,
        "observation": observation,
        "reason": "timeout",
        "future_option": "kept",
    }]


def test_guard_interrupts_sdk_backoff_when_supervised_stream_is_cancelled() -> None:
    sdk = _FakeSDK()
    _guard_openai_retry_wait(sdk)
    cancelled = threading.Event()
    options = object()
    headers = {"retry-after-ms": "1"}
    response = type("Response", (), {"headers": headers})()

    def stream():
        cancelled.set()
        sdk._sleep_for_retry(
            retries_taken=1, max_retries=3, options=options, response=response,
            observation=object(), reason="status",
        )
        yield "late"

    with pytest.raises(StreamInterrupted, match="cancelled"):
        list(supervised_pulls(stream(), should_cancel=cancelled.is_set))

    assert sdk.forwarded == []
    assert sdk.timeouts == [(2, options, headers)]


def test_guard_interrupt_handles_a_missing_response() -> None:
    sdk = _FakeSDK()
    _guard_openai_retry_wait(sdk)
    cancelled = threading.Event()
    options = object()

    def stream():
        cancelled.set()
        sdk._sleep_for_retry(
            retries_taken=0, max_retries=2, options=options, response=None,
            observation=None, reason="timeout",
        )
        yield "late"

    with pytest.raises(StreamInterrupted, match="cancelled"):
        list(supervised_pulls(stream(), should_cancel=cancelled.is_set))

    assert sdk.forwarded == []
    assert sdk.timeouts == [(2, options, None)]
