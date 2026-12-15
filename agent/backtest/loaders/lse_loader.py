"""LSE loader: London Strategic Edge Data 3.0 (``lse-data``) OHLCV candles.

An optional, key-gated source. It registers under ``lse`` so ``source="lse"``
validates and resolves, but it sits in **no** fallback chain: nothing reaches it
unless the caller names it, or a user puts it in a ``MARKET_DATA_ORDER_*``
override. That keeps the default chains (Yahoo, CCXT, akshare, ...) unchanged
while the key is unset.

The vendor SDK is imported lazily, so a base install without
``lse-data[frames]`` still boots: :meth:`DataLoader.is_available` reports
``False`` and the registry skips the loader.

Symbol convention (Vibe-Trading -> LSE):
  * ``AAPL.US`` -> ``AAPL`` (the venue suffix is stripped)
  * ``VOD.L``   -> ``VOD``
  * ``BTC-USDT`` -> ``BTCUSDT`` (separators dropped, as the vendor writes pairs)

Two failures get a plain message instead of a traceback:

* ``LSE_API_KEY`` is unset -> :class:`LSEAuthError` naming the env var.
* the symbol lives on a paid feed (CME Globex, Nasdaq TotalView) ->
  :class:`LSEPaidFeedError` naming the feed and the cheapest plan.

Macro series and option chains are served by :meth:`DataLoader.fetch_series`
and :meth:`DataLoader.fetch_options`. The backtest pipeline consumes OHLCV
frames only, so those two are adapter methods for tools and scripts, not part
of the loader contract.
"""

from __future__ import annotations

import importlib.util
import logging
from typing import Any, Dict, List, Optional

import pandas as pd

from backtest.loaders.base import (
    SourceRefusal,
    cached_loader_fetch,
    label_intraday_bars,
    validate_date_range,
    validate_ohlc,
)
from backtest.loaders.registry import register

logger = logging.getLogger(__name__)

_API_KEY_ENV = "LSE_API_KEY"
_PACKAGE = "lse"
_SIGNUP_URL = "https://londonstrategicedge.com"
_OHLCV_COLUMNS = ["open", "high", "low", "close", "volume"]

#: Feeds the vendor sells separately (mirrors ``lse.PAID_FEEDS``). A symbol that
#: lives only on one of them answers ``plan-required``.
PAID_FEEDS = frozenset({"cme", "nasdaq"})

#: Project interval -> vendor timeframe. The vendor also serves ``1s``/``5s``/
#: ``15s``/``30s`` and ``tick``; the project's interval map stops at minutes.
_TIMEFRAMES = {
    "1m": "1m",
    "3m": "3m",
    "5m": "5m",
    "15m": "15m",
    "30m": "30m",
    "1h": "1h",
    "4h": "4h",
    "1d": "1d",
    "1w": "1w",
    "1mo": "1mo",
}
_DAILY_INTERVALS = frozenset({"1d", "1w", "1mo"})

#: Venue suffixes the project appends to a symbol. Longest first, so ``.TWO``
#: is tried before ``.TO`` and ``.T``.
_VENUE_SUFFIXES = tuple(
    sorted(
        (
            ".US", ".L", ".TO", ".V", ".HK", ".SH", ".SZ", ".DE", ".PA", ".AS",
            ".MI", ".SW", ".WA", ".TW", ".TWO", ".KS", ".KQ", ".BA", ".SA",
            ".AX", ".SI", ".NS", ".BO", ".VN", ".T",
        ),
        key=len,
        reverse=True,
    )
)


class LSEAuthError(SourceRefusal):
    """``LSE_API_KEY`` is missing, or the vendor rejected it."""


class LSEPaidFeedError(SourceRefusal):
    """The symbol needs a paid LSE feed (CME Globex or Nasdaq TotalView)."""


class LSEPlanLimitError(SourceRefusal):
    """The plan does not include the requested history window."""


class LSERateLimitError(SourceRefusal):
    """The vendor rate-limited the request (HTTP 429)."""


class LSESymbolError(SourceRefusal):
    """The vendor does not serve the requested symbol."""


#: Vendor refusal codes that mean "slow down" and "no such symbol".
_RATE_LIMIT_CODES = frozenset({"rate-limited", "rate_limited", "too-many-requests"})
_UNKNOWN_SYMBOL_CODES = frozenset(
    {"not-found", "unknown-symbol", "symbol-not-found", "no-data"}
)


def _missing_key_message() -> str:
    """Return the message shown when no key is configured."""
    return (
        f'{_API_KEY_ENV} is not set, so source="lse" cannot fetch data. Add '
        f"{_API_KEY_ENV}=<your key> to agent/.env (or ~/.vibe-trading/.env) and "
        f"restart the backend. Get a key at {_SIGNUP_URL}."
    )


def _paid_feed_message(symbol: str, plan: Optional[dict] = None) -> str:
    """Return the message shown when a symbol needs a paid feed.

    Args:
        symbol: The project symbol that was requested.
        plan: The vendor's ``required_plan`` payload, when it sent one.

    Returns:
        A sentence naming the feed, the plan and the next step.
    """
    name = ""
    if isinstance(plan, dict):
        name = str(plan.get("name") or plan.get("plan") or plan.get("code") or "")
    upgrade = f" The cheapest plan that opens it is {name}." if name else ""
    return (
        f"LSE symbol {symbol!r} needs a paid London Strategic Edge feed "
        "(CME Globex or Nasdaq TotalView), which your "
        f"{_API_KEY_ENV} does not include.{upgrade} Use another source for this "
        f"symbol, or upgrade the plan at {_SIGNUP_URL}."
    )


def _rate_limit_message(symbol: str) -> str:
    """Return the message shown when the vendor rate-limits a read.

    Args:
        symbol: The project symbol that was requested.

    Returns:
        A sentence naming the limit and the next step.
    """
    return (
        f"London Strategic Edge rate limit reached while reading {symbol!r}. "
        "Wait a minute and retry, ask for a shorter window, or request fewer "
        "symbols at once."
    )


def _history_limit_message(symbol: str, detail: str = "") -> str:
    """Return the message shown when the plan's history window is too short.

    Args:
        symbol: The project symbol that was requested.
        detail: The vendor's own explanation, when it sent one.

    Returns:
        A sentence naming the limit and the next step.
    """
    reason = f" The vendor said: {detail}." if detail else ""
    return (
        f"London Strategic Edge plan does not include the requested history for "
        f"{symbol!r}.{reason} Ask for a shorter window or upgrade the plan at "
        f"{_SIGNUP_URL}."
    )


def _symbol_message(symbol: str, detail: str = "") -> str:
    """Return the message shown when the vendor does not serve a symbol.

    Args:
        symbol: The project symbol that was requested.
        detail: The vendor's own explanation, when it sent one.

    Returns:
        A sentence naming the symbol and the next step.
    """
    reason = f" The vendor said: {detail}." if detail else ""
    return (
        f"London Strategic Edge does not serve {symbol!r}.{reason} Check the "
        "ticker with search_symbol, or use another source for this symbol."
    )


def _api_key() -> str:
    """Return the configured LSE key, or an empty string."""
    from src.config.accessor import get_env_config

    return (get_env_config().data.lse_api_key or "").strip()


def _to_lse_symbol(code: str) -> str:
    """Translate a project symbol into the vendor's ticker.

    Args:
        code: Project symbol such as ``AAPL.US``, ``VOD.L`` or ``BTC-USDT``.

    Returns:
        The venue suffix stripped, separators dropped, uppercased.
    """
    upper = str(code).strip().upper()
    for suffix in _VENUE_SUFFIXES:
        if upper.endswith(suffix):
            upper = upper[: -len(suffix)]
            break
    return upper.replace("-", "").replace("/", "").replace("_", "")


def _to_lse_timeframe(interval: str) -> Optional[str]:
    """Map a project interval onto a vendor timeframe.

    Args:
        interval: Backtest interval such as ``1D``, ``1H``, ``5m``, ``30min``
            or ``1M``.

    Returns:
        The vendor timeframe, or ``None`` when the interval is not served.
    """
    raw = str(interval or "1D").strip()
    if not raw:
        return None
    # Project convention: a bare trailing uppercase ``M`` is a month, a
    # lowercase ``m`` is a minute.
    if raw.endswith("M") and not raw.lower().endswith("min"):
        return "1mo"
    lowered = raw.lower()
    if lowered.endswith("min"):
        lowered = lowered[:-3] + "m"
    if lowered in {"d", "day", "daily"}:
        lowered = "1d"
    if lowered in {"w", "week", "weekly"}:
        lowered = "1w"
    if lowered in {"mo", "mon", "mth", "month", "monthly"}:
        return "1mo"
    return _TIMEFRAMES.get(lowered)


def _row_limit(timeframe: str) -> int:
    """Return the row cap for one read.

    Daily-and-coarser windows stay small; intraday windows need room for a
    multi-year backtest, and the vendor pages the read internally.
    """
    return 5_000 if timeframe in _DAILY_INTERVALS else 100_000


def _client(api_key: str) -> Any:
    """Build an LSE client. The SDK is imported here, never at module import."""
    from lse import LSE

    return LSE(api_key=api_key)


def _translate(exc: Exception, symbol: str) -> Exception:
    """Turn a vendor error into a clear project error where possible.

    Args:
        exc: The exception the SDK raised.
        symbol: The project symbol that was requested.

    Returns:
        :class:`LSEAuthError` for a rejected key, :class:`LSEPaidFeedError` for
        a paid feed, otherwise ``exc`` unchanged.
    """
    try:
        from lse import LSEError
    except Exception:  # pragma: no cover - SDK missing, nothing to translate
        return exc
    if not isinstance(exc, LSEError):
        return exc
    code = str(getattr(exc, "code", "") or "")
    # A plan refusal arrives as 403, so it must be read before the status is
    # treated as a bad key.
    if code == "plan-required" or getattr(exc, "required_plan", None):
        return LSEPaidFeedError(_paid_feed_message(symbol, getattr(exc, "required_plan", None)))
    # A rate limit and an unknown ticker are ordinary answers, not crashes: each
    # gets its own sentence so the caller can act on it.
    if exc.status == 429 or code in _RATE_LIMIT_CODES:
        return LSERateLimitError(_rate_limit_message(symbol))
    if code == "history-limit":
        return LSEPlanLimitError(_history_limit_message(symbol, exc.message))
    if exc.status == 404 or code in _UNKNOWN_SYMBOL_CODES:
        return LSESymbolError(_symbol_message(symbol, exc.message))
    if exc.status in (401, 403) or code in {"unauthorized", "invalid-key", "auth-required"}:
        return LSEAuthError(
            f"LSE rejected {_API_KEY_ENV}: {exc.message}. Check the key in "
            "agent/.env (or ~/.vibe-trading/.env)."
        )
    return exc


def _close(client: Any) -> None:
    """Disconnect a client, ignoring a close on a client that never connected."""
    disconnect = getattr(client, "disconnect", None)
    if callable(disconnect):
        try:
            disconnect()
        except Exception:  # noqa: BLE001 - closing must never mask the result
            pass


def _frame_from_rows(
    rows: List[dict],
    *,
    code: str,
    timeframe: str,
    interval: str,
    start_date: str,
    end_date: str,
) -> Optional[pd.DataFrame]:
    """Normalize vendor candle rows into the project's OHLCV frame.

    Args:
        rows: Rows from ``client.candles``: ``timestamp`` (ISO 8601, UTC),
            ``open``, ``high``, ``low``, ``close``, ``volume``.
        code: Project symbol the frame belongs to.
        timeframe: Vendor timeframe the rows were read at.
        interval: Project interval the caller asked for.
        start_date: Inclusive window start.
        end_date: Inclusive window end.

    Returns:
        A frame indexed by ``trade_date`` with float OHLCV columns, or ``None``
        when the window holds no usable bar.
    """
    if not rows:
        return None
    df = pd.DataFrame(rows)
    if "timestamp" not in df.columns:
        logger.warning("lse returned rows without a timestamp for %s", code)
        return None
    df["trade_date"] = pd.to_datetime(df["timestamp"], utc=True, format="ISO8601")
    df = df.set_index("trade_date").sort_index()
    for column in _OHLCV_COLUMNS:
        if column not in df.columns:
            df[column] = float("nan")
    df = df[_OHLCV_COLUMNS].astype(float)
    df["volume"] = df["volume"].fillna(0.0)
    df = df.dropna(subset=["open", "high", "low", "close"])
    if df.empty:
        return None

    if timeframe in _DAILY_INTERVALS:
        # Daily-and-coarser bars keep naive session dates, like every other
        # loader in the project.
        df.index = pd.DatetimeIndex(df.index).tz_convert(None).normalize()
        df.index.name = "trade_date"
    else:
        try:
            df = label_intraday_bars(
                df,
                source="lse",
                code=code,
                interval=interval,
                start_date=start_date,
                end_date=end_date,
            )
        except ValueError as exc:
            # No exchange calendar for this symbol: keep the vendor's UTC
            # labels rather than dropping the bars.
            logger.debug("lse intraday labelling kept UTC for %s: %s", code, exc)
            df.attrs = {**df.attrs, "timezone": "UTC", "timestamp_basis": "bar_open"}

    df = validate_ohlc(df)
    df.attrs = {**df.attrs, "source": "lse"}
    return df


@register
class DataLoader:
    """London Strategic Edge Data 3.0 OHLCV loader (key-gated, optional)."""

    name = "lse"
    markets = {
        "us_equity",
        "uk_equity",
        "ca_equity",
        "crypto",
        "forex",
        "futures",
        "index",
    }
    requires_auth = True

    def __init__(self) -> None:
        """Initialize without touching the network or the credentials."""

    def is_available(self) -> bool:
        """Return whether the SDK is installed and a key is configured."""
        if importlib.util.find_spec(_PACKAGE) is None:
            return False
        return bool(_api_key())

    def fetch(
        self,
        codes: List[str],
        start_date: str,
        end_date: str,
        *,
        interval: str = "1D",
        fields: Optional[List[str]] = None,
    ) -> Dict[str, pd.DataFrame]:
        """Fetch OHLCV history keyed by the original project symbols.

        Args:
            codes: Project symbols such as ``AAPL.US`` or ``BTC-USDT``.
            start_date: Inclusive start date in ``YYYY-MM-DD`` format.
            end_date: Inclusive end date in ``YYYY-MM-DD`` format.
            interval: Backtest interval; see :data:`_TIMEFRAMES`.
            fields: Ignored; included for interface compatibility.

        Returns:
            Mapping of input symbol to a ``trade_date``-indexed OHLCV frame.
            Symbols without data are omitted.

        Raises:
            ValueError: If ``start_date`` > ``end_date``.
            LSEAuthError: If ``LSE_API_KEY`` is unset or rejected.
            LSEPaidFeedError: If every requested symbol needs a paid feed.
        """
        del fields
        validate_date_range(start_date, end_date)

        timeframe = _to_lse_timeframe(interval)
        if timeframe is None:
            logger.warning(
                "lse does not serve interval=%r; supported: %s",
                interval,
                sorted(_TIMEFRAMES),
            )
            return {}

        api_key = _api_key()
        if not api_key:
            raise LSEAuthError(_missing_key_message())

        result: Dict[str, pd.DataFrame] = {}
        paid: List[str] = []
        failures: List[Exception] = []
        for code in codes:
            try:
                df = cached_loader_fetch(
                    source=self.name,
                    symbol=code,
                    timeframe=interval,
                    start_date=start_date,
                    end_date=end_date,
                    fields=None,
                    fetch=lambda code=code: self._fetch_one(
                        code, timeframe, interval, start_date, end_date, api_key
                    ),
                )
            except LSEAuthError:
                raise
            except LSEPaidFeedError as exc:
                paid.append(str(exc))
                failures.append(exc)
                logger.warning("lse skipped %s: %s", code, exc)
                continue
            except Exception as exc:  # noqa: BLE001 - one symbol must not abort the batch
                failures.append(exc)
                logger.warning("lse failed for %s: %s", code, exc)
                continue
            if df is not None and not df.empty:
                result[code] = df

        # A batch that came back empty is never an empty window: the caller must
        # see why (paid feed, rate limit, unknown ticker, rejected key).
        if not result:
            if paid:
                raise LSEPaidFeedError(paid[0])
            if failures:
                raise failures[0]
        return result

    def _fetch_one(
        self,
        code: str,
        timeframe: str,
        interval: str,
        start_date: str,
        end_date: str,
        api_key: str,
    ) -> Optional[pd.DataFrame]:
        """Fetch and normalize one symbol's candles."""
        client = _client(api_key)
        try:
            rows = client.candles(
                _to_lse_symbol(code),
                timeframe,
                start=start_date,
                end=end_date,
                limit=_row_limit(timeframe),
                order="asc",
            )
        except Exception as exc:
            raise _translate(exc, code) from exc
        finally:
            _close(client)
        return _frame_from_rows(
            rows,
            code=code,
            timeframe=timeframe,
            interval=interval,
            start_date=start_date,
            end_date=end_date,
        )

    def fetch_series(
        self,
        symbols: List[str],
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        *,
        limit: int = 5_000,
    ) -> Dict[str, pd.DataFrame]:
        """Fetch macro observations and bond yields as ``(date, value)`` frames.

        Not part of the loader contract: the backtest pipeline consumes OHLCV
        only. This is the adapter method for tools and scripts.

        Args:
            symbols: Series codes such as ``US10Y`` or ``US.core_inflation_rate``.
            start_date: Optional inclusive start date.
            end_date: Optional inclusive end date.
            limit: Maximum rows per series.

        Returns:
            Mapping of series code to a frame indexed by ``date`` with a float
            ``value`` column. Series without rows are omitted.

        Raises:
            LSEAuthError: If ``LSE_API_KEY`` is unset or rejected.
        """
        api_key = _api_key()
        if not api_key:
            raise LSEAuthError(_missing_key_message())

        client = _client(api_key)
        result: Dict[str, pd.DataFrame] = {}
        failures: List[Exception] = []
        try:
            for symbol in symbols:
                try:
                    rows = client.series(
                        symbol, start=start_date, end=end_date, limit=limit
                    )
                except Exception as exc:
                    translated = _translate(exc, symbol)
                    if isinstance(translated, LSEAuthError):
                        raise translated from exc
                    failures.append(translated)
                    logger.warning("lse series failed for %s: %s", symbol, translated)
                    continue
                frame = _series_frame(rows)
                if frame is not None:
                    result[symbol] = frame
            # Nothing came back: say why instead of returning an empty mapping.
            if not result and failures:
                raise failures[0]
        finally:
            _close(client)
        return result

    def fetch_options(
        self,
        underlying: str,
        *,
        option_type: Optional[str] = None,
        expiry: Optional[str] = None,
        strike: Any = None,
        min_dte: Optional[int] = None,
        max_dte: Optional[int] = None,
        limit: int = 5_000,
    ) -> pd.DataFrame:
        """Fetch one underlying's option chain as a flat frame.

        Args:
            underlying: Ticker or company name.
            option_type: ``"call"`` or ``"put"``; both when omitted.
            expiry: Expiry date filter.
            strike: One strike, or an inclusive ``(low, high)`` window.
            min_dte: Minimum days to expiry.
            max_dte: Maximum days to expiry.
            limit: Maximum contracts.

        Returns:
            One row per contract. Empty when the chain has no rows.

        Raises:
            LSEAuthError: If ``LSE_API_KEY`` is unset or rejected.
            LSEPaidFeedError: If the chain needs a paid feed.
        """
        api_key = _api_key()
        if not api_key:
            raise LSEAuthError(_missing_key_message())

        client = _client(api_key)
        try:
            rows = client.options(
                underlying,
                type=option_type,
                expiry=expiry,
                strike=strike,
                min_dte=min_dte,
                max_dte=max_dte,
                limit=limit,
            )
        except Exception as exc:
            raise _translate(exc, underlying) from exc
        finally:
            _close(client)
        return pd.DataFrame(rows or [])


def _series_frame(rows: List[dict]) -> Optional[pd.DataFrame]:
    """Normalize ``client.series`` rows into a ``date``-indexed frame."""
    if not rows:
        return None
    df = pd.DataFrame(rows)
    if "date" not in df.columns or "value" not in df.columns:
        return None
    df["date"] = pd.to_datetime(df["date"], utc=True, errors="coerce")
    df = df.dropna(subset=["date"]).set_index("date").sort_index()
    df["value"] = pd.to_numeric(df["value"], errors="coerce")
    df = df.dropna(subset=["value"])
    if df.empty:
        return None
    df.index.name = "date"
    df.attrs = {"source": "lse"}
    return df[["value"]]
