/**
 * Journal quick drawer: recent trades from the shared Journal store (manual
 * entries + Paper Trading fills), account selector, quick note input and an
 * inline manual add form. Expand opens the full /journal page.
 */

import type { WidgetContext } from "@luxalgo/vela/plugin";
import { loadTrades, saveTrades, type TradeExecution, type TradeSide } from "@/lib/journal";
import { JOURNAL_EVENT, PAPER_EVENT, el, emitJournalChanged, formatPrice, signedMoney } from "@/lib/velaKovaMarket";

type AccountFilter = "all" | "paper";

function isPaperTrade(trade: TradeExecution): boolean {
  return trade.setupTag === "Paper fill" || trade.notes.startsWith("Paper ");
}

export function mountJournalDrawer(_ctx: WidgetContext, body: HTMLElement) {
  const root = el("div", "kova-panel kova-jdrawer");
  body.replaceChildren(root);

  let accountFilter: AccountFilter = "all";
  let query = "";
  let showFilter = false;
  let showAdd = false;
  let disposed = false;

  const toolbar = el("div", "kova-j-toolbar");
  const accountSelect = el("select", "kova-select kova-j-account");
  accountSelect.setAttribute("aria-label", "Journal account filter");
  for (const [value, label] of [
    ["all", "All accounts ▾"],
    ["paper", "Paper Trading ▾"],
  ] as const) {
    const option = el("option", undefined, label);
    option.value = value;
    accountSelect.appendChild(option);
  }
  accountSelect.addEventListener("change", () => {
    accountFilter = accountSelect.value === "paper" ? "paper" : "all";
    renderList();
  });

  const refreshBtn = el("button", "kova-hdr-btn", "↻");
  refreshBtn.type = "button";
  refreshBtn.title = "Refresh journal";
  refreshBtn.setAttribute("aria-label", "Refresh journal");
  refreshBtn.addEventListener("click", () => renderList());

  const addBtn = el("button", "kova-btn kova-btn-accent", "+ Add trade");
  addBtn.type = "button";
  addBtn.addEventListener("click", () => {
    showAdd = !showAdd;
    renderAddForm();
  });

  const filterBtn = el("button", "kova-btn", "Filter");
  filterBtn.type = "button";
  filterBtn.setAttribute("aria-pressed", "false");
  filterBtn.addEventListener("click", () => {
    showFilter = !showFilter;
    filterInput.hidden = !showFilter;
    filterBtn.setAttribute("aria-pressed", String(showFilter));
    if (showFilter) filterInput.focus();
  });

  const csvBtn = el("button", "kova-btn", "CSV");
  csvBtn.type = "button";
  csvBtn.title = "Export journal as CSV";
  csvBtn.setAttribute("aria-label", "Export journal as CSV");
  csvBtn.addEventListener("click", () => {
    const rows = loadTrades();
    const header = ["id", "symbol", "side", "entryPrice", "exitPrice", "size", "fees", "pnl", "openedAt", "closedAt", "setupTag", "notes"];
    const escape = (value: unknown) => {
      const text = value == null ? "" : String(value);
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const lines = [header.join(",")];
    for (const trade of rows) {
      lines.push(
        [
          trade.id,
          trade.symbol,
          trade.side,
          trade.entryPrice,
          trade.exitPrice,
          trade.size,
          trade.fees,
          trade.pnl,
          trade.openedAt,
          trade.closedAt,
          trade.setupTag,
          trade.notes,
        ]
          .map(escape)
          .join(","),
      );
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "kova-journal.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    flashStatus(`Exported ${rows.length} trade${rows.length === 1 ? "" : "s"} to CSV.`);
    window.setTimeout(() => flashStatus(""), 2500);
  });

  const expandLink = el("a", "kova-link kova-j-expand", "Expand ↗");
  expandLink.href = "/journal";
  expandLink.title = "Open full Journal";
  expandLink.setAttribute("aria-label", "Expand to Journal");

  toolbar.append(accountSelect, refreshBtn, addBtn, filterBtn, csvBtn, expandLink);

  const filterInput = el("input", "kova-input kova-j-filter");
  filterInput.type = "search";
  filterInput.placeholder = "Filter symbol or note";
  filterInput.setAttribute("aria-label", "Filter journal trades");
  filterInput.hidden = true;
  filterInput.addEventListener("input", () => {
    query = filterInput.value.trim().toLowerCase();
    renderList();
  });

  const addWrap = el("div", "kova-j-add-wrap");
  const statsWrap = el("div", "kova-j-stats");
  statsWrap.hidden = true;
  const listWrap = el("div", "kova-j-list");
  const statusEl = el("p", "kova-panel-note kova-j-status");
  statusEl.hidden = true;
  root.append(toolbar, filterInput, addWrap, statsWrap, listWrap, statusEl);

  const flashStatus = (text: string) => {
    statusEl.textContent = text;
    statusEl.hidden = !text;
  };

  const renderAddForm = () => {
    addWrap.replaceChildren();
    addWrap.hidden = !showAdd;
    if (!showAdd) return;
    const form = el("form", "kova-j-add");
    const grid = el("div", "kova-form-grid");
    const field = (label: string, control: HTMLElement) => {
      const wrap = el("label", "kova-field");
      wrap.append(el("span", "kova-field-label", label), control);
      return wrap;
    };
    const symbolInput = el("input", "kova-input");
    symbolInput.placeholder = "BTCUSDT";
    symbolInput.setAttribute("aria-label", "Trade symbol");
    const sideSelect = el("select", "kova-input");
    sideSelect.setAttribute("aria-label", "Trade side");
    for (const value of ["LONG", "SHORT"] as const) {
      const option = el("option", undefined, value === "LONG" ? "Long" : "Short");
      option.value = value;
      sideSelect.appendChild(option);
    }
    const entryInput = el("input", "kova-input");
    entryInput.type = "number";
    entryInput.step = "any";
    entryInput.placeholder = "Entry";
    entryInput.setAttribute("aria-label", "Trade entry price");
    const exitInput = el("input", "kova-input");
    exitInput.type = "number";
    exitInput.step = "any";
    exitInput.placeholder = "Exit";
    exitInput.setAttribute("aria-label", "Trade exit price");
    const sizeInput = el("input", "kova-input");
    sizeInput.type = "number";
    sizeInput.step = "any";
    sizeInput.placeholder = "Size";
    sizeInput.setAttribute("aria-label", "Trade size");
    const notesInput = el("input", "kova-input");
    notesInput.placeholder = "Note (optional)";
    notesInput.setAttribute("aria-label", "Trade note");
    const fields = el("div", "kova-j-add-grid");
    fields.append(
      field("Symbol", symbolInput),
      field("Side", sideSelect),
      field("Entry", entryInput),
      field("Exit", exitInput),
      field("Size", sizeInput),
      field("Note", notesInput),
    );
    const errorEl = el("p", "kova-form-error");
    errorEl.hidden = true;
    const actions = el("div", "kova-form-actions");
    const saveBtn = el("button", "kova-btn kova-btn-accent", "Save trade");
    saveBtn.type = "submit";
    const cancelBtn = el("button", "kova-btn", "Cancel");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      showAdd = false;
      renderAddForm();
    });
    actions.append(saveBtn, cancelBtn);
    grid.append(fields, errorEl, actions);
    form.appendChild(grid);

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const symbol = symbolInput.value.trim().toUpperCase();
      const entry = Number(entryInput.value);
      const exit = Number(exitInput.value);
      const size = Number(sizeInput.value);
      if (!symbol) {
        errorEl.textContent = "Symbol is required.";
        errorEl.hidden = false;
        return;
      }
      if (!(entry > 0) || !(exit > 0)) {
        errorEl.textContent = "Entry and exit prices must be greater than zero.";
        errorEl.hidden = false;
        return;
      }
      if (!(size > 0)) {
        errorEl.textContent = "Size must be greater than zero.";
        errorEl.hidden = false;
        return;
      }
      const side = sideSelect.value === "SHORT" ? "SHORT" : "LONG";
      const pnl = (side === "LONG" ? 1 : -1) * (exit - entry) * size;
      const now = new Date().toISOString();
      const trade: TradeExecution = {
        id: crypto.randomUUID(),
        symbol,
        side: side as TradeSide,
        entryPrice: entry,
        exitPrice: exit,
        size,
        fees: 0,
        pnl,
        openedAt: now,
        closedAt: now,
        setupTag: "Manual",
        notes: notesInput.value.trim(),
      };
      const next = [trade, ...loadTrades()];
      saveTrades(next);
      emitJournalChanged();
      showAdd = false;
      renderAddForm();
      flashStatus(`Logged ${side} ${symbol} to the Journal.`);
      renderList();
      window.setTimeout(() => flashStatus(""), 2500);
    });
    addWrap.appendChild(form);
  };

  const statCard = (label: string, value: string, tone: string) => {
    const card = el("div", "kova-j-stat");
    card.append(
      el("span", "kova-j-stat-label", label),
      el("span", `kova-j-stat-value${tone ? ` ${tone}` : ""}`, value),
    );
    return card;
  };

  const renderList = () => {
    if (disposed) return;
    const allTrades = [...loadTrades()].sort((a, b) => new Date(b.closedAt).getTime() - new Date(a.closedAt).getTime());
    let trades = allTrades;
    if (accountFilter === "paper") trades = trades.filter(isPaperTrade);
    if (query) {
      trades = trades.filter((trade) =>
        `${trade.symbol} ${trade.side} ${trade.notes} ${trade.setupTag}`.toLowerCase().includes(query),
      );
    }
    if (!allTrades.length) {
      statsWrap.hidden = true;
      statsWrap.replaceChildren();
      listWrap.replaceChildren(el("p", "kova-empty-state kova-j-empty", "No trades logged yet — place a paper trade or add a manual entry"));
      return;
    }
    const net = trades.reduce((sum, trade) => sum + (Number.isFinite(trade.pnl) ? trade.pnl : 0), 0);
    const wins = trades.filter((trade) => trade.pnl > 0).length;
    const losses = trades.filter((trade) => trade.pnl < 0).length;
    const winRate = wins + losses > 0 ? Math.round((wins / (wins + losses)) * 100) : 0;
    statsWrap.hidden = false;
    statsWrap.replaceChildren(
      statCard("Net P&L", signedMoney(net), net > 0 ? "is-up" : net < 0 ? "is-down" : ""),
      statCard("Win rate", `${winRate}%`, winRate >= 50 ? "is-up" : ""),
      statCard("Trades", String(trades.length), ""),
    );
    if (!trades.length) {
      listWrap.replaceChildren(el("p", "kova-panel-empty", "No trades match this filter."));
      return;
    }
    listWrap.replaceChildren(
      ...trades.slice(0, 30).map((trade) => {
        const row = el("div", "kova-j-row");
        row.dataset.tradeId = trade.id;
        const top = el("div", "kova-j-row-top");
        const left = el("div", "kova-j-row-left");
        left.append(
          el("span", "kova-j-symbol", trade.symbol),
          el("span", `kova-side-badge ${trade.side === "LONG" ? "is-long" : "is-short"}`, trade.side),
        );
        const pnl = el("span", `kova-j-pnl ${trade.pnl > 0 ? "is-up" : trade.pnl < 0 ? "is-down" : ""}`, signedMoney(trade.pnl));
        const right = el("div", "kova-j-row-right");
        const delBtn = el("button", "kova-j-del", "×");
        delBtn.type = "button";
        delBtn.title = `Delete ${trade.symbol} trade`;
        delBtn.setAttribute("aria-label", `Delete ${trade.symbol} trade`);
        delBtn.addEventListener("click", () => {
          saveTrades(loadTrades().filter((item) => item.id !== trade.id));
          emitJournalChanged();
          renderList();
        });
        right.append(pnl, delBtn);
        top.append(left, right);

        const when = new Date(trade.closedAt);
        const whenText = Number.isFinite(when.getTime())
          ? when.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
          : "";
        const meta = el(
          "div",
          "kova-j-meta",
          [
            `${trade.size} @ ${formatPrice(trade.entryPrice)}${trade.exitPrice && trade.exitPrice !== trade.entryPrice ? ` → ${formatPrice(trade.exitPrice)}` : ""}`,
            trade.setupTag,
            whenText,
          ]
            .filter(Boolean)
            .join(" · "),
        );
        const note = el("input", "kova-input kova-j-note");
        note.type = "text";
        note.value = trade.notes;
        note.placeholder = "Add a quick note…";
        note.setAttribute("aria-label", `Note for ${trade.symbol}`);
        note.addEventListener("change", () => {
          const rows = loadTrades().map((item) => (item.id === trade.id ? { ...item, notes: note.value.trim() } : item));
          saveTrades(rows);
          emitJournalChanged();
        });
        row.append(top, meta, note);
        return row;
      }),
    );
  };

  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === "kova_journal_trades" || event.key === "kova_journal_notes") renderList();
  };
  const onJournal = () => renderList();
  window.addEventListener("storage", onStorage);
  window.addEventListener(JOURNAL_EVENT, onJournal);
  window.addEventListener(PAPER_EVENT, onJournal);

  renderAddForm();
  renderList();

  return {
    onOpen: () => renderList(),
    destroy: () => {
      disposed = true;
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(JOURNAL_EVENT, onJournal);
      window.removeEventListener(PAPER_EVENT, onJournal);
    },
  };
}
