"""Independent session-boundary examples, with no real market-price assertions."""

import pandas as pd
import pytest

from src.data_gateway.calendars import CalendarCoverageError, validate
from src.data_gateway.history_router import fetch_chunk


def rows(stamps):
    return [{"trade_date": str(t), "open": 10, "high": 11, "low": 9, "close": 10, "volume": 100} for t in stamps]


def test_us_thanksgiving_is_closed_and_half_day_stops_at_1300_eastern():
    assert validate([], "us_equity", "2026-11-26", "2026-11-26", "1D", {})[1]["coverage_verified"]
    stamps = pd.date_range("2026-11-27 14:30", "2026-11-27 18:00", freq="1min", inclusive="left")
    values, meta = validate(rows(stamps), "us_equity", "2026-11-27", "2026-11-27", "1m", {"source": "yahoo"})
    assert len(values) == meta["expected_rows"] == 210
    assert meta["calendar"] == "XNYS" and meta["coverage_verified"]
    with pytest.raises(CalendarCoverageError):
        validate(
            rows(stamps.append(pd.DatetimeIndex(["2026-11-27 18:00"]))),
            "us_equity",
            "2026-11-27",
            "2026-11-27",
            "1m",
            {"source": "yahoo"},
        )


@pytest.mark.parametrize("day,opening,closing", [("2026-03-06", "14:30", "21:00"), ("2026-03-09", "13:30", "20:00")])
def test_us_dst_changes_utc_grid_without_changing_session_length(day, opening, closing):
    stamps = pd.date_range(day + " " + opening, day + " " + closing, freq="5min", inclusive="left")
    assert validate(rows(stamps), "us_equity", day, day, "5m", {"source": "yahoo"})[1]["expected_rows"] == 78


def test_hong_kong_lunch_is_not_missing_bars():
    stamps = pd.date_range("2026-11-02 01:30", "2026-11-02 04:00", freq="5min", inclusive="left").append(
        pd.date_range("2026-11-02 05:00", "2026-11-02 08:00", freq="5min", inclusive="left")
    )
    assert (
        validate(rows(stamps), "hk_equity", "2026-11-02", "2026-11-02", "5m", {"source": "yahoo"})[1]["expected_rows"]
        == 66
    )
    with pytest.raises(CalendarCoverageError, match="extra=1"):
        validate(
            rows(stamps.append(pd.DatetimeIndex(["2026-11-02 04:30"]))),
            "hk_equity",
            "2026-11-02",
            "2026-11-02",
            "5m",
            {"source": "yahoo"},
        )


@pytest.mark.parametrize("damage", ["internal", "tail", "duplicate", "wrong_zone"])
def test_incomplete_or_wrong_timezone_series_is_never_promoted(damage):
    stamps = pd.date_range("2026-11-12 14:30", "2026-11-12 21:00", freq="1min", inclusive="left")
    value = rows(stamps)
    if damage == "internal":
        del value[120]
    elif damage == "tail":
        value.pop()
    elif damage == "duplicate":
        value.append(dict(value[-1]))
    else:
        value = rows(stamps - pd.Timedelta(hours=5))
    with pytest.raises(CalendarCoverageError):
        validate(value, "us_equity", "2026-11-12", "2026-11-12", "1m", {"source": "yahoo"})


def test_close_point_is_excluded_explicitly_but_real_after_hours_trade_is_not_hidden():
    values = rows(pd.date_range("2026-11-13 14:30", "2026-11-13 21:00", freq="1min", inclusive="left"))
    point = {"trade_date": "2026-11-13 21:00", "open": 10, "high": 10, "low": 10, "close": 10, "volume": 0}
    kept, meta = validate(values + [point], "us_equity", "2026-11-13", "2026-11-13", "1m", {"source": "yahoo"})
    assert len(kept) == 390 and len(values) == 390
    assert meta["excluded_source_points"] == [
        {"time": point["trade_date"], "reason": "zero_volume_point_at_session_close_not_a_bar_open"}
    ]
    with pytest.raises(CalendarCoverageError):
        validate(values + [point | {"volume": 1}], "us_equity", "2026-11-13", "2026-11-13", "1m", {"source": "yahoo"})


def test_unknown_timestamp_semantics_stay_unverified_and_observed_timezone_works():
    value = rows(pd.date_range("2026-11-12 09:30", "2026-11-12 16:00", freq="5min", inclusive="left"))
    assert not validate(value, "us_equity", "2026-11-12", "2026-11-12", "5m", {"source": "yfinance"})[1][
        "coverage_verified"
    ]
    assert validate(
        value,
        "us_equity",
        "2026-11-12",
        "2026-11-12",
        "5m",
        {"source": "yfinance", "timezone": "America/New_York", "timestamp_basis": "bar_open"},
    )[1]["coverage_verified"]


def test_daily_weekly_monthly_exact_requested_session_endpoints():
    for market in ("us_equity", "hk_equity", "ca_equity", "uk_equity"):
        values = rows(pd.bdate_range("2026-11-02", "2026-11-13"))
        assert validate(values, market, "2026-11-02", "2026-11-13", "1D", {})[1]["coverage_verified"]
        with pytest.raises(CalendarCoverageError, match="missing=1"):
            validate(values[:-1], market, "2026-11-02", "2026-11-13", "1D", {})
        assert validate(rows(["2026-11-06", "2026-11-13"]), market, "2026-11-02", "2026-11-13", "1W", {})[1][
            "coverage_verified"
        ]
        assert validate(rows(["2026-10-30", "2026-11-13"]), market, "2026-10-15", "2026-11-13", "1M", {})[1][
            "coverage_verified"
        ]


def test_closed_interval_needs_no_source_and_does_not_fabricate_price(monkeypatch):
    monkeypatch.setattr("src.data_gateway.get_gateway", lambda: pytest.fail("Closed session needs no source"))
    values, meta = fetch_chunk("AAPL.US", "2026-11-14", "2026-11-15", "1m")
    assert values == [] and meta["source"] is None and meta["coverage_verified"]
    assert meta["coverage"] == "exchange_closed_interval"


def test_exchange_clock_sentinel_stays_unverified_instead_of_raising():
    value = rows(pd.date_range("2026-11-12 09:30", "2026-11-12 16:00", freq="5min", inclusive="left"))
    kept, meta = validate(
        value,
        "us_equity",
        "2026-11-12",
        "2026-11-12",
        "5m",
        {"source": "yfinance", "timezone": "exchange", "timestamp_basis": "bar_open"},
    )
    assert kept == value and not meta["coverage_verified"]
    assert meta["coverage"] == "source_timestamp_semantics_unverified"


@pytest.mark.parametrize(
    ("market", "venue", "name"),
    [
        ("a_share", None, "XSHG"),
        ("india_equity", None, "XBOM"),
        ("kr_equity", None, "XKRX"),
        ("br_equity", None, "BVMF"),
        ("taiwan_equity", None, "XTAI"),
        ("ar_equity", None, "XBUE"),
        ("europe_equity", "DE", "XETR"),
        ("futures", "CME", "CMES"),
    ],
)
def test_declared_calendars_cover_markets_beyond_the_original_five(market, venue, name):
    from src.data_gateway.calendars import schedule

    found = schedule(market, "2026-11-12", "2026-11-12", venue=venue)
    assert found is not None and found[0] == name and len(found[2]) == 1


def test_settled_uses_exchange_close_for_a_share_and_venue_scoped_europe():
    from datetime import date, datetime, timezone
    from src.data_gateway.calendars import schedule, settled

    after_close = datetime(2026, 12, 23, 8, 0, tzinfo=timezone.utc)  # 16:00 CST, XSHG closed 15:00
    before_close = datetime(2026, 12, 23, 6, 0, tzinfo=timezone.utc)  # 14:00 CST
    assert settled("a_share", date(2026, 12, 23), now=after_close) is True
    frame = schedule("a_share", "2026-12-23", "2026-12-23")
    assert settled("a_share", date(2026, 12, 23), now=before_close, prepared=frame) is False

    # XETR closes 16:30 UTC on 2026-12-23 (winter CET).
    assert settled(
        "europe_equity", date(2026, 12, 23), now=datetime(2026, 12, 23, 18, 0, tzinfo=timezone.utc), venue="DE"
    ) is True
    europe = schedule("europe_equity", "2026-12-23", "2026-12-23", venue="DE")
    assert settled(
        "europe_equity", date(2026, 12, 23), now=datetime(2026, 12, 23, 12, 0, tzinfo=timezone.utc),
        prepared=europe, venue="DE",
    ) is False


@pytest.mark.parametrize(
    ("market", "code", "venue", "day_offset"),
    [
        ("futures", "IF2406.CFFEX", "CFFEX", 1),
        ("futures", "CF501.CZCE", "CZCE", 1),
        ("futures", "M2409.DCE", "DCE", 1),
        ("futures", "RB2410.SHFE", "SHFE", 1),
        ("futures", "SC2409.INE", "INE", 1),
        ("vietnam_equity", "VIC.VN", None, 1),
        ("europe_equity", "SAP", None, 0),
        ("futures", "ESZ4", None, 0),
    ],
)
def test_markets_without_an_exchange_calendar_stay_clock_only(market, code, venue, day_offset):
    from datetime import date, datetime, timedelta, timezone
    from src.data_gateway.calendars import exchange_today, schedule, settled, venue_for

    assert venue_for(market, code) == venue
    assert schedule(market, "2026-11-12", "2026-11-12", venue=venue) is None
    # Declared zones still pick the exchange-local date: 17:00 UTC is already the
    # next day in Shanghai and Ho Chi Minh, while un-scoped markets fall back to UTC.
    assert exchange_today(
        market, now=datetime(2026, 11, 12, 17, 0, tzinfo=timezone.utc), venue=venue
    ) == date(2026, 11, 12) + timedelta(days=day_offset)
    # Without a calendar, settlement falls back to the local date only.
    assert settled(
        market, date(2026, 11, 12), now=datetime(2026, 11, 14, 0, 0, tzinfo=timezone.utc), venue=venue
    ) is True
    assert settled(
        market, date(2026, 11, 12), now=datetime(2026, 11, 12, 12, 0, tzinfo=timezone.utc), venue=venue
    ) is False
