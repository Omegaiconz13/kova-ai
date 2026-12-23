"""The OpenAI retry-wait guard tracks the SDK's retry signature."""

from __future__ import annotations

import threading

import pytest

from src.providers.request_guards import _guard_openai_retry_wait
from src.providers.stream_guard import StreamInterrupted, supervised_pulls


def test_guard_forwards_future_sdk_retry_keywords() -> None:
    forwarded: list[dict] = []

    class FakeSDK:
        def _sleep_for_retry(self, **kwargs) -> None:
            forwarded.append(kwargs)

    sdk = FakeSDK()
    _guard_openai_retry_wait(sdk)
    options = object()
    response = object()
    observation = object()

    sdk._sleep_for_retry(
        retries_taken=1, max_retries=3, options=options, response=response,
        observation=observation, reason="timeout", future_option="kept",
    )

    assert forwarded == [{
        "retries_taken": 1,
        "max_retries": 3,
        "options": options,
        "response": response,
        "observation": observation,
        "reason": "timeout",
        "future_option": "kept",
    }]


@pytest.mark.parametrize("signature", ["legacy", "observation"])
def test_guard_accepts_both_sdk_retry_signatures(signature) -> None:
    forwarded: list[tuple] = []
    timeouts: list[tuple] = []

    class FakeSDK:
        def _calculate_retry_timeout(self, remaining_retries, options, response_headers=None) -> float:
            timeouts.append((remaining_retries, options, response_headers))
            return 0.25

    sdk = FakeSDK()
    if signature == "legacy":
        def original(*, retries_taken, max_retries, options, response):
            forwarded.append(("legacy", retries_taken, max_retries, options, response))

        call = dict(
            retries_taken=1, max_retries=3, options="opts",
            response=type("Response", (), {"headers": {"h": "v"}})(),
        )
    else:
        def original(*, retries_taken, max_retries, options, headers, observation, reason):
            forwarded.append(("observation", retries_taken, max_retries, options, headers, observation, reason))

        call = dict(
            retries_taken=1, max_retries=3, options="opts", headers={"h": "v"},
            observation="obs", reason="retry",
        )

    sdk._sleep_for_retry = original
    _guard_openai_retry_wait(sdk)

    sdk._sleep_for_retry(**call)
    assert forwarded[-1][0] == signature

    cancelled = threading.Event()

    def stream():
        cancelled.set()
        sdk._sleep_for_retry(**call)
        yield "late"

    with pytest.raises(StreamInterrupted, match="cancelled"):
        list(supervised_pulls(stream(), should_cancel=cancelled.is_set))

    assert len(forwarded) == 1
    assert timeouts == [(2, "opts", {"h": "v"})]


def test_guard_interrupt_handles_a_missing_response() -> None:
    timeouts: list[tuple] = []

    class FakeSDK:
        def _sleep_for_retry(self, **kwargs) -> None:
            raise AssertionError("original sleep must not run while interrupted")

        def _calculate_retry_timeout(self, remaining_retries, options, response_headers=None) -> float:
            timeouts.append((remaining_retries, options, response_headers))
            return 0.25

    sdk = FakeSDK()
    _guard_openai_retry_wait(sdk)
    cancelled = threading.Event()

    def stream():
        cancelled.set()
        sdk._sleep_for_retry(
            retries_taken=0, max_retries=2, options="opts", response=None,
            observation=None, reason="timeout",
        )
        yield "late"

    with pytest.raises(StreamInterrupted, match="cancelled"):
        list(supervised_pulls(stream(), should_cancel=cancelled.is_set))

    assert timeouts == [(2, "opts", None)]
