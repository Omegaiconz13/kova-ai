/**
 * Screener rail panel: ranks the unified feed's default universe by momentum,
 * RSI, trend and volume flags. Rows open the symbol on the active chart.
 */

import type { WidgetContext } from "@luxalgo/vela/plugin";
import { authHeaders } from "@/lib/apiAuth";
import { el, formatPct, formatPrice } from "@/lib/velaKovaMarket";

type ScreenerRow = {
  symbol: string;
  ok?: boolean;
  error?: string;
  price?: number;
  changePercent?: number | null;
  rsi?: number | null;
  macd?: number | null;
  macdSignal?: number | null;
  rvol?: number | null;
  flags?: string[];
};

type ScreenerPayload = { ok?: boolean; rows?: ScreenerRow[]; error?: string };

type FilterKey = "all" | "oversold" | "overbought" | "uptrend" | "downtrend" | "volume_spike";

const FILTERS: Array<[FilterKey, string]> = [
  ["all", "All"],
  ["oversold", "Oversold"],
  ["overbought", "Overbought"],
  ["uptrend", "Uptrend"],
  ["downtrend", "Downtrend"],
  ["volume_spike", "Volume spike"],
];

export function mountScreener(ctx: WidgetContext, body: HTMLElement) {
  const root = el("div", "kova-panel kova-screener");
  body.replaceChildren(root);

  let rows: ScreenerRow[] = [];
  let filter: FilterKey = "all";
  let disposed = false;
  let loading = false;

  const toolbar = el("div", "kova-screener-toolbar");
  const title = el("span", "kova-screener-title", "Screener");
  const filterSelect = el("select", "kova-select kova-screener-filter");
  filterSelect.setAttribute("aria-label", "Screener filter");
  for (const [value, label] of FILTERS) {
    const option = el("option", undefined, label);
    option.value = value;
    filterSelect.appendChild(option);
  }
  filterSelect.addEventListener("change", () => {
    filter = filterSelect.value as FilterKey;
    render();
  });
  const refreshBtn = el("button", "kova-hdr-btn", "↻");
  refreshBtn.type = "button";
  refreshBtn.title = "Refresh screener";
  refreshBtn.setAttribute("aria-label", "Refresh screener");
  refreshBtn.addEventListener("click", () => void load());
  toolbar.append(title, filterSelect, refreshBtn);

  const statusEl = el("p", "kova-panel-note kova-screener-status", "Loading market scan…");
  const listWrap = el("div", "kova-screener-list");
  root.append(toolbar, statusEl, listWrap);

  const matches = (row: ScreenerRow): boolean => {
    if (filter === "all") return true;
    return (row.flags ?? []).includes(filter);
  };

  const render = () => {
    if (disposed) return;
    if (!rows.length) {
      listWrap.replaceChildren(el("p", "kova-empty-state", loading ? "Scanning…" : "No screener rows yet."));
      return;
    }
    const visible = rows.filter(matches);
    if (!visible.length) {
      listWrap.replaceChildren(el("p", "kova-panel-empty", "No symbols match this filter."));
      return;
    }
    const table = el("div", "kova-screener-table");
    const head = el("div", "kova-screener-row kova-screener-head");
    for (const label of ["Symbol", "Price", "Chg", "RSI", "Flags"]) {
      head.appendChild(el("span", "kova-screener-cell", label));
    }
    table.appendChild(head);
    for (const row of visible) {
      const line = el("button", "kova-screener-row kova-screener-line");
      line.type = "button";
      line.title = `Open ${row.symbol} on the chart`;
      line.addEventListener("click", () => {
        ctx.setSymbol(row.symbol);
        ctx.toast(`Opened ${row.symbol}`, "info");
      });
      const symbolCell = el("span", "kova-screener-cell kova-screener-symbol", row.symbol);
      const priceCell = el("span", "kova-screener-cell", row.price != null ? formatPrice(row.price) : "—");
      const change = row.changePercent;
      const changeCell = el(
        "span",
        `kova-screener-cell ${change != null && change >= 0 ? "is-up" : change != null ? "is-down" : ""}`,
        change != null ? formatPct(change) : "—",
      );
      const rsiCell = el("span", "kova-screener-cell", row.rsi != null ? row.rsi.toFixed(1) : "—");
      const flags = (row.flags ?? []).slice(0, 3).join(" · ") || "—";
      const flagsCell = el("span", "kova-screener-cell kova-screener-flags", flags);
      line.append(symbolCell, priceCell, changeCell, rsiCell, flagsCell);
      table.appendChild(line);
    }
    listWrap.replaceChildren(table);
  };

  const load = async () => {
    if (disposed || loading) return;
    loading = true;
    statusEl.textContent = "Scanning market…";
    statusEl.hidden = false;
    try {
      const response = await fetch("/api/markets/feed/screener?limit=120", { headers: authHeaders() });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = (await response.json()) as ScreenerPayload;
      if (disposed) return;
      if (payload.ok === false) throw new Error(payload.error || "Screener unavailable");
      rows = (payload.rows ?? []).filter((row) => row && row.symbol && row.ok !== false);
      statusEl.hidden = rows.length > 0;
      statusEl.textContent = rows.length ? "" : "No rows returned.";
      render();
    } catch (error) {
      if (disposed) return;
      statusEl.hidden = false;
      statusEl.textContent = error instanceof Error ? error.message : "Screener unavailable.";
      render();
    } finally {
      loading = false;
    }
  };

  void load();
  const timer = window.setInterval(() => void load(), 60_000);

  return {
    onOpen: () => void load(),
    destroy: () => {
      disposed = true;
      window.clearInterval(timer);
    },
  };
}
