/**
 * Shared market data, watchlist and local paper-trading helpers for Kova's
 * Markets workspace. Both the Vela rail panels (DOM) and the React overlays
 * import from this module, so quotes, journal writes and paper fills stay in
 * step without another state library.
 */

import { loadTrades, saveTrades, type TradeExecution } from "@/lib/journal";
import { fetchWithTimeout } from "@/lib/api";
import { authHeaders } from "@/lib/apiAuth";

export const WATCHLIST_KEY = "kova_vela_watchlist_v2";
export const PAPER_KEY = "kova_paper_account_v1";
export const JOURNAL_EVENT = "kova:journal-changed";
export const PAPER_EVENT = "kova:paper-changed";
export const KOVA_MARKET_EVENT = "kova:market-change";
export const KOVA_QUOTE_EVENT = "kova:quote-updated";
/** Cached live quotes older than this are never reused for paper fills. */
export const QUOTE_MAX_AGE_MS = 60_000;

export type MarketGroup = "crypto" | "stocks" | "forex" | "commodities";

export type Quote = {
  symbol: string;
  name: string;
  exchange: string;
  group: MarketGroup;
  price: number;
  pct: number;
  open: number;
  high: number;
  low: number;
  volume: number;
  spark: number[];
  live: boolean;
  updatedAt: number;
  source?: string;
  sourceLabel?: string;
  delayMinutes?: number;
  failover?: boolean;
};

export type SymbolMeta = {
  symbol: string;
  name: string;
  exchange: string;
  group: MarketGroup;
  basePrice: number;
};

export const SYMBOL_CATALOG: SymbolMeta[] = [
  { symbol: "BTCUSDT", name: "Bitcoin", exchange: "Binance · Spot", group: "crypto", basePrice: 96000 },
  { symbol: "ETHUSDT", name: "Ethereum", exchange: "Binance · Spot", group: "crypto", basePrice: 3300 },
  { symbol: "SOLUSDT", name: "Solana", exchange: "Binance · Spot", group: "crypto", basePrice: 185 },
  { symbol: "BNBUSDT", name: "BNB", exchange: "Binance · Spot", group: "crypto", basePrice: 690 },
  { symbol: "XRPUSDT", name: "XRP", exchange: "Binance · Spot", group: "crypto", basePrice: 2.3 },
  { symbol: "DOGEUSDT", name: "Dogecoin", exchange: "Binance · Spot", group: "crypto", basePrice: 0.34 },
  { symbol: "AVAXUSDT", name: "Avalanche", exchange: "Binance · Spot", group: "crypto", basePrice: 38 },
  { symbol: "LINKUSDT", name: "Chainlink", exchange: "Binance · Spot", group: "crypto", basePrice: 23 },
  { symbol: "LTCUSDT", name: "Litecoin", exchange: "Binance · Spot", group: "crypto", basePrice: 108 },
  { symbol: "DOTUSDT", name: "Polkadot", exchange: "Binance · Spot", group: "crypto", basePrice: 7.2 },
  { symbol: "ADAUSDT", name: "Cardano", exchange: "Binance · Spot", group: "crypto", basePrice: 0.95 },
  { symbol: "NVDA", name: "NVIDIA", exchange: "NASDAQ", group: "stocks", basePrice: 138.4 },
  { symbol: "AAPL", name: "Apple", exchange: "NASDAQ", group: "stocks", basePrice: 229.1 },
  { symbol: "TSLA", name: "Tesla", exchange: "NASDAQ", group: "stocks", basePrice: 248.5 },
  { symbol: "MSFT", name: "Microsoft", exchange: "NASDAQ", group: "stocks", basePrice: 428.2 },
  { symbol: "AMZN", name: "Amazon", exchange: "NASDAQ", group: "stocks", basePrice: 205.4 },
  { symbol: "META", name: "Meta Platforms", exchange: "NASDAQ", group: "stocks", basePrice: 565.8 },
  { symbol: "GOOGL", name: "Alphabet", exchange: "NASDAQ", group: "stocks", basePrice: 178.6 },
  { symbol: "SPY", name: "S&P 500 ETF", exchange: "NYSE Arca", group: "stocks", basePrice: 592.3 },
  { symbol: "EURUSD", name: "Euro / US Dollar", exchange: "FX · OANDA", group: "forex", basePrice: 1.085 },
  { symbol: "GBPUSD", name: "British Pound / US Dollar", exchange: "FX · OANDA", group: "forex", basePrice: 1.27 },
  { symbol: "USDJPY", name: "US Dollar / Japanese Yen", exchange: "FX · OANDA", group: "forex", basePrice: 151.2 },
  { symbol: "AUDUSD", name: "Australian Dollar / US Dollar", exchange: "FX · OANDA", group: "forex", basePrice: 0.66 },
  { symbol: "XAUUSD", name: "Gold / U.S. Dollar", exchange: "COMEX", group: "commodities", basePrice: 2650 },
  { symbol: "XAGUSD", name: "Silver / U.S. Dollar", exchange: "COMEX", group: "commodities", basePrice: 31.5 },
  { symbol: "GOLD", name: "Gold Futures", exchange: "COMEX", group: "commodities", basePrice: 2650 },
  { symbol: "SILVER", name: "Silver Futures", exchange: "COMEX", group: "commodities", basePrice: 31.5 },
  { symbol: "WTI", name: "WTI Crude Oil Futures", exchange: "NYMEX", group: "commodities", basePrice: 71 },
  { symbol: "BRENT", name: "Brent Crude Oil Futures", exchange: "NYMEX", group: "commodities", basePrice: 75 },
  { symbol: "NATGAS", name: "Natural Gas Futures", exchange: "NYMEX", group: "commodities", basePrice: 3.4 },
  { symbol: "COPPER", name: "Copper Futures", exchange: "COMEX", group: "commodities", basePrice: 4.2 },
  { symbol: "PLATINUM", name: "Platinum Futures", exchange: "NYMEX", group: "commodities", basePrice: 960 },
  { symbol: "PALLADIUM", name: "Palladium Futures", exchange: "NYMEX", group: "commodities", basePrice: 1020 },
  { symbol: "CORN", name: "Corn Futures", exchange: "CBOT", group: "commodities", basePrice: 440 },
  { symbol: "WHEAT", name: "Wheat Futures", exchange: "CBOT", group: "commodities", basePrice: 540 },
  { symbol: "SOYBEAN", name: "Soybean Futures", exchange: "CBOT", group: "commodities", basePrice: 990 },
  { symbol: "COFFEE", name: "Coffee Futures", exchange: "ICE", group: "commodities", basePrice: 320 },
  { symbol: "SUGAR", name: "Sugar Futures", exchange: "ICE", group: "commodities", basePrice: 21 },
  { symbol: "COTTON", name: "Cotton Futures", exchange: "ICE", group: "commodities", basePrice: 69 },
  { symbol: "COCOA", name: "Cocoa Futures", exchange: "ICE", group: "commodities", basePrice: 9800 },
  { symbol: "QQQ", name: "Invesco QQQ Trust", exchange: "NASDAQ", group: "stocks", basePrice: 520 },
  { symbol: "DIA", name: "SPDR Dow Jones Industrial Average ETF", exchange: "NYSE Arca", group: "stocks", basePrice: 430 },
  { symbol: "IWM", name: "iShares Russell 2000 ETF", exchange: "NYSE Arca", group: "stocks", basePrice: 225 },
  { symbol: "VOO", name: "Vanguard S&P 500 ETF", exchange: "NYSE Arca", group: "stocks", basePrice: 540 },
  { symbol: "VTI", name: "Vanguard Total Stock Market ETF", exchange: "NYSE Arca", group: "stocks", basePrice: 290 },
  { symbol: "GLD", name: "SPDR Gold Shares", exchange: "NYSE Arca", group: "stocks", basePrice: 245 },
  { symbol: "SLV", name: "iShares Silver Trust", exchange: "NYSE Arca", group: "stocks", basePrice: 28 },
  { symbol: "TLT", name: "iShares 20+ Year Treasury Bond ETF", exchange: "NASDAQ", group: "stocks", basePrice: 88 },
  { symbol: "ARKK", name: "ARK Innovation ETF", exchange: "NYSE Arca", group: "stocks", basePrice: 55 },
  { symbol: "SMH", name: "VanEck Semiconductor ETF", exchange: "NASDAQ", group: "stocks", basePrice: 250 },
  { symbol: "IBIT", name: "iShares Bitcoin Trust", exchange: "NASDAQ", group: "stocks", basePrice: 55 },
  { symbol: "XLF", name: "Financial Select Sector SPDR Fund", exchange: "NYSE Arca", group: "stocks", basePrice: 48 },
  { symbol: "XLK", name: "Technology Select Sector SPDR Fund", exchange: "NYSE Arca", group: "stocks", basePrice: 230 },
  { symbol: "XLE", name: "Energy Select Sector SPDR Fund", exchange: "NYSE Arca", group: "stocks", basePrice: 90 },
];

export const DEFAULT_WATCHLIST = [
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "BNBUSDT",
  "XRPUSDT",
  "DOGEUSDT",
  "NVDA",
  "AAPL",
  "TSLA",
  "EURUSD",
  "GBPUSD",
  "XAUUSD",
];

export const GROUP_LABELS: Record<MarketGroup, string> = {
  crypto: "Crypto",
  stocks: "Stocks",
  forex: "Forex",
  commodities: "Commodities",
};

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function bareSymbol(symbol: string | undefined): string {
  return (symbol ?? "").trim().replace(/^[a-z]+:/i, "").trim().toUpperCase().replace(/=X$/, "");
}

const CRYPTO_BASE_SYMBOLS = new Set(
  SYMBOL_CATALOG.filter((entry) => entry.group === "crypto").map((entry) => entry.symbol.replace(/USDT$/, "")),
);

const CRYPTO_VENUE_SUFFIX =
  /\.(?:P|BINANCE|BINANCEFUTURES|BINANCE_FUTURES|SPOT|BYBIT|MEXC|OKX|COINBASE|KRAKEN|BITSTAMP|DERIBIT|HYPERLIQUID|KUCOIN|PERP)(?:\.P)?$/i;

export function binanceSymbol(symbol: string): string | null {
  const bare = bareSymbol(symbol);
  if (!bare) return null;
  const stripped = bare.replace(CRYPTO_VENUE_SUFFIX, "");
  // Known stocks and FX pairs never go to Binance, even when the ticker ends in USD.
  const known = SYMBOL_CATALOG.find((entry) => entry.symbol === bare || entry.symbol === stripped);
  if (known && known.group !== "crypto") return null;
  const candidate = stripped || bare;
  const normalized = candidate.startsWith("XBT") ? `BTC${candidate.slice(3)}` : candidate;
  if (/^[A-Z0-9]{2,12}USDT$/.test(normalized)) return normalized;
  if (/^[A-Z0-9]{2,10}USD$/.test(normalized)) return `${normalized}T`;
  const compact = normalized.replace(/[-_/]/g, "");
  const withoutContract = compact.replace(/(?:PERPETUAL|PERP|SWAP)$/, "");
  const base = withoutContract.replace(/(?:USDT|USDC|USD1|USDS|BUSD|USD|EUR)$/, "");
  if (base !== compact && CRYPTO_BASE_SYMBOLS.has(base)) return `${base}USDT`;
  if (CRYPTO_BASE_SYMBOLS.has(normalized)) return `${normalized}USDT`;
  return null;
}

export function isCryptoSymbol(symbol: string): boolean {
  const bare = bareSymbol(symbol);
  return binanceSymbol(bare) != null || CRYPTO_VENUE_SUFFIX.test(bare);
}

export function catalogEntry(symbol: string): SymbolMeta | null {
  const bare = bareSymbol(symbol);
  return SYMBOL_CATALOG.find((entry) => entry.symbol === bare) ?? null;
}

export function symbolMeta(symbol: string): SymbolMeta {
  const bare = bareSymbol(symbol);
  const known = catalogEntry(bare);
  if (known) return known;
  if (binanceSymbol(bare) || CRYPTO_VENUE_SUFFIX.test(bare)) {
    const display = bare.replace(CRYPTO_VENUE_SUFFIX, "").replace(/[-_/]/g, "");
    const name = display.replace(/(USDT|USDC|USD)$/, " / $1");
    return { symbol: bare, name, exchange: "Binance · Spot", group: "crypto", basePrice: 100 };
  }
  if (/^[A-Z]{3}\/?[A-Z]{3}$/.test(bare)) {
    return { symbol: bare, name: bare, exchange: "FX · OANDA", group: "forex", basePrice: 1 };
  }
  return { symbol: bare, name: bare, exchange: "US Equity", group: "stocks", basePrice: 100 };
}

export function formatPrice(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1000) return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (Math.abs(value) >= 1) return value.toLocaleString(undefined, { maximumFractionDigits: 4 });
  return value.toLocaleString(undefined, { maximumFractionDigits: 6 });
}

export function formatPct(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

export function formatCompact(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value <= 0) return "—";
  if (value >= 1e12) return `${(value / 1e12).toFixed(2)}T`;
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
  return value.toFixed(2);
}

export const money = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function signedMoney(value: number): string {
  if (!Number.isFinite(value)) return "$0.00";
  return `${value >= 0 ? "+" : "-"}${money.format(Math.abs(value))}`;
}

export function timeAgo(ms: number): string {
  const delta = Math.max(0, Date.now() - ms);
  const minutes = Math.floor(delta / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export async function fetchJson<T>(url: string, timeoutMs = 7000): Promise<T> {
  return fetchWithTimeout(url, {}, timeoutMs, async (response) => {
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    return (await response.json()) as T;
  });
}

async function fetchApiJson<T>(path: string, timeoutMs = 12_000): Promise<T> {
  return fetchWithTimeout(path, { headers: authHeaders() }, timeoutMs, async (response) => {
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    return (await response.json()) as T;
  });
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function fallbackSpark(symbol: string, base: number, points = 24, pctHint?: number): number[] {
  if (points <= 0) return [];
  const day = new Date();
  const bucket = `${symbol}:${day.getUTCFullYear()}-${day.getUTCMonth()}-${day.getUTCDate()}-${day.getUTCHours()}`;
  const random = mulberry32(hashString(bucket));
  const pct = pctHint ?? (random() - 0.45) * 3.6;
  const last = base;
  const first = last / (1 + pct / 100);
  const values: number[] = [];
  for (let index = 0; index < points; index += 1) {
    const progress = index / (points - 1 || 1);
    const trend = first + (last - first) * progress;
    const noise = (random() - 0.5) * Math.abs(last - first || last * 0.004) * 0.9 + (random() - 0.5) * last * 0.0015;
    values.push(Math.max(last * 0.5, index === points - 1 ? last : trend + noise));
  }
  values[points - 1] = last;
  return values;
}

export function fallbackQuote(symbol: string): Quote {
  const meta = symbolMeta(symbol);
  const spark = fallbackSpark(meta.symbol, meta.basePrice);
  const price = spark[spark.length - 1] ?? meta.basePrice;
  const open = spark[0] ?? price;
  const pct = open > 0 ? ((price - open) / open) * 100 : 0;
  const high = Math.max(...spark, price);
  const low = Math.min(...spark, price);
  const random = mulberry32(hashString(meta.symbol + "vol"));
  return {
    symbol: meta.symbol,
    name: meta.name,
    exchange: meta.exchange,
    group: meta.group,
    price,
    pct,
    open,
    high,
    low: Math.min(low, price),
    volume:
      meta.group === "crypto"
        ? (meta.basePrice > 100 ? 1.2e9 : 3.4e8) * (0.6 + random())
        : meta.group === "forex"
          ? 4.2e9 * (0.5 + random())
          : meta.group === "commodities"
            ? 185_000 * (0.5 + random())
            : 28e6 * (0.5 + random()),
    spark,
    live: false,
    updatedAt: Date.now(),
    source: "simulated",
  };
}

// ── LSE Data (Stocks & FX via backend `/api/markets/*`) ─────────────────────

export type LseBar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type LseBarsResponse = {
  ok: boolean;
  source?: string;
  sourceLabel?: string;
  symbol?: string;
  timeframe?: string;
  count?: number;
  bars?: LseBar[];
  needsApiKey?: boolean;
  needsPackage?: boolean;
  sourceDisabled?: boolean;
  message?: string;
  error?: string;
  code?: string;
};

export type LseQuotePayload = {
  symbol: string;
  price: number;
  pct: number;
  open: number;
  high: number;
  low: number;
  volume: number;
  spark: number[];
  live?: boolean;
  source?: string;
  sourceLabel?: string;
  updatedAt?: number;
};

export type LseQuoteResponse = {
  ok: boolean;
  source?: string;
  sourceLabel?: string;
  symbol?: string;
  quote?: LseQuotePayload;
  needsApiKey?: boolean;
  message?: string;
  error?: string;
  code?: string;
};

export type LseQuotesResponse = {
  ok: boolean;
  source?: string;
  sourceLabel?: string;
  quotes?: Record<string, LseQuotePayload>;
  errors?: Record<string, { code?: string; message?: string }>;
  needsApiKey?: boolean;
  sourceDisabled?: boolean;
  message?: string;
  error?: string;
};

async function fetchLseJson<T>(path: string, timeoutMs: number): Promise<T> {
  return fetchWithTimeout(
    path,
    { headers: { Accept: "application/json", ...authHeaders() } },
    timeoutMs,
    async (response) => {
      if (!response.ok) throw new Error(`LSE Data request failed (${response.status})`);
      return (await response.json()) as T;
    },
  );
}

export function fetchLseBars(
  symbol: string,
  timeframe: string,
  limit = 500,
  range?: { from?: number; to?: number },
): Promise<LseBarsResponse> {
  const query = new URLSearchParams({
    symbol: bareSymbol(symbol),
    timeframe,
    limit: String(limit),
  });
  if (range?.from != null && range?.to != null) {
    query.set("from", String(Math.round(range.from)));
    query.set("to", String(Math.round(range.to)));
  }
  return fetchLseJson<LseBarsResponse>(`/api/markets/bars?${query.toString()}`, 15_000);
}

export function fetchLseQuotes(symbols: string[], timeoutMs = 15_000): Promise<LseQuotesResponse> {
  const query = new URLSearchParams({ symbols: symbols.map(bareSymbol).join(",") });
  return fetchLseJson<LseQuotesResponse>(`/api/markets/quotes?${query.toString()}`, timeoutMs);
}

const SOURCE_LABELS: Record<string, string> = {
  "lse-data": "LSE Data",
  yahoo: "Yahoo Finance",
  yfinance: "Yahoo Finance",
  twelve: "Twelve Data",
  binance: "Binance",
  kova: "Kova Unified",
  simulated: "Simulated",
};

export function sourceLabelFor(source: string | undefined): string {
  const key = (source ?? "").trim();
  if (!key) return "";
  return SOURCE_LABELS[key.toLowerCase()] ?? key;
}

export function fetchLseQuote(symbol: string): Promise<LseQuoteResponse> {
  const query = new URLSearchParams({ symbol: bareSymbol(symbol) });
  return fetchLseJson<LseQuoteResponse>(`/api/markets/quote?${query.toString()}`, 15_000);
}

export function lsePayloadToQuote(symbol: string, payload: LseQuotePayload): Quote | null {
  const meta = symbolMeta(symbol);
  const price = Number(payload.price);
  if (!(price > 0) || !Number.isFinite(price)) return null;
  const spark = Array.isArray(payload.spark)
    ? payload.spark.map((value) => Number(value)).filter((value) => Number.isFinite(value) && value > 0)
    : [];
  const pct = Number(payload.pct);
  const open = Number(payload.open);
  const high = Number(payload.high);
  const low = Number(payload.low);
  const source = typeof payload.source === "string" && payload.source.trim() ? payload.source.trim() : "lse-data";
  const sourceLabel =
    typeof payload.sourceLabel === "string" && payload.sourceLabel.trim()
      ? payload.sourceLabel.trim()
      : sourceLabelFor(source);
  return {
    symbol: meta.symbol,
    name: meta.name,
    exchange: meta.exchange,
    group: meta.group,
    price,
    pct: Number.isFinite(pct) ? pct : 0,
    open: open > 0 ? open : price,
    high: high > 0 ? high : Math.max(...(spark.length ? spark : [price]), price),
    low: low > 0 ? low : Math.min(...(spark.length ? spark : [price]), price),
    volume: Number(payload.volume) > 0 ? Number(payload.volume) : 0,
    spark: spark.length >= 2 ? spark : fallbackSpark(meta.symbol, price, 24, Number.isFinite(pct) ? pct : 0),
    live: payload.live !== false,
    updatedAt: Number(payload.updatedAt) || Date.now(),
    source,
    sourceLabel,
  };
}

async function loadLseQuotes(
  symbols: string[],
): Promise<{ quotes: Record<string, Quote>; needsApiKey: boolean; message?: string }> {
  if (!symbols.length) return { quotes: {}, needsApiKey: false };
  try {
    const payload = await fetchLseQuotes(symbols, 10_000);
    const quotes: Record<string, Quote> = {};
    for (const symbol of symbols) {
      const raw = payload.quotes?.[symbol];
      if (!raw) continue;
      const quote = lsePayloadToQuote(symbol, {
        ...raw,
        source: raw.source ?? payload.source,
        sourceLabel: raw.sourceLabel ?? payload.sourceLabel,
      });
      if (quote) quotes[symbol] = quote;
    }
    return {
      quotes,
      needsApiKey: payload.needsApiKey === true,
      message: payload.message,
    };
  } catch {
    return { quotes: {}, needsApiKey: false };
  }
}

const quoteCache = new Map<string, Quote>();

export function getCachedQuote(symbol: string): Quote | null {
  const quote = quoteCache.get(bareSymbol(symbol));
  return quote ?? null;
}

export function seedQuoteCache(quotes: Record<string, Quote> | Quote[]): void {
  const rows = Array.isArray(quotes) ? quotes : Object.values(quotes);
  for (const quote of rows) quoteCache.set(bareSymbol(quote.symbol), quote);
}

const lastPriceCache = new Map<string, number>();

/** Record the latest traded price seen for a symbol (loaded bars or live ticks). */
export function rememberPrice(symbol: string, price: number): void {
  if (!Number.isFinite(price) || price <= 0) return;
  const key = bareSymbol(symbol);
  if (lastPriceCache.size >= 200 && !lastPriceCache.has(key)) {
    const oldest = lastPriceCache.keys().next().value;
    if (oldest) lastPriceCache.delete(oldest);
  }
  lastPriceCache.set(key, price);
}

export function getLastPrice(symbol: string): number | null {
  return lastPriceCache.get(bareSymbol(symbol)) ?? null;
}

type YahooChart = {
  chart?: {
    result?: Array<{
      meta?: { regularMarketPrice?: number; chartPreviousClose?: number; longName?: string; shortName?: string; exchangeName?: string };
      indicators?: { quote?: Array<{ open?: Array<number | null>; high?: Array<number | null>; low?: Array<number | null>; close?: Array<number | null>; volume?: Array<number | null> }> };
      timestamp?: number[];
    }>;
  };
};

async function loadYahooQuote(symbol: string): Promise<Quote | null> {
  try {
    // Yahoo uses a trailing "=X" for currency pairs (EURUSD=X). Without it FX
    // lookups return 404 and show up as failed requests in the console.
    const yahooSymbol = symbolMeta(symbol).group === "forex" ? `${symbol}=X` : symbol;
    const url = `/yahoo-chart/${encodeURIComponent(yahooSymbol)}?range=1d&interval=5m`;
    const payload = await fetchJson<YahooChart>(url, 4500);
    const chart = payload.chart?.result?.[0];
    const meta = chart?.meta;
    const quote = chart?.indicators?.quote?.[0];
    const closes = (quote?.close ?? []).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    const price = Number(meta?.regularMarketPrice) || closes[closes.length - 1] || 0;
    if (!(price > 0)) return null;
    const previous = Number(meta?.chartPreviousClose) || closes[0] || price;
    const info = symbolMeta(symbol);
    const highRaw = (quote?.high ?? []).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    const lowRaw = (quote?.low ?? []).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    const volume = (quote?.volume ?? []).reduce<number>((sum, value) => sum + (typeof value === "number" ? value : 0), 0);
    const spark = closes.length >= 2 ? closes.slice(-24) : fallbackSpark(info.symbol, price);
    if (spark.length >= 2) spark[spark.length - 1] = price;
    return {
      symbol: info.symbol,
      name: meta?.longName || meta?.shortName || info.name,
      exchange: meta?.exchangeName || info.exchange,
      group: info.group,
      price,
      pct: previous > 0 ? ((price - previous) / previous) * 100 : 0,
      open: quote?.open?.find((value): value is number => typeof value === "number") ?? previous,
      high: highRaw.length ? Math.max(...highRaw, price) : Math.max(...spark),
      low: lowRaw.length ? Math.min(...lowRaw, price) : Math.min(...spark),
      volume: volume || 0,
      spark,
      live: true,
      updatedAt: Date.now(),
      source: "yahoo",
      sourceLabel: "Yahoo Finance",
    };
  } catch {
    return null;
  }
}

async function loadTwelveQuote(symbol: string, key: string): Promise<Quote | null> {
  try {
    const quote = await fetchJson<Record<string, string>>(
      `https://api.twelvedata.com/quote?symbol=${encodeURIComponent(symbol)}&apikey=${encodeURIComponent(key)}`,
    );
    if (quote.code || quote.status === "error") return null;
    const price = Number(quote.close ?? quote.price);
    if (!(price > 0)) return null;
    const info = symbolMeta(symbol);
    const previous = Number(quote.previous_close) || price;
    const pct = Number.isFinite(Number(quote.percent_change))
      ? Number(quote.percent_change)
      : previous > 0
        ? ((price - previous) / previous) * 100
        : 0;
    const spark = fallbackSpark(info.symbol, price, 24, pct);
    return {
      symbol: info.symbol,
      name: quote.name || info.name,
      exchange: quote.exchange || info.exchange,
      group: info.group,
      price,
      pct,
      open: Number(quote.open) || previous,
      high: Number(quote.high) || Math.max(...spark, price),
      low: Number(quote.low) || Math.min(...spark, price),
      volume: Number(quote.volume) || 0,
      spark,
      live: true,
      updatedAt: Date.now(),
      source: "twelve",
      sourceLabel: "Twelve Data",
    };
  } catch {
    return null;
  }
}

async function loadOneNonCrypto(symbol: string): Promise<Quote> {
  const bare = bareSymbol(symbol);
  const info = symbolMeta(bare);
  if (info.group === "crypto") return fallbackQuote(bare);
  const twelveKey = (import.meta.env.VITE_TWELVEDATA_API_KEY as string | undefined)?.trim();
  if (twelveKey) {
    const twelve = await loadTwelveQuote(bare, twelveKey);
    if (twelve) return twelve;
  }
  // Yahoo's chart endpoint is rate-limited from the dev proxy (429s show up as
  // failed requests in the browser). Only opt in explicitly; otherwise keep
  // the deterministic fallback quote for non-crypto symbols.
  if ((import.meta.env.VITE_YAHOO_QUOTES as string | undefined) === "1") {
    const yahoo = await loadYahooQuote(bare);
    if (yahoo) return yahoo;
  }
  return fallbackQuote(bare);
}

type FeedQuoteRow = {
  symbol?: string;
  price?: number;
  open?: number;
  high?: number;
  low?: number;
  volume?: number;
  changePercent?: number;
  source?: string;
  sourceLabel?: string;
  delayMinutes?: number;
  failover?: boolean;
  ok?: boolean;
  error?: string;
};

type FeedQuotesResponse = { ok?: boolean; quotes?: FeedQuoteRow[] };

const UNIFIED_QUOTE_BATCH_SIZE = 4;
const UNIFIED_QUOTE_TIMEOUT_MS = 10_000;
const UNIFIED_QUOTE_SINGLE_TIMEOUT_MS = 5_000;
const UNIFIED_SPARK_TIMEOUT_MS = 6_000;

async function loadUnifiedSpark(symbol: string, price: number): Promise<number[]> {
  for (const timeframe of ["60", "D"]) {
    try {
      const payload = await fetchApiJson<{ ok?: boolean; bars?: Array<Record<string, unknown>> }>(
        `/api/markets/feed/bars?symbol=${encodeURIComponent(symbol)}&timeframe=${timeframe}&limit=24`,
        UNIFIED_SPARK_TIMEOUT_MS,
      );
      if (payload.ok === false || !Array.isArray(payload.bars)) continue;
      const closes = payload.bars
        .map((bar) => Number(bar.close))
        .filter((value) => Number.isFinite(value) && value > 0);
      if (closes.length >= 2) return closes;
    } catch {
      /* try the next timeframe */
    }
  }
  return [price];
}

function hydrateUnifiedSpark(symbol: string, quote: Quote): void {
  void loadUnifiedSpark(symbol, quote.price).then((spark) => {
    if (spark.length < 2) return;
    spark[spark.length - 1] = quote.price;
    quote.spark = spark;
    const cached = quoteCache.get(symbol);
    if (cached === quote) cached.spark = spark;
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(KOVA_QUOTE_EVENT, { detail: { symbol } }));
    }
  });
}

function applyFeedQuoteRow(row: FeedQuoteRow | null | undefined, result: Record<string, Quote>): Quote | null {
  if (!row || row.ok === false) return null;
  const price = Number(row.price);
  if (!Number.isFinite(price) || price <= 0) return null;
  const sym = bareSymbol(String(row.symbol ?? ""));
  if (!sym) return null;
  const meta = symbolMeta(sym);
  const open = Number(row.open) || price;
  const high = Number(row.high) || price;
  const low = Number(row.low) || price;
  const pctRaw = row.changePercent;
  const pct = pctRaw != null && Number.isFinite(Number(pctRaw))
    ? Number(pctRaw)
    : open > 0
      ? ((price - open) / open) * 100
      : 0;
  const cached = quoteCache.get(sym);
  const spark = cached && cached.live && cached.source !== "simulated" && cached.spark?.length ? [...cached.spark] : [price];
  if (spark.length >= 2) spark[spark.length - 1] = price;
  const quote: Quote = {
    symbol: sym,
    name: meta.name,
    exchange: row.sourceLabel || meta.exchange,
    group: meta.group,
    price,
    pct,
    open,
    high,
    low,
    volume: Number(row.volume) || 0,
    spark,
    live: true,
    updatedAt: Date.now(),
    source: row.source || "kova",
    sourceLabel: row.sourceLabel,
    delayMinutes: Number(row.delayMinutes) || 0,
    failover: row.failover === true,
  };
  result[sym] = quote;
  if (spark.length < 2) hydrateUnifiedSpark(sym, quote);
  return quote;
}

async function loadUnifiedQuotes(
  symbols: string[],
  result: Record<string, Quote>,
  onUpdate?: (quotes: Record<string, Quote>) => void,
): Promise<void> {
  if (!symbols.length) return;
  const batches: string[][] = [];
  for (let index = 0; index < symbols.length; index += UNIFIED_QUOTE_BATCH_SIZE) {
    batches.push(symbols.slice(index, index + UNIFIED_QUOTE_BATCH_SIZE));
  }
  await Promise.all(
    batches.map(async (batch) => {
      try {
        const payload = await fetchApiJson<FeedQuotesResponse>(
          `/api/markets/feed/quotes?symbols=${encodeURIComponent(batch.join(","))}`,
          UNIFIED_QUOTE_TIMEOUT_MS,
        );
        const rows = Array.isArray(payload.quotes) ? payload.quotes : [];
        const applied: Record<string, Quote> = {};
        for (const row of rows) {
          const quote = applyFeedQuoteRow(row, result);
          if (quote) applied[quote.symbol] = quote;
        }
        if (Object.keys(applied).length) onUpdate?.(applied);
      } catch {
        /* this batch falls through to the per-symbol and legacy loaders */
      }
    }),
  );
}

async function loadUnifiedQuoteSingles(
  symbols: string[],
  result: Record<string, Quote>,
  onUpdate?: (quotes: Record<string, Quote>) => void,
): Promise<void> {
  if (!symbols.length) return;
  await Promise.all(
    symbols.map(async (symbol) => {
      try {
        const payload = await fetchApiJson<FeedQuoteRow>(
          `/api/markets/feed/quote?symbol=${encodeURIComponent(symbol)}`,
          UNIFIED_QUOTE_SINGLE_TIMEOUT_MS,
        );
        const quote = applyFeedQuoteRow({ ...payload, symbol: payload.symbol ?? symbol }, result);
        if (quote) onUpdate?.({ [quote.symbol]: quote });
      } catch {
        /* fall through to the cached/fallback quote */
      }
    }),
  );
}

export type LoadQuotesOptions = {
  onUpdate?: (quotes: Record<string, Quote>) => void;
};

/** Load live quotes for a set of symbols. The unified backend feed is tried
 *  first in small batches (crypto venues, equities, indices, futures, FX);
 *  missing crypto symbols get one short per-symbol retry, and legacy LSE/
 *  Twelve/Yahoo paths fill any remaining non-crypto gaps. Simulated quotes are
 *  marked `live:false` and must never drive alerts or paper fills. */
export async function loadQuotes(symbols: string[], opts?: LoadQuotesOptions): Promise<Record<string, Quote>> {
  const unique = Array.from(new Set(symbols.map(bareSymbol).filter(Boolean)));
  const result: Record<string, Quote> = {};
  const onUpdate = opts?.onUpdate;
  await loadUnifiedQuotes(unique, result, onUpdate);
  const missing = unique.filter((symbol) => !result[symbol]);
  const cryptoMissing = missing.filter((symbol) => isCryptoSymbol(symbol));
  const other = missing.filter((symbol) => !isCryptoSymbol(symbol));
  const [lse] = await Promise.all([
    other.length
      ? loadLseQuotes(other)
      : Promise.resolve({ quotes: {} as Record<string, Quote>, needsApiKey: false }),
    cryptoMissing.length ? loadUnifiedQuoteSingles(cryptoMissing, result, onUpdate) : Promise.resolve(),
  ]);
  if (Object.keys(lse.quotes).length) {
    for (const [symbol, quote] of Object.entries(lse.quotes)) result[symbol] = quote;
    onUpdate?.(lse.quotes);
  }
  const fallbackLoaded: Record<string, Quote> = {};
  await Promise.all(
    other
      .filter((symbol) => !result[symbol])
      .map(async (symbol) => {
        const quote = await loadOneNonCrypto(symbol);
        result[symbol] = quote;
        if (quote.live && quote.source !== "simulated") fallbackLoaded[symbol] = quote;
      }),
  );
  if (Object.keys(fallbackLoaded).length) onUpdate?.(fallbackLoaded);
  for (const symbol of unique) {
    let quote = result[symbol];
    if (!quote || (!quote.live && quote.source === "simulated")) {
      const cached = quoteCache.get(symbol);
      if (
        cached &&
        cached.live &&
        cached.source !== "simulated" &&
        Date.now() - cached.updatedAt <= QUOTE_MAX_AGE_MS
      ) {
        quote = cached;
      }
    }
    if (!quote) quote = fallbackQuote(symbol);
    result[symbol] = quote;
    if (quoteCache.size >= 200 && !quoteCache.has(symbol)) {
      const oldest = quoteCache.keys().next().value;
      if (oldest) quoteCache.delete(oldest);
    }
    quoteCache.set(symbol, quote);
  }
  return result;
}

export async function loadQuote(symbol: string): Promise<Quote> {
  const result = await loadQuotes([symbol]);
  return result[bareSymbol(symbol)] ?? fallbackQuote(symbol);
}

export async function fetchCloses(symbol: string): Promise<number[]> {
  const bare = bareSymbol(symbol);
  try {
    const payload = await fetchApiJson<{ ok?: boolean; bars?: Array<Record<string, unknown>> }>(
      `/api/markets/feed/bars?symbol=${encodeURIComponent(bare)}&timeframe=60&limit=80`,
      12_000,
    );
    if (payload.ok !== false && Array.isArray(payload.bars)) {
      const closes = payload.bars
        .map((bar) => Number(bar.close))
        .filter((value) => Number.isFinite(value) && value > 0);
      if (closes.length > 2) return closes;
    }
  } catch {
    /* fall through to the legacy loaders */
  }
  if (!isCryptoSymbol(bare)) {
    try {
      const payload = await fetchLseBars(bare, "1D", 80);
      const closes = (payload.bars ?? [])
        .map((bar) => Number(bar.close))
        .filter((value) => Number.isFinite(value) && value > 0);
      if (closes.length > 2) return closes;
    } catch {
      /* no real closes */
    }
  }
  const quote = quoteCache.get(bare);
  if (quote?.live && quote.source !== "simulated" && quote.spark.length > 2) return quote.spark;
  return [];
}

// ── Watchlist storage ────────────────────────────────────────────────────────

export function readWatchlist(): string[] {
  try {
    const raw = window.localStorage.getItem(WATCHLIST_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const rows = parsed.map((value) => bareSymbol(String(value))).filter(Boolean);
        const unique = Array.from(new Set(rows));
        if (unique.length) return unique;
      }
    }
    const legacy = window.localStorage.getItem("kova_vela_watchlist");
    if (legacy) {
      const parsed: unknown = JSON.parse(legacy);
      if (Array.isArray(parsed)) {
        const rows = parsed.map((value) => bareSymbol(String(value))).filter(Boolean);
        if (rows.length) return Array.from(new Set([...rows, ...DEFAULT_WATCHLIST]));
      }
    }
  } catch {
    /* private mode or bad JSON */
  }
  return [...DEFAULT_WATCHLIST];
}

export function writeWatchlist(symbols: string[]): void {
  try {
    window.localStorage.setItem(WATCHLIST_KEY, JSON.stringify(symbols));
  } catch {
    /* storage blocked */
  }
}

// ── Paper trading account ───────────────────────────────────────────────────

export type PaperSide = "buy" | "sell";
export type PaperPosition = {
  id: string;
  symbol: string;
  side: PaperSide;
  qty: number;
  entry: number;
  sl?: number;
  tp?: number;
  orderType: string;
  openedAt: number;
};
export type PaperFill = {
  id: string;
  symbol: string;
  side: PaperSide;
  qty: number;
  price: number;
  orderType: string;
  sl?: number;
  tp?: number;
  time: number;
  fee: number;
};
export type PaperAccount = {
  balance: number;
  positions: PaperPosition[];
  fills: PaperFill[];
  askBefore: boolean;
  killSwitch: boolean;
  quickBar: boolean;
};

const DEFAULT_ACCOUNT: PaperAccount = {
  balance: 100_000,
  positions: [],
  fills: [],
  askBefore: false,
  killSwitch: false,
  quickBar: false,
};

export function loadPaperAccount(): PaperAccount {
  try {
    const raw = window.localStorage.getItem(PAPER_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PaperAccount>;
      if (parsed && typeof parsed === "object") {
        return {
          balance: Number.isFinite(Number(parsed.balance)) ? Number(parsed.balance) : 100_000,
          positions: Array.isArray(parsed.positions) ? (parsed.positions as PaperPosition[]) : [],
          fills: Array.isArray(parsed.fills) ? (parsed.fills as PaperFill[]) : [],
          askBefore: Boolean(parsed.askBefore),
          killSwitch: Boolean(parsed.killSwitch),
          quickBar: Boolean(parsed.quickBar),
        };
      }
    }
  } catch {
    /* bad JSON */
  }
  return { ...DEFAULT_ACCOUNT, positions: [], fills: [] };
}

export function savePaperAccount(account: PaperAccount): void {
  try {
    window.localStorage.setItem(PAPER_KEY, JSON.stringify(account));
  } catch {
    /* storage blocked */
  }
  window.dispatchEvent(new CustomEvent(PAPER_EVENT, { detail: account }));
}

export function emitJournalChanged(): void {
  window.dispatchEvent(new CustomEvent(JOURNAL_EVENT));
}

export function emitPaperChanged(account?: PaperAccount): void {
  window.dispatchEvent(new CustomEvent(PAPER_EVENT, { detail: account ?? loadPaperAccount() }));
}

export type PaperStats = {
  balance: number;
  equity: number;
  openPnl: number;
  today: number;
  unrealized: Record<string, number>;
};

export function computePaperStats(account: PaperAccount, quotes: Record<string, Quote>): PaperStats {
  let openPnl = 0;
  const unrealized: Record<string, number> = {};
  for (const position of account.positions) {
    const quote = quotes[position.symbol] ?? getCachedQuote(position.symbol);
    const price = quote && quote.live && quote.source !== "simulated" ? quote.price : position.entry;
    const pnl = (position.side === "buy" ? 1 : -1) * (price - position.entry) * position.qty;
    openPnl += pnl;
    unrealized[position.id] = pnl;
  }
  const utcToday = new Date().toISOString().slice(0, 10);
  let today = 0;
  try {
    for (const trade of loadTrades()) {
      if (trade.setupTag === "Paper fill") continue;
      if (new Date(trade.closedAt).toISOString().slice(0, 10) === utcToday) today += trade.pnl;
    }
  } catch {
    today = 0;
  }
  return {
    balance: account.balance,
    equity: account.balance + openPnl,
    openPnl,
    today,
    unrealized,
  };
}

export type PaperOrderInput = {
  symbol: string;
  side: PaperSide;
  qty: number;
  orderType: string;
  price?: number;
  sl?: number;
  tp?: number;
  note?: string;
};

export type PaperOrderResult =
  | { ok: true; fill: PaperFill; account: PaperAccount; trade: TradeExecution }
  | { ok: false; error: string };

/** Place a simulated order, append the fill to the shared Trade Journal and
 *  dispatch both change events. Caller renders the chart levels. */
export async function placePaperOrder(input: PaperOrderInput): Promise<PaperOrderResult> {
  const account = loadPaperAccount();
  if (account.killSwitch) return { ok: false, error: "Kill switch is on — paper orders are blocked." };
  const symbol = bareSymbol(input.symbol);
  if (!symbol) return { ok: false, error: "No active chart symbol." };
  if (!(input.qty > 0) || !Number.isFinite(input.qty)) return { ok: false, error: "Quantity must be greater than zero." };
  if (input.orderType !== "market") {
    return { ok: false, error: "Limit and stop paper orders are not supported yet — use a market order." };
  }
  let price = Number(input.price);
  if (!(price > 0) || !Number.isFinite(price)) {
    const quote = await loadQuote(symbol);
    if (!quote.live || quote.source === "simulated") {
      return { ok: false, error: "Live quote unavailable — paper orders are blocked until a real price loads." };
    }
    if (Date.now() - quote.updatedAt > QUOTE_MAX_AGE_MS) {
      return { ok: false, error: "Quote is stale — paper orders are blocked until a fresh price loads." };
    }
    price = quote.price;
  }
  if (!(price > 0) || !Number.isFinite(price)) return { ok: false, error: "Could not get a fill price." };

  const now = Date.now();
  const fee = price * input.qty * 0.0005;
  const id = crypto.randomUUID();
  const fill: PaperFill = {
    id,
    symbol,
    side: input.side,
    qty: input.qty,
    price,
    orderType: input.orderType,
    ...(input.sl && input.sl > 0 ? { sl: input.sl } : {}),
    ...(input.tp && input.tp > 0 ? { tp: input.tp } : {}),
    time: now,
    fee,
  };
  const position: PaperPosition = {
    id: `pos-${id}`,
    symbol,
    side: input.side,
    qty: input.qty,
    entry: price,
    ...(input.sl && input.sl > 0 ? { sl: input.sl } : {}),
    ...(input.tp && input.tp > 0 ? { tp: input.tp } : {}),
    orderType: input.orderType,
    openedAt: now,
  };
  const nextAccount: PaperAccount = {
    ...account,
    balance: account.balance - fee,
    positions: [position, ...account.positions],
    fills: [fill, ...account.fills].slice(0, 200),
  };

  const iso = new Date(now).toISOString();
  const trade: TradeExecution = {
    id: `paper-${id}`,
    symbol,
    side: input.side === "buy" ? "LONG" : "SHORT",
    entryPrice: price,
    exitPrice: price,
    size: input.qty,
    fees: fee,
    pnl: 0,
    openedAt: iso,
    closedAt: iso,
    setupTag: "Paper fill",
    notes:
      input.note ??
      `Paper ${input.side === "buy" ? "Buy" : "Sell"} ${input.qty} ${symbol} at ${input.orderType} @ ${formatPrice(price)}`,
  };
  try {
    const trades = loadTrades();
    saveTrades([trade, ...trades]);
  } catch {
    /* storage blocked: the paper account still updates */
  }
  savePaperAccount(nextAccount);
  emitJournalChanged();
  return { ok: true, fill, account: nextAccount, trade };
}

export function resetPaperAccount(): PaperAccount {
  const current = loadPaperAccount();
  const cleared: PaperAccount = {
    balance: 100_000,
    positions: [],
    fills: [],
    askBefore: current.askBefore,
    killSwitch: false,
    quickBar: current.quickBar,
  };
  savePaperAccount(cleared);
  return cleared;
}

/** EMA and RSI helpers for indicator alerts. */
export function ema(values: number[], period: number): number[] {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const out: number[] = [values[0]];
  for (let index = 1; index < values.length; index += 1) {
    out.push(values[index] * k + out[index - 1] * (1 - k));
  }
  return out;
}

export function rsi(values: number[], period = 14): number[] {
  if (values.length <= period) return values.map(() => 50);
  const out: number[] = new Array(values.length).fill(50);
  let gain = 0;
  let loss = 0;
  for (let index = 1; index <= period; index += 1) {
    const diff = values[index] - values[index - 1];
    if (diff >= 0) gain += diff;
    else loss -= diff;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let index = period + 1; index < values.length; index += 1) {
    const diff = values[index] - values[index - 1];
    avgGain = (avgGain * (period - 1) + Math.max(diff, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-diff, 0)) / period;
    out[index] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}
