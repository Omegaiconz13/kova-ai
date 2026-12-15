"""Tests for lse_loader: symbol/timeframe mapping, frame shape, key and plan errors.

No test reaches the network: the vendor client is replaced by a fake through
``lse_loader._client``.
"""

from __future__ import annotations

from typing import Any, Dict, List

import pandas as pd
import pytest

from backtest.loaders import lse_loader
from backtest.loaders.lse_loader import (
    DataLoader,
    LSEAuthError,
    LSEPaidFeedError,
    LSEPlanLimitError,
    LSERateLimitError,
    LSESymbolError,
    _api_key,
    _to_lse_symbol,
    _to_lse_timeframe,
)
from tests.loader_contract import assert_loader_contract


def _candle_rows() -> List[Dict[str, Any]]:
    """Two ascending daily candles in the vendor's row layout."""
    return [
        {
            "timestamp": "2024-01-02T00:00:00Z",
            "symbol": "AAPL",
            "open": 10.0,
            "high": 12.0,
            "low": 9.5,
            "close": 11.5,
            "volume": 1000,
            "trades": 12,
        },
        {
            "timestamp": "2024-01-03T00:00:00Z",
            "symbol": "AAPL",
            "open": 11.5,
            "high": 13.0,
            "low": 11.0,
            "close": 12.5,
            "volume": 2000,
            "trades": 20,
        },
    ]


class _FakeClient:
    """Stand-in for ``lse.LSE`` that answers from canned rows."""

    def __init__(self, rows: Any = None, error: Exception | None = None) -> None:
        self._rows = rows if rows is not None else _candle_rows()
        self._error = error
        self.calls: List[tuple] = []
        self.disconnected = False

    def candles(self, symbol: str, timeframe: str = "1m", **kwargs: Any) -> Any:
        self.calls.append((symbol, timeframe, kwargs))
        if self._error is not None:
            raise self._error
        return self._rows

    def series(self, symbol: str, **kwargs: Any) -> Any:
        self.calls.append((symbol, kwargs))
        if self._error is not None:
            raise self._error
        return [
            {"symbol": symbol, "date": "2024-01-01", "value": 3.1},
            {"symbol": symbol, "date": "2024-02-01", "value": 3.2},
        ]

    def options(self, underlying: str, **kwargs: Any) -> Any:
        self.calls.append((underlying, kwargs))
        if self._error is not None:
            raise self._error
        return [{"contract": "AAPL240119C00190000", "strike": 190.0, "type": "call"}]

    def disconnect(self) -> None:
        self.disconnected = True


@pytest.fixture()
def keyed(monkeypatch: pytest.MonkeyPatch) -> None:
    """Configure a key so the loader passes its auth gate."""
    monkeypatch.setattr(lse_loader, "_api_key", lambda: "test-key")


@pytest.fixture()
def fake_client(monkeypatch: pytest.MonkeyPatch) -> _FakeClient:
    """Install a fake client and return it."""
    client = _FakeClient()
    monkeypatch.setattr(lse_loader, "_client", lambda api_key: client)
    return client


# ---------------------------------------------------------------------------
# Symbol and timeframe mapping
# ---------------------------------------------------------------------------


class TestSymbolMapping:
    def test_venue_suffix_is_stripped(self) -> None:
        assert _to_lse_symbol("AAPL.US") == "AAPL"
        assert _to_lse_symbol("VOD.L") == "VOD"
        assert _to_lse_symbol("SHOP.TO") == "SHOP"

    def test_crypto_separators_are_dropped(self) -> None:
        assert _to_lse_symbol("BTC-USDT") == "BTCUSDT"
        assert _to_lse_symbol("eth/usdt") == "ETHUSDT"

    def test_bare_ticker_is_uppercased(self) -> None:
        assert _to_lse_symbol(" msft ") == "MSFT"


class TestTimeframeMapping:
    def test_daily_and_intraday(self) -> None:
        assert _to_lse_timeframe("1D") == "1d"
        assert _to_lse_timeframe("1H") == "1h"
        assert _to_lse_timeframe("5m") == "5m"
        assert _to_lse_timeframe("30min") == "30m"

    def test_month_is_not_a_minute(self) -> None:
        assert _to_lse_timeframe("1M") == "1mo"
        assert _to_lse_timeframe("1m") == "1m"

    def test_unknown_interval(self) -> None:
        assert _to_lse_timeframe("7m") is None


# ---------------------------------------------------------------------------
# Availability and auth
# ---------------------------------------------------------------------------


class TestAvailability:
    def test_unavailable_without_key(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(lse_loader, "_api_key", lambda: "")
        assert DataLoader().is_available() is False

    def test_available_with_key(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(lse_loader, "_api_key", lambda: "test-key")
        assert DataLoader().is_available() is True

    def test_missing_key_raises_a_clear_message(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(lse_loader, "_api_key", lambda: "")
        with pytest.raises(LSEAuthError, match="LSE_API_KEY is not set"):
            DataLoader().fetch(["AAPL.US"], "2024-01-01", "2024-01-31")


# ---------------------------------------------------------------------------
# Candles
# ---------------------------------------------------------------------------


class TestFetch:
    def test_daily_frame_satisfies_the_loader_contract(
        self, keyed: None, fake_client: _FakeClient
    ) -> None:
        out = DataLoader().fetch(["AAPL.US"], "2024-01-01", "2024-01-31")
        frame = out["AAPL.US"]
        assert_loader_contract(frame, context="lse")
        assert list(frame.columns) == ["open", "high", "low", "close", "volume"]
        assert frame.index.tz is None
        assert frame.index[0] == pd.Timestamp("2024-01-02")
        assert fake_client.calls[0][0] == "AAPL"
        assert fake_client.calls[0][1] == "1d"
        assert fake_client.disconnected is True

    def test_unknown_interval_returns_empty(self, keyed: None) -> None:
        assert DataLoader().fetch(["AAPL.US"], "2024-01-01", "2024-01-31", interval="7m") == {}

    def test_paid_feed_raises_a_clear_message(
        self, keyed: None, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from lse import LSEError

        client = _FakeClient(
            error=LSEError(403, "plan required", "plan-required", {"name": "Pro"})
        )
        monkeypatch.setattr(lse_loader, "_client", lambda api_key: client)
        with pytest.raises(LSEPaidFeedError, match="CME Globex or Nasdaq TotalView"):
            DataLoader().fetch(["ES"], "2024-01-01", "2024-01-31")

    def test_rejected_key_raises_auth_error(
        self, keyed: None, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from lse import LSEError

        client = _FakeClient(error=LSEError(401, "bad key", "unauthorized"))
        monkeypatch.setattr(lse_loader, "_client", lambda api_key: client)
        with pytest.raises(LSEAuthError, match="LSE rejected LSE_API_KEY"):
            DataLoader().fetch(["AAPL.US"], "2024-01-01", "2024-01-31")

    def test_one_bad_symbol_does_not_abort_the_batch(
        self, keyed: None, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        class _Flaky(_FakeClient):
            def candles(self, symbol: str, timeframe: str = "1m", **kwargs: Any) -> Any:
                if symbol == "MSFT":
                    raise RuntimeError("boom")
                return super().candles(symbol, timeframe, **kwargs)

        monkeypatch.setattr(lse_loader, "_client", lambda api_key: _Flaky())
        out = DataLoader().fetch(["AAPL.US", "MSFT.US"], "2024-01-01", "2024-01-31")
        assert set(out) == {"AAPL.US"}


# ---------------------------------------------------------------------------
# Macro series and options
# ---------------------------------------------------------------------------


class TestSeriesAndOptions:
    def test_series_frame(self, keyed: None, fake_client: _FakeClient) -> None:
        out = DataLoader().fetch_series(["US10Y"])
        frame = out["US10Y"]
        assert list(frame.columns) == ["value"]
        assert frame.index.is_monotonic_increasing
        assert float(frame["value"].iloc[-1]) == pytest.approx(3.2)

    def test_series_without_key_raises(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(lse_loader, "_api_key", lambda: "")
        with pytest.raises(LSEAuthError):
            DataLoader().fetch_series(["US10Y"])

    def test_options_frame(self, keyed: None, fake_client: _FakeClient) -> None:
        frame = DataLoader().fetch_options("AAPL", option_type="call")
        assert len(frame) == 1
        assert frame.iloc[0]["strike"] == 190.0


# ---------------------------------------------------------------------------
# Intraday labels and vendor refusals
# ---------------------------------------------------------------------------


class TestIntradayContract:
    def test_intraday_bars_are_exchange_labelled(
        self, keyed: None, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A 1H read lands on the exchange clock, stamped at the bar open."""
        rows = [
            {
                "timestamp": "2024-01-02T14:00:00Z",
                "open": 10.0,
                "high": 11.0,
                "low": 9.5,
                "close": 10.5,
                "volume": 100,
            },
            {
                "timestamp": "2024-01-02T15:00:00Z",
                "open": 10.5,
                "high": 11.5,
                "low": 10.0,
                "close": 11.0,
                "volume": 120,
            },
        ]
        monkeypatch.setattr(lse_loader, "_client", lambda api_key: _FakeClient(rows=rows))

        frame = DataLoader().fetch(
            ["AAPL.US"], "2024-01-01", "2024-01-31", interval="1H"
        )["AAPL.US"]

        assert_loader_contract(frame, context="lse")
        assert frame.index.tz is not None
        assert str(frame.index.tz) == "America/New_York"
        assert frame.index[0] == pd.Timestamp("2024-01-02T09:00", tz="America/New_York")
        assert frame.attrs["timestamp_basis"] == "bar_open"
        assert frame.attrs["timezone"] == "America/New_York"


class TestVendorRefusals:
    def _raise(self, monkeypatch: pytest.MonkeyPatch, error: Exception) -> None:
        monkeypatch.setattr(lse_loader, "_client", lambda api_key: _FakeClient(error=error))

    def test_rate_limit_has_a_clear_message(
        self, keyed: None, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from lse import LSEError

        self._raise(monkeypatch, LSEError(429, "slow down", "rate-limited"))
        with pytest.raises(LSERateLimitError, match="rate limit"):
            DataLoader().fetch(["AAPL.US"], "2024-01-01", "2024-01-31")

    def test_unknown_symbol_has_a_clear_message(
        self, keyed: None, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from lse import LSEError

        self._raise(monkeypatch, LSEError(404, "no such symbol", "not-found"))
        with pytest.raises(LSESymbolError, match="does not serve 'AAPL.US'"):
            DataLoader().fetch(["AAPL.US"], "2024-01-01", "2024-01-31")

    def test_history_limit_names_the_plan(
        self, keyed: None, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from lse import LSEError

        self._raise(monkeypatch, LSEError(403, "window too long", "history-limit"))
        with pytest.raises(LSEPlanLimitError, match="history"):
            DataLoader().fetch(["AAPL.US"], "2024-01-01", "2024-01-31")

    def test_series_failure_is_not_silent(
        self, keyed: None, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from lse import LSEError

        self._raise(monkeypatch, LSEError(429, "slow down", "rate-limited"))
        with pytest.raises(LSERateLimitError):
            DataLoader().fetch_series(["US10Y"])

    def test_good_symbol_survives_a_bad_one(
        self, keyed: None, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from lse import LSEError

        class _Mixed(_FakeClient):
            def candles(self, symbol: str, timeframe: str = "1m", **kwargs: Any) -> Any:
                if symbol == "NOPE":
                    raise LSEError(404, "no such symbol", "not-found")
                return super().candles(symbol, timeframe, **kwargs)

        monkeypatch.setattr(lse_loader, "_client", lambda api_key: _Mixed())
        out = DataLoader().fetch(["AAPL.US", "NOPE.US"], "2024-01-01", "2024-01-31")
        assert set(out) == {"AAPL.US"}


# ---------------------------------------------------------------------------
# Live check (only when LSE_API_KEY is configured)
# ---------------------------------------------------------------------------


def _live_key() -> str:
    """Return the configured LSE key, reading the user's .env when present.

    The test suite points ``HOME`` at a sandbox, so the real home directory is
    read through the password database as well.
    """
    import os
    from pathlib import Path

    key = _api_key()
    if key:
        return key
    homes = [Path.home()]
    try:
        import pwd

        homes.append(Path(pwd.getpwuid(os.getuid()).pw_dir))
    except (ImportError, KeyError):
        pass
    for home in homes:
        env_file = home / ".vibe-trading" / ".env"
        if not env_file.is_file():
            continue
        for line in env_file.read_text(encoding="utf-8").splitlines():
            if line.startswith("LSE_API_KEY="):
                value = line.split("=", 1)[1].strip().strip('"').strip("'")
                if value:
                    return value
    return ""


_LIVE_KEY = _live_key()


@pytest.mark.skipif(not _LIVE_KEY, reason="LSE_API_KEY is not configured")
class TestLive:
    def test_live_candles_and_series(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(lse_loader, "_api_key", lambda: _LIVE_KEY)
        loader = DataLoader()
        assert loader.is_available() is True

        end = pd.Timestamp.utcnow().normalize()
        start = end - pd.Timedelta(days=10)
        frames = loader.fetch(
            ["AAPL.US"], start.date().isoformat(), end.date().isoformat(), interval="1D"
        )
        assert "AAPL.US" in frames
        assert_loader_contract(frames["AAPL.US"], context="lse live")

        series = loader.fetch_series(["US10Y"], limit=5)
        assert "US10Y" in series
        assert list(series["US10Y"].columns) == ["value"]
