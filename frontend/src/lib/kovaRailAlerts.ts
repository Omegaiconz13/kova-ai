/**
 * Alerts rail panel: active / triggered / paused / log tabs, price and
 * indicator (EMA 9/21 cross, RSI) alerts persisted in localStorage, and a
 * toast + log entry when an alert triggers.
 */

import type { WidgetContext, SidePanelHeader } from "@luxalgo/vela/plugin";
import { takePendingAlertPrice } from "@/lib/velaKova";
import {
  bareSymbol,
  el,
  ema,
  fetchCloses,
  formatPrice,
  loadQuotes,
  rsi,
  seedQuoteCache,
  timeAgo,
  type Quote,
} from "@/lib/velaKovaMarket";

const ALERTS_KEY = "kova_vela_price_alerts";
const ALERT_LOG_KEY = "kova_vela_alert_log";

type PriceCondition = "crossing" | "above" | "below";
type IndicatorCondition = "ema-cross" | "rsi";
type AlertRow = {
  id: string;
  symbol: string;
  kind: "price" | "indicator";
  condition: PriceCondition | IndicatorCondition;
  price?: number;
  period?: number;
  expiresAt?: number;
  triggered: boolean;
  paused: boolean;
  createdAt: number;
  triggeredAt?: number;
};
type AlertLogEntry = { id: string; time: number; message: string; level: "info" | "success" };

type TabId = "active" | "triggered" | "paused" | "log";

function readActive(ctx: WidgetContext): string {
  try {
    return bareSymbol(ctx.symbol);
  } catch {
    return "";
  }
}

function readAlerts(): AlertRow[] {
  try {
    const raw = window.localStorage.getItem(ALERTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const rows: AlertRow[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const row = entry as Record<string, unknown>;
      if (typeof row.id !== "string" || typeof row.symbol !== "string") continue;
      const kind: "price" | "indicator" = row.kind === "indicator" || row.condition === "ema-cross" || row.condition === "rsi" ? "indicator" : "price";
      const condition =
        kind === "indicator"
          ? row.condition === "rsi"
            ? "rsi"
            : "ema-cross"
          : row.condition === "crossing"
            ? "crossing"
            : row.condition === "below"
              ? "below"
              : "above";
      const price = Number(row.price);
      if (kind === "price" && !(price > 0)) continue;
      rows.push({
        id: row.id,
        symbol: bareSymbol(row.symbol),
        kind,
        condition,
        ...(kind === "price" ? { price } : { period: Number(row.period) || 14 }),
        ...(typeof row.expiresAt === "number" ? { expiresAt: row.expiresAt } : {}),
        triggered: Boolean(row.triggered),
        paused: Boolean(row.paused),
        createdAt: Number(row.createdAt) || Date.now(),
        ...(typeof row.triggeredAt === "number" ? { triggeredAt: row.triggeredAt } : {}),
      });
    }
    return rows;
  } catch {
    return [];
  }
}

function writeAlerts(rows: AlertRow[]): void {
  try {
    window.localStorage.setItem(ALERTS_KEY, JSON.stringify(rows));
  } catch {
    /* storage blocked: session list still works */
  }
}

function readLog(): AlertLogEntry[] {
  try {
    const raw = window.localStorage.getItem(ALERT_LOG_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is AlertLogEntry =>
        Boolean(entry) &&
        typeof entry === "object" &&
        typeof (entry as AlertLogEntry).id === "string" &&
        typeof (entry as AlertLogEntry).message === "string",
    );
  } catch {
    return [];
  }
}

function writeLog(rows: AlertLogEntry[]): void {
  try {
    window.localStorage.setItem(ALERT_LOG_KEY, JSON.stringify(rows.slice(0, 80)));
  } catch {
    /* storage blocked */
  }
}

function describeAlert(alert: AlertRow): string {
  if (alert.kind === "indicator") {
    if (alert.condition === "rsi") return `${alert.symbol} RSI ${alert.period ?? 14} crossing 70 / 30`;
    return `${alert.symbol} EMA 9 / 21 cross`;
  }
  return `${alert.symbol} ${alert.condition} ${formatPrice(alert.price)}`;
}

const EXPIRY_MS: Record<string, number> = {
  none: 0,
  "1h": 60 * 60_000,
  "24h": 24 * 60 * 60_000,
  "7d": 7 * 24 * 60 * 60_000,
};

export function mountAlerts(ctx: WidgetContext, body: HTMLElement, header: SidePanelHeader) {
  const root = el("div", "kova-panel kova-alerts");
  body.replaceChildren(root);

  let alerts = readAlerts();
  let log = readLog();
  let tab: TabId = "active";
  let search = "";
  let showForm = false;
  let formKind: "price" | "indicator" = "price";
  let prefilledPrice: number | null = takePendingAlertPrice();
  if (prefilledPrice != null) {
    showForm = true;
    formKind = "price";
  }
  let lastPrices = new Map<string, number>();
  let lastCloses = new Map<string, number[]>();
  let started = false;
  let disposed = false;
  let busy = false;
  let timer: number | null = null;
  let chartOff: (() => void) | null = null;

  // Header: active count + New alert (shell supplies title, maximize and close).
  const countBadge = el("span", "kova-hdr-badge");
  const newBtn = el("button", "kova-btn kova-btn-accent kova-hdr-new", "+ New alert");
  newBtn.type = "button";
  newBtn.addEventListener("click", () => {
    showForm = !showForm;
    renderForm();
  });
  header.slot.replaceChildren(countBadge, newBtn);

  const tabsRow = el("div", "kova-tabs kova-alert-tabs");
  const tabButtons = new Map<TabId, HTMLButtonElement>();
  for (const [id, label] of [
    ["active", "Active"],
    ["triggered", "Triggered"],
    ["paused", "Paused"],
    ["log", "Log"],
  ] as const) {
    const button = el("button", "kova-tab", label);
    button.type = "button";
    button.addEventListener("click", () => {
      tab = id;
      renderList();
    });
    tabButtons.set(id, button);
    tabsRow.appendChild(button);
  }

  const searchInput = el("input", "kova-input kova-alert-search");
  searchInput.type = "search";
  searchInput.placeholder = "Search alerts";
  searchInput.setAttribute("aria-label", "Search alerts");
  searchInput.addEventListener("input", () => {
    search = searchInput.value.trim().toLowerCase();
    renderList();
  });

  const formWrap = el("div", "kova-alert-form-wrap");
  const listWrap = el("div", "kova-alert-list");
  const note = el(
    "p",
    "kova-panel-note",
    "Alerts check live Binance prices and candles every 5 seconds while this panel is open. Triggered alerts toast and are logged.",
  );
  root.append(tabsRow, searchInput, formWrap, listWrap, note);

  const activeCount = () => alerts.filter((row) => !row.triggered && !row.paused).length;

  const renderForm = () => {
    formWrap.replaceChildren();
    formWrap.hidden = !showForm;
    if (!showForm) return;
    const form = el("form", "kova-alert-form");
    const kindTabs = el("div", "kova-tabs");
    for (const [id, label] of [
      ["price", "Price Alert"],
      ["indicator", "Indicator / Pine"],
    ] as const) {
      const button = el("button", "kova-tab", label);
      button.type = "button";
      button.setAttribute("aria-pressed", String(formKind === id));
      button.addEventListener("click", () => {
        formKind = id;
        renderForm();
      });
      kindTabs.appendChild(button);
    }

    const grid = el("div", "kova-form-grid");
    let readValues: () => Omit<AlertRow, "id" | "symbol" | "kind" | "triggered" | "paused" | "createdAt"> | null;

    if (formKind === "price") {
      const condition = el("select", "kova-input");
      condition.setAttribute("aria-label", "Alert condition");
      for (const [value, label] of [
        ["crossing", "Crossing"],
        ["above", "Above"],
        ["below", "Below"],
      ] as const) {
        const option = el("option", undefined, label);
        option.value = value;
        condition.appendChild(option);
      }
      const value = el("input", "kova-input");
      value.type = "number";
      value.min = "0";
      value.step = "any";
      value.placeholder = "Price";
      value.setAttribute("aria-label", "Alert price value");
      if (prefilledPrice != null) value.value = String(prefilledPrice);
      prefilledPrice = null;
      const expiry = el("select", "kova-input");
      expiry.setAttribute("aria-label", "Alert expiration");
      for (const [key, label] of [
        ["none", "No expiry"],
        ["1h", "1 hour"],
        ["24h", "24 hours"],
        ["7d", "7 days"],
      ] as const) {
        const option = el("option", undefined, label);
        option.value = key;
        expiry.appendChild(option);
      }
      const head = el("div", "kova-form-row");
      head.append(el("span", "kova-field-label", "Condition"), el("span", "kova-field-label", "Value"), el("span", "kova-field-label", "Expires"));
      const controls = el("div", "kova-form-row");
      controls.append(condition, value, expiry);
      grid.append(head, controls);
      readValues = () => {
        const price = Number(value.value);
        if (!(price > 0) || !Number.isFinite(price)) return null;
        const ms = EXPIRY_MS[expiry.value] ?? 0;
        return {
          condition: condition.value as PriceCondition,
          price,
          ...(ms ? { expiresAt: Date.now() + ms } : {}),
        };
      };
    } else {
      const indicator = el("select", "kova-input");
      indicator.setAttribute("aria-label", "Indicator alert type");
      for (const [value, label] of [
        ["ema-cross", "EMA Cross (9 / 21)"],
        ["rsi", "RSI (70 / 30)"],
      ] as const) {
        const option = el("option", undefined, label);
        option.value = value;
        indicator.appendChild(option);
      }
      const period = el("input", "kova-input");
      period.type = "number";
      period.min = "2";
      period.max = "200";
      period.value = "14";
      period.setAttribute("aria-label", "RSI period");
      const hint = el("span", "kova-panel-note", "Triggers when EMA 9 crosses EMA 21, or RSI leaves 30 / 70.");
      period.hidden = indicator.value !== "rsi";
      indicator.addEventListener("change", () => {
        period.hidden = indicator.value !== "rsi";
      });
      const controls = el("div", "kova-form-row kova-form-row-2");
      const fieldPeriod = el("label", "kova-field-inline");
      fieldPeriod.append(el("span", "kova-field-label", "Period"), period);
      controls.append(indicator, fieldPeriod);
      grid.append(controls, hint);
      readValues = () => ({
        condition: indicator.value as IndicatorCondition,
        period: Math.max(2, Math.min(200, Math.round(Number(period.value) || 14))),
      });
    }

    const errorEl = el("p", "kova-form-error");
    errorEl.hidden = true;
    const actions = el("div", "kova-form-actions");
    const submit = el("button", "kova-btn kova-btn-accent", "Create alert");
    submit.type = "submit";
    const cancel = el("button", "kova-btn", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", () => {
      showForm = false;
      renderForm();
    });
    actions.append(submit, cancel);

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const symbol = readActive(ctx) || "BTCUSDT";
      const values = readValues();
      if (!values) {
        errorEl.textContent = "Enter a valid value greater than zero.";
        errorEl.hidden = false;
        return;
      }
      alerts = [
        {
          id: crypto.randomUUID(),
          symbol,
          kind: formKind,
          triggered: false,
          paused: false,
          createdAt: Date.now(),
          ...values,
        } as AlertRow,
        ...alerts,
      ];
      writeAlerts(alerts);
      showForm = false;
      renderForm();
      renderList();
      void checkAlerts();
    });

    form.append(kindTabs, grid, errorEl, actions);
    formWrap.appendChild(form);
  };

  const trigger = (alert: AlertRow, detail: string) => {
    alert.triggered = true;
    alert.triggeredAt = Date.now();
    const message = `Alert triggered: ${describeAlert(alert)}${detail ? ` — ${detail}` : ""}`;
    log = [{ id: crypto.randomUUID(), time: Date.now(), message, level: "success" as const }, ...log].slice(0, 80);
    writeLog(log);
    try {
      ctx.toast(message, "success");
    } catch {
      /* toast optional */
    }
  };

  const renderList = () => {
    if (disposed) return;
    countBadge.textContent = `${activeCount()} active`;
    for (const [id, button] of tabButtons) button.setAttribute("aria-pressed", String(tab === id));
    tabButtons.get("active")!.textContent = `Active ${alerts.filter((row) => !row.triggered && !row.paused).length}`;
    tabButtons.get("triggered")!.textContent = `Triggered ${alerts.filter((row) => row.triggered).length}`;
    tabButtons.get("paused")!.textContent = `Paused ${alerts.filter((row) => !row.triggered && row.paused).length}`;
    searchInput.placeholder = "Search alerts";

    if (tab === "log") {
      const rows = log.filter((entry) => !search || entry.message.toLowerCase().includes(search));
      if (!rows.length) {
        listWrap.replaceChildren(el("p", "kova-panel-empty", "No alert activity logged yet."));
        return;
      }
      listWrap.replaceChildren(
        ...rows.map((entry) => {
          const row = el("div", "kova-log-row");
          const top = el("div", "kova-log-top");
          top.append(el("span", "kova-log-time", new Date(entry.time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })));
          const msg = el("span", "kova-log-msg", entry.message);
          row.append(top, msg);
          return row;
        }),
      );
      return;
    }

    let rows: AlertRow[];
    if (tab === "active") rows = alerts.filter((row) => !row.triggered && !row.paused);
    else if (tab === "triggered") rows = alerts.filter((row) => row.triggered);
    else rows = alerts.filter((row) => !row.triggered && row.paused);

    if (search) {
      rows = rows.filter((row) => `${describeAlert(row)} ${row.symbol}`.toLowerCase().includes(search));
    }
    rows = [...rows].sort((a, b) => (tab === "triggered" ? (b.triggeredAt ?? 0) - (a.triggeredAt ?? 0) : b.createdAt - a.createdAt));

    if (!rows.length) {
      const empty =
        tab === "active"
          ? "No active alerts. Use + New alert to watch a price or indicator."
          : tab === "triggered"
            ? "No triggered alerts yet."
            : "No paused alerts.";
      listWrap.replaceChildren(el("p", "kova-panel-empty", empty));
      return;
    }

    const nodes = rows.map((alert) => {
      const row = el("div", `kova-alert-row${alert.triggered ? " is-triggered" : ""}`);
      const main = el("div", "kova-alert-main");
      const title = el("span", "kova-alert-title", describeAlert(alert));
      const meta = el("span", "kova-alert-status");
      if (alert.triggered) {
        meta.textContent = `Triggered ${alert.triggeredAt ? timeAgo(alert.triggeredAt) : ""}`;
      } else if (alert.paused) {
        meta.textContent = "Paused";
      } else {
        meta.textContent = alert.expiresAt ? `Watching · expires ${new Date(alert.expiresAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}` : "Watching";
      }
      main.append(title, meta);

      const actions = el("div", "kova-alert-actions");
      const makeButton = (label: string, titleText: string, onClick: () => void, danger = false) => {
        const btn = el("button", `kova-mini-btn${danger ? " is-danger" : ""}`, label);
        btn.type = "button";
        btn.title = titleText;
        btn.setAttribute("aria-label", `${titleText} ${describeAlert(alert)}`);
        btn.addEventListener("click", onClick);
        return btn;
      };
      if (alert.triggered) {
        actions.append(
          makeButton("Re-arm", "Re-arm", () => {
            alert.triggered = false;
            alert.triggeredAt = undefined;
            lastPrices.delete(alert.id);
            writeAlerts(alerts);
            renderList();
            void checkAlerts();
          }),
          makeButton("×", "Delete", () => {
            alerts = alerts.filter((item) => item.id !== alert.id);
            writeAlerts(alerts);
            renderList();
          }, true),
        );
      } else if (alert.paused) {
        actions.append(
          makeButton("Resume", "Resume", () => {
            alert.paused = false;
            writeAlerts(alerts);
            renderList();
            void checkAlerts();
          }),
          makeButton("×", "Delete", () => {
            alerts = alerts.filter((item) => item.id !== alert.id);
            writeAlerts(alerts);
            renderList();
          }, true),
        );
      } else {
        actions.append(
          makeButton("Pause", "Pause", () => {
            alert.paused = true;
            writeAlerts(alerts);
            renderList();
          }),
          makeButton("×", "Delete", () => {
            alerts = alerts.filter((item) => item.id !== alert.id);
            writeAlerts(alerts);
            renderList();
          }, true),
        );
      }
      row.append(main, actions);
      return row;
    });
    listWrap.replaceChildren(...nodes);
  };

  const checkAlerts = async () => {
    if (disposed || busy) return;
    const live = alerts.filter((row) => !row.triggered && !row.paused);
    if (!live.length) return;
    busy = true;
    let changed = false;
    try {
      const symbols = Array.from(new Set(live.map((row) => row.symbol)));
      const quotes: Record<string, Quote> = await loadQuotes(symbols);
      seedQuoteCache(quotes);
      const closesBySymbol = new Map<string, number[]>();
      for (const alert of live) {
        const quote = quotes[alert.symbol];
        if (!quote || !quote.live || quote.source === "simulated") continue;
        if (alert.expiresAt && Date.now() > alert.expiresAt) {
          alert.paused = true;
          changed = true;
          continue;
        }
        if (alert.kind === "price" && alert.price != null) {
          const prev = lastPrices.get(alert.id);
          const current = quote.price;
          lastPrices.set(alert.id, current);
          let hit = false;
          if (alert.condition === "above") hit = current >= alert.price;
          else if (alert.condition === "below") hit = current <= alert.price;
          else if (prev != null) hit = (prev < alert.price && current >= alert.price) || (prev > alert.price && current <= alert.price);
          if (hit) {
            trigger(alert, `${formatPrice(current)}`);
            changed = true;
          }
        } else if (alert.kind === "indicator") {
          let closes = closesBySymbol.get(alert.symbol);
          if (!closes || closes.length < 3) {
            closes = await fetchCloses(alert.symbol);
            closesBySymbol.set(alert.symbol, closes);
            lastCloses.set(alert.symbol, closes);
          }
          if (closes.length < 3) continue;
          if (alert.condition === "ema-cross") {
            const fast = ema(closes, 9);
            const slow = ema(closes, 21);
            const last = closes.length - 1;
            const crossed =
              (fast[last - 1] <= slow[last - 1] && fast[last] > slow[last]) ||
              (fast[last - 1] >= slow[last - 1] && fast[last] < slow[last]);
            if (crossed) {
              trigger(alert, `EMA 9 ${fast[last] >= slow[last] ? "above" : "below"} EMA 21`);
              changed = true;
            }
          } else {
            const values = rsi(closes, alert.period ?? 14);
            const last = closes.length - 1;
            const prev = values[last - 1] ?? 50;
            const current = values[last] ?? 50;
            if ((prev < 70 && current >= 70) || (prev > 30 && current <= 30)) {
              trigger(alert, `RSI ${current.toFixed(1)}`);
              changed = true;
            }
          }
        }
      }
      if (changed) {
        writeAlerts(alerts);
        renderList();
      }
    } catch {
      /* keep watching on the next tick */
    } finally {
      busy = false;
    }
  };

  const start = () => {
    if (started) return;
    started = true;
    void checkAlerts();
    timer = window.setInterval(() => void checkAlerts(), 5000);
  };

  renderForm();
  renderList();

  return {
    onOpen: () => {
      const fromMenu = takePendingAlertPrice();
      if (fromMenu != null) {
        prefilledPrice = fromMenu;
        showForm = true;
        formKind = "price";
        renderForm();
      }
      activeCount();
      start();
      renderList();
    },
    onChart: () => {
      if (!chartOff) {
        try {
          chartOff = ctx.chart.on("market:changed", () => renderList());
        } catch {
          /* chart not ready */
        }
      }
      renderList();
    },
    destroy: () => {
      disposed = true;
      if (timer != null) window.clearInterval(timer);
      timer = null;
      chartOff?.();
      chartOff = null;
    },
  };
}
