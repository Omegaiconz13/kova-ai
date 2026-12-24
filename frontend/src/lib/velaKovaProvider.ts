/**
 * Vela provider for Kova's unified market feed.
 *
 * One registered provider routes crypto venues, equities, indices, futures,
 * and FX through the backend feed, normalizes bars to Vela's epoch-ms contract,
 * streams crypto candles where a public WebSocket exists, and falls back to
 * polling for venues without a browser-safe stream. Every response publishes a
 * source/delay/failover status for the Markets header.
 */

import { DataUnavailableError, type BarRange, type DataProvider, type OHLCV, type SymbolDescriptor, type SymbolInfo } from "@luxalgo/vela";
import { fetchJsonWithTimeout } from "@/lib/fetchTimeout";
import { SYMBOL_CATALOG, bareSymbol, symbolMeta } from "@/lib/velaKovaMarket";
import { symbolIconUrl } from "@/lib/velaKovaIcons";

export const KOVA_STATUS_EVENT = "kova:market-status";
export const KOVA_TIMEFRAMES = ["1", "3", "5", "15", "30", "60", "120", "240", "720", "D", "W", "M"] as const;
const POLL_MS = 5_000;
const REQUEST_TIMEOUT_MS = 20_000;

export type KovaMarketStatus = {
  symbol: string;
  source: string;
  sourceLabel?: string;
  delayMinutes?: number;
  ok: boolean;
  state: "ready" | "error" | "unsupported";
  count?: number;
  failover?: boolean;
  message?: string;
  updatedAt: number;
};

let latestStatus: KovaMarketStatus | null = null;
const lastPriceBySymbol = new Map<string, { price: number; at: number }>();

/** Last traded price seen for a symbol (from loaded bars or live ticks). */
export function getKovaLastPrice(symbol: string): number | null {
  const bare = bareSymbol(symbol);
  const entry = lastPriceBySymbol.get(bare);
  return entry && Number.isFinite(entry.price) && entry.price > 0 ? entry.price : null;
}

export function getKovaStatus(): KovaMarketStatus | null {
  return latestStatus;
}

export function notifyKovaStatus(detail: KovaMarketStatus): void {
  latestStatus = detail;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<KovaMarketStatus>(KOVA_STATUS_EVENT, { detail }));
  }
}

type FeedEnvelope = {
  ok?: boolean;
  code?: string;
  error?: string;
  symbol?: string;
  bars?: Array<Record<string, unknown>>;
  source?: string;
  sourceLabel?: string;
  delayMinutes?: number;
  failover?: boolean;
  symbols?: Array<Record<string, unknown>>;
  [key: string]: unknown;
};

async function feedFetch<T extends FeedEnvelope>(
  path: string,
  params: Record<string, string | number | undefined> = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<T> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
  }
  const url = `${path}${query.size ? `?${query.toString()}` : ""}`;
  return fetchJsonWithTimeout<T>(url, {}, timeoutMs);
}

function numeric(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function strictNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export type VelaBar = OHLCV & { closed?: boolean };

export function isFormingBar(bar: OHLCV): boolean {
  return (bar as VelaBar).closed === false;
}

export function dropFormingBars<T extends OHLCV>(bars: T[]): T[] {
  return bars.filter((bar) => !isFormingBar(bar));
}

export function toVelaBars(payload: FeedEnvelope): VelaBar[] {
  const rows = Array.isArray(payload.bars) ? payload.bars : [];
  const byTime = new Map<number, VelaBar>();
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const rawTime = strictNumber(row.time);
    if (rawTime == null || rawTime <= 0) continue;
    const time = rawTime < 1e11 ? rawTime * 1000 : rawTime;
    const open = strictNumber(row.open);
    const high = strictNumber(row.high);
    const low = strictNumber(row.low);
    const close = strictNumber(row.close);
    if (open == null || high == null || low == null || close == null) continue;
    if (open <= 0 || high <= 0 || low <= 0 || close <= 0) continue;
    const volume = strictNumber(row.volume);
    const bar: VelaBar = { time, open, high, low, close, volume: volume != null && volume >= 0 ? volume : 0 };
    if (typeof row.closed === "boolean") bar.closed = row.closed;
    byTime.set(time, bar);
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

const FALLBACK_SYMBOLS: SymbolDescriptor[] = [
  ...SYMBOL_CATALOG.filter((entry) => entry.group !== "crypto").map((entry) => ({
    ticker: entry.symbol,
    description: entry.name,
    type: entry.group === "forex" ? "forex" : entry.group === "commodities" ? "futures" : entry.group === "stocks" ? "stock" : "index",
    prefix: entry.group === "forex" ? "FX" : entry.group === "commodities" ? "COMEX" : "NASDAQ",
  })),
  ...["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "DOGEUSDT", "ADAUSDT", "AVAXUSDT", "LINKUSDT", "LTCUSDT"].map((ticker) => ({
    ticker,
    description: `${ticker.replace(/USDT$/, "")} / TetherUS`,
    type: "crypto",
    prefix: "",
  })),
];

const INTERVAL_BINANCE: Record<string, string> = {
  "1": "1m", "3": "3m", "5": "5m", "15": "15m", "30": "30m", "60": "1h",
  "120": "2h", "240": "4h", "360": "6h", "480": "8h", "720": "12h",
  D: "1d", "1D": "1d", "3D": "3d", W: "1w", "1W": "1w", M: "1M", "1M": "1M",
};
const INTERVAL_BYBIT: Record<string, string> = {
  "1": "1", "3": "3", "5": "5", "15": "15", "30": "30", "60": "60",
  "120": "120", "240": "240", "360": "360", "720": "720",
  D: "D", "1D": "D", W: "W", "1W": "W", M: "M", "1M": "M",
};
const INTERVAL_OKX: Record<string, string> = {
  "1": "1m", "3": "3m", "5": "5m", "15": "15m", "30": "30m", "60": "1H",
  "120": "2H", "240": "4H", "720": "12H", D: "1D", "1D": "1D", W: "1W", "1W": "1W", M: "1M", "1M": "1M",
};
const INTERVAL_HYPER: Record<string, string> = {
  "1": "1m", "3": "3m", "5": "5m", "15": "15m", "30": "30m", "60": "1h",
  "120": "2h", "240": "4h", "480": "8h", "720": "12h", D: "1d", "1D": "1d", "3D": "3d", W: "1w", "1W": "1w", M: "1M", "1M": "1M",
};

export type StreamPlan =
  | { kind: "binance"; futures: boolean; symbol: string; interval: string }
  | { kind: "bybit"; linear: boolean; symbol: string; interval: string }
  | { kind: "okx"; instId: string; bar: string }
  | { kind: "hyperliquid"; coin: string; interval: string };

const unreachableStreamKinds = new Set<StreamPlan["kind"]>();

export function resetStreamHealth(): void {
  unreachableStreamKinds.clear();
}

const FX_PAIR = /^[A-Z]{6}$/;
const FX_YAHOO = /^([A-Z]{6})=X$/;
const FX_METALS = new Set(["XAUUSD", "XAGUSD"]);

function bareFxTicker(ticker: string): string {
  const text = ticker.trim().toUpperCase();
  const match = FX_YAHOO.exec(text);
  return match ? match[1] : text;
}

function feedFxTicker(ticker: string): string {
  const bare = bareFxTicker(ticker);
  return FX_PAIR.test(bare) && !FX_METALS.has(bare) ? `${bare}=X` : bare;
}

export function streamPlan(ticker: string, timeframe: string): StreamPlan | null {
  const text = ticker.trim().toUpperCase().replace(/^KOVA:/, "");
  if (text.endsWith(".BYBIT.P") || text.endsWith(".BYBIT")) {
    const linear = text.endsWith(".BYBIT.P");
    const interval = INTERVAL_BYBIT[timeframe];
    const symbol = text.replace(/\.BYBIT(?:\.P)?$/, "").replace(/[/-]/g, "");
    return interval && symbol ? { kind: "bybit", linear, symbol, interval } : null;
  }
  if (text.endsWith(".OKX.P") || text.endsWith(".OKX")) {
    const swap = text.endsWith(".OKX.P");
    const bar = INTERVAL_OKX[timeframe];
    const base = text.replace(/\.OKX(?:\.P)?$/, "");
    if (!bar) return null;
    if (swap) {
      const instId = base.endsWith("-SWAP") ? base : `${base}-SWAP`;
      return { kind: "okx", instId, bar };
    }
    return { kind: "okx", instId: base, bar };
  }
  if (text.endsWith(".HYPERLIQUID")) {
    const interval = INTERVAL_HYPER[timeframe];
    const coin = text.replace(/\.HYPERLIQUID$/, "").replace(/[-_/]/g, "").replace(/(USDT|USDC|USD)$/, "");
    return interval && coin ? { kind: "hyperliquid", coin, interval } : null;
  }
  if (text.endsWith(".BINANCEFUTURES") || text.endsWith(".BINANCE_FUTURES") || text.endsWith(".P")) {
    const interval = INTERVAL_BINANCE[timeframe];
    const symbol = text.replace(/^BINANCE:/, "").replace(/\.(BINANCEFUTURES|BINANCE_FUTURES|P)$/, "").replace(/[/-]/g, "");
    return interval && symbol ? { kind: "binance", futures: true, symbol, interval } : null;
  }
  if (/^[A-Z0-9]{2,14}(?:USDT|USDC|FDUSD|BUSD)$/.test(text) || /^(?:BINANCE:)/.test(text)) {
    const interval = INTERVAL_BINANCE[timeframe];
    const symbol = text.replace(/^BINANCE:/, "").replace(/[/-]/g, "");
    return interval && symbol ? { kind: "binance", futures: false, symbol, interval } : null;
  }
  return null;
}

function barFromParts(
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
  closed?: boolean,
): VelaBar | null {
  if (![time, open, high, low, close].every((value) => Number.isFinite(value))) return null;
  const bar: VelaBar = { time, open, high, low, close, volume: Number.isFinite(volume) ? volume : 0 };
  if (closed !== undefined) bar.closed = closed;
  return bar;
}

export class KovaMarketProvider implements DataProvider {
  private symbols: SymbolDescriptor[] | null = null;

  info() {
    return {
      name: "kova",
      displayName: "Kova Unified",
      requiresApiKey: false,
      supportedTimeframes: [...KOVA_TIMEFRAMES],
      capabilities: { enumerate: true, stream: true, symbolInfo: true },
    };
  }

  async listSymbols(): Promise<SymbolDescriptor[]> {
    if (this.symbols) return this.symbols;
    try {
      const payload = await feedFetch<FeedEnvelope>("/api/markets/feed/symbols", { limit: 1000 }, 15_000);
      if (payload.ok && Array.isArray(payload.symbols) && payload.symbols.length > 0) {
        const mapped: SymbolDescriptor[] = [];
        const seen = new Set<string>();
        for (const raw of payload.symbols) {
          if (!raw || typeof raw !== "object") continue;
          const item = raw as Record<string, unknown>;
          const ticker = bareFxTicker(String(item.ticker ?? ""));
          if (!ticker || seen.has(ticker)) continue;
          seen.add(ticker);
          mapped.push({
            ticker,
            description: String(item.description ?? ticker),
            type: String(item.type ?? "stock"),
            // An explicit empty prefix keeps the provider name out of the chart
            // legend ("BTCUSDT · 1h", not "BTCUSDT · KOVA · 1h").
            prefix: typeof item.prefix === "string" ? item.prefix : "",
            ...(typeof item.market === "string" && item.market ? { market: item.market } : {}),
          });
        }
        if (mapped.length > 0) {
          this.symbols = mapped;
          return mapped;
        }
      }
    } catch {
      /* backend unavailable; fall back to the local catalog */
    }
    return FALLBACK_SYMBOLS;
  }

  async getSymbolInfo(ticker: string): Promise<SymbolInfo> {
    const symbol = bareFxTicker(ticker);
    const lookup = feedFxTicker(symbol);
    try {
      const payload = await feedFetch<FeedEnvelope>("/api/markets/feed/symbol-info", { symbol: lookup }, 10_000);
      if (payload.ok) {
        const info = payload as Record<string, unknown>;
        const tf = (info.timeframes && typeof info.timeframes === "object" ? info.timeframes : {}) as Record<string, unknown>;
        const responseTicker = bareFxTicker(String(info.ticker ?? symbol));
        const tickerid = typeof info.tickerid === "string" ? bareFxTicker(info.tickerid) : undefined;
        return {
          ticker: responseTicker,
          ...(tickerid ? { tickerid } : {}),
          description: String(info.description ?? symbol),
          type: String(info.type ?? "stock"),
          exchange: String(info.exchange ?? "Kova"),
          mintick: numeric(info.mintick, 0.01),
          pricescale: numeric(info.pricescale, 100),
          timezone: String(info.timezone ?? "Etc/UTC"),
          session: String(info.session ?? "24x7"),
          ...(typeof info.session_extended === "string" ? { session_extended: info.session_extended } : {}),
          ...(typeof info.session_all === "string" ? { session_all: info.session_all } : {}),
          timeframes: { finest: String(tf.finest ?? "1"), default: String(tf.default ?? "D") },
          volume: info.volume !== false,
          ohlc: info.ohlc !== false,
          currency: String(info.currency ?? "USD"),
          delayMinutes: numeric(info.delayMinutes, 0),
          contractUnit: numeric(info.contractUnit, 1),
          priceType: String(info.priceType ?? "last"),
          venue: String(info.venue ?? "kova"),
          venueSymbol: String(info.venueSymbol ?? lookup),
          logoKey: String(info.logoKey ?? responseTicker),
        } as SymbolInfo;
      }
    } catch {
      /* fall through to the local fallback */
    }
    const meta = symbolMeta(symbol);
    const isForex = meta.group === "forex";
    return {
      ticker: symbol || ticker,
      description: meta.name,
      type: meta.group === "crypto" ? "crypto" : isForex ? "forex" : meta.group === "commodities" ? "futures" : "stock",
      exchange: meta.exchange,
      mintick: isForex ? 0.00001 : 0.01,
      pricescale: isForex ? 100000 : 100,
      timezone: "Etc/UTC",
      session: "24x7",
      timeframes: { finest: "1", default: "D" },
      volume: !isForex,
      ohlc: true,
      currency: "USD",
    } as SymbolInfo;
  }

  async getBars(ticker: string, timeframe: string, range: BarRange): Promise<OHLCV[]> {
    const symbol = bareFxTicker(ticker);
    const lookup = feedFxTicker(symbol);
    const parsedLimit = range?.limit == null ? NaN : Number(range.limit);
    const limit = Number.isFinite(parsedLimit) ? Math.max(2, Math.min(5000, Math.round(parsedLimit))) : 500;
    const from = range?.from == null ? NaN : Number(range.from);
    const to = range?.to == null ? NaN : Number(range.to);
    const params: Record<string, string | number | undefined> = {
      symbol: lookup,
      timeframe,
      limit,
      from: Number.isFinite(from) ? String(from) : undefined,
      to: Number.isFinite(to) ? String(to) : undefined,
    };
    try {
      const payload = await feedFetch<FeedEnvelope>("/api/markets/feed/bars", params, 25_000);
      if (payload.ok === false) {
        if (payload.code === "unsupported_timeframe") {
          notifyKovaStatus({
            symbol,
            source: "kova",
            ok: false,
            state: "unsupported",
            message: payload.error || `${symbol} is not served at ${timeframe}`,
            updatedAt: Date.now(),
          });
          throw new DataUnavailableError({ reason: "timeframe", symbol, timeframe, finest: "1", default: "D" });
        }
        notifyKovaStatus({
          symbol,
          source: String(payload.source ?? "kova"),
          ok: false,
          state: "error",
          message: payload.error || `No market data for ${symbol}.`,
          updatedAt: Date.now(),
        });
        return [];
      }
      const bars = toVelaBars(payload);
      if (bars.length) {
        const lastClose = bars[bars.length - 1]!.close;
        if (Number.isFinite(lastClose) && lastClose > 0) {
          const key = bareSymbol(symbol);
          const historical = Number.isFinite(to) && to < Date.now() - 60_000;
          if (!historical || !lastPriceBySymbol.has(key)) {
            lastPriceBySymbol.set(key, { price: lastClose, at: Date.now() });
          }
        }
      }
      if (!bars.length) {
        notifyKovaStatus({
          symbol,
          source: String(payload.source ?? "kova"),
          sourceLabel: typeof payload.sourceLabel === "string" ? payload.sourceLabel : undefined,
          ok: false,
          state: "error",
          message: `No data bars for ${symbol} (${timeframe}).`,
          updatedAt: Date.now(),
        });
        return [];
      }
      notifyKovaStatus({
        symbol,
        source: String(payload.source ?? "kova"),
        sourceLabel: typeof payload.sourceLabel === "string" ? payload.sourceLabel : undefined,
        delayMinutes: numeric(payload.delayMinutes, 0),
        ok: true,
        state: "ready",
        count: bars.length,
        failover: payload.failover === true,
        message: "",
        updatedAt: Date.now(),
      });
      return bars;
    } catch (error) {
      if (error instanceof DataUnavailableError) throw error;
      notifyKovaStatus({
        symbol,
        source: "kova",
        ok: false,
        state: "error",
        message: error instanceof Error && error.name === "AbortError" ? "Market data request timed out." : "Market feed is not reachable.",
        updatedAt: Date.now(),
      });
      return [];
    }
  }

  resolveSymbolIcon(descriptor: SymbolDescriptor): string | undefined {
    return symbolIconUrl(descriptor.ticker ?? descriptor.description ?? "");
  }

  subscribe(ticker: string, timeframe: string, onBar: (bar: OHLCV) => void, opts?: { session?: string }): () => void {
    void opts;
    let stopped = false;
    let ws: WebSocket | null = null;
    let pollTimer: number | null = null;
    let wsTimer: number | null = null;

    const deliver = (bar: VelaBar | null) => {
      if (!bar) return;
      if (Number.isFinite(bar.close) && bar.close > 0) {
        lastPriceBySymbol.set(bareSymbol(ticker), { price: bar.close, at: Date.now() });
      }
      onBar(bar);
    };

    const startPoll = () => {
      if (stopped || pollTimer != null) return;
      const poll = async () => {
        if (stopped) return;
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          pollTimer = window.setTimeout(() => void poll(), POLL_MS);
          return;
        }
        try {
          const bars = await this.getBars(ticker, timeframe, { limit: 2 });
          if (!stopped) for (const bar of bars) onBar(bar);
        } catch {
          /* transient: retry on the next tick */
        }
        if (!stopped) pollTimer = window.setTimeout(() => void poll(), POLL_MS);
      };
      pollTimer = window.setTimeout(() => void poll(), POLL_MS);
    };

    const plan = streamPlan(ticker, timeframe);
    if (!plan || unreachableStreamKinds.has(plan.kind)) {
      startPoll();
    } else {
      let wsOpened = false;
      try {
        if (plan.kind === "binance") {
          const stream = `${plan.symbol.toLowerCase()}@kline_${plan.interval}`;
          ws = new WebSocket(`${plan.futures ? "wss://fstream.binance.com/ws" : "wss://stream.binance.com:9443/ws"}/${stream}`);
          ws.onopen = () => {
            wsOpened = true;
          };
          ws.onmessage = (event) => {
            try {
              const message = JSON.parse(String(event.data)) as { k?: Record<string, unknown> };
              const k = message.k;
              if (!k) return;
              const closed = typeof k.x === "boolean" ? k.x : undefined;
              const bar = barFromParts(numeric(k.t), numeric(k.o), numeric(k.h), numeric(k.l), numeric(k.c), numeric(k.v), closed);
              deliver(bar);
            } catch {
              /* ignore malformed frame */
            }
          };
        } else if (plan.kind === "bybit") {
          ws = new WebSocket(plan.linear ? "wss://stream.bybit.com/v5/public/linear" : "wss://stream.bybit.com/v5/public/spot");
          ws.onopen = () => {
            wsOpened = true;
            ws?.send(JSON.stringify({ op: "subscribe", args: [`kline.${plan.interval}.${plan.symbol}`] }));
          };
          ws.onmessage = (event) => {
            try {
              const message = JSON.parse(String(event.data)) as { topic?: string; data?: Array<Record<string, unknown>> };
              if (!message.topic?.startsWith("kline.") || !Array.isArray(message.data)) return;
              for (const item of message.data) {
                const closed = typeof item.confirm === "boolean" ? item.confirm : undefined;
                const bar = barFromParts(numeric(item.start), numeric(item.open), numeric(item.high), numeric(item.low), numeric(item.close), numeric(item.volume), closed);
                deliver(bar);
              }
            } catch {
              /* ignore malformed frame */
            }
          };
        } else if (plan.kind === "okx") {
          ws = new WebSocket("wss://ws.okx.com:8443/ws/v5/business");
          ws.onopen = () => {
            wsOpened = true;
            ws?.send(JSON.stringify({ op: "subscribe", args: [{ channel: `candle${plan.bar}`, instId: plan.instId }] }));
          };
          ws.onmessage = (event) => {
            try {
              const message = JSON.parse(String(event.data)) as { data?: Array<Array<string>> };
              if (!Array.isArray(message.data)) return;
              for (const item of message.data) {
                if (!Array.isArray(item) || item.length < 6) continue;
                const closed = item.length > 8 ? item[8] === "1" : undefined;
                const bar = barFromParts(numeric(item[0]), numeric(item[1]), numeric(item[2]), numeric(item[3]), numeric(item[4]), numeric(item[5]), closed);
                deliver(bar);
              }
            } catch {
              /* ignore malformed frame */
            }
          };
        } else if (plan.kind === "hyperliquid") {
          ws = new WebSocket("wss://api.hyperliquid.xyz/ws");
          ws.onopen = () => {
            wsOpened = true;
            ws?.send(JSON.stringify({ method: "subscribe", subscription: { type: "candle", coin: plan.coin, interval: plan.interval } }));
          };
          ws.onmessage = (event) => {
            try {
              const message = JSON.parse(String(event.data)) as { channel?: string; data?: Record<string, unknown> };
              if (message.channel !== "candle" || !message.data) return;
              const d = message.data;
              const closeTime = numeric(d.T);
              const closed = closeTime > 0 ? closeTime <= Date.now() : undefined;
              const bar = barFromParts(numeric(d.t), numeric(d.o), numeric(d.h), numeric(d.l), numeric(d.c), numeric(d.v), closed);
              deliver(bar);
            } catch {
              /* ignore malformed frame */
            }
          };
        }
        if (ws) {
          ws.onerror = () => {
            if (!wsOpened) unreachableStreamKinds.add(plan.kind);
            try {
              ws?.close();
            } catch {
              /* already closed */
            }
            startPoll();
          };
          ws.onclose = () => {
            if (!wsOpened) unreachableStreamKinds.add(plan.kind);
            if (!stopped) startPoll();
          };
          wsTimer = window.setTimeout(() => {
            if (ws && ws.readyState !== WebSocket.OPEN && !stopped) {
              unreachableStreamKinds.add(plan.kind);
              startPoll();
            }
          }, 4_000);
        } else {
          startPoll();
        }
      } catch {
        unreachableStreamKinds.add(plan.kind);
        startPoll();
      }
    }

    return () => {
      stopped = true;
      if (pollTimer != null) window.clearTimeout(pollTimer);
      if (wsTimer != null) window.clearTimeout(wsTimer);
      pollTimer = null;
      wsTimer = null;
      if (ws) {
        try {
          ws.close();
        } catch {
          /* already closed */
        }
        ws = null;
      }
    };
  }
}
