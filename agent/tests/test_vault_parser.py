"""Vault markdown parser and compact catalog tests."""

from __future__ import annotations

from pathlib import Path

from src.vault.catalog import VaultCatalog, build_catalog, build_coverage_file, load_catalog, load_coverage
from src.vault.parser import parse_spec, parse_vault, slugify

SAMPLE_MARKDOWN = """# Moving-Average-Breakthrough

> Name

Moving-Average-Breakthrough

> Author

Crypto Joe

> Strategy Arguments

|Argument|Default|Description|
|----|----|----|
|PERIOD|120|Skip daily line|

> Source (javascript)

``` javascript
/*backtest
start: 2019-02-01 00:00:00
end: 2024-03-04 00:00:00
period: 1d
basePeriod: 1h
exchanges: [{"eid":"Binance","currency":"BTC_USDT"}]
*/
var ma = TA.MA(records, PERIOD);
if (lastK.Close >= lastMa) exchange.Buy(ticker.Last, 1);
else exchange.Sell(ticker.Last, 1);
```

> Strategy Description

A simple moving average breakout strategy with RSI filter.

> Detail

https://www.fmz.com/strategy/12345

> Last Modified

2024-03-04 12:00:00
"""


def test_parse_spec_extracts_metadata_arguments_and_backtest():
    spec = parse_spec(SAMPLE_MARKDOWN, filename="Moving-Average-Breakthrough.md")
    assert spec.name == "Moving-Average-Breakthrough"
    assert spec.author == "Crypto Joe"
    assert spec.language == "javascript"
    assert spec.slug == "moving-average-breakthrough"
    assert spec.arguments[0].name == "PERIOD"
    assert spec.arguments[0].default == "120"
    assert spec.backtest is not None
    assert spec.backtest.period == "1d"
    assert spec.backtest.exchanges[0]["currency"] == "BTC_USDT"
    assert "TA.MA" in spec.source
    assert "sma" in spec.indicators
    assert spec.detail_url == "https://www.fmz.com/strategy/12345"
    assert spec.content_hash and spec.spec_hash


def test_slugify_is_stable_and_ascii():
    assert slugify("Moving-Average-Breakthrough") == "moving-average-breakthrough"
    assert slugify("Café Strategy 100%") == "cafe-strategy-100"
    assert slugify("!!!") .startswith("vault-")


def test_parse_vault_and_build_catalog_roundtrip(tmp_path: Path):
    vault = tmp_path / "vault"
    (vault / "strategies").mkdir(parents=True)
    (vault / "strategies" / "Moving-Average-Breakthrough.md").write_text(SAMPLE_MARKDOWN, encoding="utf-8")
    (vault / "strategies" / "README.md").write_text("# readme", encoding="utf-8")
    specs = parse_vault(vault)
    assert len(specs) == 1
    catalog_path = tmp_path / "catalog.json.gz"
    header = build_catalog(vault, catalog_path, commit="abc123")
    assert header["count"] == 1
    assert header["language_counts"] == {"javascript": 1}
    loaded = load_catalog(catalog_path)
    assert loaded["vault"]["commit"] == "abc123"
    assert loaded["strategies"][0]["slug"] == "moving-average-breakthrough"

    coverage_path = tmp_path / "coverage.json.gz"
    build_coverage_file(
        [{"id": specs[0].id, "status": "translated", "reason_code": None, "reason": None, "template": "ma_trend"}],
        coverage_path,
        summary={"total": 1},
    )
    coverage = load_coverage(coverage_path)
    assert coverage["results"][specs[0].id]["status"] == "translated"

    facade = VaultCatalog(loaded, coverage)
    assert len(facade) == 1
    assert facade.status_counts() == {"translated": 1}
    assert facade.reason_counts() == {}
    found = facade.find("moving-average-breakthrough")
    assert found is not None and found["status"] == "translated"
    page = facade.search("breakout", status="translated")
    assert page["total"] == 1
    assert page["items"][0]["slug"] == "moving-average-breakthrough"
    assert facade.search("breakout", status="unsupported")["total"] == 0
    assert facade.search(indicator="sma")["total"] == 1
    assert facade.authors()[0] == {"author": "Crypto Joe", "count": 1}
    assert facade.indicators()[0]["indicator"] == "sma"
