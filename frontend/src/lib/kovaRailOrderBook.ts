/**
 * Order Book & Trades rail panel: live Binance L2 depth and recent trades with
 * a ● Live / Reconnecting… status badge and a clear empty state for symbols
 * without an L2 book (stocks and forex).
 */

import type { WidgetContext } from "@luxalgo/vela/plugin";
import {
  BINANCE_REST,
  BINANCE_WS,
  bareSymbol,
  binanceSymbol,
  el,
  fetchJson,
  formatPrice,
} from "@/lib/velaKovaMarket";

type DepthPayload = { bids?: Array<[string, string]>; asks?: Array<[string, string]> };
type TradePayload = { p?: string; q?: string; m?: boolean; T?: number };
type LiveTrade = { price: number; qty: number; buyerMaker: boolean; time: number };

const L2_EMPTY_MESSAGE = "Live L2 order book is available for crypto pairs (Binance / Coinbase / Hyperliquid)";

function readActive(ctx: WidgetContext): string {
  try {
    return bareSymbol(ctx.symbol);
  } catch {
    return "";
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
  let socket: WebSocket | null = null;
  let reconnectTimer: number | null = null;
  let off: (() => void) | null = null;
  let disposed = false;
  let lastTrades: LiveTrade[] = [];
  let lastBids: Array<[number, number]> = [];
  let lastAsks: Array<[number, number]> = [];
  let streamSymbol = "";
  let opened = false;
  let live = false;

  const setBadge = (state: "connecting" | "live" | "retry" | "hidden") => {
    if (state === "hidden") {
      statusLabel.hidden = true;
      return;
    }
    statusLabel.hidden = false;
    statusLabel.className = `kova-live-badge is-${state}`;
    statusLabel.textContent = state === "live" ? "● Live" : state === "retry" ? "Reconnecting…" : "Connecting…";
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
    for (const [price, qty] of lastAsks.slice(10)) {
      askTotal += qty;
      askRows.push(rowFor(price, qty, "ask", askTotal));
    }
    askRows.reverse();
    asks.replaceChildren(...askRows);

    const bidRows: HTMLElement[] = [];
    let bidTotal = 0;
    for (const [price, qty] of lastBids.slice(10)) {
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
    if (reconnectTimer != null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (socket) {
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      try {
        socket.close();
      } catch {
        /* already closed */
      }
      socket = null;
    }
    live = false;
  };

  const markLive = () => {
    if (live) return;
    live = true;
    setBadge("live");
  };

  const connect = (symbol: string) => {
    stopStream();
    streamSymbol = symbol;
    setBadge("connecting");
    const lower = symbol.toLowerCase();
    const url = `${BINANCE_WS}${lower}@depth20@100ms/${lower}@aggTrade`;

    void fetchJson<DepthPayload>(`${BINANCE_REST}/depth?symbol=${encodeURIComponent(symbol)}&limit=20`)
      .then((data) => {
        if (disposed || streamSymbol !== symbol) return;
        lastBids = (data.bids ?? []).map(([p, q]) => [Number(p), Number(q)] as [number, number]).filter(([p, q]) => p > 0 && q > 0);
        lastAsks = (data.asks ?? []).map(([p, q]) => [Number(p), Number(q)] as [number, number]).filter(([p, q]) => p > 0 && q > 0);
        renderDepth();
      })
      .catch(() => {
        /* the socket also sends a depth snapshot */
      });

    void fetchJson<TradePayload[]>(`${BINANCE_REST}/aggTrades?symbol=${encodeURIComponent(symbol)}&limit=30`)
      .then((rows) => {
        if (disposed || streamSymbol !== symbol || !Array.isArray(rows)) return;
        lastTrades = rows
          .map((row) => ({
            price: Number(row.p),
            qty: Number(row.q),
            buyerMaker: Boolean(row.m),
            time: Number(row.T) || Date.now(),
          }))
          .filter((row) => row.price > 0 && row.qty > 0)
          .reverse();
        renderTrades();
      })
      .catch(() => {
        /* live trades still arrive over the socket */
      });

    try {
      socket = new WebSocket(url);
    } catch {
      setBadge("retry");
      reconnectTimer = window.setTimeout(() => {
        if (!disposed && streamSymbol === symbol) connect(symbol);
      }, 3000);
      return;
    }
    socket.onmessage = (event) => {
      if (disposed || streamSymbol !== symbol) return;
      let message: { stream?: string; data?: unknown };
      try {
        message = JSON.parse(String(event.data)) as { stream?: string; data?: unknown };
      } catch {
        return;
      }
      const stream = message.stream ?? "";
      if (stream.includes("@depth")) {
        const data = message.data as DepthPayload | undefined;
        if (!data) return;
        markLive();
        const nextBids = (data.bids ?? [])
          .map(([p, q]) => [Number(p), Number(q)] as [number, number])
          .filter(([p, q]) => p > 0 && q > 0);
        const nextAsks = (data.asks ?? [])
          .map(([p, q]) => [Number(p), Number(q)] as [number, number])
          .filter(([p, q]) => p > 0 && q > 0);
        if (nextBids.length) lastBids = nextBids;
        if (nextAsks.length) lastAsks = nextAsks;
        renderDepth();
      } else if (stream.includes("@aggTrade")) {
        const data = message.data as TradePayload | undefined;
        if (!data) return;
        markLive();
        const trade: LiveTrade = {
          price: Number(data.p),
          qty: Number(data.q),
          buyerMaker: Boolean(data.m),
          time: Number(data.T) || Date.now(),
        };
        if (!(trade.price > 0) || !(trade.qty > 0)) return;
        lastTrades = [trade, ...lastTrades].slice(0, 40);
        renderTrades();
      }
    };
    socket.onopen = () => {
      if (disposed || streamSymbol !== symbol) return;
      if (!live) setBadge("connecting");
    };
    socket.onclose = () => {
      if (disposed || streamSymbol !== symbol) return;
      live = false;
      setBadge("retry");
      reconnectTimer = window.setTimeout(() => {
        if (!disposed && streamSymbol === symbol) connect(symbol);
      }, 3000);
    };
    socket.onerror = () => {
      if (disposed || streamSymbol !== symbol) return;
      live = false;
      setBadge("retry");
    };
  };

  const syncMarket = () => {
    if (!opened) {
      active = bareSymbol(readActive(ctx));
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
    active = bareSymbol(readActive(ctx));
    symbolLabel.textContent = active || "No active symbol";
    const symbol = binanceSymbol(active);
    if (!symbol) {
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
      return;
    }
    showEmpty(symbol);
    if (symbol === streamSymbol && socket) return;
    lastBids = [];
    lastAsks = [];
    lastTrades = [];
    asks.replaceChildren();
    bids.replaceChildren();
    trades.replaceChildren(el("p", "kova-panel-empty", "Waiting for trades…"));
    spread.textContent = "Waiting for depth…";
    connect(symbol);
  };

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
      off?.();
      off = null;
    },
  };
}
