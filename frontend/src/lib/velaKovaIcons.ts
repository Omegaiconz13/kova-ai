/**
 * Instrument icons for the chart shell and the watchlist rail.
 *
 * Every catalog symbol maps to a local SVG under `public/symbol-icons` when a
 * logo exists, and to an inline data-URI monogram badge (ticker initials on a
 * deterministic color) otherwise, so every stock, ETF, forex pair, commodity
 * and crypto pair has a distinct badge that renders offline and inside the
 * chart's PNG export (same-origin, no CORS taint).
 */

import { bareSymbol, symbolMeta, type MarketGroup } from "@/lib/velaKovaMarket";

const ICON_DIR = "/symbol-icons";

const CRYPTO_FILES: Record<string, string> = {
  BTC: "btc",
  XBT: "btc",
  ETH: "eth",
  SOL: "sol",
  BNB: "bnb",
  XRP: "xrp",
  DOGE: "doge",
  AVAX: "avax",
  LINK: "link",
  LTC: "ltc",
  DOT: "dot",
  ADA: "ada",
};

const CRYPTO_BASES = new Set([
  ...Object.keys(CRYPTO_FILES),
  "BCH",
  "TRX",
  "SHIB",
  "UNI",
  "ATOM",
  "XLM",
  "NEAR",
  "APT",
  "ARB",
  "OP",
  "SUI",
  "INJ",
  "FIL",
  "ICP",
  "AAVE",
  "TIA",
  "PEPE",
  "WIF",
  "TON",
  "OKB",
]);

const STOCK_FILES: Record<string, string> = {
  NVDA: "nvda",
  AAPL: "aapl",
  TSLA: "tsla",
  MSFT: "msft",
  AMZN: "amzn",
  META: "meta",
  GOOGL: "googl",
  SPY: "spy",
};

const FOREX_FILES: Record<string, string> = {
  EURUSD: "eurusd",
  GBPUSD: "gbpusd",
  USDJPY: "usdjpy",
  AUDUSD: "audusd",
};

const COMMODITY_FILES: Record<string, string> = {
  XAUUSD: "xauusd",
  XAGUSD: "xagusd",
};

const QUOTE_SUFFIX = /(?:USDT|USDC|FDUSD|USD1|USDS|BUSD|USD|EUR|PERP)$/i;
const VENUE_SUFFIX = /(?:\.[A-Z0-9_]+)+$/i;
const CONTRACT_SUFFIX = /(?:PERPETUAL|PERP|SWAP)$/i;
const CRYPTO_VENUE_SUFFIX =
  /\.(?:P|BINANCE|BINANCEFUTURES|BINANCE_FUTURES|SPOT|BYBIT|MEXC|OKX|COINBASE|KRAKEN|BITSTAMP|DERIBIT|HYPERLIQUID|KUCOIN|PERP)(?:\.P)?$/i;

const MONOGRAM_COLORS = [
  "#F7931A",
  "#627EEA",
  "#14B8A6",
  "#D97706",
  "#E11D48",
  "#7C3AED",
  "#2563EB",
  "#059669",
  "#DB2777",
  "#4F46E5",
  "#0891B2",
  "#EA580C",
];

function cryptoBase(raw: string): string {
  const compact = bareSymbol(raw)
    .replace(VENUE_SUFFIX, "")
    .replace(/[-_/]/g, "")
    .replace(CONTRACT_SUFFIX, "");
  return compact.replace(QUOTE_SUFFIX, "") || compact;
}

function monogramIcon(base: string, seed = base): string {
  const label = base.replace(/[^A-Z0-9]/g, "").slice(0, 4) || "?";
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  const fill = MONOGRAM_COLORS[hash % MONOGRAM_COLORS.length];
  const fontSize = label.length <= 2 ? 26 : label.length === 3 ? 22 : 17;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="32" fill="${fill}"/><text x="32" y="32" text-anchor="middle" dominant-baseline="central" font-family="Inter,Arial,sans-serif" font-size="${fontSize}" font-weight="700" fill="#FFFFFF">${label}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function nonCryptoMonogram(symbol: string): string {
  const compact = symbol.replace(/=X$/i, "").replace(/[^A-Z0-9]/g, "");
  if (/^[A-Z]{6}$/.test(compact)) {
    return monogramIcon(`${compact.slice(0, 2)}${compact.slice(3, 5)}`, compact);
  }
  return monogramIcon(compact, compact);
}

/** Icon URL for a crypto symbol, e.g. `BTCUSDT`, `BTC-USD`, `hyperliquid:BTC`. */
export function cryptoIconUrl(raw: string): string {
  const base = cryptoBase(raw);
  if (!base) return `${ICON_DIR}/crypto.svg`;
  const file = CRYPTO_FILES[base];
  if (file) return `${ICON_DIR}/${file}.svg`;
  return monogramIcon(base);
}

/** Icon URL for an LSE / stocks / FX / commodity symbol, e.g. `lse:NVDA`, `EURUSD`. */
export function lseIconUrl(raw: string): string {
  const symbol = bareSymbol(raw).replace(/=X$/i, "").replace(/[^A-Z0-9]/g, "");
  const known = STOCK_FILES[symbol] ?? FOREX_FILES[symbol] ?? COMMODITY_FILES[symbol];
  if (known) return `${ICON_DIR}/${known}.svg`;
  const meta = symbolMeta(symbol);
  if (meta.group === "crypto") return cryptoIconUrl(symbol);
  if (!symbol) return `${ICON_DIR}/stock.svg`;
  return nonCryptoMonogram(symbol);
}

/** Icon URL for any symbol; `groupHint` skips the catalog lookup when known. */
export function symbolIconUrl(raw: string, groupHint?: MarketGroup): string {
  const symbol = bareSymbol(raw);
  if (CRYPTO_VENUE_SUFFIX.test(symbol)) return cryptoIconUrl(symbol);
  if (groupHint === "crypto") return cryptoIconUrl(raw);
  if (groupHint === "stocks" || groupHint === "forex" || groupHint === "commodities") {
    return lseIconUrl(raw);
  }
  if (symbolMeta(symbol).group === "crypto") return cryptoIconUrl(symbol);
  const compact = symbol.replace(/[-_/]/g, "");
  const base = compact.replace(QUOTE_SUFFIX, "");
  if (base !== compact && CRYPTO_BASES.has(base)) return cryptoIconUrl(symbol);
  return lseIconUrl(symbol);
}
