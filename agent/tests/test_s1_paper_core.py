"""S1 review regressions for the daily paper ledger core."""

from decimal import Decimal
import json

import pytest

from src.paper.binding import _history
from src.paper.calendar import PROBES, session
from src.paper.fill import size_allowed
from src.paper.ledger import Ledger, timestamp
from src.paper.orders import cancel, submit
from src.paper.prices import Bar
from src.paper.settle import settle
from tests.test_paper_v2_m1 import _date, _instrument, _prices, _time


def test_size_allowed_rejects_sell_above_position():
    hk = _instrument("00700.HK", "hk", None)
    assert not size_allowed(hk, "sell", 200, 100)
    assert not size_allowed(hk, "sell", 100, 0)
    assert size_allowed(hk, "sell", 100, 100)
    assert size_allowed(hk, "sell", 15, 115)
    cn = _instrument("600001.SH", "cn_a", None)
    assert not size_allowed(cn, "sell", 200, 100)


def test_corporate_action_applies_when_probe_not_ready():
    day = "2026-12-01"
    series = {
        "AAPL.US": {"2026-11-30": (20, 20, 20, 20), day: (10, 10, 10, 10)},
        "SPY.US": {"2026-11-30": (100, 100, 100, 100)},
    }
    with Ledger.open(":memory:") as ledger:
        prices = _prices(ledger, series)
        aid = ledger.create("A", "USD", 1000, _time("2026-11-30T22:00"), request_id="create")
        with ledger.transaction() as db:
            db.execute("INSERT INTO symbols VALUES('AAPL.US','us','USD',NULL,0)")
            db.execute(
                """INSERT INTO positions(account_id,symbol,market,currency,qty,avg_cost,available_qty)
                   VALUES(?,'AAPL.US','us','USD',10,'20',10)""",
                (aid,),
            )
            db.execute("INSERT INTO corporate_events VALUES('AAPL.US',?,'2','0','fixture','')", (day,))
        assert settle(ledger, prices, aid, _time("2026-12-01T22:00")).status == "settled"
        assert ledger.connection.execute("SELECT qty FROM positions").fetchone()[0] == 20
        assert ledger.connection.execute("SELECT count(*) FROM requests WHERE kind='corporate'").fetchone()[0] == 1


def test_corporate_action_waits_for_missing_fractional_bar():
    day = "2026-12-01"
    series = {
        "AAPL.US": {"2026-11-30": (20, 20, 20, 20)},
        "SPY.US": {"2026-11-30": (100, 100, 100, 100)},
    }
    with Ledger.open(":memory:") as ledger:
        prices = _prices(ledger, series)
        aid = ledger.create("A", "USD", 1000, _time("2026-11-30T22:00"), request_id="create")
        with ledger.transaction() as db:
            db.execute("INSERT INTO symbols VALUES('AAPL.US','us','USD',NULL,0)")
            db.execute(
                """INSERT INTO positions(account_id,symbol,market,currency,qty,avg_cost,available_qty)
                   VALUES(?,'AAPL.US','us','USD',1,'20',1)""",
                (aid,),
            )
            db.execute("INSERT INTO corporate_events VALUES('AAPL.US',?,'1.5','0','fixture','')", (day,))
        as_of = _time("2026-12-01T22:00")
        pending = settle(ledger, prices, aid, as_of)
        assert pending.status == "pending_settlement"
        assert pending.reason == "not_ready"
        assert ledger.account(aid)["cursor_utc"] == timestamp(session("us", _date(day)).opens)
        assert ledger.connection.execute("SELECT qty FROM positions").fetchone()[0] == 1
        assert not ledger.connection.execute("SELECT * FROM requests WHERE kind='corporate'").fetchall()
        series["AAPL.US"][day] = (10, 10, 10, 10)
        assert settle(ledger, prices, aid, as_of).status == "settled"
        assert ledger.connection.execute("SELECT qty FROM positions").fetchone()[0] == 1
        assert ledger.cash(aid, "USD") == Decimal("1005.00")
        assert ledger.connection.execute("SELECT count(*) FROM requests WHERE kind='corporate'").fetchone()[0] == 1
        assert not ledger.connection.execute("SELECT * FROM fractional_cash").fetchall()


def test_fractional_corporate_wait_escalates_after_manual_wait_sessions():
    day = "2026-12-01"
    sessions = (
        "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04",
        "2026-12-07", "2026-12-08", "2026-12-09",
    )
    series = {
        "AAPL.US": {"2026-11-30": (20, 20, 20, 20)},
        "SPY.US": {
            "2026-11-30": (100, 100, 100, 100),
            **{label: (100, 100, 100, 100) for label in sessions},
        },
    }
    with Ledger.open(":memory:") as ledger:
        prices = _prices(ledger, series)
        aid = ledger.create("A", "USD", 1000, _time("2026-11-30T22:00"), request_id="create")
        with ledger.transaction() as db:
            db.execute("INSERT INTO symbols VALUES('AAPL.US','us','USD',NULL,0)")
            db.execute(
                """INSERT INTO positions(account_id,symbol,market,currency,qty,avg_cost,available_qty)
                   VALUES(?,'AAPL.US','us','USD',1,'20',1)""",
                (aid,),
            )
            db.execute("INSERT INTO corporate_events VALUES('AAPL.US',?,'1.5','0','fixture','')", (day,))
        opening = timestamp(session("us", _date(day)).opens)
        assert settle(ledger, prices, aid, _time("2026-12-01T22:00")).reason == "not_ready"
        assert ledger.account(aid)["cursor_utc"] == opening
        assert settle(ledger, prices, aid, _time("2026-12-08T22:00")).reason == "not_ready"
        assert ledger.account(aid)["cursor_utc"] == opening
        assert not ledger.connection.execute(
            "SELECT * FROM events WHERE code='fractional_cash_unpriced'"
        ).fetchall()
        assert settle(ledger, prices, aid, _time("2026-12-09T22:00")).status == "settled"
        assert ledger.connection.execute("SELECT qty FROM positions").fetchone()[0] == 1
        assert ledger.connection.execute(
            "SELECT count(*) FROM requests WHERE kind='corporate'"
        ).fetchone()[0] == 1
        warning = ledger.connection.execute(
            "SELECT kind,detail FROM events WHERE code='fractional_cash_unpriced'"
        ).fetchone()
        assert warning is not None and warning["kind"] == "warning"
        detail = json.loads(warning["detail"])
        assert detail["symbol"] == "AAPL.US" and detail["date"] == day
        assert detail["price_source"] == "previous_close"
        assert ledger.cash(aid, "USD") == Decimal("1006.67")
        assert not ledger.connection.execute("SELECT * FROM fractional_cash").fetchall()


def test_corporate_pre_pass_rejects_before_applying_any_event():
    day = "2026-12-01"
    series = {
        "AAPL.US": {"2026-11-30": (20, 20, 20, 20), day: (10, 10, 10, 10)},
        "MSFT.US": {"2026-11-30": (20, 20, 20, 20)},
        "SPY.US": {
            "2026-11-30": (100, 100, 100, 100),
            day: (100, 100, 100, 100),
        },
    }
    with Ledger.open(":memory:") as ledger:
        prices = _prices(ledger, series)
        aid = ledger.create("A", "USD", 1000, _time("2026-11-30T22:00"), request_id="create")
        with ledger.transaction() as db:
            for symbol in ("AAPL.US", "MSFT.US"):
                db.execute("INSERT INTO symbols VALUES(?,'us','USD',NULL,0)", (symbol,))
            db.execute(
                """INSERT INTO positions(account_id,symbol,market,currency,qty,avg_cost,available_qty)
                   VALUES(?,'AAPL.US','us','USD',10,'20',10),
                         (?,'MSFT.US','us','USD',1,'20',1)""",
                (aid, aid),
            )
            db.execute("INSERT INTO corporate_events VALUES('AAPL.US',?,'2','0','fixture','')", (day,))
            db.execute("INSERT INTO corporate_events VALUES('MSFT.US',?,'1.5','0','fixture','')", (day,))
        pending = settle(ledger, prices, aid, _time("2026-12-01T22:00"))
        assert pending.status == "pending_settlement"
        assert pending.reason == "not_ready"
        positions = {
            row["symbol"]: row["qty"]
            for row in ledger.connection.execute("SELECT symbol,qty FROM positions")
        }
        assert positions == {"AAPL.US": 10, "MSFT.US": 1}
        assert not ledger.connection.execute(
            "SELECT * FROM requests WHERE kind='corporate'"
        ).fetchall()
        assert not ledger.connection.execute("SELECT * FROM fractional_cash").fetchall()
        assert not ledger.connection.execute(
            "SELECT * FROM events WHERE kind='corporate'"
        ).fetchall()


@pytest.mark.parametrize(
    "cancel_at,expected_status,expected_fills",
    [
        ("2026-12-01T02:00", "cancelled", 0),
        ("2026-12-01T06:58", "cancel_pending", 1),
    ],
)
def test_manual_close_order_cancel_uses_close_cutoff(cancel_at, expected_status, expected_fills):
    series = {
        "600001.SH": {"2026-11-30": (10, 10, 10, 10), "2026-12-01": (10, 10, 10, 10)},
        PROBES["cn_a"]: {"2026-11-30": (10, 10, 10, 10), "2026-12-01": (10, 10, 10, 10)},
    }
    with Ledger.open(":memory:") as ledger:
        prices = _prices(ledger, series)
        aid = ledger.create("A", "CNY", 5000, _time("2026-12-01T00:00"), request_id="create")
        order = submit(
            ledger,
            prices,
            aid,
            symbol="600001.SH",
            side="buy",
            qty=100,
            client_order_id="close",
            metadata=_instrument,
            as_of=_time("2026-12-01T01:00"),
        )
        assert order.status == "open"
        assert cancel(ledger, aid, order.order_id, _time(cancel_at)).status == expected_status
        assert settle(ledger, prices, aid, _time("2026-12-01T07:31")).status == "settled"
        assert ledger.connection.execute("SELECT count(*) FROM fills").fetchone()[0] == expected_fills
        status = ledger.connection.execute("SELECT status FROM orders").fetchone()[0]
        assert status == ("cancelled" if expected_fills == 0 else "filled")


def test_strategy_history_adjusts_volume_for_corporate_action():
    with Ledger.open(":memory:") as ledger:
        db = ledger.connection
        db.execute("INSERT INTO corporate_events VALUES('AAPL.US','2026-01-06','2','0','fixture','')")
        bars = {
            _date("2026-01-05"): Bar(
                _date("2026-01-05"),
                Decimal("40"),
                Decimal("44"),
                Decimal("38"),
                Decimal("42"),
                Decimal("1000"),
                "fixture",
            ),
        }
        adjusted = _history(db, {"AAPL.US": bars}, {"AAPL.US": "us"}, _date("2026-01-07"))["AAPL.US"]
        bar = adjusted[_date("2026-01-05")]
        assert (bar.open, bar.high, bar.low, bar.close) == (
            Decimal("20"),
            Decimal("22"),
            Decimal("19"),
            Decimal("21"),
        )
        assert bar.volume == Decimal("2000")


def test_strategy_history_dividend_does_not_rescale_volume():
    with Ledger.open(":memory:") as ledger:
        db = ledger.connection
        db.execute("INSERT INTO corporate_events VALUES('AAPL.US','2026-01-06','1','1','fixture','')")
        bars = {
            _date("2026-01-05"): Bar(
                _date("2026-01-05"),
                Decimal("10"),
                Decimal("11"),
                Decimal("9"),
                Decimal("10"),
                Decimal("1000"),
                "fixture",
            ),
        }
        adjusted = _history(db, {"AAPL.US": bars}, {"AAPL.US": "us"}, _date("2026-01-07"))["AAPL.US"]
        bar = adjusted[_date("2026-01-05")]
        assert (bar.open, bar.close) == (Decimal("9"), Decimal("9"))
        assert bar.volume == Decimal("1000")
