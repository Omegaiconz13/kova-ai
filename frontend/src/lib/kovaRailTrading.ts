/**
 * Trading panel: local paper account positions and recent fills.
 * Mirrors the hosted Trading panel slot, using the shared paper-trading store
 * so it stays in step with the Order Panel, Trade Journal and quick bar.
 */

import type { WidgetContext } from "@luxalgo/vela/plugin";
import {
  PAPER_EVENT,
  bareSymbol,
  computePaperStats,
  el,
  formatCompact,
  formatPrice,
  loadPaperAccount,
  signedMoney,
  timeAgo,
  type PaperAccount,
  type Quote,
} from "@/lib/velaKovaMarket";
import { loadQuotes } from "@/lib/velaKovaMarket";
import { openActiveRightPanel } from "@/lib/velaKova";

function readActive(ctx: WidgetContext): string {
  try {
    return bareSymbol(ctx.symbol);
  } catch {
    return "";
  }
}

export function mountTradingPanel(ctx: WidgetContext, body: HTMLElement) {
  const root = el("div", "kova-panel kova-trading");
  body.replaceChildren(root);

  let account: PaperAccount = loadPaperAccount();
  const quotes: Record<string, Quote> = {};
  let timer: number | null = null;
  let disposed = false;
  let started = false;

  const refreshQuotes = async () => {
    const symbols = [...new Set(account.positions.map((position) => position.symbol))];
    if (!symbols.length) return;
    try {
      const loaded = await loadQuotes(symbols);
      if (disposed) return;
      for (const [symbol, quote] of Object.entries(loaded)) {
        if (quote.live && quote.source !== "simulated") quotes[symbol] = quote;
      }
      render();
    } catch {
      /* keep last quotes or entry prices */
    }
  };

  const onPaper = () => {
    if (disposed) return;
    account = loadPaperAccount();
    void refreshQuotes();
    render();
  };

  const renderStats = () => {
    const stats = computePaperStats(account, quotes);
    const grid = el("div", "kova-trading-stats");
    for (const [label, value, tone] of [
      ["Balance", `$${formatPrice(stats.balance)}`, ""],
      ["Equity", `$${formatPrice(stats.equity)}`, ""],
      ["Open P&L", signedMoney(stats.openPnl), stats.openPnl >= 0 ? "is-up" : "is-down"],
      ["Today (UTC)", signedMoney(stats.today), stats.today >= 0 ? "is-up" : "is-down"],
    ] as const) {
      const cell = el("div", "kova-trading-stat");
      cell.append(
        el("span", "kova-trading-stat-label", label),
        el("span", `kova-trading-stat-value${tone ? ` ${tone}` : ""}`, value),
      );
      grid.appendChild(cell);
    }
    return grid;
  };

  const renderPositions = () => {
    const section = el("section", "kova-trading-section");
    const head = el("div", "kova-trading-section-head");
    head.append(
      el("span", "kova-section-title", "Open positions"),
      el("span", "kova-trading-count", String(account.positions.length)),
    );
    section.appendChild(head);

    if (!account.positions.length) {
      section.appendChild(
        el("p", "kova-panel-empty", "No open positions. Place a paper order from the Order Panel or the quick trade bar."),
      );
      return section;
    }

    const list = el("div", "kova-trading-list");
    const stats = computePaperStats(account, quotes);
    for (const position of account.positions) {
      const quote = quotes[position.symbol];
      const price = quote?.price ?? position.entry;
      const pnl = stats.unrealized[position.id] ?? (position.side === "buy" ? 1 : -1) * (price - position.entry) * position.qty;
      const row = el("button", "kova-trading-row");
      row.type = "button";
      row.dataset.symbol = position.symbol;
      row.setAttribute("aria-label", `Show ${position.symbol} on chart`);
      const left = el("span", "kova-trading-row-main");
      const title = el("span", "kova-trading-row-title");
      title.append(
        el("span", `kova-trading-side is-${position.side}`, position.side === "buy" ? "LONG" : "SHORT"),
        el("span", "kova-trading-symbol", position.symbol),
      );
      left.append(
        title,
        el("span", "kova-trading-row-sub", `${formatCompact(position.qty)} @ ${formatPrice(position.entry)} · ${position.orderType}`),
      );
      const right = el("span", "kova-trading-row-right");
      right.append(
        el("span", "kova-trading-price", formatPrice(price)),
        el("span", `kova-trading-pnl ${pnl >= 0 ? "is-up" : "is-down"}`, signedMoney(pnl)),
      );
      row.append(left, right);
      row.addEventListener("click", () => {
        ctx.setSymbol(position.symbol);
      });
      list.appendChild(row);
    }
    section.appendChild(list);
    return section;
  };

  const renderFills = () => {
    const section = el("section", "kova-trading-section");
    const head = el("div", "kova-trading-section-head");
    head.append(
      el("span", "kova-section-title", "Recent fills"),
      el("span", "kova-trading-count", String(account.fills.length)),
    );
    section.appendChild(head);

    if (!account.fills.length) {
      section.appendChild(el("p", "kova-panel-empty", "No paper fills yet."));
      return section;
    }

    const list = el("div", "kova-trading-list");
    for (const fill of account.fills.slice(0, 12)) {
      const row = el("div", "kova-trading-fill");
      const left = el("span", "kova-trading-row-main");
      const title = el("span", "kova-trading-row-title");
      title.append(
        el("span", `kova-trading-side is-${fill.side}`, fill.side === "buy" ? "BUY" : "SELL"),
        el("span", "kova-trading-symbol", fill.symbol),
      );
      left.append(
        title,
        el("span", "kova-trading-row-sub", `${formatCompact(fill.qty)} @ ${formatPrice(fill.price)} · ${fill.orderType}`),
      );
      left.appendChild(el("span", "kova-trading-row-time", timeAgo(fill.time)));
      row.appendChild(left);
      list.appendChild(row);
    }
    section.appendChild(list);
    return section;
  };

  const render = () => {
    if (disposed) return;
    const active = readActive(ctx);
    const head = el("div", "kova-trading-head");
    const acct = el("div", "kova-trading-acct");
    acct.append(
      el("span", "kova-trading-acct-name", "Paper Trading (Local)"),
      el("span", "kova-trading-acct-sub", active ? `Chart · ${active}` : "Local paper account"),
    );
    const orderBtn = el("button", "kova-btn kova-btn-accent kova-trading-order-btn", "Order Panel");
    orderBtn.type = "button";
    orderBtn.addEventListener("click", () => openActiveRightPanel("order"));
    head.append(acct, orderBtn);

    const sections: HTMLElement[] = [renderStats()];
    sections.push(renderPositions());
    sections.push(renderFills());
    const note = el(
      "p",
      "kova-panel-note",
      "Paper trading only. Fills are written to the Trade Journal and never sent to a broker.",
    );
    root.replaceChildren(head, ...sections, note);
  };

  const start = () => {
    if (started) return;
    started = true;
    window.addEventListener(PAPER_EVENT, onPaper);
    void refreshQuotes();
    timer = window.setInterval(() => void refreshQuotes(), 15_000);
  };

  render();

  return {
    onOpen: () => {
      account = loadPaperAccount();
      start();
      void refreshQuotes();
      render();
    },
    onChart: () => {
      render();
    },
    destroy: () => {
      disposed = true;
      if (timer != null) window.clearInterval(timer);
      timer = null;
      window.removeEventListener(PAPER_EVENT, onPaper);
    },
  };
}
