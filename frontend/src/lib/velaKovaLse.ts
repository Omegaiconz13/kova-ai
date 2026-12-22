/**
 * Vela data provider for Stocks and FX through the backend `lse-data` routes.
 *
 * Crypto stays on Binance REST + WebSocket. Non-crypto symbols (NVDA, AAPL,
 * TSLA, EURUSD, GBPUSD, …) are registered under the `lse` provider and load
 * OHLCV from `/api/markets/bars`, polling every 20 s while the tab is visible.
 */

import type { DataProvider } from "@luxalgo/vela";
import {
  LSE_API_KEY_PROMPT,
  LSE_SOURCE,
  SYMBOL_CATALOG,
  bareSymbol,
  notifyLseStatus,
  symbolMeta,
  fetchLseBars,
} from "@/lib/velaKovaMarket";

/** Vela canonical timeframes served by the backend route. */
const LSE_TIMEFRAMES = ["1", "5", "15", "30", "60", "240", "D", "W"] as const;
const POLL_MS = 20_000;

/** Known spot pairs used when Binance's symbol list is unreachable at boot. */
export const BINANCE_SPOT_FALLBACK = SYMBOL_CATALOG.filter((entry) => entry.group === "crypto").map(
  (entry) => ({ ticker: entry.symbol, description: entry.name, type: "crypto" }),
);

type LseBarRange = { from?: number; to?: number; limit?: number; session?: string };
type LseOhlcv = { time: number; open: number; high: number; low: number; close: number; volume?: number };
type LseSymbolDescriptor = { ticker: string; description?: string; type?: string; prefix?: string };
type LseSymbolInfo = {
  ticker: string;
  tickerid: string;
  description: string;
  type: string;
  exchange: string;
  mintick: number;
  pricescale: number;
  timezone: string;
  timeframes: { finest: string; default: string; list: readonly string[] };
  [key: string]: unknown;
};

function toVelaBars(bars: unknown): LseOhlcv[] {
  if (!Array.isArray(bars)) return [];
  const out: LseOhlcv[] = [];
  for (const raw of bars) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const timeSeconds = Number(row.time);
    const open = Number(row.open);
    const high = Number(row.high);
    const low = Number(row.low);
    const close = Number(row.close);
    const volume = Number(row.volume ?? 0);
    if (![timeSeconds, open, high, low, close].every((value) => Number.isFinite(value))) continue;
    if (timeSeconds <= 0) continue;
    out.push({
      time: timeSeconds * 1000,
      open,
      high,
      low,
      close,
      volume: Number.isFinite(volume) ? volume : 0,
    });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

export class LseDataProvider implements DataProvider {
  info() {
    return {
      name: "lse",
      displayName: "LSE Data",
      requiresApiKey: true,
      supportedTimeframes: [...LSE_TIMEFRAMES],
      capabilities: { enumerate: true, stream: true, symbolInfo: true },
    };
  }

  async listSymbols(): Promise<LseSymbolDescriptor[]> {
    return SYMBOL_CATALOG.filter((entry) => entry.group !== "crypto").map((entry) => ({
      ticker: entry.symbol,
      description: entry.name,
      type: entry.group === "forex" ? "forex" : "stock",
    }));
  }

  async getSymbolInfo(ticker: string): Promise<LseSymbolInfo> {
    const meta = symbolMeta(ticker);
    const isForex = meta.group === "forex";
    return {
      ticker: meta.symbol,
      tickerid: `LSE:${meta.symbol}`,
      description: meta.name,
      type: isForex ? "forex" : "stock",
      exchange: meta.exchange,
      mintick: isForex ? 0.00001 : 0.01,
      pricescale: isForex ? 100000 : 100,
      timezone: isForex ? "Etc/UTC" : "America/New_York",
      timeframes: { finest: "1", default: "60", list: [...LSE_TIMEFRAMES] },
    };
  }

  async getBars(ticker: string, timeframe: string, range: LseBarRange): Promise<LseOhlcv[]> {
    const symbol = bareSymbol(ticker);
    const limit = Math.max(2, Math.min(5000, Math.round(range?.limit ?? 600)));
    try {
      const payload = await fetchLseBars(symbol, timeframe, limit, range);
      const source = payload.source || LSE_SOURCE;
      const sourceLabel = payload.sourceLabel;
      if (payload.needsApiKey) {
        notifyLseStatus({
          symbol,
          source,
          sourceLabel,
          ok: false,
          needsApiKey: true,
          state: "needs-key",
          message: payload.message || LSE_API_KEY_PROMPT,
          updatedAt: Date.now(),
        });
        return [];
      }
      if (payload.sourceDisabled) {
        notifyLseStatus({
          symbol,
          source,
          sourceLabel,
          ok: false,
          sourceDisabled: true,
          state: "disabled",
          message: payload.error || payload.message || "LSE Data is turned off in Settings.",
          updatedAt: Date.now(),
        });
        return [];
      }
      const bars = toVelaBars(payload.bars);
      if (payload.ok === false || !bars.length) {
        notifyLseStatus({
          symbol,
          source,
          sourceLabel,
          ok: false,
          state: "error",
          message: payload.error || payload.message || `No data bars for ${symbol} (${timeframe}).`,
          updatedAt: Date.now(),
        });
        return [];
      }
      notifyLseStatus({
        symbol,
        source,
        sourceLabel,
        ok: true,
        state: "ready",
        count: bars.length,
        message: "",
        updatedAt: Date.now(),
      });
      return bars;
    } catch {
      notifyLseStatus({
        symbol,
        source: LSE_SOURCE,
        ok: false,
        state: "error",
        message: "LSE Data is not reachable. Check that the backend is running.",
        updatedAt: Date.now(),
      });
      return [];
    }
  }

  subscribe(ticker: string, timeframe: string, onBar: (bar: LseOhlcv) => void) {
    const symbol = bareSymbol(ticker);
    let stopped = false;
    let timer: number | null = null;

    const poll = async () => {
      if (stopped) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        timer = window.setTimeout(() => void poll(), POLL_MS);
        return;
      }
      try {
        const payload = await fetchLseBars(symbol, timeframe, 2);
        if (stopped) return;
        const source = payload.source || LSE_SOURCE;
        const sourceLabel = payload.sourceLabel;
        if (payload.needsApiKey) {
          notifyLseStatus({
            symbol,
            source,
            sourceLabel,
            ok: false,
            needsApiKey: true,
            state: "needs-key",
            message: payload.message || LSE_API_KEY_PROMPT,
            updatedAt: Date.now(),
          });
        } else if (payload.sourceDisabled) {
          notifyLseStatus({
            symbol,
            source,
            sourceLabel,
            ok: false,
            sourceDisabled: true,
            state: "disabled",
            message: payload.error || payload.message || "LSE Data is turned off in Settings.",
            updatedAt: Date.now(),
          });
        } else {
          const bars = toVelaBars(payload.bars);
          if (bars.length) {
            for (const bar of bars) onBar(bar);
          } else if (payload.ok === false) {
            notifyLseStatus({
              symbol,
              source,
              sourceLabel,
              ok: false,
              state: "error",
              message: payload.error || payload.message || `No data bars for ${symbol}.`,
              updatedAt: Date.now(),
            });
          }
        }
      } catch {
        /* transient: retry on the next tick */
      }
      if (!stopped) timer = window.setTimeout(() => void poll(), POLL_MS);
    };

    timer = window.setTimeout(() => void poll(), POLL_MS);
    return () => {
      stopped = true;
      if (timer != null) window.clearTimeout(timer);
      timer = null;
    };
  }
}
