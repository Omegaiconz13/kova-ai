/**
 * Order Panel rail panel: local paper-trading account summary, Buy/Sell ticket
 * with Market/Limit/Stop, quantity units + quick sizes, optional SL/TP,
 * Ask-before-placing / Kill-switch / Quick-bar toggles. Fills are written to
 * the shared Trade Journal and drawn as Entry/SL/TP horizontal lines.
 */

import type { WidgetContext } from "@luxalgo/vela/plugin";
import {
  PAPER_EVENT,
  QUOTE_MAX_AGE_MS,
  bareSymbol,
  computePaperStats,
  el,
  formatPrice,
  getCachedQuote,
  loadPaperAccount,
  loadQuote,
  money,
  placePaperOrder,
  resetPaperAccount,
  savePaperAccount,
  seedQuoteCache,
  signedMoney,
  type PaperAccount,
  type PaperOrderInput,
  type PaperSide,
  type Quote,
} from "@/lib/velaKovaMarket";

type OrderType = "market" | "limit" | "stop";
type QtyUnit = "lots" | "units" | "usd" | "equity" | "risk";

function readActive(ctx: WidgetContext): string {
  try {
    return bareSymbol(ctx.symbol);
  } catch {
    return "";
  }
}

function drawTradeLevels(
  ctx: WidgetContext,
  levels: { side: PaperSide; entry: number; sl?: number; tp?: number },
): void {
  try {
    const drawings = ctx.chart.drawings;
    const addLine = (price: number, label: string, color: string, dashed: boolean) => {
      drawings.add("hline", {
        anchors: [{ time: Date.now(), price }],
        style: { lineColor: color, lineWidth: 1, lineStyle: dashed ? "dashed" : "solid" },
        text: { value: label, color, size: "small", hAlign: "left", vAlign: "bottom", bold: true },
      } as unknown as Parameters<typeof drawings.add>[1]);
    };
    addLine(levels.entry, `Entry ${levels.side === "buy" ? "Long" : "Short"}`, "#38BDF8", false);
    if (levels.sl && levels.sl > 0) addLine(levels.sl, "SL", "#E50914", true);
    if (levels.tp && levels.tp > 0) addLine(levels.tp, "TP", "#22C55E", true);
  } catch {
    /* drawings are optional on a chart renderer without user drawings */
  }
}

export function mountOrderPanel(ctx: WidgetContext, body: HTMLElement) {
  const root = el("div", "kova-panel kova-order");
  body.replaceChildren(root);

  let active = readActive(ctx);
  let side: PaperSide = "buy";
  let orderType: OrderType = "market";
  let unit: QtyUnit = "lots";
  let account: PaperAccount = loadPaperAccount();
  const quotes: Record<string, Quote> = {};
  let pending: PaperOrderInput | null = null;
  let busy = false;
  let disposed = false;
  let started = false;
  let timer: number | null = null;
  let chartOff: (() => void) | null = null;

  // Account selector + summary.
  const acctTop = el("div", "kova-order-acct-top");
  const acctWrap = el("div", "kova-order-select-wrap");
  const accountBtn = el("button", "kova-select kova-order-account-btn", "Paper Trading ▾");
  accountBtn.type = "button";
  accountBtn.setAttribute("aria-label", "Select paper trading account");
  const accountMenu = el("div", "kova-menu kova-order-account-menu");
  accountMenu.hidden = true;
  const paperOption = el("button", "kova-menu-item is-selected", "Paper Trading (Local)");
  paperOption.type = "button";
  paperOption.addEventListener("click", () => {
    accountMenu.hidden = true;
  });
  const connectOption = el("a", "kova-menu-item", "+ Connect Broker");
  connectOption.href = "/paper-trading";
  connectOption.title = "Connect a broker account";
  connectOption.addEventListener("click", () => {
    accountMenu.hidden = true;
  });
  const backendOption = el("a", "kova-menu-item", "View Backend Paper Accounts");
  backendOption.href = "/paper-trading";
  backendOption.title = "View backend paper accounts";
  backendOption.addEventListener("click", () => {
    accountMenu.hidden = true;
  });
  const menuSep = el("div", "kova-menu-sep");
  const resetOption = el("button", "kova-menu-item is-danger", "Reset to $100,000.00");
  resetOption.type = "button";
  resetOption.addEventListener("click", () => {
    account = resetPaperAccount();
    accountMenu.hidden = true;
    pending = null;
    hideConfirm();
    setMsg("Paper account reset to $100,000.00.", "info");
    syncAccountUI();
    renderFills();
  });
  accountMenu.append(paperOption, connectOption, backendOption, menuSep, resetOption);
  accountBtn.addEventListener("click", () => {
    accountMenu.hidden = !accountMenu.hidden;
  });
  acctWrap.append(accountBtn, accountMenu);
  const utcTag = el("span", "kova-order-utc", "UTC");
  acctTop.append(acctWrap, utcTag);

  const statsGrid = el("div", "kova-order-stats");
  const statValues = new Map<string, HTMLElement>();
  for (const label of ["Balance", "Equity", "Open P&L", "Today (UTC)"]) {
    const cell = el("div", "kova-order-stat");
    cell.append(el("span", "kova-order-stat-label", label));
    const value = el("span", "kova-order-stat-value", label === "Today (UTC)" ? "$0.00" : "$—");
    statValues.set(label, value);
    cell.appendChild(value);
    statsGrid.appendChild(cell);
  }
  const acctBox = el("section", "kova-order-acct");
  acctBox.append(acctTop, statsGrid);

  // Side selector.
  const sideRow = el("div", "kova-order-side", );
  sideRow.setAttribute("role", "group");
  sideRow.setAttribute("aria-label", "Order side");
  const sellBtn = el("button", "kova-side-btn is-sell", "Sell");
  sellBtn.type = "button";
  const buyBtn = el("button", "kova-side-btn is-buy", "Buy");
  buyBtn.type = "button";
  sellBtn.addEventListener("click", () => {
    side = "sell";
    clearPending();
    updateControls();
  });
  buyBtn.addEventListener("click", () => {
    side = "buy";
    clearPending();
    updateControls();
  });
  sideRow.append(sellBtn, buyBtn);

  // Order type tabs.
  const typeTabs = el("div", "kova-tabs kova-order-types");
  const typeButtons = new Map<OrderType, HTMLButtonElement>();
  for (const [id, label] of [
    ["market", "Market"],
    ["limit", "Limit"],
    ["stop", "Stop"],
  ] as const) {
    const button = el("button", "kova-tab", label);
    button.type = "button";
    if (id !== "market") {
      button.disabled = true;
      button.title = "Limit and stop paper orders are not supported yet";
    }
    button.addEventListener("click", () => {
      orderType = id;
      clearPending();
      updateControls();
    });
    typeButtons.set(id, button);
    typeTabs.appendChild(button);
  }

  const priceField = el("label", "kova-field");
  priceField.append(el("span", "kova-field-label", "Limit / Stop price"));
  const priceInput = el("input", "kova-input");
  priceInput.type = "number";
  priceInput.min = "0";
  priceInput.step = "any";
  priceInput.placeholder = "0.00";
  priceInput.setAttribute("aria-label", "Order price");
  priceField.appendChild(priceInput);

  const qtyField = el("div", "kova-field kova-qty-field");
  const qtyHead = el("div", "kova-qty-head");
  qtyHead.append(el("span", "kova-field-label", "Quantity"));
  const qtyInput = el("input", "kova-input kova-qty-input");
  qtyInput.type = "number";
  qtyInput.min = "0";
  qtyInput.step = "any";
  qtyInput.value = "0.1";
  qtyInput.setAttribute("aria-label", "Order quantity");
  const unitPills = el("div", "kova-unit-pills");
  unitPills.setAttribute("role", "group");
  unitPills.setAttribute("aria-label", "Quantity unit");
  const unitButtons = new Map<QtyUnit, HTMLButtonElement>();
  for (const [value, label] of [
    ["lots", "Lots"],
    ["units", "Units"],
    ["usd", "USD"],
    ["equity", "% Equity"],
    ["risk", "Risk"],
  ] as const) {
    const pill = el("button", "kova-unit-pill", label);
    pill.type = "button";
    pill.dataset.unit = value;
    pill.setAttribute("aria-pressed", String(unit === value));
    pill.addEventListener("click", () => {
      unit = value;
      for (const [id, button] of unitButtons) button.setAttribute("aria-pressed", String(id === unit));
      clearPending();
      updateSubmit();
    });
    unitButtons.set(value, pill);
    unitPills.appendChild(pill);
  }
  qtyField.append(qtyHead, qtyInput, unitPills);

  const quickRow = el("div", "kova-quick-row");
  quickRow.append(el("span", "kova-field-label", "Quick size"));
  const quickWrap = el("div", "kova-quick-btns");
  for (const size of ["0.01", "0.1", "0.5", "1"]) {
    const button = el("button", "kova-quick-btn", size);
    button.type = "button";
    button.setAttribute("aria-label", `Set quantity ${size}`);
    button.addEventListener("click", () => {
      qtyInput.value = size;
      clearPending();
      updateSubmit();
    });
    quickWrap.appendChild(button);
  }
  quickRow.appendChild(quickWrap);

  const bracketGrid = el("div", "kova-bracket-grid");
  const slField = el("div", "kova-field");
  const slHead = el("div", "kova-bracket-head");
  slHead.append(el("span", "kova-field-label", "Stop Loss (price)"));
  const slHelpers = el("div", "kova-bracket-helpers");
  const slInput = el("input", "kova-input");
  slInput.type = "number";
  slInput.min = "0";
  slInput.step = "any";
  slInput.placeholder = "Optional";
  slInput.setAttribute("aria-label", "Stop loss price");
  for (const pct of [1, 2]) {
    const helper = el("button", "kova-pct-btn", `Use ${pct}%`);
    helper.type = "button";
    helper.title = `Set stop loss ${pct}% ${side === "buy" ? "below" : "above"} price`;
    helper.setAttribute("aria-label", `Use ${pct}% for stop loss`);
    helper.addEventListener("click", () => void applyBracketPrice("sl", pct));
    slHelpers.appendChild(helper);
  }
  slHead.appendChild(slHelpers);
  slField.append(slHead, slInput);

  const tpField = el("div", "kova-field");
  const tpHead = el("div", "kova-bracket-head");
  tpHead.append(el("span", "kova-field-label", "Take Profit (price)"));
  const tpHelpers = el("div", "kova-bracket-helpers");
  const tpInput = el("input", "kova-input");
  tpInput.type = "number";
  tpInput.min = "0";
  tpInput.step = "any";
  tpInput.placeholder = "Optional";
  tpInput.setAttribute("aria-label", "Take profit price");
  for (const pct of [1, 2]) {
    const helper = el("button", "kova-pct-btn", `Use ${pct}%`);
    helper.type = "button";
    helper.title = `Set take profit ${pct}% ${side === "buy" ? "above" : "below"} price`;
    helper.setAttribute("aria-label", `Use ${pct}% for take profit`);
    helper.addEventListener("click", () => void applyBracketPrice("tp", pct));
    tpHelpers.appendChild(helper);
  }
  tpHead.appendChild(tpHelpers);
  tpField.append(tpHead, tpInput);
  bracketGrid.append(slField, tpField);

  const msgEl = el("p", "kova-order-msg");
  msgEl.setAttribute("role", "status");
  msgEl.hidden = true;

  const confirmRow = el("div", "kova-order-confirm");
  confirmRow.hidden = true;
  const confirmText = el("span", "kova-order-confirm-text");
  const confirmActions = el("div", "kova-form-actions");
  const confirmGo = el("button", "kova-btn kova-btn-accent", "Confirm");
  confirmGo.type = "button";
  const confirmCancel = el("button", "kova-btn", "Cancel");
  confirmCancel.type = "button";
  confirmCancel.addEventListener("click", () => {
    pending = null;
    hideConfirm();
    setMsg("Order cancelled.", "info");
  });
  confirmGo.addEventListener("click", () => {
    if (!pending) return;
    const data = pending;
    pending = null;
    hideConfirm();
    void executeOrder(data);
  });
  confirmActions.append(confirmGo, confirmCancel);
  confirmRow.append(confirmText, confirmActions);

  const submitBtn = el("button", "kova-order-submit", "Buy 0.1 BTCUSDT at market");
  submitBtn.type = "submit";

  const toggles = el("div", "kova-order-toggles");
  const makeToggle = (label: string) => {
    const wrap = el("label", "kova-toggle");
    const input = el("input");
    input.type = "checkbox";
    input.className = "kova-toggle-input";
    const track = el("span", "kova-toggle-track");
    const text = el("span", "kova-toggle-label", label);
    wrap.append(input, track, text);
    toggles.appendChild(wrap);
    return input;
  };
  const askToggle = makeToggle("Ask before placing");
  const killToggle = makeToggle("Kill switch");
  const quickToggle = makeToggle("Quick trade bar");

  const form = el("form", "kova-order-form");
  form.append(sideRow, typeTabs, priceField, qtyField, quickRow, bracketGrid, confirmRow, msgEl, submitBtn, toggles);
  form.noValidate = true;

  const fillsTitle = el("p", "kova-panel-section-title", "Recent fills");
  const fillsWrap = el("div", "kova-order-fills");
  root.append(acctBox, form, fillsTitle, fillsWrap);

  const hideConfirm = () => {
    confirmRow.hidden = true;
  };
  const clearPending = () => {
    if (!pending) return;
    pending = null;
    hideConfirm();
  };
  const setMsg = (text: string, kind: "info" | "success" | "error" = "info") => {
    msgEl.textContent = text;
    msgEl.className = `kova-order-msg is-${kind}`;
    msgEl.hidden = !text;
  };

  const applyBracketPrice = async (kind: "sl" | "tp", pct: number) => {
    const symbol = readActive(ctx) || "BTCUSDT";
    let reference = Number(orderType !== "market" ? priceInput.value : "");
    if (!(reference > 0) || !Number.isFinite(reference)) {
      reference = (quotes[symbol] ?? getCachedQuote(symbol))?.price ?? 0;
    }
    if (!(reference > 0) || !Number.isFinite(reference)) {
      try {
        const quote = await loadQuote(symbol);
        quotes[symbol] = quote;
        seedQuoteCache([quote]);
        reference = quote.price;
        assetUpdate();
      } catch {
        setMsg("Could not load a quote for the percentage helper.", "error");
        return;
      }
    }
    if (!(reference > 0) || !Number.isFinite(reference)) {
      setMsg("No price available for the percentage helper.", "error");
      return;
    }
    const direction = kind === "sl" ? (side === "buy" ? -1 : 1) : side === "buy" ? 1 : -1;
    const value = reference * (1 + (direction * pct) / 100);
    const decimals = Math.abs(value) >= 100 ? 2 : Math.abs(value) >= 1 ? 4 : 6;
    const input = kind === "sl" ? slInput : tpInput;
    input.value = String(Number(value.toFixed(decimals)));
    clearPending();
    updateSubmit();
  };

  const updateSubmit = () => {
    const symbol = readActive(ctx) || "BTCUSDT";
    const qty = qtyInput.value.trim() || "0";
    const verb = side === "buy" ? "Buy" : "Sell";
    const suffix = orderType === "market" ? "at market" : `at ${orderType}`;
    submitBtn.textContent = `${verb} ${qty} ${symbol} ${suffix}`;
    submitBtn.classList.toggle("is-buy", side === "buy");
    submitBtn.classList.toggle("is-sell", side === "sell");
    submitBtn.disabled = Boolean(account.killSwitch) || busy;
    if (account.killSwitch) {
      submitBtn.textContent = "Kill switch on — ordering disabled";
    }
  };

  const updateControls = () => {
    sellBtn.setAttribute("aria-pressed", String(side === "sell"));
    buyBtn.setAttribute("aria-pressed", String(side === "buy"));
    for (const [id, button] of typeButtons) button.setAttribute("aria-pressed", String(orderType === id));
    priceField.hidden = orderType === "market";
    assetUpdate();
    updateSubmit();
  };

  const assetUpdate = () => {
    const symbol = readActive(ctx) || "";
    if (symbol) {
      const quote = quotes[symbol] ?? getCachedQuote(symbol);
      if (quote && !priceInput.value) priceInput.placeholder = formatPrice(quote.price);
    }
  };

  const syncAccountUI = () => {
    account = loadPaperAccount();
    const activeSymbol = readActive(ctx);
    const stats = computePaperStats(account, quotes);
    statValues.get("Balance")!.textContent = money.format(stats.balance);
    statValues.get("Equity")!.textContent = money.format(stats.equity);
    const openEl = statValues.get("Open P&L")!;
    openEl.textContent = signedMoney(stats.openPnl);
    openEl.classList.toggle("is-up", stats.openPnl > 0);
    openEl.classList.toggle("is-down", stats.openPnl < 0);
    const todayEl = statValues.get("Today (UTC)")!;
    todayEl.textContent = signedMoney(stats.today);
    todayEl.classList.toggle("is-up", stats.today > 0);
    todayEl.classList.toggle("is-down", stats.today < 0);
    askToggle.checked = account.askBefore;
    killToggle.checked = account.killSwitch;
    quickToggle.checked = account.quickBar;
    if (!activeSymbol) active = "";
    updateSubmit();
  };

  const renderFills = () => {
    account = loadPaperAccount();
    const fills = account.fills.slice(0, 4);
    if (!fills.length) {
      fillsWrap.replaceChildren(el("p", "kova-panel-empty", "No paper fills yet. Place a paper order to log one."));
      return;
    }
    fillsWrap.replaceChildren(
      ...fills.map((fill) => {
        const row = el("div", "kova-fill-row");
        const left = el("span", "kova-fill-main");
        left.append(
          el("span", `kova-fill-side ${fill.side === "buy" ? "is-up" : "is-down"}`, fill.side === "buy" ? "BUY" : "SELL"),
          el("span", "kova-fill-symbol", `${fill.qty} ${fill.symbol}`),
        );
        row.append(left, el("span", "kova-fill-price", `${formatPrice(fill.price)} · ${fill.orderType}`));
        return row;
      }),
    );
  };

  const readOrderForm = async (): Promise<{ ok: true; data: PaperOrderInput } | { ok: false; error: string }> => {
    account = loadPaperAccount();
    if (account.killSwitch) return { ok: false, error: "Kill switch is on — paper orders are blocked." };
    const symbol = readActive(ctx);
    if (!symbol) return { ok: false, error: "No active chart symbol." };
    const qtyRaw = Number(qtyInput.value);
    if (!(qtyRaw > 0) || !Number.isFinite(qtyRaw)) return { ok: false, error: "Quantity must be greater than zero." };

    const quote = await loadQuote(symbol);
    if (!quote.live || quote.source === "simulated") {
      return { ok: false, error: "Live quote unavailable — paper orders are blocked until a real price loads." };
    }
    if (Date.now() - quote.updatedAt > QUOTE_MAX_AGE_MS) {
      return { ok: false, error: "Quote is stale — paper orders are blocked until a fresh price loads." };
    }
    quotes[symbol] = quote;
    seedQuoteCache([quote]);
    let price = quote.price;
    if (orderType !== "market") {
      const typed = Number(priceInput.value);
      if (!(typed > 0) || !Number.isFinite(typed)) return { ok: false, error: `${orderType === "limit" ? "Limit" : "Stop"} price must be greater than zero.` };
      price = typed;
    }
    const sl = Number(slInput.value);
    const tp = Number(tpInput.value);
    let qty = qtyRaw;
    if (unit === "usd") qty = qtyRaw / price;
    else if (unit === "equity") {
      const stats = computePaperStats(account, quotes);
      qty = ((qtyRaw / 100) * stats.equity) / price;
    } else if (unit === "risk") {
      if (!(sl > 0) || !Number.isFinite(sl) || sl === price) {
        return { ok: false, error: "Set a stop loss to size the order by risk." };
      }
      const stats = computePaperStats(account, quotes);
      qty = ((qtyRaw / 100) * stats.equity) / Math.abs(price - sl);
    }
    if (!(qty > 0) || !Number.isFinite(qty)) return { ok: false, error: "Quantity is too small for this order." };
    const data: PaperOrderInput = {
      symbol,
      side,
      qty: Number(qty.toFixed(8)),
      orderType,
      price,
      ...(sl > 0 && Number.isFinite(sl) ? { sl } : {}),
      ...(tp > 0 && Number.isFinite(tp) ? { tp } : {}),
    };
    return { ok: true, data };
  };

  const executeOrder = async (data: PaperOrderInput) => {
    if (busy) return;
    busy = true;
    updateSubmit();
    try {
      const result = await placePaperOrder(data);
      if (!result.ok) {
        setMsg(result.error, "error");
        return;
      }
      drawTradeLevels(ctx, {
        side: data.side,
        entry: result.fill.price,
        sl: data.sl,
        tp: data.tp,
      });
      const notice = `Paper ${data.side === "buy" ? "Buy" : "Sell"} filled: ${result.fill.qty} ${result.fill.symbol} @ ${formatPrice(result.fill.price)} — logged to Journal`;
      setMsg(notice, "success");
      try {
        ctx.toast(notice, "success");
      } catch {
        /* toast optional */
      }
      account = result.account;
      const cached = quotes[data.symbol] ?? getCachedQuote(data.symbol);
      if (cached) {
        quotes[data.symbol] = { ...cached, price: result.fill.price };
        seedQuoteCache([quotes[data.symbol]]);
      }
      syncAccountUI();
      renderFills();
    } catch (error) {
      setMsg(error instanceof Error ? error.message : String(error), "error");
    } finally {
      busy = false;
      updateSubmit();
    }
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    clearPending();
    const prepared = await readOrderForm();
    if (!prepared.ok) {
      setMsg(prepared.error, "error");
      return;
    }
    if (account.askBefore) {
      pending = prepared.data;
      confirmText.textContent = `Confirm paper ${prepared.data.side === "buy" ? "Buy" : "Sell"} ${prepared.data.qty} ${prepared.data.symbol} at ${formatPrice(prepared.data.price)}?`;
      confirmRow.hidden = false;
      setMsg("", "info");
      return;
    }
    await executeOrder(prepared.data);
  });

  for (const input of [qtyInput, priceInput, slInput, tpInput]) {
    input.addEventListener("input", () => {
      clearPending();
      updateSubmit();
    });
  }
  askToggle.addEventListener("change", () => {
    account = { ...loadPaperAccount(), askBefore: askToggle.checked };
    savePaperAccount(account);
    clearPending();
  });
  killToggle.addEventListener("change", () => {
    account = { ...loadPaperAccount(), killSwitch: killToggle.checked };
    savePaperAccount(account);
    syncAccountUI();
    setMsg(killToggle.checked ? "Kill switch on — new paper orders are blocked." : "Kill switch off — paper orders enabled.", "info");
  });
  quickToggle.addEventListener("change", () => {
    account = { ...loadPaperAccount(), quickBar: quickToggle.checked };
    savePaperAccount(account);
    setMsg(quickToggle.checked ? "Quick trade bar shown on the chart." : "Quick trade bar hidden.", "info");
  });

  const refreshQuote = async () => {
    if (disposed) return;
    active = readActive(ctx) || "BTCUSDT";
    try {
      const quote = await loadQuote(active);
      if (disposed) return;
      quotes[active] = quote;
      seedQuoteCache([quote]);
      assetUpdate();
      syncAccountUI();
    } catch {
      /* keep last cached quote */
    }
  };

  const onPaperEvent = () => {
    syncAccountUI();
    renderFills();
  };
  window.addEventListener(PAPER_EVENT, onPaperEvent);

  const start = () => {
    if (started) return;
    started = true;
    void refreshQuote();
    timer = window.setInterval(() => void refreshQuote(), 5000);
  };

  updateControls();
  syncAccountUI();
  renderFills();

  return {
    onOpen: () => {
      active = readActive(ctx) || "BTCUSDT";
      syncAccountUI();
      renderFills();
      start();
      void refreshQuote();
    },
    onChart: () => {
      if (!chartOff) {
        try {
          chartOff = ctx.chart.on("market:changed", () => {
            active = readActive(ctx);
            priceInput.value = "";
            clearPending();
            updateControls();
            void refreshQuote();
          });
        } catch {
          /* chart not ready */
        }
      }
      active = readActive(ctx);
      updateControls();
    },
    destroy: () => {
      disposed = true;
      if (timer != null) window.clearInterval(timer);
      timer = null;
      chartOff?.();
      chartOff = null;
      window.removeEventListener(PAPER_EVENT, onPaperEvent);
    },
  };
}
