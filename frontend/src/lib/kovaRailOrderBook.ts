/**
 * Order Book & Trades rail panel backed by the unified market feed.
 *
 * Depth and recent trades come from `/api/markets/feed/depth` and
 * `/api/markets/feed/trades`, so the panel follows the chart's venue (Binance,
 * Bybit, MEXC, OKX, Coinbase, Kraken, Bitstamp, Deribit, Hyperliquid, KuCoin)
 * instead of assuming Binance. Stocks/FX show a clear empty state.
 */

import type { WidgetContext } from "@luxalgo/vela/plugin";
import { authHeaders } from "@/lib/apiAuth";
import { KOVA_MARKET_EVENT, bareSymbol, el, formatPrice } from "@/lib/velaKovaMarket";

type DepthPayload = {
  ok?: boolean;
  code?: string;
  bids?: Array<[number | string, number | string]>;
  asks?: Array<[number | string, number | string]>;
  sourceLabel?: string;
  error?: string;
};
type TradeRow = { price?: number | string; size?: number | string; side?: string; time?: number | string };
type TradesPayload = { ok?: boolean; trades?: TradeRow[]; sourceLabel?: string; error?: string };
type LiveTrade = { price: number; qty: number; buyerMaker: boolean; time: number };

const L2_EMPTY_MESSAGE =
  "Live L2 order book is available for crypto venues (Binance, Bybit, MEXC, OKX, Coinbase, Kraken, Bitstamp, Deribit, Hyperliquid, KuCoin).";
const POLL_MS = 5_000;

function readActive(ctx: WidgetContext): string {
  try {
    return bareSymbol(ctx.symbol);
  } catch {
    return "";
  }
}

async function feedGet<T>(path: string): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(path, { headers: authHeaders(), signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as T;
  } finally {
    window.clearTimeout(timer);
  }
}

export function mountOrderBook(ctx: WidgetContext, body: HTMLElement) {
  const root = el("div", "kova-panel kova-ob-panel");
  body.replaceChildren(root);

  const summary = el("div", "kova-panel-summary kova-ob-summary");
  const symbolLabel = el("span", "kova-panel-symbol");
  const statusLabel = el("span", "kova-live-badge");
  summary.append(symbolLabel, statusLabel);

  const emptyState = el("div", "kova-empty-state");
  emptyState.hidden = true;
  emptyState.append(
    el("span", "kova-empty-icon", "◫"),
    el("p", "kova-empty-title", "No L2 book for this symbol"),
    el("p", "kova-empty-text", L2_EMPTY_MESSAGE),
  );

  const depthWrap = el("div", "kova-ob");
  const depthHead = el("div", "kova-ob-head");
  depthHead.append(el("span", undefined, "Price"), el("span", undefined, "Size"), el("span", undefined, "Total"));
  const asks = el("div", "kova-ob-rows kova-ob-asks");
  const spread = el("div", "kova-ob-spread");
  const bids = el("div", "kova-ob-rows kova-ob-bids");
  depthWrap.append(depthHead, asks, spread, bids);

  const tradesTitle = el("p", "kova-panel-section-title", "Recent trades");
  const trades = el("div", "kova-trades");

  root.append(summary, emptyState, depthWrap, tradesTitle, trades);

  let active = readActive(ctx);
  let timer: number | null = null;
  let off: (() => void) | null = null;
  let disposed = false;
  let lastTrades: LiveTrade[] = [];
  let lastBids: Array<[number, number]> = [];
  let lastAsks: Array<[number, number]> = [];
  let streamSymbol = "";
  let opened = false;
  let live = false;
  let loading = false;
  let sourceLabel = "";
  let retryTimer: number | null = null;
  let retryCount = 0;

  const setBadge = (state: "connecting" | "live" | "retry" | "hidden") => {
    if (state === "hidden") {
      statusLabel.hidden = true;
      return;
    }
    statusLabel.hidden = false;
    statusLabel.className = `kova-live-badge is-${state}`;
    statusLabel.textContent =
      state === "live"
        ? `● Live${sourceLabel ? ` · ${sourceLabel}` : ""}`
        : state === "retry"
          ? "Reconnecting…"
          : "Connecting…";
  };

  const showEmpty = (symbol: string | null) => {
    const unavailable = !symbol;
    emptyState.hidden = !unavailable;
    depthWrap.hidden = unavailable;
    tradesTitle.hidden = unavailable;
    trades.hidden = unavailable;
    if (unavailable) {
      emptyState.querySelector(".kova-empty-title")!.textContent = active
        ? `No L2 book for ${active}`
        : "No active symbol";
      emptyState.querySelector(".kova-empty-text")!.textContent = L2_EMPTY_MESSAGE;
    }
  };

  const renderDepth = () => {
    const maxQty = Math.max(
      1e-12,
      ...lastBids.slice(0, 10).map(([, qty]) => qty),
      ...lastAsks.slice(0, 10).map(([, qty]) => qty),
    );
    const rowFor = (price: number, qty: number, side: "bid" | "ask", total: number) => {
      const row = el("div", `kova-ob-row is-${side === "bid" ? "up" : "down"}`);
      const bar = el("span", "kova-ob-bar");
      bar.style.width = `${Math.min(100, (qty / maxQty) * 100)}%`;
      const priceEl = el("span", "kova-ob-price", formatPrice(price));
      const qtyEl = el("span", "kova-ob-qty", formatPrice(qty));
      const totalEl = el("span", "kova-ob-total", formatPrice(total));
      row.append(bar, priceEl, qtyEl, totalEl);
      return row;
    };
    const askRows: HTMLElement[] = [];
    let askTotal = 0;
    for (const [price, qty] of lastAsks.slice(0, 10)) {
      askTotal += qty;
      askRows.push(rowFor(price, qty, "ask", askTotal));
    }
    askRows.reverse();
    asks.replaceChildren(...askRows);

    const bidRows: HTMLElement[] = [];
    let bidTotal = 0;
    for (const [price, qty] of lastBids.slice(0, 10)) {
      bidTotal += qty;
      bidRows.push(rowFor(price, qty, "bid", bidTotal));
    }
    bids.replaceChildren(...bidRows);

    const bestBid = lastBids[0]?.[0];
    const bestAsk = lastAsks[0]?.[0];
    spread.textContent =
      bestBid != null && bestAsk != null
        ? `Spread ${formatPrice(Math.max(0, bestAsk - bestBid))}`
        : "Waiting for depth…";
  };

  const renderTrades = () => {
    if (!lastTrades.length) {
      trades.replaceChildren(el("p", "kova-panel-empty", "Waiting for trades…"));
      return;
    }
    const rows = lastTrades.slice(0, 40).map((trade) => {
      const row = el("div", `kova-trade-row ${trade.buyerMaker ? "is-down" : "is-up"}`);
      row.append(
        el("span", "kova-trade-price", formatPrice(trade.price)),
        el("span", "kova-trade-qty", formatPrice(trade.qty)),
        el("span", "kova-trade-time", new Date(trade.time).toLocaleTimeString(undefined, { hour12: false })),
      );
      return row;
    });
    trades.replaceChildren(...rows);
  };

  const stopStream = () => {
    if (timer != null) {
      window.clearInterval(timer);
      timer = null;
    }
    live = false;
  };

  const poll = async (symbol: string) => {
    if (disposed || loading || streamSymbol !== symbol) return;
    loading = true;
    try {
      const [depth, tradePayload] = await Promise.all([
        feedGet<DepthPayload>(`/api/markets/feed/depth?symbol=${encodeURIComponent(symbol)}&limit=20`),
        feedGet<TradesPayload>(`/api/markets/feed/trades?symbol=${encodeURIComponent(symbol)}&limit=30`),
      ]);
      if (disposed || streamSymbol !== symbol) return;
      if (depth.ok === false || !Array.isArray(depth.bids) || !Array.isArray(depth.asks)) {
        live = false;
        if (depth.code === "unsupported") showEmpty(null);
        setBadge("retry");
        return;
      }
      const parseLevels = (rows: unknown): Array<[number, number]> => {
        if (!Array.isArray(rows)) return [];
        const out: Array<[number, number]> = [];
        for (const row of rows) {
          if (!Array.isArray(row)) continue;
          const price = Number(row[0]);
          const qty = Number(row[1]);
          if (Number.isFinite(price) && Number.isFinite(qty) && price > 0 && qty > 0) out.push([price, qty]);
        }
        return out;
      };
      lastBids = parseLevels(depth.bids);
      lastAsks = parseLevels(depth.asks);
      if (depth.sourceLabel) sourceLabel = depth.sourceLabel;
      if (tradePayload.ok !== false && Array.isArray(tradePayload.trades)) {
        lastTrades = tradePayload.trades
          .filter((row): row is TradeRow => Boolean(row) && typeof row === "object")
          .map((row) => {
            const rawTime = Number(row.time);
            const time = Number.isFinite(rawTime) && rawTime > 0 ? (rawTime < 1e11 ? rawTime * 1000 : rawTime) : Date.now();
            return {
              price: Number(row.price),
              qty: Number(row.size),
              buyerMaker: String(row.side ?? "").toLowerCase() === "sell",
              time,
            };
          })
          .filter((row) => Number.isFinite(row.price) && Number.isFinite(row.qty) && row.price > 0 && row.qty > 0)
          .sort((a, b) => b.time - a.time);
      }
      showEmpty(symbol);
      renderDepth();
      renderTrades();
      if (!live) {
        live = true;
        setBadge("live");
      }
    } catch {
      if (disposed || streamSymbol !== symbol) return;
      live = false;
      setBadge("retry");
    } finally {
      loading = false;
    }
  };

  const connect = (symbol: string) => {
    stopStream();
    streamSymbol = symbol;
    sourceLabel = "";
    setBadge("connecting");
    void poll(symbol);
    timer = window.setInterval(() => void poll(symbol), POLL_MS);
  };

  const syncMarket = () => {
    if (!opened) {
      active = readActive(ctx);
      symbolLabel.textContent = active || "No active symbol";
      return;
    }
    if (!off) {
      try {
        off = ctx.chart.on("market:changed", syncMarket);
      } catch {
        /* no active cell yet */
      }
    }
    active = readActive(ctx);
    symbolLabel.textContent = active || "No active symbol";
    if (!active) {
      stopStream();
      streamSymbol = "";
      lastBids = [];
      lastAsks = [];
      lastTrades = [];
      asks.replaceChildren();
      bids.replaceChildren();
      spread.textContent = "";
      trades.replaceChildren();
      showEmpty(null);
      setBadge("hidden");
      if (retryTimer == null && retryCount < 20) {
        retryTimer = window.setTimeout(() => {
          retryTimer = null;
          retryCount += 1;
          if (!disposed && opened) syncMarket();
        }, 500);
      }
      return;
    }
    retryCount = 0;
    if (retryTimer != null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (active === streamSymbol && timer != null) return;
    lastBids = [];
    lastAsks = [];
    lastTrades = [];
    asks.replaceChildren();
    bids.replaceChildren();
    trades.replaceChildren(el("p", "kova-panel-empty", "Waiting for trades…"));
    spread.textContent = "Waiting for depth…";
    connect(active);
  };

  const onMarketChange = () => syncMarket();
  window.addEventListener(KOVA_MARKET_EVENT, onMarketChange);

  symbolLabel.textContent = active || "No active symbol";
  showEmpty(null);

  return {
    onOpen: () => {
      opened = true;
      syncMarket();
    },
    onChart: () => {
      if (opened) syncMarket();
    },
    destroy: () => {
      disposed = true;
      stopStream();
      window.removeEventListener(KOVA_MARKET_EVENT, onMarketChange);
      if (retryTimer != null) window.clearTimeout(retryTimer);
      retryTimer = null;
      off?.();
      off = null;
    },
  };
}
