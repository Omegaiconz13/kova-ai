"""Equities, indices, futures, and FX adapters.

Yahoo's public chart endpoint is the primary source for US/global listings,
indices, futures, and FX.  Mainland A-shares and Hong Kong equities prefer
Eastmoney and fail over to Tencent (daily) and then Yahoo.  Every response
carries the source and delay so the UI can label delayed quotes honestly.
"""

from __future__ import annotations

import math
import re
import time
from datetime import date, datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from .http import FeedError
from .schema import Instrument, normalize_bars, to_float
from .timeframes import (
    STANDARD_TIMEFRAMES,
    aggregate_bars,
    base_timeframe_for,
    is_intraday,
    normalize_timeframe,
    parse_timeframe,
    timeframe_ms,
    timeframe_seconds,
)

YAHOO_DELAY_MINUTES = 15

COMMODITIES: list[tuple[str, str, str, float, str]] = [
    ("GOLD", "Gold Futures", "COMEX", 100.0, "GC=F"),
    ("SILVER", "Silver Futures", "COMEX", 5000.0, "SI=F"),
    ("WTI", "WTI Crude Oil Futures", "NYMEX", 1000.0, "CL=F"),
    ("BRENT", "Brent Crude Oil Futures", "NYMEX", 1000.0, "BZ=F"),
    ("NATGAS", "Natural Gas Futures", "NYMEX", 10000.0, "NG=F"),
    ("COPPER", "Copper Futures", "COMEX", 25000.0, "HG=F"),
    ("PLATINUM", "Platinum Futures", "NYMEX", 50.0, "PL=F"),
    ("PALLADIUM", "Palladium Futures", "NYMEX", 100.0, "PA=F"),
    ("CORN", "Corn Futures", "CBOT", 5000.0, "ZC=F"),
    ("WHEAT", "Wheat Futures", "CBOT", 5000.0, "ZW=F"),
    ("SOYBEAN", "Soybean Futures", "CBOT", 5000.0, "ZS=F"),
    ("COFFEE", "Coffee Futures", "ICE", 37500.0, "KC=F"),
    ("SUGAR", "Sugar Futures", "ICE", 112000.0, "SB=F"),
    ("COTTON", "Cotton Futures", "ICE", 50000.0, "CT=F"),
    ("COCOA", "Cocoa Futures", "ICE", 10.0, "CC=F"),
    ("ORANGE", "Orange Juice Futures", "ICE", 15000.0, "OJ=F"),
    ("RICE", "Rough Rice Futures", "CBOT", 2000.0, "ZR=F"),
    ("OATS", "Oats Futures", "CBOT", 5000.0, "ZO=F"),
    ("LUMBER", "Lumber Futures", "CME", 110.0, "LBS=F"),
    ("CATTLE", "Live Cattle Futures", "CME", 40000.0, "LE=F"),
    ("HOGS", "Lean Hogs Futures", "CME", 40000.0, "HE=F"),
]
_COMMODITY_YAHOO: dict[str, str] = {ticker: yahoo for ticker, _, _, _, yahoo in COMMODITIES}
_COMMODITY_BY_SYMBOL: dict[str, tuple[str, str, float]] = {
    ticker: (name, exchange, unit) for ticker, name, exchange, unit, _ in COMMODITIES
}


def _now_ms() -> int:
    return int(time.time() * 1000)


def _catalog_item(
    symbol: str,
    description: str,
    *,
    asset_class: str = "stock",
    exchange: str = "NASDAQ",
    prefix: str = "NASDAQ",
    timezone_name: str = "America/New_York",
    session: str = "0930-1600",
    session_extended: str | None = "0400-2000",
    delay_minutes: int = YAHOO_DELAY_MINUTES,
    currency: str = "USD",
    market: str = "us_equity",
    contract_unit: float = 1.0,
    volume: bool = True,
    pricescale: int = 100,
    mintick: float = 0.01,
    logo_key: str = "",
) -> dict[str, Any]:
    return {
        "symbol": symbol,
        "description": description,
        "asset_class": asset_class,
        "exchange": exchange,
        "prefix": prefix,
        "timezone": timezone_name,
        "session": session,
        "session_extended": session_extended,
        "delay_minutes": delay_minutes,
        "currency": currency,
        "market": market,
        "contract_unit": contract_unit,
        "volume": volume,
        "pricescale": pricescale,
        "mintick": mintick,
        "logo_key": logo_key or symbol,
    }


def _commodity_item(ticker: str, name: str, exchange: str, unit: float) -> dict[str, Any]:
    return _catalog_item(
        ticker,
        name,
        asset_class="commodity",
        exchange=exchange,
        prefix=exchange,
        timezone_name="America/Chicago",
        session="1700-1600",
        session_extended=None,
        currency="USD",
        market="commodity",
        contract_unit=unit,
        logo_key=ticker,
    )


def _build_catalog() -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    us = [
        ("AAPL", "Apple Inc.", "NASDAQ"), ("MSFT", "Microsoft Corp.", "NASDAQ"),
        ("NVDA", "NVIDIA Corp.", "NASDAQ"), ("AMZN", "Amazon.com Inc.", "NASDAQ"),
        ("GOOGL", "Alphabet Inc. Class A", "NASDAQ"), ("META", "Meta Platforms Inc.", "NASDAQ"),
        ("TSLA", "Tesla Inc.", "NASDAQ"), ("AVGO", "Broadcom Inc.", "NASDAQ"),
        ("BRK.B", "Berkshire Hathaway Inc. Class B", "NYSE"), ("JPM", "JPMorgan Chase & Co.", "NYSE"),
        ("V", "Visa Inc.", "NYSE"), ("UNH", "UnitedHealth Group Inc.", "NYSE"),
        ("XOM", "Exxon Mobil Corp.", "NYSE"), ("LLY", "Eli Lilly and Co.", "NYSE"),
        ("JNJ", "Johnson & Johnson", "NYSE"), ("WMT", "Walmart Inc.", "NYSE"),
        ("MA", "Mastercard Inc.", "NYSE"), ("PG", "Procter & Gamble Co.", "NYSE"),
        ("HD", "Home Depot Inc.", "NYSE"), ("COST", "Costco Wholesale Corp.", "NASDAQ"),
        ("AMD", "Advanced Micro Devices Inc.", "NASDAQ"), ("NFLX", "Netflix Inc.", "NASDAQ"),
        ("CRM", "Salesforce Inc.", "NYSE"), ("ADBE", "Adobe Inc.", "NASDAQ"),
        ("INTC", "Intel Corp.", "NASDAQ"), ("QCOM", "Qualcomm Inc.", "NASDAQ"),
        ("MU", "Micron Technology Inc.", "NASDAQ"), ("PLTR", "Palantir Technologies Inc.", "NASDAQ"),
        ("COIN", "Coinbase Global Inc.", "NASDAQ"), ("MSTR", "MicroStrategy Inc.", "NASDAQ"),
        ("BABA", "Alibaba Group Holding Ltd.", "NYSE"), ("TSM", "Taiwan Semiconductor Manufacturing", "NYSE"),
        ("ASML", "ASML Holding N.V.", "NASDAQ"), ("SAP", "SAP SE", "NYSE"),
        ("SHEL", "Shell plc", "NYSE"), ("BP", "BP plc", "NYSE"),
        ("HSBC", "HSBC Holdings plc", "NYSE"), ("UL", "Unilever plc", "NYSE"),
        ("AZN", "AstraZeneca plc", "NASDAQ"), ("NVO", "Novo Nordisk A/S", "NYSE"),
        ("ORCL", "Oracle Corp.", "NYSE"), ("IBM", "International Business Machines", "NYSE"),
        ("GE", "GE Aerospace", "NYSE"), ("CAT", "Caterpillar Inc.", "NYSE"),
        ("BA", "Boeing Co.", "NYSE"), ("DIS", "Walt Disney Co.", "NYSE"),
        ("KO", "Coca-Cola Co.", "NYSE"), ("PEP", "PepsiCo Inc.", "NASDAQ"),
        ("MCD", "McDonald's Corp.", "NYSE"), ("NKE", "Nike Inc.", "NYSE"),
    ]
    for ticker, name, exch in us:
        items.append(_catalog_item(ticker, name, exchange=exch, prefix=exch, logo_key=ticker))

    etfs = [
        ("SPY", "SPDR S&P 500 ETF Trust", "NYSEARCA"), ("QQQ", "Invesco QQQ Trust", "NASDAQ"),
        ("DIA", "SPDR Dow Jones Industrial Average ETF", "NYSEARCA"), ("IWM", "iShares Russell 2000 ETF", "NYSEARCA"),
        ("VOO", "Vanguard S&P 500 ETF", "NYSEARCA"), ("VTI", "Vanguard Total Stock Market ETF", "NYSEARCA"),
        ("VEA", "Vanguard FTSE Developed Markets ETF", "NYSEARCA"), ("VWO", "Vanguard FTSE Emerging Markets ETF", "NYSEARCA"),
        ("BND", "Vanguard Total Bond Market ETF", "NASDAQ"), ("TLT", "iShares 20+ Year Treasury Bond ETF", "NASDAQ"),
        ("HYG", "iShares iBoxx High Yield Corporate Bond ETF", "NYSEARCA"), ("LQD", "iShares iBoxx Investment Grade Corporate Bond ETF", "NYSEARCA"),
        ("GLD", "SPDR Gold Shares", "NYSEARCA"), ("SLV", "iShares Silver Trust", "NYSEARCA"),
        ("USO", "United States Oil Fund", "NYSEARCA"), ("UNG", "United States Natural Gas Fund", "NYSEARCA"),
        ("XLF", "Financial Select Sector SPDR Fund", "NYSEARCA"), ("XLK", "Technology Select Sector SPDR Fund", "NYSEARCA"),
        ("XLE", "Energy Select Sector SPDR Fund", "NYSEARCA"), ("XLV", "Health Care Select Sector SPDR Fund", "NYSEARCA"),
        ("XLI", "Industrial Select Sector SPDR Fund", "NYSEARCA"), ("XLY", "Consumer Discretionary Select Sector SPDR Fund", "NYSEARCA"),
        ("XLP", "Consumer Staples Select Sector SPDR Fund", "NYSEARCA"), ("XLU", "Utilities Select Sector SPDR Fund", "NYSEARCA"),
        ("XLB", "Materials Select Sector SPDR Fund", "NYSEARCA"), ("XLRE", "Real Estate Select Sector SPDR Fund", "NYSEARCA"),
        ("XLC", "Communication Services Select Sector SPDR Fund", "NYSEARCA"), ("ARKK", "ARK Innovation ETF", "NYSEARCA"),
        ("SMH", "VanEck Semiconductor ETF", "NASDAQ"), ("SOXX", "iShares Semiconductor ETF", "NASDAQ"),
        ("IBIT", "iShares Bitcoin Trust", "NASDAQ"), ("FBTC", "Fidelity Wise Origin Bitcoin Fund", "NYSEARCA"),
        ("EEM", "iShares MSCI Emerging Markets ETF", "NYSEARCA"), ("EFA", "iShares MSCI EAFE ETF", "NYSEARCA"),
        ("VNQ", "Vanguard Real Estate ETF", "NYSEARCA"), ("SCHD", "Schwab US Dividend Equity ETF", "NYSEARCA"),
        ("JEPI", "JPMorgan Equity Premium Income ETF", "NYSEARCA"), ("TQQQ", "ProShares UltraPro QQQ", "NASDAQ"),
        ("SQQQ", "ProShares UltraPro Short QQQ", "NASDAQ"), ("UVXY", "ProShares Ultra VIX Short-Term Futures ETF", "NYSEARCA"),
    ]
    for ticker, name, exch in etfs:
        items.append(_catalog_item(ticker, name, asset_class="etf", exchange=exch, prefix=exch, market="us_equity", logo_key=ticker))

    indices = [
        ("^GSPC", "S&P 500", "NYSE", "America/New_York", "0930-1600", "USD"),
        ("^IXIC", "Nasdaq Composite", "NASDAQ", "America/New_York", "0930-1600", "USD"),
        ("^DJI", "Dow Jones Industrial Average", "NYSE", "America/New_York", "0930-1600", "USD"),
        ("^RUT", "Russell 2000", "NYSE", "America/New_York", "0930-1600", "USD"),
        ("^VIX", "CBOE Volatility Index", "CBOE", "America/Chicago", "0830-1515", "USD"),
        ("^FTSE", "FTSE 100", "LSE", "Europe/London", "0800-1630", "GBP"),
        ("^GDAXI", "DAX 40", "XETRA", "Europe/Berlin", "0900-1730", "EUR"),
        ("^FCHI", "CAC 40", "EURONEXT", "Europe/Paris", "0900-1730", "EUR"),
        ("^STOXX50E", "Euro Stoxx 50", "EURONEXT", "Europe/Berlin", "0900-1730", "EUR"),
        ("^N225", "Nikkei 225", "TSE", "Asia/Tokyo", "0900-1500", "JPY"),
        ("^HSI", "Hang Seng Index", "HKEX", "Asia/Hong_Kong", "0930-1600", "HKD"),
        ("^KS11", "KOSPI Composite", "KRX", "Asia/Seoul", "0900-1530", "KRW"),
        ("^AXJO", "S&P/ASX 200", "ASX", "Australia/Sydney", "1000-1600", "AUD"),
        ("^BSESN", "BSE Sensex", "BSE", "Asia/Kolkata", "0915-1530", "INR"),
        ("000001.SS", "SSE Composite Index", "SSE", "Asia/Shanghai", "0930-1500", "CNY"),
        ("399001.SZ", "SZSE Component Index", "SZSE", "Asia/Shanghai", "0930-1500", "CNY"),
        ("399006.SZ", "ChiNext Index", "SZSE", "Asia/Shanghai", "0930-1500", "CNY"),
    ]
    for ticker, name, exch, tz, sess, ccy in indices:
        items.append(_catalog_item(ticker, name, asset_class="index", exchange=exch, prefix=exch, timezone_name=tz, session=sess, session_extended=None, currency=ccy, market="index", volume=False, logo_key=ticker))

    futures = [
        ("ES=F", "E-mini S&P 500 Futures", "CME", 50.0, "USD"),
        ("NQ=F", "E-mini Nasdaq 100 Futures", "CME", 20.0, "USD"),
        ("YM=F", "E-mini Dow Futures", "CBOT", 5.0, "USD"),
        ("RTY=F", "E-mini Russell 2000 Futures", "CME", 50.0, "USD"),
        ("CL=F", "WTI Crude Oil Futures", "NYMEX", 1000.0, "USD"),
        ("BZ=F", "Brent Crude Oil Futures", "NYMEX", 1000.0, "USD"),
        ("NG=F", "Natural Gas Futures", "NYMEX", 10000.0, "USD"),
        ("GC=F", "Gold Futures", "COMEX", 100.0, "USD"),
        ("SI=F", "Silver Futures", "COMEX", 5000.0, "USD"),
        ("HG=F", "Copper Futures", "COMEX", 25000.0, "USD"),
        ("ZC=F", "Corn Futures", "CBOT", 5000.0, "USD"),
        ("ZS=F", "Soybean Futures", "CBOT", 5000.0, "USD"),
        ("ZW=F", "Wheat Futures", "CBOT", 5000.0, "USD"),
        ("KC=F", "Coffee Futures", "ICE", 37500.0, "USD"),
        ("SB=F", "Sugar Futures", "ICE", 112000.0, "USD"),
        ("CT=F", "Cotton Futures", "ICE", 50000.0, "USD"),
        ("6E=F", "Euro FX Futures", "CME", 125000.0, "USD"),
        ("6J=F", "Japanese Yen Futures", "CME", 12500000.0, "USD"),
        ("6B=F", "British Pound Futures", "CME", 62500.0, "USD"),
        ("6A=F", "Australian Dollar Futures", "CME", 100000.0, "USD"),
        ("6C=F", "Canadian Dollar Futures", "CME", 100000.0, "USD"),
        ("6S=F", "Swiss Franc Futures", "CME", 125000.0, "USD"),
        ("XAUUSD", "Gold Futures", "COMEX", 100.0, "USD"),
        ("XAGUSD", "Silver Futures", "COMEX", 5000.0, "USD"),
    ]
    for ticker, name, exch, unit, ccy in futures:
        items.append(_catalog_item(ticker, name, asset_class="futures", exchange=exch, prefix=exch, timezone_name="America/Chicago", session="1700-1600", session_extended=None, currency=ccy, market="futures", contract_unit=unit, logo_key=ticker))

    for ticker, name, exch, unit, _yahoo in COMMODITIES:
        items.append(_commodity_item(ticker, name, exch, unit))

    fx = [
        ("EURUSD", "Euro / US Dollar"), ("GBPUSD", "British Pound / US Dollar"),
        ("USDJPY", "US Dollar / Japanese Yen"), ("AUDUSD", "Australian Dollar / US Dollar"),
        ("USDCAD", "US Dollar / Canadian Dollar"), ("USDCHF", "US Dollar / Swiss Franc"),
        ("NZDUSD", "New Zealand Dollar / US Dollar"), ("EURGBP", "Euro / British Pound"),
        ("EURJPY", "Euro / Japanese Yen"), ("GBPJPY", "British Pound / Japanese Yen"),
        ("USDCNH", "US Dollar / Offshore Yuan"), ("USDHKD", "US Dollar / Hong Kong Dollar"),
        ("USDZAR", "US Dollar / South African Rand"), ("USDMXN", "US Dollar / Mexican Peso"),
        ("USDSGD", "US Dollar / Singapore Dollar"), ("USDINR", "US Dollar / Indian Rupee"),
        ("USDTRY", "US Dollar / Turkish Lira"), ("USDBRL", "US Dollar / Brazilian Real"),
        ("USDKRW", "US Dollar / South Korean Won"), ("USDSEK", "US Dollar / Swedish Krona"),
        ("USDNOK", "US Dollar / Norwegian Krone"), ("USDPLN", "US Dollar / Polish Zloty"),
        ("EURCHF", "Euro / Swiss Franc"), ("EURAUD", "Euro / Australian Dollar"),
        ("EURCAD", "Euro / Canadian Dollar"), ("EURNZD", "Euro / New Zealand Dollar"),
        ("EURSEK", "Euro / Swedish Krona"), ("EURNOK", "Euro / Norwegian Krone"),
        ("EURPLN", "Euro / Polish Zloty"), ("EURHUF", "Euro / Hungarian Forint"),
        ("EURCZK", "Euro / Czech Koruna"), ("EURTRY", "Euro / Turkish Lira"),
        ("EURZAR", "Euro / South African Rand"), ("EURDKK", "Euro / Danish Krone"),
        ("EURBGN", "Euro / Bulgarian Lev"), ("EURILS", "Euro / Israeli Shekel"),
        ("GBPCHF", "British Pound / Swiss Franc"), ("GBPAUD", "British Pound / Australian Dollar"),
        ("GBPCAD", "British Pound / Canadian Dollar"), ("GBPNZD", "British Pound / New Zealand Dollar"),
        ("GBPSGD", "British Pound / Singapore Dollar"), ("GBPHKD", "British Pound / Hong Kong Dollar"),
        ("GBPMXN", "British Pound / Mexican Peso"), ("GBPZAR", "British Pound / South African Rand"),
        ("GBPTRY", "British Pound / Turkish Lira"), ("GBPDKK", "British Pound / Danish Krone"),
        ("GBPSEK", "British Pound / Swedish Krona"), ("GBPNOK", "British Pound / Norwegian Krone"),
        ("GBPPLN", "British Pound / Polish Zloty"),
        ("AUDJPY", "Australian Dollar / Japanese Yen"), ("AUDCAD", "Australian Dollar / Canadian Dollar"),
        ("AUDCHF", "Australian Dollar / Swiss Franc"), ("AUDNZD", "Australian Dollar / New Zealand Dollar"),
        ("AUDSGD", "Australian Dollar / Singapore Dollar"), ("AUDHKD", "Australian Dollar / Hong Kong Dollar"),
        ("CADJPY", "Canadian Dollar / Japanese Yen"), ("CADCHF", "Canadian Dollar / Swiss Franc"),
        ("CADHKD", "Canadian Dollar / Hong Kong Dollar"), ("CADMXN", "Canadian Dollar / Mexican Peso"),
        ("CHFJPY", "Swiss Franc / Japanese Yen"), ("CHFHKD", "Swiss Franc / Hong Kong Dollar"),
        ("CHFSGD", "Swiss Franc / Singapore Dollar"), ("CHFZAR", "Swiss Franc / South African Rand"),
        ("NZDJPY", "New Zealand Dollar / Japanese Yen"), ("NZDCAD", "New Zealand Dollar / Canadian Dollar"),
        ("NZDCHF", "New Zealand Dollar / Swiss Franc"), ("NZDSGD", "New Zealand Dollar / Singapore Dollar"),
        ("NZDHKD", "New Zealand Dollar / Hong Kong Dollar"),
        ("USDHUF", "US Dollar / Hungarian Forint"), ("USDCZK", "US Dollar / Czech Koruna"),
        ("USDTHB", "US Dollar / Thai Baht"), ("USDIDR", "US Dollar / Indonesian Rupiah"),
        ("USDPHP", "US Dollar / Philippine Peso"), ("USDMYR", "US Dollar / Malaysian Ringgit"),
        ("USDCLP", "US Dollar / Chilean Peso"), ("USDCOP", "US Dollar / Colombian Peso"),
        ("USDPEN", "US Dollar / Peruvian Sol"), ("USDRON", "US Dollar / Romanian Leu"),
        ("USDBGN", "US Dollar / Bulgarian Lev"), ("USDILS", "US Dollar / Israeli Shekel"),
        ("USDTWD", "US Dollar / Taiwan Dollar"), ("USDSAR", "US Dollar / Saudi Riyal"),
        ("USDAED", "US Dollar / UAE Dirham"), ("USDQAR", "US Dollar / Qatari Riyal"),
        ("USDKWD", "US Dollar / Kuwaiti Dinar"), ("USDDKK", "US Dollar / Danish Krone"),
        ("USDARS", "US Dollar / Argentine Peso"), ("USDNGN", "US Dollar / Nigerian Naira"),
        ("USDKES", "US Dollar / Kenyan Shilling"), ("USDEGP", "US Dollar / Egyptian Pound"),
        ("USDPKR", "US Dollar / Pakistani Rupee"),
    ]
    for ticker, name in fx:
        items.append(_catalog_item(ticker, name, asset_class="forex", exchange="FX", prefix="FX", timezone_name="UTC", session="24x7", session_extended=None, currency="USD", market="forex", volume=False, pricescale=100000, mintick=0.00001, logo_key=ticker))

    a_shares = [
        ("600519.SH", "Kweichow Moutai", "SSE"), ("601318.SH", "Ping An Insurance", "SSE"),
        ("600036.SH", "China Merchants Bank", "SSE"), ("601398.SH", "ICBC", "SSE"),
        ("600900.SH", "China Yangtze Power", "SSE"), ("601857.SH", "PetroChina", "SSE"),
        ("600028.SH", "Sinopec", "SSE"), ("601988.SH", "Bank of China", "SSE"),
        ("600030.SH", "CITIC Securities", "SSE"), ("600276.SH", "Jiangsu Hengrui Pharma", "SSE"),
        ("601888.SH", "China Tourism Group Duty Free", "SSE"), ("603259.SH", "WuXi AppTec", "SSE"),
        ("000001.SZ", "Ping An Bank", "SZSE"), ("000333.SZ", "Midea Group", "SZSE"),
        ("000858.SZ", "Wuliangye Yibin", "SZSE"), ("002594.SZ", "BYD Company", "SZSE"),
        ("300750.SZ", "CATL", "SZSE"), ("300059.SZ", "East Money Information", "SZSE"),
        ("002415.SZ", "Hikvision", "SZSE"), ("000651.SZ", "Gree Electric", "SZSE"),
        ("000725.SZ", "BOE Technology", "SZSE"), ("002475.SZ", "Luxshare Precision", "SZSE"),
    ]
    for ticker, name, exch in a_shares:
        items.append(_catalog_item(ticker, name, exchange=exch, prefix=exch, timezone_name="Asia/Shanghai", session="0930-1500", session_extended=None, delay_minutes=0, currency="CNY", market="a_share", logo_key=ticker))

    hk = [
        ("00700.HK", "Tencent Holdings"), ("09988.HK", "Alibaba Group"),
        ("03690.HK", "Meituan"), ("01810.HK", "Xiaomi Corp."),
        ("09618.HK", "JD.com"), ("01211.HK", "BYD Company"),
        ("02318.HK", "Ping An Insurance"), ("00941.HK", "China Mobile"),
        ("00005.HK", "HSBC Holdings"), ("00388.HK", "Hong Kong Exchanges"),
        ("01024.HK", "Kuaishou Technology"), ("02015.HK", "Li Auto"),
        ("09868.HK", "XPeng Inc."), ("02382.HK", "Sunny Optical"),
        ("00981.HK", "SMIC"), ("01398.HK", "ICBC"),
        ("03988.HK", "Bank of China"), ("00883.HK", "CNOOC"),
        ("00857.HK", "PetroChina"), ("01088.HK", "China Shenhua Energy"),
    ]
    for ticker, name in hk:
        items.append(_catalog_item(ticker, name, exchange="HKEX", prefix="HKEX", timezone_name="Asia/Hong_Kong", session="0930-1600", session_extended=None, delay_minutes=0, currency="HKD", market="hk_equity", logo_key=ticker))

    global_listings = [
        ("MC.PA", "LVMH", "EURONEXT", "Europe/Paris", "0900-1730", "EUR", "stock"),
        ("TTE.PA", "TotalEnergies", "EURONEXT", "Europe/Paris", "0900-1730", "EUR", "stock"),
        ("SAN.PA", "Sanofi", "EURONEXT", "Europe/Paris", "0900-1730", "EUR", "stock"),
        ("AIR.PA", "Airbus", "EURONEXT", "Europe/Paris", "0900-1730", "EUR", "stock"),
        ("SAP.DE", "SAP SE", "XETRA", "Europe/Berlin", "0900-1730", "EUR", "stock"),
        ("SIE.DE", "Siemens", "XETRA", "Europe/Berlin", "0900-1730", "EUR", "stock"),
        ("ASML.AS", "ASML Holding", "EURONEXT", "Europe/Amsterdam", "0900-1730", "EUR", "stock"),
        ("SHEL.L", "Shell plc", "LSE", "Europe/London", "0800-1630", "GBP", "stock"),
        ("HSBA.L", "HSBC Holdings", "LSE", "Europe/London", "0800-1630", "GBP", "stock"),
        ("AZN.L", "AstraZeneca", "LSE", "Europe/London", "0800-1630", "GBP", "stock"),
        ("7203.T", "Toyota Motor", "TSE", "Asia/Tokyo", "0900-1500", "JPY", "stock"),
        ("6758.T", "Sony Group", "TSE", "Asia/Tokyo", "0900-1500", "JPY", "stock"),
        ("9984.T", "SoftBank Group", "TSE", "Asia/Tokyo", "0900-1500", "JPY", "stock"),
        ("005930.KS", "Samsung Electronics", "KRX", "Asia/Seoul", "0900-1530", "KRW", "stock"),
        ("000660.KS", "SK Hynix", "KRX", "Asia/Seoul", "0900-1530", "KRW", "stock"),
        ("RELIANCE.NS", "Reliance Industries", "NSE", "Asia/Kolkata", "0915-1530", "INR", "stock"),
        ("TCS.NS", "Tata Consultancy Services", "NSE", "Asia/Kolkata", "0915-1530", "INR", "stock"),
        ("SHOP.TO", "Shopify Inc.", "TSX", "America/Toronto", "0930-1600", "CAD", "stock"),
        ("RY.TO", "Royal Bank of Canada", "TSX", "America/Toronto", "0930-1600", "CAD", "stock"),
    ]
    for ticker, name, exch, tz, sess, ccy, asset in global_listings:
        items.append(_catalog_item(ticker, name, asset_class=asset, exchange=exch, prefix=exch, timezone_name=tz, session=sess, session_extended=None, currency=ccy, market="global_equity", logo_key=ticker))
    return items


CATALOG: list[dict[str, Any]] = _build_catalog()
CATALOG_BY_SYMBOL: dict[str, dict[str, Any]] = {item["symbol"].upper(): item for item in CATALOG}

_CURRENCIES = {
    "USD", "EUR", "GBP", "JPY", "AUD", "CAD", "CHF", "NZD", "CNY", "CNH", "HKD",
    "SGD", "ZAR", "MXN", "INR", "TRY", "BRL", "KRW", "SEK", "NOK", "PLN", "TWD",
    "HUF", "CZK", "DKK", "BGN", "ILS", "RON", "THB", "IDR", "PHP", "MYR", "CLP",
    "COP", "PEN", "SAR", "AED", "QAR", "KWD", "ARS", "NGN", "KES", "EGP", "PKR",
}


def _canonical_symbol(raw: str) -> str:
    text = str(raw or "").strip().upper()
    if ":" in text:
        text = text.split(":", 1)[1]
    if text.endswith(".SS") and len(text) == 9 and text[:6].isdigit():
        text = text[:6] + ".SH"
    if text.endswith(".US"):
        text = text[:-3]
    if text.endswith(".HK"):
        base = text[:-3]
        if base.isdigit():
            text = f"{base.zfill(5)}.HK"
    if "/" in text:
        compact = text.replace("/", "")
        if len(compact) == 6 and compact.isalpha():
            text = compact
    if text.endswith("=X"):
        base = text[:-2]
        if len(base) == 6 and base.isalpha() and base[:3] in _CURRENCIES and base[3:] in _CURRENCIES:
            text = base
    return text


def _is_a_share(symbol: str) -> bool:
    return symbol.endswith((".SH", ".SZ", ".BJ")) and symbol[:6].isdigit()


def _is_hk(symbol: str) -> bool:
    return symbol.endswith(".HK") and symbol[:-3].isdigit()


def _is_fx(symbol: str) -> bool:
    if symbol.endswith("=X"):
        return True
    core = symbol.replace("/", "")
    return len(core) == 6 and core.isalpha() and core[:3] in _CURRENCIES and core[3:] in _CURRENCIES


def _is_metal(symbol: str) -> bool:
    return symbol in {"XAUUSD", "XAGUSD"}


def _is_futures(symbol: str) -> bool:
    return symbol.endswith("=F")


def _is_index(symbol: str) -> bool:
    return symbol.startswith("^") or symbol in {"000001.SS", "399001.SZ", "399006.SZ"}


def _infer_instrument(symbol: str) -> dict[str, Any]:
    if _is_metal(symbol):
        name = "Gold Futures" if symbol == "XAUUSD" else "Silver Futures"
        return _catalog_item(symbol, name, asset_class="futures", exchange="COMEX", prefix="COMEX", timezone_name="America/Chicago", session="1700-1600", session_extended=None, currency="USD", market="futures", contract_unit=100.0 if symbol == "XAUUSD" else 5000.0, logo_key=symbol)
    if symbol in _COMMODITY_BY_SYMBOL:
        name, exchange, unit = _COMMODITY_BY_SYMBOL[symbol]
        return _commodity_item(symbol, name, exchange, unit)
    if _is_fx(symbol):
        return _catalog_item(symbol, f"{symbol[:3]} / {symbol[3:6]}" if len(symbol) == 6 else symbol, asset_class="forex", exchange="FX", prefix="FX", timezone_name="UTC", session="24x7", session_extended=None, currency="USD", market="forex", volume=False, pricescale=100000, mintick=0.00001)
    if _is_futures(symbol):
        return _catalog_item(symbol, symbol, asset_class="futures", exchange="FUTURES", prefix="FUTURES", timezone_name="America/Chicago", session="1700-1600", session_extended=None, market="futures")
    if _is_index(symbol):
        return _catalog_item(symbol, symbol, asset_class="index", exchange="INDEX", prefix="INDEX", timezone_name="UTC", session="24x7", session_extended=None, market="index", volume=False)
    if _is_a_share(symbol):
        return _catalog_item(symbol, symbol, exchange="SSE" if symbol.endswith(".SH") else "SZSE", prefix="SSE" if symbol.endswith(".SH") else "SZSE", timezone_name="Asia/Shanghai", session="0930-1500", session_extended=None, delay_minutes=0, currency="CNY", market="a_share")
    if _is_hk(symbol):
        return _catalog_item(symbol, symbol, exchange="HKEX", prefix="HKEX", timezone_name="Asia/Hong_Kong", session="0930-1600", session_extended=None, delay_minutes=0, currency="HKD", market="hk_equity")
    if symbol.endswith((".L", ".PA", ".DE", ".AS", ".MI", ".SW", ".WA")):
        return _catalog_item(symbol, symbol, exchange="LSE" if symbol.endswith(".L") else "EURONEXT", prefix="LSE" if symbol.endswith(".L") else "EURONEXT", timezone_name="Europe/London" if symbol.endswith(".L") else "Europe/Berlin", session="0800-1630" if symbol.endswith(".L") else "0900-1730", session_extended=None, currency="GBP" if symbol.endswith(".L") else "EUR", market="global_equity")
    if symbol.endswith((".T", ".KS", ".KQ", ".NS", ".BO", ".TO", ".V", ".VN", ".TW", ".TWO", ".SA", ".BA")):
        return _catalog_item(symbol, symbol, exchange="GLOBAL", prefix="GLOBAL", timezone_name="UTC", session="24x7", session_extended=None, market="global_equity")
    return _catalog_item(symbol, symbol, exchange="NASDAQ", prefix="NASDAQ", market="us_equity")


def instrument_for(raw: str) -> Instrument:
    symbol = _canonical_symbol(raw)
    item = CATALOG_BY_SYMBOL.get(symbol) or _infer_instrument(symbol)
    primary_venue = "eastmoney" if (_is_a_share(symbol) or _is_hk(symbol)) else "yahoo"
    return Instrument(
        symbol=symbol,
        venue=primary_venue,
        venue_symbol=symbol,
        asset_class=item["asset_class"],
        quote_currency=item["currency"],
        contract_unit=float(item["contract_unit"]),
        price_type="last",
        timezone=item["timezone"],
        session=item["session"],
        session_extended=item.get("session_extended"),
        session_all=None,
        delay_minutes=int(item["delay_minutes"]),
        timeframes=STANDARD_TIMEFRAMES,
        volume=bool(item["volume"]),
        ohlc=True,
        description=item["description"],
        prefix=item["prefix"],
        market=item["market"],
        logo_key=item["logo_key"],
        exchange=item["exchange"],
        currency=item["currency"],
        pricescale=int(item["pricescale"]),
        mintick=float(item["mintick"]),
    )


def yahoo_symbol(symbol: str) -> str:
    if symbol in {"XAUUSD", "XAGUSD"}:
        return "GC=F" if symbol == "XAUUSD" else "SI=F"
    if symbol in _COMMODITY_YAHOO:
        return _COMMODITY_YAHOO[symbol]
    if _is_fx(symbol) and not symbol.endswith("=X"):
        return f"{symbol}=X"
    if symbol.endswith("=X") or symbol.endswith("=F") or symbol.startswith("^"):
        return symbol
    if symbol.endswith(".US"):
        return symbol[:-3].replace(".", "-")
    if symbol.endswith(".SH") and symbol[:6].isdigit():
        return symbol[:-3] + ".SS"
    if symbol.endswith(".HK") and symbol[:-3].isdigit():
        return f"{symbol[:-3].lstrip('0').zfill(4)}.HK"
    if "." in symbol and len(symbol) <= 7 and symbol.rsplit(".", 1)[1].isalpha() and not symbol.endswith((".SH", ".SZ", ".HK", ".L", ".PA", ".DE", ".AS", ".MI", ".SW", ".WA", ".T", ".KS", ".KQ", ".NS", ".BO", ".TO", ".V", ".VN", ".TW", ".TWO", ".SA", ".BA")):
        return symbol.replace(".", "-")
    return symbol


_YAHOO_INTRADAY_CHOICES: tuple[tuple[int, str, str], ...] = (
    (3600, "60", "60m"),
    (1800, "30", "30m"),
    (900, "15", "15m"),
    (300, "5", "5m"),
    (60, "1", "1m"),
)

_EASTMONEY_INTRADAY_CHOICES: tuple[tuple[int, str, str], ...] = (
    (3600, "60", "1H"),
    (1800, "30", "30m"),
    (900, "15", "15m"),
    (300, "5", "5m"),
    (60, "1", "1m"),
)


def _dividing_interval(seconds: int, choices: tuple[tuple[int, str, str], ...]) -> tuple[str, str] | None:
    for source_seconds, base_tf, native in choices:
        if seconds >= source_seconds and seconds % source_seconds == 0:
            return base_tf, native
    return None


def _yahoo_interval(target: str) -> tuple[str, str] | None:
    """Return ``(base_canonical, yahoo_interval)`` for a target timeframe.

    The source interval must divide the target exactly so aggregation never
    mixes partial bars into a bucket.
    """
    seconds = timeframe_seconds(target)
    count, unit = parse_timeframe(target)
    if unit == "T":
        return None
    if unit == "M":
        return "M", "1mo"
    if unit == "W":
        return "W", "1wk"
    if unit == "D":
        if count > 1 and count % 7 == 0:
            return "W", "1wk"
        return "D", "1d"
    if seconds is None or seconds < 60:
        return None
    return _dividing_interval(seconds, _YAHOO_INTRADAY_CHOICES)


def _eastmoney_interval(target: str) -> tuple[str, str] | None:
    seconds = timeframe_seconds(target)
    count, unit = parse_timeframe(target)
    if unit == "T":
        return None
    if unit == "M":
        return "M", "1M"
    if unit == "W":
        return "W", "1W"
    if unit == "D":
        if count > 1 and count % 7 == 0:
            return "W", "1W"
        return "D", "1D"
    if seconds is None or seconds < 60:
        return None
    return _dividing_interval(seconds, _EASTMONEY_INTRADAY_CHOICES)


def _base_ms(base_tf: str) -> int:
    if base_tf == "M":
        return 31 * 86400_000
    return timeframe_ms(base_tf) or 86400_000


def _ratio_for(target: str, base_tf: str, base_ms: int) -> int:
    target_ms = timeframe_ms(target)
    if target_ms is not None and base_ms > 0:
        return max(1, math.ceil(target_ms / base_ms))
    if target == "M" and base_tf == "M":
        return 1
    count, unit = parse_timeframe(target)
    if unit == "M" and base_tf == "M":
        return max(1, count)
    if unit == "W" and base_tf == "W":
        return max(1, count)
    return 1


_YAHOO_INTRADAY_LOOKBACK_MS: dict[int, int] = {
    60_000: 29 * 86400_000,
    300_000: 59 * 86400_000,
    900_000: 59 * 86400_000,
    1_800_000: 59 * 86400_000,
    3_600_000: 729 * 86400_000,
}


def _date_range(limit: int, base_ms: int, start_ms: int | None, end_ms: int | None, *, session: str = "") -> tuple[str, str, int, int]:
    min_ms = 0
    max_ms = int(datetime(9999, 12, 31, 23, 59, 59, tzinfo=timezone.utc).timestamp() * 1000)
    end = min(max(end_ms if end_ms is not None else _now_ms(), min_ms), max_ms)
    if start_ms is not None:
        start = min(max(start_ms, min_ms), max_ms)
    else:
        if base_ms >= 86400_000:
            span = base_ms * max(limit, 2) * 1.7
        else:
            # 24x7 markets (FX) trade continuously, so a 1.25x buffer is enough;
            # session-based markets trade ~6.5h/day, 5 days/week, so a 5x
            # calendar buffer keeps intraday requests near the requested count.
            buffer = 1.25 if session == "24x7" else 5.0
            span = base_ms * max(limit, 2) * buffer
            lookback = _YAHOO_INTRADAY_LOOKBACK_MS.get(base_ms)
            if lookback is not None:
                span = min(span, lookback)
        span = max(span, 86400_000)
        start = max(end - int(span), min_ms)
    start_dt = datetime.fromtimestamp(start / 1000.0, tz=timezone.utc).date()
    end_dt = datetime.fromtimestamp(end / 1000.0, tz=timezone.utc).date()
    return start_dt.isoformat(), end_dt.isoformat(), int(start / 1000), int(end / 1000)


def _frame_rows(
    frame: Any,
    *,
    daily: bool,
    tz_name: str,
    interval_ms: int | None = None,
    now_ms: int | None = None,
    period: str | None = None,
) -> list[dict[str, Any]]:
    if frame is None or getattr(frame, "empty", True):
        return []
    rows: list[dict[str, Any]] = []
    tz = ZoneInfo(tz_name) if tz_name else timezone.utc
    now = now_ms if now_ms is not None else _now_ms()
    for index, row in frame.iterrows():
        try:
            ts = index.to_pydatetime() if hasattr(index, "to_pydatetime") else index
            if isinstance(ts, datetime):
                if daily:
                    if ts.tzinfo is None:
                        day = ts.date()
                    else:
                        day = ts.astimezone(tz).date()
                    ms = int(datetime(day.year, day.month, day.day, tzinfo=timezone.utc).timestamp() * 1000)
                else:
                    if ts.tzinfo is None:
                        ts = ts.replace(tzinfo=timezone.utc)
                    else:
                        ts = ts.astimezone(timezone.utc)
                    ms = int(ts.timestamp() * 1000)
            else:
                ms = int(index) * 1000
                if daily:
                    local = datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc).astimezone(tz)
                    ms = int(datetime(local.year, local.month, local.day, tzinfo=timezone.utc).timestamp() * 1000)
        except Exception:  # noqa: BLE001
            continue
        if daily:
            if period == "M":
                utc_dt = datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc)
                next_year = utc_dt.year + (1 if utc_dt.month == 12 else 0)
                next_month = 1 if utc_dt.month == 12 else utc_dt.month + 1
                next_ms = int(datetime(next_year, next_month, 1, tzinfo=timezone.utc).timestamp() * 1000)
                closed = next_ms <= now
            elif period == "W":
                day = datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc).date()
                next_week = day - timedelta(days=day.weekday()) + timedelta(days=7)
                next_ms = int(datetime(next_week.year, next_week.month, next_week.day, tzinfo=timezone.utc).timestamp() * 1000)
                closed = next_ms <= now
            else:
                closed = ms + 86400_000 <= now
        else:
            closed = True if interval_ms is None else ms + interval_ms <= now
        rows.append({
            "time": ms,
            "open": row.get("open"),
            "high": row.get("high"),
            "low": row.get("low"),
            "close": row.get("close"),
            "volume": row.get("volume"),
            "closed": closed,
        })
    return rows


_SESSION_OPEN_RE = re.compile(r"^(\d{2})(\d{2})-")
_SESSION_RANGE_RE = re.compile(r"^(\d{2})(\d{2})-(\d{2})(\d{2})$")


def _session_close_ms(ms: int, tz_name: str, session: str) -> int | None:
    match = _SESSION_RANGE_RE.match(session or "")
    if match is None:
        return None
    open_hour, open_minute = int(match.group(1)), int(match.group(2))
    hour, minute = int(match.group(3)), int(match.group(4))
    if open_hour > 23 or open_minute > 59 or hour > 23 or minute > 59:
        return None
    try:
        tz = ZoneInfo(tz_name or "UTC")
        local = datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc).astimezone(tz)
        close_dt = datetime(local.year, local.month, local.day, hour, minute, tzinfo=tz)
        if (open_hour, open_minute) > (hour, minute) and (local.hour, local.minute) >= (open_hour, open_minute):
            close_dt += timedelta(days=1)
        return int(close_dt.timestamp() * 1000)
    except Exception:  # noqa: BLE001 - unknown zone or bad timestamp falls back to no close
        return None


def _session_offset_ms(session: str, tz_name: str, base_ms: int, ref_ms: int) -> int:
    if base_ms <= 0:
        return 0
    match = _SESSION_OPEN_RE.match(session or "")
    if match is None:
        return 0
    hour, minute = int(match.group(1)), int(match.group(2))
    if hour > 23 or minute > 59:
        return 0
    try:
        tz = ZoneInfo(tz_name or "UTC")
        local = datetime.fromtimestamp(ref_ms / 1000.0, tz=timezone.utc).astimezone(tz)
        open_ms = int(datetime(local.year, local.month, local.day, hour, minute, tzinfo=tz).timestamp() * 1000)
    except Exception:  # noqa: BLE001 - unknown zone or bad timestamp falls back to UTC alignment
        return 0
    return open_ms % base_ms


def _bar_volume(row: dict[str, Any]) -> float:
    volume = to_float(row.get("volume"))
    return volume if volume is not None else 0.0


def _merge_bar(existing: dict[str, Any], incoming: dict[str, Any]) -> dict[str, Any]:
    incoming_high = to_float(incoming.get("high"))
    incoming_low = to_float(incoming.get("low"))
    incoming_close = to_float(incoming.get("close"))
    if incoming_high is None or incoming_low is None or incoming_close is None:
        return existing
    existing_high = to_float(existing.get("high"))
    existing_low = to_float(existing.get("low"))
    merged = dict(existing)
    merged["high"] = max(existing_high if existing_high is not None else incoming_high, incoming_high)
    merged["low"] = min(existing_low if existing_low is not None else incoming_low, incoming_low)
    merged["close"] = incoming_close
    merged["volume"] = _bar_volume(existing) + _bar_volume(incoming)
    return merged


def _merge_intraday_bar(existing: dict[str, Any], incoming: dict[str, Any]) -> dict[str, Any]:
    if _bar_volume(incoming) == 0:
        return _merge_bar(existing, incoming)
    return incoming


def _fetch_yahoo(symbol: str, base_tf: str, yahoo_interval: str, limit: int, start_ms: int | None, end_ms: int | None, tz_name: str, session: str = "") -> list[dict[str, Any]]:
    from backtest.loaders import yahoo_client

    base_ms = _base_ms(base_tf)
    _, _, period1, period2 = _date_range(limit, base_ms, start_ms, end_ms, session=session)
    now_sec = int(time.time())
    now_ms = now_sec * 1000
    # Yahoo's intraday lookback limits.
    if yahoo_interval == "1m":
        period1 = max(period1, now_sec - 29 * 86400)
    elif yahoo_interval in {"5m", "15m", "30m"}:
        period1 = max(period1, now_sec - 59 * 86400)
    elif yahoo_interval == "60m":
        period1 = max(period1, now_sec - 729 * 86400)
    if period1 >= period2:
        period1 = period2 - max(base_ms // 1000, 60)
    meta: dict[str, Any] = {}
    rows, _currency = yahoo_client.get_chart(yahoo_symbol(symbol), interval=yahoo_interval, period1=period1, period2=period2 + 1, meta_out=meta)
    exchange_tz = meta.get("exchange_timezone") or tz_name or "UTC"
    daily = yahoo_interval in {"1d", "1wk", "1mo"}
    period = yahoo_interval in {"1wk", "1mo"}
    intraday = base_ms > 0 and is_intraday(base_tf)
    offset_ms = 0
    if intraday:
        ref_ms = end_ms if end_ms is not None else _now_ms()
        for row in rows:
            ts = row.get("trade_date")
            if ts is not None:
                ref_ms = int(ts) * 1000
                break
        offset_ms = _session_offset_ms(session, tz_name or exchange_tz, base_ms, ref_ms)
    out: list[dict[str, Any]] = []
    by_time: dict[int, int] = {}
    for row in rows:
        ts = row.get("trade_date")
        if ts is None:
            continue
        ms = int(ts) * 1000
        if daily:
            local = datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc).astimezone(ZoneInfo(exchange_tz))
            if yahoo_interval == "1wk":
                start = local.date() - timedelta(days=local.weekday())
                ms = int(datetime(start.year, start.month, start.day, tzinfo=timezone.utc).timestamp() * 1000)
            elif yahoo_interval == "1mo":
                ms = int(datetime(local.year, local.month, 1, tzinfo=timezone.utc).timestamp() * 1000)
            else:
                ms = int(datetime(local.year, local.month, local.day, tzinfo=timezone.utc).timestamp() * 1000)
        elif intraday:
            ms -= (ms - offset_ms) % base_ms
        if intraday and _bar_volume(row) == 0:
            close_ms = _session_close_ms(ms, tz_name or exchange_tz, session)
            if close_ms is not None and ms >= close_ms:
                continue
        if daily:
            if yahoo_interval == "1wk":
                closed = ms + 7 * 86400_000 <= now_ms
            elif yahoo_interval == "1mo":
                next_year = local.year + (1 if local.month == 12 else 0)
                next_month = 1 if local.month == 12 else local.month + 1
                next_month_ms = int(datetime(next_year, next_month, 1, tzinfo=timezone.utc).timestamp() * 1000)
                closed = next_month_ms <= now_ms
            else:
                closed = ms + 86400_000 <= now_ms
        else:
            closed = ms + base_ms <= now_ms
        bar = {
            "time": ms,
            "open": row.get("open"),
            "high": row.get("high"),
            "low": row.get("low"),
            "close": row.get("close"),
            "volume": row.get("volume"),
            "closed": closed,
        }
        if intraday:
            existing_index = by_time.get(ms)
            if existing_index is not None:
                out[existing_index] = _merge_intraday_bar(out[existing_index], bar)
                continue
            by_time[ms] = len(out)
        elif period:
            existing_index = by_time.get(ms)
            if existing_index is not None:
                out[existing_index] = _merge_bar(out[existing_index], bar)
                continue
            by_time[ms] = len(out)
        out.append(bar)
    return out


def _fetch_eastmoney(symbol: str, interval: str, limit: int, start_ms: int | None, end_ms: int | None, tz_name: str) -> list[dict[str, Any]]:
    from backtest.loaders.eastmoney_loader import DataLoader

    base_ms = _base_ms("M" if interval == "1M" else ("W" if interval == "1W" else ("D" if interval == "1D" else interval)))
    start_date, end_date, _, _ = _date_range(limit, base_ms, start_ms, end_ms)
    code = symbol
    if not code.endswith((".SH", ".SZ", ".BJ", ".HK")):
        code = f"{code}.US"
    loader = DataLoader()
    frames = loader.fetch([code], start_date, end_date, interval=interval)
    frame = frames.get(code) if isinstance(frames, dict) else None
    if frame is None and isinstance(frames, dict) and frames:
        frame = next(iter(frames.values()))
    daily = interval in {"1D", "1W", "1M"}
    period = "M" if interval == "1M" else ("W" if interval == "1W" else ("D" if interval == "1D" else None))
    return _frame_rows(frame, daily=daily, tz_name=tz_name, interval_ms=None if daily else base_ms, period=period)


def _fetch_tencent(symbol: str, interval: str, limit: int, start_ms: int | None, end_ms: int | None, tz_name: str) -> list[dict[str, Any]]:
    if interval not in {"1D"}:
        return []
    from backtest.loaders.tencent_loader import DataLoader

    base_ms = 86400_000
    start_date, end_date, _, _ = _date_range(limit, base_ms, start_ms, end_ms)
    loader = DataLoader()
    frames = loader.fetch([symbol], start_date, end_date, interval="1D")
    frame = frames.get(symbol) if isinstance(frames, dict) else None
    if frame is None and isinstance(frames, dict) and frames:
        frame = next(iter(frames.values()))
    return _frame_rows(frame, daily=True, tz_name=tz_name, period="D")


def _supports_eastmoney(inst: Instrument) -> bool:
    return inst.asset_class in {"stock", "etf"}


class EquityVenue:
    name = "equities"
    display_name = "Yahoo Finance / Eastmoney"

    def instrument(self, raw: str) -> Instrument:
        return instrument_for(raw)

    def supports_timeframe(self, raw: str, timeframe: str) -> bool:
        try:
            target = normalize_timeframe(timeframe)
        except ValueError:
            return False
        return _yahoo_interval(target) is not None

    def fetch_bars_with_meta(
        self,
        raw: str,
        timeframe: str,
        *,
        limit: int = 500,
        start_ms: int | None = None,
        end_ms: int | None = None,
        disabled: set[str] | None = None,
    ) -> dict[str, Any]:
        inst = instrument_for(raw)
        target = normalize_timeframe(timeframe)
        yahoo_choice = _yahoo_interval(target)
        if yahoo_choice is None:
            raise FeedError(f"timeframe {timeframe!r} is not served for {inst.symbol}", source="equities", code="unsupported_timeframe")
        base_tf, yahoo_interval = yahoo_choice
        base_ms = _base_ms(base_tf)
        base_limit = max(limit * _ratio_for(target, base_tf, base_ms) + 4, 20) if limit else 500
        attempts: list[tuple[str, Any]] = []
        if _is_a_share(inst.symbol) or _is_hk(inst.symbol):
            em_choice = _eastmoney_interval(target)
            if em_choice is not None:
                attempts.append(("eastmoney", lambda: _fetch_eastmoney(inst.symbol, em_choice[1], base_limit, start_ms, end_ms, inst.timezone)))
            if base_tf == "D":
                attempts.append(("tencent", lambda: _fetch_tencent(inst.symbol, "1D", base_limit, start_ms, end_ms, inst.timezone)))
            attempts.append(("yahoo", lambda: _fetch_yahoo(inst.symbol, base_tf, yahoo_interval, base_limit, start_ms, end_ms, inst.timezone, session=inst.session)))
        else:
            attempts.append(("yahoo", lambda: _fetch_yahoo(inst.symbol, base_tf, yahoo_interval, base_limit, start_ms, end_ms, inst.timezone, session=inst.session)))
            if _supports_eastmoney(inst):
                em_choice = _eastmoney_interval(target)
                if em_choice is not None:
                    attempts.append(("eastmoney", lambda: _fetch_eastmoney(inst.symbol, em_choice[1], base_limit, start_ms, end_ms, inst.timezone)))
        disabled_sources = {str(item).strip().lower() for item in (disabled or set()) if str(item).strip()}
        primary_disabled = bool(attempts) and attempts[0][0] in disabled_sources
        if disabled_sources:
            attempts = [(source, fetcher) for source, fetcher in attempts if source not in disabled_sources]
        if not attempts:
            raise FeedError(
                f"all equity data providers are disabled in settings for {inst.symbol}",
                source="equities",
                code="provider_disabled",
            )
        errors: list[str] = []
        for index, (source, fetcher) in enumerate(attempts):
            try:
                rows = fetcher()
            except Exception as exc:  # noqa: BLE001 - try the next public source
                errors.append(f"{source}: {exc}")
                continue
            if not rows:
                errors.append(f"{source}: empty")
                continue
            bars = normalize_bars(rows, interval_ms=base_ms, now_ms=_now_ms())
            if base_tf != target:
                bars = aggregate_bars(bars, target, timezone_name=inst.timezone, session=inst.session, now_ms=_now_ms())
            if start_ms is not None:
                bars = [bar for bar in bars if bar["time"] >= start_ms]
            if end_ms is not None:
                bars = [bar for bar in bars if bar["time"] <= end_ms]
            if limit and limit > 0:
                bars = bars[-limit:]
            if not bars:
                errors.append(f"{source}: no bars in window")
                continue
            delay = inst.delay_minutes if source == "yahoo" else 0
            label = "Yahoo Finance" if source == "yahoo" else ("Eastmoney" if source == "eastmoney" else "Tencent")
            return {
                "bars": bars,
                "source": source,
                "sourceLabel": label,
                "delayMinutes": delay,
                "failover": primary_disabled or index > 0,
                "errors": errors,
            }
        raise FeedError(f"no equity bars for {inst.symbol}: {'; '.join(errors)}", source="equities")

    def fetch_bars(
        self,
        raw: str,
        timeframe: str,
        *,
        limit: int = 500,
        start_ms: int | None = None,
        end_ms: int | None = None,
        disabled: set[str] | None = None,
    ) -> list[dict[str, Any]]:
        return self.fetch_bars_with_meta(raw, timeframe, limit=limit, start_ms=start_ms, end_ms=end_ms, disabled=disabled)["bars"]

    def fetch_quote(self, raw: str, *, disabled: set[str] | None = None) -> dict[str, Any]:
        inst = instrument_for(raw)
        meta = self.fetch_bars_with_meta(inst.symbol, "D", limit=3, disabled=disabled)
        bars = meta["bars"]
        if not bars:
            raise FeedError(f"no quote bars for {inst.symbol}", source="equities")
        last = bars[-1]
        prev = bars[-2] if len(bars) > 1 else last
        change = last["close"] - prev["close"]
        change_percent = (change / prev["close"] * 100.0) if prev["close"] else None
        return {
            "symbol": inst.symbol,
            "price": last["close"],
            "open": last["open"],
            "high": last["high"],
            "low": last["low"],
            "volume": last["volume"],
            "quoteVolume": None,
            "bid": None,
            "ask": None,
            "change": change,
            "changePercent": change_percent,
            "timestamp": last["time"],
            "source": meta["source"],
            "sourceLabel": meta["sourceLabel"],
            "delayMinutes": meta["delayMinutes"],
            "failover": meta["failover"],
            "currency": inst.currency,
        }

    def search(self, query: str, limit: int = 50) -> list[Instrument]:
        needle = str(query or "").strip().lower()
        out: list[Instrument] = []
        for item in CATALOG:
            haystack = f"{item['symbol']} {item['description']} {item['exchange']}".lower()
            if not needle or needle in haystack:
                out.append(instrument_for(item["symbol"]))
                if len(out) >= limit:
                    break
        return out


EQUITY_VENUE = EquityVenue()
