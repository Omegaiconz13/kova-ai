"""Regression tests for S1 portfolio and Shadow Account review fixes."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pandas as pd
import pytest

from src.portfolio import service as portfolio_service
from src.portfolio.config import PortfolioSettingsStore, parse_settings
from src.portfolio.fx import build_rates
from src.portfolio.normalization import (
    account_cash_usd,
    account_total_usd,
    normalize_position,
    value_position,
)
from src.portfolio.service import PortfolioService
from src.portfolio.store import PortfolioStore
from src.shadow_account.models import ShadowProfile, ShadowRule
from src.shadow_account.scanner import scan_today_signals
from src.shadow_account.storage import load_profile, runs_dir

RATES = build_rates(Decimal("7.2"), Decimal("7.8"))
CSV_HEADER = (
    "ISIN;Name;Typ;Anzahl;Kaufpreis;Aktueller Kurs;Aktueller Wert;Währung;"
    "Wechselkurs;Region;Land;Sektor;Portfolioname;Portfolio ID"
)
CSV_ROW = "IE00B4L5Y983;Example ETF;ETF;10;8;10;100;EUR;1;Welt;;;Private account;one\n"


def _fx() -> tuple[Decimal, Decimal, str]:
    return (Decimal("7.2"), Decimal("7.8"), "2026-10-23T00:00:00Z")


def _rule(rule_id: str, entry_condition: dict[str, object]) -> ShadowRule:
    return ShadowRule(
        rule_id=rule_id,
        human_text="momentum entry",
        entry_condition=entry_condition,
        exit_condition={},
        holding_days_range=(3, 7),
        support_count=5,
        coverage_rate=0.5,
        sample_trades=("AAPL@2026-01-01",),
    )


def _profile(
    entry_condition: dict[str, object] | None = None,
    rules: tuple[ShadowRule, ...] | None = None,
) -> ShadowProfile:
    return ShadowProfile(
        shadow_id="shadow_test",
        created_at="2026-01-01T00:00:00Z",
        journal_hash="hash",
        source_market="us",
        profitable_roundtrips=5,
        total_roundtrips=8,
        date_range=("2026-01-01", "2026-02-01"),
        profile_text="test profile",
        rules=rules if rules is not None else (_rule("R1", entry_condition or {"market": "us"}),),
        preferred_markets=("us",),
        typical_holding_days=(5.0, 7.0),
    )


def _bars(closes: list[float], volumes: list[float] | None = None) -> pd.DataFrame:
    index = pd.date_range("2026-04-01", periods=len(closes), freq="D")
    data: dict[str, list[float]] = {
        "open": closes,
        "high": [c * 1.01 for c in closes],
        "low": [c * 0.99 for c in closes],
        "close": closes,
    }
    if volumes is not None:
        data["volume"] = volumes
    return pd.DataFrame(data, index=index)


def _service(
    tmp_path,
    broker: str,
    profile_id: str,
    *,
    account: dict,
    positions: dict,
    quote=None,
    longbridge_quotes=None,
) -> PortfolioService:
    settings = PortfolioSettingsStore(tmp_path / "portfolio.json")
    settings.connection_store.ensure(broker, profile_id, broker)
    settings.save(
        {
            "display_currency": "USD",
            "sources": [{"connection_id": broker, "label": broker, "order": 0}],
        }
    )
    return PortfolioService(
        PortfolioStore(tmp_path / "portfolio.sqlite3"),
        settings_store=settings,
        get_account=lambda *args, **kwargs: account,
        get_positions=lambda *args, **kwargs: positions,
        get_quote=quote or (lambda *args, **kwargs: {}),
        get_longbridge_quotes=longbridge_quotes,
        fx_fetcher=_fx,
    )


# Finding 1: unparseable conditions must fail closed.


@pytest.mark.parametrize(
    "condition",
    [
        (">", "abc"),
        (">", None),
        ("~", 0.05),
        {"min": "abc", "max": "def"},
        {"min": "abc"},
        {},
    ],
)
def test_scanner_rejects_unparseable_conditions(condition) -> None:
    profile = _profile({"market": "us", "prior_5d_return": condition})
    frame = _bars([10, 10.2, 10.4, 10.5, 10.7, 11.4], [100, 100, 100, 100, 100, 180])

    matches = scan_today_signals(
        profile, target_date="2026-04-06", price_frames={"AAPL.US": frame}
    )

    assert matches == []


def _scanner_symbols(condition: dict[str, object]) -> list[str]:
    profile = _profile({"market": "us", "prior_5d_return": condition})
    frame = _bars([10, 10.2, 10.4, 10.5, 10.7, 11.4], [100, 100, 100, 100, 100, 180])
    matches = scan_today_signals(
        profile, target_date="2026-04-06", price_frames={"AAPL.US": frame}
    )
    return [match["symbol"] for match in matches]


def test_scanner_dict_threshold_min_only() -> None:
    assert _scanner_symbols({"min": 0.10}) == ["AAPL.US"]
    assert _scanner_symbols({"min": 0.20}) == []


def test_scanner_dict_threshold_max_only() -> None:
    assert _scanner_symbols({"max": 0.20}) == ["AAPL.US"]
    assert _scanner_symbols({"max": 0.10}) == []


def test_scanner_dict_threshold_both_bounds() -> None:
    assert _scanner_symbols({"min": 0.10, "max": 0.20}) == ["AAPL.US"]
    assert _scanner_symbols({"min": 0.15, "max": 0.20}) == []
    assert _scanner_symbols({"min": 0.10, "max": 0.12}) == []


@pytest.mark.parametrize(
    "condition",
    [
        {"min": "abc"},
        {"max": "abc"},
        {"min": None},
        {"max": None},
        {"min": 0.05, "max": "abc"},
        {},
    ],
)
def test_scanner_dict_threshold_unparseable_or_missing_bounds_fail_closed(
    condition,
) -> None:
    assert _scanner_symbols(condition) == []


# Finding 2: volume/amount aliases must not create duplicate volume columns.


@pytest.mark.parametrize(
    "extra",
    [
        {"amount": [1000] * 6},
        {"vol": [100, 100, 100, 100, 100, 180], "amount": [1000] * 6},
    ],
)
def test_scanner_handles_volume_and_amount_columns(extra) -> None:
    profile = _profile({"market": "us", "prior_5d_return": (">", 0.05)})
    frame = _bars([10, 10.2, 10.4, 10.5, 10.7, 11.4], [100, 100, 100, 100, 100, 180])
    for key, value in extra.items():
        frame[key] = value

    matches = scan_today_signals(
        profile, target_date="2026-04-06", price_frames={"AAPL.US": frame}
    )

    assert [match["symbol"] for match in matches] == ["AAPL.US"]


def test_scanner_uses_vol_or_amount_when_volume_absent() -> None:
    profile = _profile({"market": "us", "prior_5d_return": (">", 0.05)})
    frame = _bars([10, 10.2, 10.4, 10.5, 10.7, 11.4])
    frame["vol"] = [100, 100, 100, 100, 100, 180]
    frame["amount"] = [1000] * 6

    matches = scan_today_signals(
        profile, target_date="2026-04-06", price_frames={"AAPL.US": frame}
    )

    assert [match["symbol"] for match in matches] == ["AAPL.US"]


def test_scanner_uses_amount_when_volume_and_vol_absent() -> None:
    profile = _profile({"market": "us", "volume_ratio": (">", 1.5)})
    frame = _bars([10, 10.2, 10.4, 10.5, 10.7, 11.4])
    frame["amount"] = [100, 100, 100, 100, 100, 180]

    matches = scan_today_signals(
        profile, target_date="2026-04-06", price_frames={"AAPL.US": frame}
    )

    assert [match["symbol"] for match in matches] == ["AAPL.US"]


# Finding 3: account_total_usd must honor fallback when no total row exists.


def test_account_total_uses_fallback_when_no_total_rows() -> None:
    fallback = Decimal("123.45")

    assert account_total_usd("longbridge", {"balances": []}, RATES, fallback) == fallback
    assert (
        account_total_usd(
            "longbridge", {"balances": [{"currency": "USD"}]}, RATES, fallback
        )
        == fallback
    )
    assert account_total_usd("ibkr", {"summary": []}, RATES, fallback) == fallback
    assert (
        account_total_usd(
            "ibkr",
            {"summary": [{"tag": "TotalCashValue", "value": "10", "currency": "USD"}]},
            RATES,
            fallback,
        )
        == fallback
    )


# Finding 4: position price errors are redacted and sanitized on read.


def test_price_errors_are_redacted_and_sanitized_on_read(tmp_path) -> None:
    secret = (
        "quote failed https://api.example/read?signature=synthetic-signature"
        "&api_key=synthetic-key Authorization: Bearer synthetic-bearer"
    )
    service = _service(
        tmp_path,
        "ibkr",
        "ibkr-live-local-readonly",
        account={"summary": [{"tag": "NetLiquidation", "value": "1000", "currency": "USD"}]},
        positions={
            "positions": [
                {
                    "symbol": "AAPL",
                    "sec_type": "STK",
                    "exchange": "SMART",
                    "currency": "USD",
                    "position": 1,
                    "avg_cost": 100,
                }
            ]
        },
        quote=lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError(secret)),
    )

    snapshot = service.refresh()

    assert "synthetic-" not in json.dumps(snapshot)
    assert snapshot["positions"][0]["price_error"]
    assert "synthetic-" not in snapshot["positions"][0]["price_error"]

    snapshot["snapshot_id"] = "legacy-price-error"
    snapshot["positions"][0]["price_error"] = secret
    service.store.save_snapshot(snapshot)

    assert "synthetic-" not in json.dumps(service.snapshot_by_id("legacy-price-error"))
    assert "synthetic-" not in json.dumps(service.latest())
    assert "synthetic-signature" in service.store.get("legacy-price-error")["positions"][0]["price_error"]


def test_longbridge_quote_errors_are_redacted(tmp_path) -> None:
    secret = (
        "quote failed https://api.example/read?signature=synthetic-signature "
        "Authorization: Bearer synthetic-bearer"
    )
    service = _service(
        tmp_path,
        "longbridge",
        "longbridge-live-sdk-readonly",
        account={"balances": [{"net_assets": "1000", "currency": "USD"}]},
        positions={
            "positions": [
                {
                    "symbol": "700.HK",
                    "quantity": 10,
                    "cost_price": 300,
                    "currency": "HKD",
                    "market": "HK",
                }
            ]
        },
        longbridge_quotes=lambda *args, **kwargs: (_ for _ in ()).throw(
            RuntimeError(secret)
        ),
    )

    snapshot = service.refresh()

    assert "synthetic-" not in json.dumps(snapshot)
    assert snapshot["positions"][0]["price_error"]
    assert "synthetic-" not in snapshot["positions"][0]["price_error"]


# Finding 5: fractional thresholds must not become a one-day window.


def test_scanner_fractional_threshold_uses_default_window() -> None:
    profile = _profile({"market": "us", "prior_5d_return": (">", 0.05)})
    frame = _bars([10.5, 10.5, 10.5, 10.5, 10.5, 10.0, 10.6])

    matches = scan_today_signals(
        profile, target_date="2026-04-07", price_frames={"AAPL.US": frame}
    )

    assert matches == []


def test_scanner_honors_explicit_window_key() -> None:
    profile = _profile({"market": "us", "prior_return": (">", 0.05), "window": 2})
    frame = _bars([10.5, 10.5, 10.5, 10.0, 10.0, 10.1, 10.6])

    matches = scan_today_signals(
        profile, target_date="2026-04-07", price_frames={"AAPL.US": frame}
    )

    assert [match["symbol"] for match in matches] == ["AAPL.US"]


# Finding 6: per-market caps and dedupe span every rule in the same market.


def test_scanner_caps_and_dedupes_across_rules_in_same_market() -> None:
    condition = {"market": "us", "prior_5d_return": (">", 0.05)}
    profile = _profile(rules=(_rule("R1", condition), _rule("R2", condition)))
    frame = _bars([10, 10.2, 10.4, 10.5, 10.7, 11.4], [100, 100, 100, 100, 100, 180])
    frames = {symbol: frame for symbol in ["AAPL.US", "MSFT.US", "NVDA.US"]}

    capped = scan_today_signals(
        profile, target_date="2026-04-06", per_market=2, price_frames=frames
    )
    assert [match["symbol"] for match in capped] == ["AAPL.US", "MSFT.US"]
    assert len({match["symbol"] for match in capped}) == len(capped)

    single = scan_today_signals(
        profile, target_date="2026-04-06", per_market=1, price_frames=frames
    )
    assert [match["symbol"] for match in single] == ["AAPL.US"]


# Finding 7: a negative account total must not produce negative cash.


def test_negative_account_total_does_not_produce_negative_cash(tmp_path) -> None:
    service = _service(
        tmp_path,
        "longbridge",
        "longbridge-live-sdk-readonly",
        account={
            "balances": [
                {"net_assets": "-500", "total_cash": "100", "currency": "USD"}
            ]
        },
        positions={"positions": []},
    )

    snapshot = service.refresh()

    account = snapshot["accounts"][0]
    assert account["cash_usd"] == 0.0
    assert account["total_usd"] == -500.0


# Finding 8: explicit null order must raise ValueError, not TypeError.


def test_parse_settings_rejects_explicit_null_order(tmp_path) -> None:
    store = PortfolioSettingsStore(tmp_path / "portfolio.json")
    store.connection_store.ensure("ibkr", "ibkr-live-local-readonly", "IBKR")

    with pytest.raises(ValueError, match="order must be an integer"):
        parse_settings(
            {
                "display_currency": "USD",
                "sources": [{"connection_id": "ibkr", "order": None}],
            },
            store.connection_store,
        )


def test_parse_settings_rejects_explicit_null_order_for_extraetf(tmp_path) -> None:
    store = PortfolioSettingsStore(tmp_path / "portfolio.json")
    now = datetime.now(timezone.utc)
    imported = store.import_store.create(
        csv_text=CSV_HEADER + "\n" + CSV_ROW,
        label="Private import",
        source_mtime=(now - timedelta(hours=1)).isoformat(),
        expected_positions=1,
        max_age_days=7,
    )

    with pytest.raises(ValueError, match="order must be an integer"):
        parse_settings(
            {
                "display_currency": "USD",
                "sources": [
                    {
                        "connection_id": imported["id"],
                        "source_kind": "extraetf",
                        "label": "Private import",
                        "order": None,
                    }
                ],
            },
            store.connection_store,
            store.import_store,
        )


# Finding 9: shadow ids cannot escape the Shadow Account directories.


@pytest.mark.parametrize("bad_id", ["../escape", "a/b", "..", ".hidden", "x" * 81])
def test_shadow_storage_rejects_traversal_ids(tmp_path, monkeypatch, bad_id) -> None:
    monkeypatch.setenv("VIBE_TRADING_HOME", str(tmp_path))

    with pytest.raises(ValueError):
        load_profile(bad_id)
    with pytest.raises(ValueError):
        runs_dir(bad_id)


def test_shadow_storage_does_not_read_outside_profiles_dir(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("VIBE_TRADING_HOME", str(tmp_path))
    profile = _profile()
    (tmp_path / "escape.json").write_text(
        json.dumps(profile.to_dict()), encoding="utf-8"
    )

    with pytest.raises(ValueError):
        load_profile("../escape")
    with pytest.raises(ValueError):
        runs_dir("../escape")
    assert not (tmp_path / "escape").exists()


def test_shadow_tool_rejects_traversal_id(tmp_path, monkeypatch) -> None:
    from src.config.accessor import get_env_config
    from src.tools.path_utils import FileRoots
    from src.tools.shadow_account_tool import ScanShadowSignalsTool

    monkeypatch.setenv("VIBE_TRADING_HOME", str(tmp_path))
    tool = ScanShadowSignalsTool(roots=FileRoots.from_config(get_env_config().api))

    result = json.loads(tool.execute(shadow_id="../escape"))

    assert result["status"] == "error"
    assert "invalid shadow_id" in result["error"]


# Finding 10: OKX swaps use signed quantity/notional and consistent P&L.


def test_okx_swap_short_uses_signed_notional_and_pnl() -> None:
    row = normalize_position(
        "okx",
        {
            "symbol": "BTC-USDT-SWAP",
            "position_side": "short",
            "quantity": 1,
            "mark_price": 60000,
            "notional_usd": -600,
            "average_cost": 62000,
            "unrealized_pnl": 4000,
        },
    )

    assert row["quantity"] == -1.0
    assert row["market_price"] == 60000.0
    assert row["quote_symbol"] == "BTC-USDT-SWAP"

    valued = value_position(row, rates=RATES)
    assert valued["priced"] is True
    assert valued["market_value_usd"] == -600.0
    assert valued["market_value_cny"] == -4320.0
    assert valued["unrealized_pnl_usd"] == 4000.0
    assert "source_market_value_usd" not in valued


def test_okx_swap_short_without_notional_derives_signed_value_and_pnl() -> None:
    row = normalize_position(
        "okx",
        {
            "symbol": "ETH-USDT-SWAP",
            "side": "short",
            "quantity": 10,
            "average_cost": 3000,
            "market_price": 2800,
        },
    )

    assert row["quantity"] == -10.0
    valued = value_position(row, rates=RATES)
    assert valued["market_value_usd"] == -28000.0
    assert valued["unrealized_pnl_usd"] == 2000.0


def test_okx_swap_long_uses_notional_usd() -> None:
    row = normalize_position(
        "okx",
        {
            "symbol": "BTC-USDT-SWAP",
            "position_side": "long",
            "quantity": 1,
            "mark_price": 60000,
            "notional_usd": 600,
            "average_cost": 59000,
            "unrealized_pnl": 1000,
        },
    )

    valued = value_position(row, rates=RATES)
    assert valued["market_value_usd"] == 600.0
    assert valued["unrealized_pnl_usd"] == 1000.0


def test_okx_swap_snapshot_coverage_is_bounded(tmp_path) -> None:
    service = _service(
        tmp_path,
        "okx-swap",
        "okx-live-sdk-readonly",
        account={"account": {"total_equity": "1000", "details": []}},
        positions={
            "positions": [
                {
                    "symbol": "BTC-USDT-SWAP",
                    "position_side": "long",
                    "quantity": 1,
                    "mark_price": 60000,
                    "notional_usd": 60000,
                    "average_cost": 59000,
                    "unrealized_pnl": 1000,
                }
            ]
        },
        quote=lambda *args, **kwargs: {"quote": {"last": 60000}},
    )

    snapshot = service.refresh()

    assert snapshot["positions"][0]["market_value_usd"] == 60000.0
    assert snapshot["valuation"]["identified_coverage"] <= 1.0


# Finding 11: combined holdings keep unknown P&L as None.


def test_combined_holdings_propagates_unknown_pnl() -> None:
    rows = [
        {
            "symbol": "AAPL.US",
            "broker": "ibkr",
            "market": "US",
            "currency": "USD",
            "asset_type": "stock",
            "market_value_usd": 100,
            "market_value_cny": 720,
            "unrealized_pnl_usd": 10,
        },
        {
            "symbol": "AAPL.US",
            "broker": "longbridge",
            "market": "US",
            "currency": "USD",
            "asset_type": "stock",
            "market_value_usd": 50,
            "market_value_cny": 360,
            "unrealized_pnl_usd": None,
        },
    ]

    combined = PortfolioService._combine_holdings(rows)

    assert len(combined) == 1
    assert combined[0]["market_value_usd"] == 150.0
    assert combined[0]["unrealized_pnl_usd"] is None

    rows[1]["unrealized_pnl_usd"] = -5
    combined = PortfolioService._combine_holdings(rows)
    assert combined[0]["unrealized_pnl_usd"] == 5.0


def test_analysis_context_keeps_unknown_combined_pnl_as_none(tmp_path) -> None:
    settings = PortfolioSettingsStore(tmp_path / "portfolio.json")
    settings.connection_store.ensure("ibkr", "ibkr-live-local-readonly", "IBKR")
    settings.save(
        {
            "display_currency": "USD",
            "sources": [{"connection_id": "ibkr", "label": "IBKR", "order": 0}],
        }
    )
    store = PortfolioStore(tmp_path / "portfolio.sqlite3")
    store.save_snapshot(
        {
            "snapshot_id": "s1",
            "valuation_version": portfolio_service.PORTFOLIO_VALUATION_VERSION,
            "created_at": "2026-10-23T00:00:00Z",
            "complete": True,
            "totals": {"usd": 150.0, "cny": 1080.0, "display": 150.0},
            "accounts": [{"source_id": "ibkr", "broker": "ibkr", "status": "ok"}],
            "positions": [],
            "combined_holdings": [
                {
                    "canonical_id": "US:AAPL",
                    "symbol": "AAPL",
                    "asset_type": "stock",
                    "markets": ["US"],
                    "brokers": ["ibkr", "longbridge"],
                    "market_value_usd": 150.0,
                    "market_value_cny": 1080.0,
                    "unrealized_pnl_usd": None,
                }
            ],
            "warnings": [],
        }
    )

    context = PortfolioService(store, settings_store=settings).analysis_context()

    assert context["holdings"][0]["unrealized_pnl_usd"] is None


# Finding 12: Binance USD-M quote symbol and margin-balance total.


def test_binance_usdm_normalization_and_total() -> None:
    row = normalize_position("binance", {"symbol": "BTC-USDT-PERP", "quantity": 0.01})
    assert row["quote_symbol"] == "BTC-USDT"

    account = {
        "source": "binance-usdm",
        "market_type": "usdm",
        "account": {"margin_balance": 1050.0},
    }
    assert account_total_usd("binance", account, RATES, Decimal("600")) == Decimal("1050.0")


def test_binance_usdm_cash_uses_wallet_balance() -> None:
    account = {
        "source": "binance-usdm",
        "market_type": "usdm",
        "account": {
            "wallet_balance": 1000.0,
            "margin_balance": 1050.0,
            "available_balance": 700.0,
            "total_unrealized_pnl": 50.0,
        },
    }
    assert account_cash_usd("binance", account, RATES) == Decimal("1000.0")


def test_binance_usdm_quote_symbol_and_margin_balance_total(tmp_path) -> None:
    quoted: list[str] = []
    account_payload = {
        "status": "ok",
        "source": "binance-usdm",
        "market_type": "usdm",
        "account": {
            "wallet_balance": 1000.0,
            "margin_balance": 1050.0,
            "available_balance": 700.0,
            "total_unrealized_pnl": 50.0,
        },
    }
    positions_payload = {
        "status": "ok",
        "source": "binance-usdm",
        "market_type": "usdm",
        "positions": [
            {
                "symbol": "BTC-USDT-PERP",
                "quantity": 0.01,
                "entry_price": 60000.0,
                "unrealized_pnl": 20.0,
            }
        ],
    }

    def get_quote(symbol, profile_id, **kwargs):
        quoted.append(symbol)
        return {"quote": {"last": 60000}}

    service = _service(
        tmp_path,
        "binance-usdm",
        "binance-live-sdk-readonly",
        account=account_payload,
        positions=positions_payload,
        quote=get_quote,
    )

    snapshot = service.refresh()

    assert quoted == ["BTC-USDT"]
    assert snapshot["positions"][0]["market_value_usd"] == 600.0
    assert snapshot["accounts"][0]["total_usd"] == 1050.0
    assert snapshot["accounts"][0]["cash_usd"] == 1000.0
    assert snapshot["valuation"]["cash_usd"] == 1000.0
    assert snapshot["valuation"]["unpriced_or_other_usd"] == 0.0


def test_binance_usdm_unpriced_quote_keeps_snapshot_complete(tmp_path) -> None:
    account_payload = {
        "status": "ok",
        "source": "binance-usdm",
        "market_type": "usdm",
        "account": {
            "wallet_balance": 1000.0,
            "margin_balance": 1050.0,
            "available_balance": 700.0,
            "total_unrealized_pnl": 50.0,
        },
    }
    positions_payload = {
        "status": "ok",
        "source": "binance-usdm",
        "market_type": "usdm",
        "positions": [
            {
                "symbol": "BTC-USDT-PERP",
                "quantity": 0.01,
                "entry_price": 60000.0,
                "unrealized_pnl": 20.0,
            }
        ],
    }

    service = _service(
        tmp_path,
        "binance-usdm",
        "binance-live-sdk-readonly",
        account=account_payload,
        positions=positions_payload,
        quote=lambda *args, **kwargs: {},
    )

    snapshot = service.refresh()

    assert snapshot["positions"][0]["priced"] is False
    assert snapshot["accounts"][0]["unpriced_position_count"] == 1
    assert snapshot["complete"] is True
    assert not any("holdings are excluded" in warning for warning in snapshot["warnings"])
    assert service.latest()["complete"] is True
    assert service.store.latest(complete_only=True) is not None
    assert [row["id"] for row in service.history()] == [snapshot["snapshot_id"]]
