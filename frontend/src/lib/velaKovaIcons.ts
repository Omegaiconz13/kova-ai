/**
 * Instrument icons for the chart shell and the watchlist rail.
 *
 * Every catalog symbol maps to a local SVG under `public/symbol-icons` so the
 * icons render offline, inside the chart's PNG export (same-origin, no CORS
 * taint) and without the flaky third-party crypto CDN the bundled providers use.
 * Unknown crypto pairs fall back to the spothq icon CDN; unknown symbols get a
 * generic asset-class glyph instead of a random initial.
 */

import { bareSymbol, symbolMeta, type MarketGroup } from "@/lib/velaKovaMarket";

const ICON_DIR = "/symbol-icons";
const CRYPTO_CDN = "https://cdn.jsdelivr.net/gh/spothq/cryptocurrency-icons@master/svg/color";

const CRYPTO_FILES: Record<string, string> = {
  BTC: "btc",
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

const QUOTE_SUFFIX = /(?:USDT|USDC|USD1|USDS|BUSD|USD|EUR|PERP)$/i;

function cryptoBase(raw: string): string {
  const compact = bareSymbol(raw).replace(/[-_/]/g, "");
  return compact.replace(QUOTE_SUFFIX, "") || compact;
}

/** Icon URL for a crypto symbol, e.g. `BTCUSDT`, `BTC-USD`, `hyperliquid:BTC`. */
export function cryptoIconUrl(raw: string): string {
  const base = cryptoBase(raw);
  if (!base) return `${ICON_DIR}/crypto.svg`;
  const file = CRYPTO_FILES[base];
  if (file) return `${ICON_DIR}/${file}.svg`;
  return `${CRYPTO_CDN}/${base.toLowerCase()}.svg`;
}

/** Icon URL for an LSE / stocks / FX / commodity symbol, e.g. `lse:NVDA`, `EURUSD`. */
export function lseIconUrl(raw: string): string {
  const symbol = bareSymbol(raw).replace(/[^A-Z0-9]/g, "");
  const known = STOCK_FILES[symbol] ?? FOREX_FILES[symbol] ?? COMMODITY_FILES[symbol];
  if (known) return `${ICON_DIR}/${known}.svg`;
  const meta = symbolMeta(symbol);
  if (meta.group === "crypto") return cryptoIconUrl(symbol);
  if (meta.group === "forex" || /^[A-Z]{6}$/.test(symbol)) return `${ICON_DIR}/forex.svg`;
  if (meta.group === "commodities") return `${ICON_DIR}/commodity.svg`;
  return `${ICON_DIR}/stock.svg`;
}

/** Icon URL for any symbol; `groupHint` skips the catalog lookup when known. */
export function symbolIconUrl(raw: string, groupHint?: MarketGroup): string {
  if (groupHint === "crypto") return cryptoIconUrl(raw);
  if (groupHint === "stocks" || groupHint === "forex" || groupHint === "commodities") {
    return lseIconUrl(raw);
  }
  const symbol = bareSymbol(raw);
  if (symbolMeta(symbol).group === "crypto") return cryptoIconUrl(symbol);
  return lseIconUrl(symbol);
}
