/**
 * Order-flow rail panel: live CVD, volume z-score, session VWAP, big trades,
 * order-book imbalance, microstructure and SPCVD from the unified feed, plus
 * top-of-book depth and recent prints. Derivatives (funding / OI / mark) are
 * shown when the venue exposes them.
 */

import type { WidgetContext } from "@luxalgo/vela/plugin";
import { authHeaders } from "@/lib/apiAuth";
import { bareSymbol, el, formatCompact, formatPrice } from "@/lib/velaKovaMarket";

type OrderFlowMetrics = {
  cvd?: number | null;
  buyVolume?: number | null;
  sellVolume?: number | null;
  volz?: number | null;
  svwap?: number | null;
  bigTrades?: number | null;
  bigTradeVolume?: number | null;
  obi?: number | null;
  micro?: number | null;
  spcvd?: number | null;
  lastPrice?: number | null;
};

type OrderFlowPayload = {
  ok?: boolean;
  symbol?: string;
  timeframe?: string;
  sourceLabel?: string;
  metrics?: OrderFlowMetrics;
  depth?: { bids?: Array<[number, number]>; asks?: Array<[number, number]> } | null;
  trades?: Array<{ price?: number; size?: number; side?: string; time?: number }>;
  error?: string;
};

type DerivativesPayload = {
  ok?: boolean;
  available?: boolean;
  funding?: { fundingRate?: number | null; nextFundingTime?: number | null; markPrice?: number | null } | null;
  openInterest?: { openInterest?: number | null; openInterestValue?: number | null } | null;
  mark?: { markPrice?: number | null } | null;
  sourceLabel?: string;
};

function metricValue(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toLocaleString(undefined, { maximumFractionDigits: digits });
}

function signedMetric(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${value.toFixed(digits)}`;
}

function sizeLabel(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) < 1) return value.toFixed(4);
  return formatCompact(value);
}

export function mountOrderFlow(ctx: WidgetContext, body: HTMLElement) {
  const root = el("div", "kova-panel kova-orderflow");
  body.replaceChildren(root);

  let disposed = false;
  let loading = false;
  let timer: number | null = null;

  const toolbar = el("div", "kova-orderflow-toolbar");
  const title = el("span", "kova-orderflow-title", "Order Flow");
  const sourceLabel = el("span", "kova-orderflow-source", "");
  const refreshBtn = el("button", "kova-hdr-btn", "↻");
  refreshBtn.type = "button";
  refreshBtn.title = "Refresh order flow";
  refreshBtn.setAttribute("aria-label", "Refresh order flow");
  refreshBtn.addEventListener("click", () => void load());
  toolbar.append(title, sourceLabel, refreshBtn);

  const statusEl = el("p", "kova-panel-note kova-orderflow-status", "Loading order flow…");
  const metricsWrap = el("div", "kova-orderflow-metrics");
  const depthWrap = el("div", "kova-orderflow-depth");
  const tradesWrap = el("div", "kova-orderflow-trades");
  const derivativesWrap = el("div", "kova-orderflow-derivatives");
  root.append(toolbar, statusEl, metricsWrap, derivativesWrap, depthWrap, tradesWrap);

  const renderMetrics = (metrics: OrderFlowMetrics) => {
    const rows: Array<[string, string, string?]> = [
      ["CVD", signedMetric(metrics.cvd, 4), (metrics.cvd ?? 0) >= 0 ? "is-up" : "is-down"],
      ["Buy volume", metricValue(metrics.buyVolume, 4)],
      ["Sell volume", metricValue(metrics.sellVolume, 4)],
      ["Volume Z", signedMetric(metrics.volz, 2), (metrics.volz ?? 0) >= 0 ? "is-up" : "is-down"],
      ["Session VWAP", metrics.svwap != null ? formatPrice(metrics.svwap) : "—"],
      ["Big trades", metricValue(metrics.bigTrades, 0)],
      ["Big trade vol", metricValue(metrics.bigTradeVolume, 4)],
      ["Book imbalance", signedMetric(metrics.obi, 3), (metrics.obi ?? 0) >= 0 ? "is-up" : "is-down"],
      ["Microstructure", signedMetric(metrics.micro, 3), (metrics.micro ?? 0) >= 0 ? "is-up" : "is-down"],
      ["SPCVD", signedMetric(metrics.spcvd, 4), (metrics.spcvd ?? 0) >= 0 ? "is-up" : "is-down"],
      ["Last price", metrics.lastPrice != null ? formatPrice(metrics.lastPrice) : "—"],
    ];
    metricsWrap.replaceChildren(
      ...rows.map(([label, value, tone]) => {
        const cell = el("div", "kova-orderflow-metric");
        cell.append(el("span", "kova-orderflow-label", label), el("span", `kova-orderflow-value ${tone ?? ""}`, value));
        return cell;
      }),
    );
  };

  const renderDepth = (depth: OrderFlowPayload["depth"]) => {
    depthWrap.replaceChildren();
    if (!depth) return;
    const bids = (depth.bids ?? []).slice(0, 6);
    const asks = (depth.asks ?? []).slice(0, 6);
    if (!bids.length && !asks.length) return;
    depthWrap.appendChild(el("p", "kova-orderflow-section-title", "Top of book"));
    const grid = el("div", "kova-orderflow-book");
    const bidCol = el("div", "kova-orderflow-book-col");
    const askCol = el("div", "kova-orderflow-book-col");
    bidCol.appendChild(el("span", "kova-orderflow-book-head is-up", "Bids"));
    askCol.appendChild(el("span", "kova-orderflow-book-head is-down", "Asks"));
    for (const [price, size] of bids) {
      bidCol.appendChild(el("span", "kova-orderflow-book-row is-up", `${formatPrice(price)} · ${sizeLabel(size)}`));
    }
    for (const [price, size] of asks) {
      askCol.appendChild(el("span", "kova-orderflow-book-row is-down", `${formatPrice(price)} · ${sizeLabel(size)}`));
    }
    grid.append(bidCol, askCol);
    depthWrap.appendChild(grid);
  };

  const renderTrades = (trades: OrderFlowPayload["trades"]) => {
    tradesWrap.replaceChildren();
    const list = (trades ?? []).slice(0, 12);
    if (!list.length) return;
    tradesWrap.appendChild(el("p", "kova-orderflow-section-title", "Recent prints"));
    for (const trade of list) {
      const side = String(trade.side ?? "").toLowerCase();
      const row = el("div", "kova-orderflow-trade");
      row.append(
        el("span", `kova-orderflow-trade-side ${side === "buy" ? "is-up" : "is-down"}`, side === "buy" ? "BUY" : "SELL"),
        el("span", "kova-orderflow-trade-price", trade.price != null ? formatPrice(trade.price) : "—"),
        el("span", "kova-orderflow-trade-size", sizeLabel(trade.size)),
      );
      tradesWrap.appendChild(row);
    }
  };

  const renderDerivatives = (payload: DerivativesPayload | null) => {
    derivativesWrap.replaceChildren();
    if (!payload?.available) return;
    const fundingRate = payload.funding?.fundingRate;
    const oi = payload.openInterest?.openInterest;
    const mark = payload.mark?.markPrice ?? payload.funding?.markPrice;
    const parts: string[] = [];
    if (fundingRate != null) parts.push(`Funding ${(fundingRate * 100).toFixed(4)}%`);
    if (oi != null) parts.push(`OI ${formatCompact(oi)}`);
    if (mark != null) parts.push(`Mark ${formatPrice(mark)}`);
    if (!parts.length) return;
    derivativesWrap.appendChild(el("p", "kova-orderflow-section-title", `Derivatives · ${payload.sourceLabel ?? ""}`));
    derivativesWrap.appendChild(el("p", "kova-orderflow-derivatives-line", parts.join(" · ")));
  };

  const load = async () => {
    if (disposed || loading) return;
    const symbol = bareSymbol(ctx.symbol);
    if (!symbol) return;
    loading = true;
    statusEl.hidden = false;
    statusEl.textContent = "Loading order flow…";
    try {
      const timeframe = ctx.timeframe || "60";
      const [flowResponse, derivativesResponse] = await Promise.all([
        fetch(
          `/api/markets/feed/orderflow?symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(timeframe)}&limit=100`,
          { headers: authHeaders() },
        ),
        fetch(`/api/markets/feed/derivatives?symbol=${encodeURIComponent(symbol)}`, { headers: authHeaders() }).catch(() => null),
      ]);
      if (!flowResponse.ok) throw new Error(`HTTP ${flowResponse.status}`);
      const payload = (await flowResponse.json()) as OrderFlowPayload;
      if (disposed) return;
      if (payload.ok === false) throw new Error(payload.error || "Order flow unavailable");
      sourceLabel.textContent = payload.sourceLabel ?? "";
      statusEl.hidden = true;
      statusEl.textContent = "";
      renderMetrics(payload.metrics ?? {});
      renderDepth(payload.depth);
      renderTrades(payload.trades);
      let derivatives: DerivativesPayload | null = null;
      if (derivativesResponse?.ok) {
        try {
          derivatives = (await derivativesResponse.json()) as DerivativesPayload;
        } catch {
          derivatives = null;
        }
      }
      renderDerivatives(derivatives);
    } catch (error) {
      if (disposed) return;
      statusEl.hidden = false;
      statusEl.textContent = error instanceof Error ? error.message : "Order flow unavailable.";
      metricsWrap.replaceChildren(el("p", "kova-empty-state", "Order flow could not load."));
      depthWrap.replaceChildren();
      tradesWrap.replaceChildren();
      derivativesWrap.replaceChildren();
    } finally {
      loading = false;
    }
  };

  void load();
  timer = window.setInterval(() => void load(), 5_000);

  return {
    onOpen: () => void load(),
    destroy: () => {
      disposed = true;
      if (timer != null) window.clearInterval(timer);
    },
  };
}
