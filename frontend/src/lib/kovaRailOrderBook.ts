/**
 * Order Book rail panel backed by the unified market feed.
 *
 * Depth and recent trades come from `/api/markets/feed/depth` and
 * `/api/markets/feed/trades`, so the panel follows the chart's venue (Binance,
 * Bybit, MEXC, OKX, Coinbase, Kraken, Bitstamp, Deribit, Hyperliquid, KuCoin)
 * instead of assuming Binance. Stocks/FX show a clear empty state.
 *
 * Layout follows a real exchange book: asks stacked above the spread (best ask
 * nearest the spread), bids below it, cumulative depth bars behind each row,
 * a grouping selector, a mid/spread/imbalance strip and the recent tape.
 */

import type { WidgetContext } from "@luxalgo/vela/plugin";
import { fetchJsonWithTimeout } from "@/lib/fetchTimeout";
import { KOVA_MARKET_EVENT, bareSymbol, el } from "@/lib/velaKovaMarket";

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
type Level = [number, number];

const L2_EMPTY_MESSAGE =
  "Live L2 order book is available for crypto venues (Binance, Bybit, MEXC, OKX, Coinbase, Kraken, Bitstamp, Deribit, Hyperliquid, KuCoin).";
const POLL_MS = 2_000;
const DEPTH_ROWS = 12;

function readActive(ctx: WidgetContext): string {
  try {
    return bareSymbol(ctx.symbol);
  } catch {
    return "";
  }
}

async function feedGet<T>(path: string): Promise<T> {
  return fetchJsonWithTimeout<T>(path, {}, 8_000);
}

function defaultGrouping(price: number): number {
  if (!(price > 0)) return 0.01;
  // Aim for ~20k buckets across the price so sub-cent tokens keep a real ladder.
  const exponent = Math.round(Math.log10(price / 20_000));
  return Math.pow(10, Math.max(-9, Math.min(4, exponent)));
}

function groupingOptions(base: number): number[] {
  const raw = [base / 10, base, base * 10, base * 100];
  const out: number[] = [];
  for (const value of raw) {
    const rounded = Number(value.toPrecision(4));
    if (rounded >= 1e-12 && !out.includes(rounded)) out.push(rounded);
  }
  return out;
}

function formatGrouping(value: number): string {
  if (value >= 1) return String(value);
  return value.toFixed(Math.min(12, Math.max(2, Math.ceil(-Math.log10(value)))));
}

function aggregate(levels: Level[], step: number): Level[] {
  if (!(step > 0)) return levels;
  const buckets = new Map<number, number>();
  for (const [price, qty] of levels) {
    const bucket = Number((Math.floor(price / step + 1e-9) * step).toPrecision(12));
    buckets.set(bucket, (buckets.get(bucket) ?? 0) + qty);
  }
  return [...buckets.entries()]
    .map(([price, qty]) => [price, qty] as Level)
    .sort((a, b) => a[0] - b[0]);
}

function formatBookPrice(value: number, step: number): string {
  if (!Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1000) return value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const decimals = Math.min(10, Math.max(2, Math.ceil(-Math.log10(step))));
  return value.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: decimals });
}

function trimZeros(text: string): string {
  return text.includes(".") ? text.replace(/\.?0+$/, "") : text;
}

function formatQty(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (value >= 1_000_000) return `${trimZeros((value / 1_000_000).toFixed(2))}M`;
  if (value >= 10_000) return `${trimZeros((value / 1_000).toFixed(1))}K`;
  if (value >= 100) return trimZeros(value.toFixed(1));
  if (value >= 1) return trimZeros(value.toFixed(3));
  if (value >= 0.001) return trimZeros(value.toFixed(5));
  return value.toPrecision(3);
}

export function mountOrderBook(ctx: WidgetContext, body: HTMLElement) {
  const root = el("div", "kova-panel kova-ob-panel");
  body.replaceChildren(root);

  const summary = el("div", "kova-panel-summary kova-ob-summary");
  const symbolWrap = el("div", "kova-ob-symbol-wrap");
  const symbolLabel = el("span", "kova-panel-symbol");
  const sourceLabelEl = el("span", "kova-ob-source");
  symbolWrap.append(symbolLabel, sourceLabelEl);
  const statusLabel = el("span", "kova-live-badge");
  summary.append(symbolWrap, statusLabel);

  const emptyState = el("div", "kova-empty-state kova-ob-empty");
  emptyState.hidden = true;
  emptyState.append(
    el("span", "kova-empty-icon", "◫"),
    el("p", "kova-empty-title", "No L2 book for this symbol"),
    el("p", "kova-empty-text", L2_EMPTY_MESSAGE),
  );

  const controls = el("div", "kova-ob-controls");
  const groupLabel = el("label", "kova-ob-group");
  groupLabel.append(el("span", "kova-ob-group-label", "Group"));
  const groupSelect = el("select", "kova-select kova-ob-group-select");
  groupSelect.setAttribute("aria-label", "Order book price grouping");
  groupLabel.appendChild(groupSelect);
  const depthMeta = el("span", "kova-ob-depth-meta", "");
  controls.append(groupLabel, depthMeta);

  const depthWrap = el("div", "kova-ob");
  const depthHead = el("div", "kova-ob-head");
  depthHead.append(
    el("span", "kova-ob-col-price", "Price"),
    el("span", "kova-ob-col-qty", "Size"),
    el("span", "kova-ob-col-total", "Total"),
  );
  const asks = el("div", "kova-ob-rows kova-ob-asks");
  const spread = el("div", "kova-ob-spread");
  const bids = el("div", "kova-ob-rows kova-ob-bids");
  depthWrap.append(depthHead, asks, spread, bids);

  const tradesHead = el("div", "kova-ob-trades-head");
  tradesHead.append(
    el("span", "kova-panel-section-title", "Recent trades"),
    el("span", "kova-ob-trades-cols", "Price · Size · Time"),
  );
  const trades = el("div", "kova-trades");

  root.append(summary, emptyState, controls, depthWrap, tradesHead, trades);

  let active = readActive(ctx);
  let timer: number | null = null;
  let off: (() => void) | null = null;
  let disposed = false;
  let lastTrades: LiveTrade[] = [];
  let lastBids: Level[] = [];
  let lastAsks: Level[] = [];
  let streamSymbol = "";
  let opened = false;
  let live = false;
  let loading = false;
  let sourceLabel = "";
  let retryTimer: number | null = null;
  let retryCount = 0;
  let grouping: number | null = null;
  let groupingBase = 0.01;
  let lastMid: number | null = null;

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
    controls.hidden = unavailable;
    depthWrap.hidden = unavailable;
    tradesHead.hidden = unavailable;
    trades.hidden = unavailable;
    if (unavailable) {
      emptyState.querySelector(".kova-empty-title")!.textContent = active
        ? `No L2 book for ${active}`
        : "No active symbol";
      emptyState.querySelector(".kova-empty-text")!.textContent = L2_EMPTY_MESSAGE;
    }
  };

  const syncGroupingOptions = () => {
    const best = lastBids[0]?.[0] ?? lastAsks[0]?.[0] ?? 0;
    if (!(best > 0)) return;
    const base = defaultGrouping(best);
    if (Math.abs(base - groupingBase) / base > 0.01) {
      groupingBase = base;
      grouping = null;
    }
    const options = groupingOptions(groupingBase);
    if (grouping == null || !options.includes(grouping)) grouping = groupingBase;
    const signature = options.join(",");
    if (groupSelect.dataset.options !== signature) {
      groupSelect.dataset.options = signature;
      groupSelect.replaceChildren(
        ...options.map((value) => {
          const option = el("option", undefined, formatGrouping(value));
          option.value = String(value);
          return option;
        }),
      );
    }
    groupSelect.value = String(grouping);
  };

  const renderDepth = () => {
    const step = grouping ?? groupingBase;
    const asksAgg = aggregate(lastAsks, step).slice(0, DEPTH_ROWS);
    const bidsAgg = aggregate(lastBids, step)
      .sort((a, b) => b[0] - a[0])
      .slice(0, DEPTH_ROWS);
    let askTotal = 0;
    const askRows: Array<{ price: number; qty: number; total: number }> = [];
    for (const [price, qty] of asksAgg) {
      askTotal += qty;
      askRows.push({ price, qty, total: askTotal });
    }
    let bidTotal = 0;
    const bidRows: Array<{ price: number; qty: number; total: number }> = [];
    for (const [price, qty] of bidsAgg) {
      bidTotal += qty;
      bidRows.push({ price, qty, total: bidTotal });
    }
    const maxTotal = Math.max(1e-12, askTotal, bidTotal);

    const rowFor = (
      row: { price: number; qty: number; total: number },
      side: "bid" | "ask",
    ) => {
      const node = el("div", `kova-ob-row is-${side === "bid" ? "up" : "down"}`);
      const bar = el("span", "kova-ob-bar");
      bar.style.width = `${Math.min(100, (row.total / maxTotal) * 100)}%`;
      const priceEl = el("span", "kova-ob-price", formatBookPrice(row.price, step));
      const qtyEl = el("span", "kova-ob-qty", formatQty(row.qty));
      const totalEl = el("span", "kova-ob-total", formatQty(row.total));
      node.append(bar, priceEl, qtyEl, totalEl);
      return node;
    };

    asks.replaceChildren(...askRows.slice().reverse().map((row) => rowFor(row, "ask")));
    bids.replaceChildren(...bidRows.map((row) => rowFor(row, "bid")));

    const bestBid = lastBids[0]?.[0];
    const bestAsk = lastAsks[0]?.[0];
    const mid = bestBid != null && bestAsk != null ? (bestBid + bestAsk) / 2 : null;
    const spreadValue = bestBid != null && bestAsk != null ? Math.max(0, bestAsk - bestBid) : null;
    const spreadPct = spreadValue != null && mid ? (spreadValue / mid) * 100 : null;
    const bidPressure = bidTotal / Math.max(1e-12, bidTotal + askTotal);
    const bidPct = Math.round(bidPressure * 100);

    spread.replaceChildren();
    if (mid != null && spreadValue != null) {
      const midEl = el("span", "kova-ob-mid", formatBookPrice(mid, step));
      if (lastMid != null && mid !== lastMid) {
        midEl.classList.add(mid > lastMid ? "is-up" : "is-down");
      }
      const spreadLabel = el("span", "kova-ob-spread-label", "Spread");
      const spreadPctEl = el(
        "span",
        "kova-ob-spread-pct",
        spreadPct != null
          ? `${formatBookPrice(spreadValue, step)} · ${spreadPct.toFixed(3)}%`
          : formatBookPrice(spreadValue, step),
      );
      const top = el("div", "kova-ob-spread-top");
      top.append(spreadLabel, midEl, spreadPctEl);
      const pressure = el("div", "kova-ob-pressure");
      const bidBar = el("span", "kova-ob-pressure-bid");
      bidBar.style.width = `${bidPct}%`;
      const askBar = el("span", "kova-ob-pressure-ask");
      askBar.style.width = `${100 - bidPct}%`;
      pressure.append(bidBar, askBar);
      const pressureMeta = el("div", "kova-ob-pressure-meta");
      pressureMeta.append(
        el("span", "is-up", `Bids ${bidPct}%`),
        el("span", "is-down", `Asks ${100 - bidPct}%`),
      );
      spread.append(top, pressure, pressureMeta);
      spread.title = `Best bid ${formatBookPrice(bestBid ?? 0, step)} · Best ask ${formatBookPrice(bestAsk ?? 0, step)} · Spread ${formatBookPrice(spreadValue, step)}`;
      lastMid = mid;
    } else {
      spread.appendChild(el("span", "kova-ob-spread-label", "Waiting for depth…"));
    }
    depthMeta.textContent = `${asksAgg.length + bidsAgg.length} levels`;
  };

  const renderTrades = () => {
    if (!lastTrades.length) {
      trades.replaceChildren(el("p", "kova-panel-empty", "Waiting for trades…"));
      return;
    }
    const step = grouping ?? groupingBase;
    const rows = lastTrades.slice(0, 40).map((trade) => {
      const row = el("div", `kova-trade-row ${trade.buyerMaker ? "is-down" : "is-up"}`);
      row.append(
        el("span", "kova-trade-price", formatBookPrice(trade.price, step)),
        el("span", "kova-trade-qty", formatQty(trade.qty)),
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
        feedGet<DepthPayload>(`/api/markets/feed/depth?symbol=${encodeURIComponent(symbol)}&limit=100`),
        feedGet<TradesPayload>(`/api/markets/feed/trades?symbol=${encodeURIComponent(symbol)}&limit=40`),
      ]);
      if (disposed || streamSymbol !== symbol) return;
      if (depth.ok === false || !Array.isArray(depth.bids) || !Array.isArray(depth.asks)) {
        live = false;
        if (depth.code === "unsupported") showEmpty(null);
        setBadge("retry");
        return;
      }
      const parseLevels = (rows: unknown): Level[] => {
        if (!Array.isArray(rows)) return [];
        const out: Level[] = [];
        for (const row of rows) {
          if (!Array.isArray(row)) continue;
          const price = Number(row[0]);
          const qty = Number(row[1]);
          if (Number.isFinite(price) && Number.isFinite(qty) && price > 0 && qty > 0) out.push([price, qty]);
        }
        return out;
      };
      lastBids = parseLevels(depth.bids).sort((a, b) => b[0] - a[0]);
      lastAsks = parseLevels(depth.asks).sort((a, b) => a[0] - b[0]);
      if (depth.sourceLabel) {
        sourceLabel = depth.sourceLabel;
        sourceLabelEl.textContent = sourceLabel;
      }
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
      syncGroupingOptions();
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
    sourceLabelEl.textContent = "";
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
      spread.replaceChildren();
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
    lastMid = null;
    grouping = null;
    groupingBase = 0.01;
    asks.replaceChildren();
    bids.replaceChildren();
    trades.replaceChildren(el("p", "kova-panel-empty", "Waiting for trades…"));
    spread.replaceChildren(el("span", "kova-ob-spread-label", "Waiting for depth…"));
    connect(active);
  };

  groupSelect.addEventListener("change", () => {
    const next = Number(groupSelect.value);
    if (Number.isFinite(next) && next > 0) {
      grouping = next;
      renderDepth();
    }
  });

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
