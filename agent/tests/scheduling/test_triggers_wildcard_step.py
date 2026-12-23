"""Regression tests: a full-range ``*/1`` step behaves as a wildcard."""

from __future__ import annotations

from datetime import datetime, timezone

from src.scheduling import triggers


def _ms(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> int:
    return int(datetime(year, month, day, hour, minute, tzinfo=timezone.utc).timestamp() * 1000)


def test_step_one_parses_as_wildcard() -> None:
    assert triggers.parse_cron_field("*/1", 0, 59) is None
    assert triggers.parse_cron_field("*/1", 1, 31) is None
    assert triggers.parse_cron_field("*/15", 0, 59) == {0, 15, 30, 45}


def test_dom_step_one_does_not_override_weekday() -> None:
    # 2026-06-11 is Thursday; the next Monday is 2026-06-15.
    assert triggers.next_due("0 0 */1 * 1", _ms(2026, 6, 11)) == _ms(2026, 6, 15)


def test_dow_step_one_does_not_override_day_of_month() -> None:
    assert triggers.next_due("0 0 15 * */1", _ms(2026, 6, 1)) == _ms(2026, 6, 15)
