/**
 * Upgraded Watchlist rail panel: grouped crypto / stocks / forex / commodities
 * rows with live prices, inline sparklines, configurable columns and a bottom
 * symbol-detail card. The View menu mirrors the hosted Vela watchlist:
 * Display, Group by, Sort by and Columns, with the choices saved locally.
 */

import type { WidgetContext, SidePanelHeader } from "@luxalgo/vela/plugin";
import {
  DEFAULT_WATCHLIST,
  GROUP_LABELS,
  KOVA_MARKET_EVENT,
  KOVA_QUOTE_EVENT,
  SYMBOL_CATALOG,
  bareSymbol,
  catalogEntry,
  el,
  fallbackQuote,
  formatCompact,
  formatPct,
  formatPrice,
  getCachedQuote,
  loadQuotes,
  readWatchlist,
  seedQuoteCache,
  sourceLabelFor,
  symbolMeta,
  writeWatchlist,
  type MarketGroup,
  type Quote,
} from "@/lib/velaKovaMarket";
import { symbolIconUrl } from "@/lib/velaKovaIcons";

type FilterTab = "all" | "gainers" | "losers";
type DisplayMode = "prices" | "financials";
type GroupByMode = "asset" | "none";
type SortKey = "manual" | "symbol" | "price" | "change" | "pct" | "volume";
type ColumnsState = {
  chart: boolean;
  price: boolean;
  change: boolean;
  pct: boolean;
  volume: boolean;
};
type WatchlistPrefs = {
  display: DisplayMode;
  groupBy: GroupByMode;
  sortBy: SortKey;
  columns: ColumnsState;
  detailsOpen: boolean;
};
type Visibility = {
  showSpark: boolean;
  showPrice: boolean;
  showAbs: boolean;
  showPct: boolean;
  showVol: boolean;
  showRange: boolean;
};

const PREFS_KEY = "kova_vela_watchlist_prefs_v1";
const DEFAULT_PREFS: WatchlistPrefs = {
  display: "prices",
  groupBy: "asset",
  sortBy: "manual",
  columns: { chart: true, price: true, change: true, pct: true, volume: true },
  detailsOpen: true,
};

function loadPrefs(): WatchlistPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS, columns: { ...DEFAULT_PREFS.columns } };
    const parsed = JSON.parse(raw) as Partial<WatchlistPrefs> | null;
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_PREFS, columns: { ...DEFAULT_PREFS.columns } };
    const columns = (parsed.columns ?? {}) as Partial<ColumnsState>;
    return {
      display: parsed.display === "financials" ? "financials" : "prices",
      groupBy: parsed.groupBy === "none" ? "none" : "asset",
      sortBy:
        parsed.sortBy === "symbol" ||
        parsed.sortBy === "price" ||
        parsed.sortBy === "change" ||
        parsed.sortBy === "pct" ||
        parsed.sortBy === "volume"
          ? parsed.sortBy
          : "manual",
      columns: {
        chart: columns.chart !== false,
        price: columns.price !== false,
        change: columns.change !== false,
        pct: columns.pct !== false,
        volume: columns.volume !== false,
      },
      detailsOpen: parsed.detailsOpen !== false,
    };
  } catch {
    return { ...DEFAULT_PREFS, columns: { ...DEFAULT_PREFS.columns } };
  }
}

function savePrefs(prefs: WatchlistPrefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* storage blocked */
  }
}

function sparklineSvg(values: number[], up: boolean): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 64 22");
  svg.setAttribute("class", "kova-wl-spark");
  svg.setAttribute("aria-hidden", "true");
  const points = values.length >= 2 ? values : [1, 1];
  const min = Math.min(...points);
  const max = Math.max(...points);
  const range = max - min || 1;
  const coords = points
    .map((value, index) => {
      const x = (index / (points.length - 1)) * 62 + 1;
      const y = 20 - ((value - min) / range) * 17;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
  line.setAttribute("points", coords);
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", up ? "#22C55E" : "#E50914");
  line.setAttribute("stroke-width", "1.4");
  line.setAttribute("stroke-linejoin", "round");
  line.setAttribute("stroke-linecap", "round");
  svg.appendChild(line);
  return svg;
}

function radialGauge(quote: Quote, live = true): HTMLElement {
  const range = quote.high - quote.low;
  const pos = live && range > 0 ? Math.min(1, Math.max(0, (quote.price - quote.low) / range)) : 0.5;
  const radius = 26;
  const circumference = 2 * Math.PI * radius;
  const dash = live ? circumference * pos : 0;
  const wrap = el("div", "kova-gauge");
  wrap.innerHTML = `
    <svg viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="32" cy="32" r="${radius}" fill="none" stroke="#232329" stroke-width="5" />
      <circle cx="32" cy="32" r="${radius}" fill="none" stroke="#38BDF8" stroke-width="5"
        stroke-linecap="round" stroke-dasharray="${dash.toFixed(2)} ${circumference.toFixed(2)}"
        transform="rotate(-90 32 32)" />
    </svg>
    <span>${live ? `${Math.round(pos * 100)}%` : "—"}</span>`;
  return wrap;
}

type MarketClose = { timeZone: string; hour: number; minute: number };

const US_MARKET_CLOSE: Partial<Record<MarketGroup, MarketClose>> = {
  stocks: { timeZone: "America/New_York", hour: 16, minute: 0 },
  commodities: { timeZone: "America/New_York", hour: 17, minute: 0 },
};

const EXCHANGE_CLOSE_BY_SUFFIX: Array<{ suffix: string; close: MarketClose }> = [
  { suffix: ".HK", close: { timeZone: "Asia/Hong_Kong", hour: 16, minute: 0 } },
  { suffix: ".NS", close: { timeZone: "Asia/Kolkata", hour: 15, minute: 30 } },
  { suffix: ".BO", close: { timeZone: "Asia/Kolkata", hour: 15, minute: 30 } },
  { suffix: ".T", close: { timeZone: "Asia/Tokyo", hour: 15, minute: 0 } },
  { suffix: ".SH", close: { timeZone: "Asia/Shanghai", hour: 15, minute: 0 } },
  { suffix: ".SS", close: { timeZone: "Asia/Shanghai", hour: 15, minute: 0 } },
  { suffix: ".SZ", close: { timeZone: "Asia/Shanghai", hour: 15, minute: 0 } },
  { suffix: ".KS", close: { timeZone: "Asia/Seoul", hour: 15, minute: 30 } },
  { suffix: ".KQ", close: { timeZone: "Asia/Seoul", hour: 15, minute: 30 } },
  { suffix: ".AX", close: { timeZone: "Australia/Sydney", hour: 16, minute: 0 } },
  { suffix: ".TO", close: { timeZone: "America/Toronto", hour: 16, minute: 0 } },
  { suffix: ".L", close: { timeZone: "Europe/London", hour: 16, minute: 30 } },
  { suffix: ".DE", close: { timeZone: "Europe/Berlin", hour: 17, minute: 30 } },
  { suffix: ".F", close: { timeZone: "Europe/Berlin", hour: 17, minute: 30 } },
  { suffix: ".PA", close: { timeZone: "Europe/Paris", hour: 17, minute: 30 } },
  { suffix: ".AS", close: { timeZone: "Europe/Amsterdam", hour: 17, minute: 30 } },
  { suffix: ".SW", close: { timeZone: "Europe/Zurich", hour: 17, minute: 30 } },
];

function marketCloseFor(symbol: string): MarketClose | null {
  const bare = symbol.trim().toUpperCase();
  if (!bare) return null;
  const bySuffix = EXCHANGE_CLOSE_BY_SUFFIX.find((entry) => bare.endsWith(entry.suffix));
  if (bySuffix) return bySuffix.close;
  if (bare.endsWith("=F")) return US_MARKET_CLOSE.commodities ?? null;
  return US_MARKET_CLOSE[symbolMeta(bare).group] ?? null;
}

function zonedParts(date: Date, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = formatter.formatToParts(date);
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return {
    year: pick("year"),
    month: pick("month"),
    day: pick("day"),
    hour: pick("hour") % 24,
    minute: pick("minute"),
    second: pick("second"),
  };
}

function timeZoneOffsetMs(date: Date, timeZone: string): number {
  const parts = zonedParts(date, timeZone);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

function nextMarketClose(now: Date, close: MarketClose): number {
  const parts = zonedParts(now, close.timeZone);
  for (let offset = 0; offset < 8; offset += 1) {
    const weekday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + offset)).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const wall = Date.UTC(parts.year, parts.month - 1, parts.day + offset, close.hour, close.minute, 0);
    let candidate = wall - timeZoneOffsetMs(new Date(wall), close.timeZone);
    candidate = wall - timeZoneOffsetMs(new Date(candidate), close.timeZone);
    if (candidate > now.getTime()) return candidate;
  }
  return now.getTime();
}

function timeZoneLabel(date: Date, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }).formatToParts(date);
    return parts.find((part) => part.type === "timeZoneName")?.value ?? timeZone;
  } catch {
    return timeZone;
  }
}

function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  return `${hours}h ${String(minutes).padStart(2, "0")}m`;
}

export function dailyCloseCountdown(symbol = "", now = new Date()): string {
  const close = marketCloseFor(symbol);
  if (close) {
    const target = nextMarketClose(now, close);
    return `${formatCountdown(target - now.getTime())} ${timeZoneLabel(new Date(target), close.timeZone)}`;
  }
  const nextMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return `${formatCountdown(nextMidnight - now.getTime())} UTC`;
}

function readActive(ctx: WidgetContext): string {
  try {
    return bareSymbol(ctx.symbol);
  } catch {
    return "";
  }
}

export function mountWatchlist(ctx: WidgetContext, body: HTMLElement, header: SidePanelHeader) {
  const root = el("div", "kova-panel kova-wl");
  body.replaceChildren(root);

  let symbols = readWatchlist();
  if (!symbols.length) symbols = [...DEFAULT_WATCHLIST];
  const quotes: Record<string, Quote> = {};
  const prefs = loadPrefs();
  let filter: FilterTab = "all";
  let search = "";
  let active = readActive(ctx);
  const collapsed = new Set<MarketGroup>();
  let addOpen = false;
  let addQuery = "";
  let started = false;
  let disposed = false;
  let busy = false;
  let quotesLoaded = false;
  let quoteRenderQueued = false;
  let timer: number | null = null;
  let chartOff: (() => void) | null = null;
  let countdownTimer: number | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let panelWidth = 380;
  let lastVisKey = "";

  // Header: + Add symbol (the shell supplies title, maximize and close).
  const addBtn = el("button", "kova-hdr-btn", "+");
  addBtn.type = "button";
  addBtn.title = "Add symbol";
  addBtn.setAttribute("aria-label", "Add symbol to watchlist");
  header.slot.replaceChildren(addBtn);

  // Filter bar.
  const filterBar = el("div", "kova-wl-filters");
  const tabs = el("div", "kova-tabs");
  const tabButtons = new Map<FilterTab, HTMLButtonElement>();
  for (const [id, label] of [
    ["all", "All"],
    ["gainers", "Gainers"],
    ["losers", "Losers"],
  ] as const) {
    const button = el("button", "kova-tab", label);
    button.type = "button";
    button.addEventListener("click", () => {
      filter = id;
      renderList();
    });
    tabButtons.set(id, button);
    tabs.appendChild(button);
  }

  const viewWrap = el("div", "kova-wl-view");
  const viewBtn = el("button", "kova-select kova-wl-view-btn", "View ▾");
  viewBtn.type = "button";
  viewBtn.setAttribute("aria-label", "Watchlist view");
  viewBtn.setAttribute("aria-haspopup", "true");
  viewBtn.setAttribute("aria-expanded", "false");
  const viewPop = el("div", "kova-wl-view-pop");
  viewPop.hidden = true;
  const pressables: Array<{ el: HTMLButtonElement; isOn: () => boolean }> = [];
  const addChoice = (
    parent: HTMLElement,
    label: string,
    isOn: () => boolean,
    apply: () => void,
  ): HTMLButtonElement => {
    const button = el("button", "kova-wl-choice", label);
    button.type = "button";
    button.addEventListener("click", () => {
      apply();
      savePrefs(prefs);
      syncControls();
      renderList();
    });
    pressables.push({ el: button, isOn });
    parent.appendChild(button);
    return button;
  };
  const addSection = (title: string): HTMLElement => {
    const section = el("div", "kova-wl-pop-section");
    section.appendChild(el("span", "kova-section-title", title));
    viewPop.appendChild(section);
    return section;
  };
  const addChoiceRow = (parent: HTMLElement): HTMLElement => {
    const row = el("div", "kova-wl-pop-row");
    parent.appendChild(row);
    return row;
  };

  {
    const sec = addSection("Display");
    const row = addChoiceRow(sec);
    addChoice(row, "Prices", () => prefs.display === "prices", () => {
      prefs.display = "prices";
    });
    addChoice(row, "Financials", () => prefs.display === "financials", () => {
      prefs.display = "financials";
    });
  }
  {
    const sec = addSection("Group by");
    const row = addChoiceRow(sec);
    addChoice(row, "Asset class", () => prefs.groupBy === "asset", () => {
      prefs.groupBy = "asset";
    });
    addChoice(row, "None", () => prefs.groupBy === "none", () => {
      prefs.groupBy = "none";
    });
  }
  {
    const sec = addSection("Sort by");
    const row = addChoiceRow(sec);
    for (const [key, label] of [
      ["manual", "Manual"],
      ["symbol", "Symbol"],
      ["price", "Price"],
      ["change", "Change"],
      ["pct", "Change %"],
      ["volume", "Volume"],
    ] as const) {
      addChoice(row, label, () => prefs.sortBy === key, () => {
        prefs.sortBy = key;
      });
    }
  }
  {
    const sec = addSection("Columns");
    const row = addChoiceRow(sec);
    row.classList.add("kova-wl-pop-row-cols");
    for (const [key, label] of [
      ["chart", "1M chart"],
      ["price", "Price"],
      ["change", "Change"],
      ["pct", "Change %"],
      ["volume", "Volume"],
    ] as const) {
      addChoice(row, label, () => prefs.columns[key], () => {
        prefs.columns[key] = !prefs.columns[key];
      });
    }
  }
  viewPop.append(
    el("p", "kova-wl-pop-note", "1M chart and Volume appear when the panel has enough room."),
    el("p", "kova-wl-pop-note", "Financials view shows quote volume and range."),
  );
  const syncControls = () => {
    for (const item of pressables) item.el.setAttribute("aria-pressed", String(item.isOn()));
    viewBtn.setAttribute("aria-expanded", String(!viewPop.hidden));
  };
  viewBtn.addEventListener("click", () => {
    viewPop.hidden = !viewPop.hidden;
    syncControls();
  });
  const onDocPointer = (event: MouseEvent) => {
    if (viewPop.hidden) return;
    const target = event.target;
    if (target instanceof Node && !viewWrap.contains(target)) {
      viewPop.hidden = true;
      syncControls();
    }
  };
  document.addEventListener("mousedown", onDocPointer);
  viewWrap.append(viewBtn, viewPop);
  filterBar.append(tabs, viewWrap);

  const searchInput = el("input", "kova-input kova-wl-search");
  searchInput.type = "search";
  searchInput.placeholder = "Search symbol or name";
  searchInput.setAttribute("aria-label", "Search watchlist");
  searchInput.addEventListener("input", () => {
    search = searchInput.value.trim().toLowerCase();
    renderList();
  });

  // Add-symbol modal (inside the panel, toggled by header +).
  const addModal = el("div", "kova-wl-modal");
  addModal.hidden = true;
  const addHead = el("div", "kova-wl-modal-head");
  addHead.append(el("span", "kova-section-title", "Add symbol"));
  const addClose = el("button", "kova-icon-btn", "×");
  addClose.type = "button";
  addClose.setAttribute("aria-label", "Close add symbol");
  addClose.addEventListener("click", () => {
    addOpen = false;
    addModal.hidden = true;
    addBtn.setAttribute("aria-expanded", "false");
  });
  addHead.appendChild(addClose);
  const addInput = el("input", "kova-input kova-wl-add-input");
  addInput.type = "search";
  addInput.placeholder = "Search crypto, stocks, forex, commodities…";
  addInput.setAttribute("aria-label", "Search symbols to add");
  const addResults = el("div", "kova-wl-add-results");
  addModal.append(addHead, addInput, addResults);

  const toasts = el("p", "kova-panel-note kova-wl-status");
  toasts.hidden = true;

  const headWrap = el("div", "kova-wl-head");
  const listWrap = el("div", "kova-wl-list-wrap");
  const detailsWrap = el("div", "kova-wl-details-wrap");
  const countdownEl = el("span", "kova-wl-countdown-value", dailyCloseCountdown(active || symbols[0] || ""));
  root.append(filterBar, searchInput, addModal, headWrap, listWrap, detailsWrap, toasts);

  const showStatus = (text: string) => {
    toasts.textContent = text;
    toasts.hidden = !text;
  };

  const ensureQuote = (symbol: string): Quote => {
    const current = quotes[symbol];
    if (current && current.live && current.source !== "simulated") return current;
    const cached = getCachedQuote(symbol);
    if (cached && cached.live && cached.source !== "simulated") {
      quotes[symbol] = cached;
      return cached;
    }
    if (current) return current;
    const fallback = fallbackQuote(symbol);
    quotes[symbol] = fallback;
    return fallback;
  };

  const applyQuotes = (loaded: Record<string, Quote>) => {
    seedQuoteCache(loaded);
    for (const [symbol, quote] of Object.entries(loaded)) quotes[symbol] = quote;
  };

  const refreshQuotes = async (only?: string[]) => {
    if (disposed || busy) return;
    busy = true;
    try {
      const targets = only ?? symbols;
      const loaded = await loadQuotes(targets, {
        onUpdate: (partial) => {
          if (disposed) return;
          applyQuotes(partial);
          renderList();
          renderDetails();
        },
      });
      applyQuotes(loaded);
      if (disposed) return;
      quotesLoaded = true;
      renderList();
      renderDetails();
    } catch {
      if (!disposed) {
        quotesLoaded = true;
        showStatus("Live quotes are unavailable — showing cached values.");
        renderList();
        renderDetails();
      }
    } finally {
      busy = false;
    }
  };

  const renderAddResults = () => {
    const query = addQuery.trim().toLowerCase();
    const rows = SYMBOL_CATALOG.filter(
      (entry) =>
        !query ||
        entry.symbol.toLowerCase().includes(query) ||
        entry.name.toLowerCase().includes(query) ||
        entry.exchange.toLowerCase().includes(query),
    ).slice(0, 20);
    if (!rows.length) {
      addResults.replaceChildren(el("p", "kova-panel-empty", "No matching symbols."));
      return;
    }
    addResults.replaceChildren(
      ...rows.map((entry) => {
        const inList = symbols.includes(entry.symbol);
        const row = el("button", `kova-wl-add-row${inList ? " is-added" : ""}`);
        row.type = "button";
        row.dataset.symbol = entry.symbol;
        const main = el("span", "kova-wl-add-main");
        main.append(el("span", "kova-wl-add-symbol", entry.symbol), el("span", "kova-wl-add-name", `${entry.name} · ${entry.exchange}`));
        row.append(main, el("span", "kova-wl-add-mark", inList ? "Added" : "+ Add"));
        row.addEventListener("click", () => {
          if (symbols.includes(entry.symbol)) return;
          symbols = [entry.symbol, ...symbols];
          writeWatchlist(symbols);
          showStatus(`Added ${entry.symbol} to the watchlist.`);
          renderAddResults();
          renderList();
          renderDetails();
          void refreshQuotes([entry.symbol]);
        });
        return row;
      }),
    );
  };

  const openAddModal = () => {
    addOpen = !addOpen;
    addModal.hidden = !addOpen;
    addBtn.setAttribute("aria-expanded", String(addOpen));
    addQuery = "";
    addInput.value = "";
    if (addOpen) {
      renderAddResults();
      window.setTimeout(() => addInput.focus(), 0);
    }
  };
  addBtn.setAttribute("aria-expanded", "false");
  addBtn.addEventListener("click", openAddModal);
  addInput.addEventListener("input", () => {
    addQuery = addInput.value;
    renderAddResults();
  });

  const removeSymbol = (symbol: string) => {
    symbols = symbols.filter((item) => item !== symbol);
    writeWatchlist(symbols);
    if (active === symbol) active = symbols[0] ?? "";
    showStatus(`Removed ${symbol} from the watchlist.`);
    renderList();
    renderDetails();
  };

  const visibility = (): Visibility => {
    if (prefs.display === "financials") {
      const anySelected = prefs.columns.chart || prefs.columns.change || prefs.columns.volume;
      return {
        showSpark: prefs.columns.chart && panelWidth >= 340,
        showPrice: false,
        showAbs: false,
        showPct: false,
        showVol: prefs.columns.volume || !anySelected,
        showRange: prefs.columns.change || !anySelected,
      };
    }
    const anyPrice = prefs.columns.price || prefs.columns.change || prefs.columns.pct;
    return {
      showSpark: prefs.columns.chart && panelWidth >= 340,
      showPrice: anyPrice ? prefs.columns.price || prefs.columns.change : true,
      showAbs: prefs.columns.change && panelWidth >= 340,
      showPct: anyPrice ? prefs.columns.pct || (!prefs.columns.price && !prefs.columns.change) : true,
      showVol: prefs.columns.volume && panelWidth >= 420,
      showRange: false,
    };
  };
  const visKey = (vis: Visibility) =>
    `${prefs.display}|${vis.showSpark}|${vis.showPrice}|${vis.showAbs}|${vis.showPct}|${vis.showVol}|${vis.showRange}`;

  const sortRows = (rows: string[]): string[] => {
    if (prefs.sortBy === "manual") return rows;
    const copy = [...rows];
    copy.sort((a, b) => {
      if (prefs.sortBy === "symbol") return a.localeCompare(b);
      const qa = ensureQuote(a);
      const qb = ensureQuote(b);
      const value = (quote: Quote): number => {
        if (prefs.sortBy === "price") return quote.price;
        if (prefs.sortBy === "change") return quote.price - quote.open;
        if (prefs.sortBy === "pct") return quote.pct;
        return quote.volume;
      };
      return value(qb) - value(qa);
    });
    return copy;
  };

  const renderHead = (vis: Visibility) => {
    if (!symbols.length) {
      headWrap.hidden = true;
      return;
    }
    headWrap.hidden = false;
    const parts: HTMLElement[] = [el("span", "kova-wl-head-badge", ""), el("span", "kova-wl-head-name", "")];
    if (vis.showSpark) parts.push(el("span", "kova-wl-head-chart", "1M"));
    if (prefs.display === "financials") {
      if (vis.showVol) parts.push(el("span", "kova-wl-head-vol", "Volume"));
      if (vis.showRange) parts.push(el("span", "kova-wl-head-range", "Range"));
    } else {
      if (vis.showPrice) parts.push(el("span", "kova-wl-head-price", "Last"));
      if (vis.showPct) parts.push(el("span", "kova-wl-head-pct", "Day %"));
      if (vis.showVol) parts.push(el("span", "kova-wl-head-vol", "Vol"));
    }
    headWrap.replaceChildren(...parts);
  };

  const symbolBadge = (symbol: string, meta: { group: MarketGroup }, extraClass = ""): HTMLElement => {
    const badge = el("span", `kova-wl-badge${extraClass ? ` ${extraClass}` : ""} is-${meta.group} has-icon`);
    const img = document.createElement("img");
    img.src = symbolIconUrl(symbol, meta.group);
    img.alt = "";
    img.draggable = false;
    img.decoding = "async";
    img.addEventListener(
      "error",
      () => {
        badge.classList.remove("has-icon");
        badge.textContent = symbol.slice(0, 1);
      },
      { once: true },
    );
    badge.appendChild(img);
    return badge;
  };

  const rowFor = (symbol: string, vis: Visibility): HTMLElement => {
    const quote = ensureQuote(symbol);
    const meta = catalogEntry(symbol) ?? symbolMeta(symbol);
    const live = quote.live && quote.source !== "simulated";
    const pending = !live && !quotesLoaded;
    const up = quote.pct >= 0;
    const wrap = el("div", "kova-wl-row-wrap");
    const row = el("button", `kova-wl-row${symbol === active ? " is-active" : ""}${pending ? " is-loading" : ""}`);
    row.type = "button";
    row.dataset.symbol = symbol;
    row.setAttribute("aria-pressed", String(symbol === active));
    row.setAttribute(
      "aria-label",
      `${symbol} ${meta.name}, ${live ? formatPrice(quote.price) : "—"}, ${live ? formatPct(quote.pct) : "—"}`,
    );

    const badge = symbolBadge(symbol, meta);
    const name = el("span", "kova-wl-name");
    const sourceLabel = quote.sourceLabel || sourceLabelFor(quote.source);
    const statusSuffix = live
      ? sourceLabel && !quote.exchange.toLowerCase().includes(sourceLabel.toLowerCase())
        ? ` · ${sourceLabel}`
        : ""
      : pending
        ? " · Loading…"
        : " · Unavailable";
    name.append(el("span", "kova-wl-symbol", symbol), el("span", "kova-wl-exchange", `${meta.exchange}${statusSuffix}`));
    row.append(badge, name);

    if (vis.showSpark) {
      const spark = el("span", "kova-wl-spark-wrap");
      if (live) spark.appendChild(sparklineSvg(quote.spark, up));
      row.appendChild(spark);
    }
    if (prefs.display === "financials") {
      if (vis.showVol) row.appendChild(el("span", "kova-wl-vol", live ? formatCompact(quote.volume) : "—"));
      if (vis.showRange) {
        const range = Math.max(0, quote.high - quote.low);
        row.appendChild(el("span", "kova-wl-range", live ? formatPrice(range) : "—"));
      }
    } else {
      if (vis.showPrice) {
        const priceCell = el("span", "kova-wl-price-cell");
        priceCell.appendChild(el("span", "kova-wl-price", live ? formatPrice(quote.price) : "—"));
        if (vis.showAbs) {
          const change = quote.price - quote.open;
          const changeText = live
            ? `${change > 0 ? "+" : change < 0 ? "−" : ""}${formatPrice(Math.abs(change))}`
            : "—";
          priceCell.appendChild(el("span", `kova-wl-abs ${change >= 0 ? "is-up" : "is-down"}`, changeText));
        }
        row.appendChild(priceCell);
      }
      if (vis.showPct) {
        row.appendChild(el("span", `kova-wl-pct ${up ? "is-up" : "is-down"}`, live ? formatPct(quote.pct) : "—"));
      }
      if (vis.showVol) row.appendChild(el("span", "kova-wl-vol", live ? formatCompact(quote.volume) : "—"));
    }

    row.addEventListener("click", () => {
      ctx.setSymbol(symbol);
      active = symbol;
      renderList();
      renderDetails();
      void refreshQuotes([symbol]);
    });

    const removeBtn = el("button", "kova-wl-remove", "×");
    removeBtn.type = "button";
    removeBtn.title = "Remove from watchlist";
    removeBtn.setAttribute("aria-label", `Remove ${symbol} from watchlist`);
    removeBtn.addEventListener("click", () => removeSymbol(symbol));
    wrap.append(row, removeBtn);
    return wrap;
  };

  const renderList = () => {
    if (disposed) return;
    const vis = visibility();
    lastVisKey = visKey(vis);
    for (const [id, button] of tabButtons) button.setAttribute("aria-pressed", String(filter === id));
    syncControls();
    renderHead(vis);
    if (!symbols.length) {
      listWrap.replaceChildren(el("p", "kova-panel-empty", "No symbols yet. Use + to add one."));
      return;
    }
    const filtered = symbols.filter((symbol) => {
      const quote = ensureQuote(symbol);
      const meta = catalogEntry(symbol) ?? symbolMeta(symbol);
      const live = quote.live && quote.source !== "simulated";
      if (filter === "gainers" && !(live && quote.pct > 0)) return false;
      if (filter === "losers" && !(live && quote.pct < 0)) return false;
      if (!search) return true;
      return (
        symbol.toLowerCase().includes(search) ||
        meta.name.toLowerCase().includes(search) ||
        meta.exchange.toLowerCase().includes(search)
      );
    });
    if (!filtered.length) {
      listWrap.replaceChildren(el("p", "kova-panel-empty", "No symbols match this view."));
      return;
    }
    if (prefs.groupBy === "none") {
      const rowsWrap = el("div", "kova-wl-rows");
      for (const symbol of sortRows(filtered)) rowsWrap.appendChild(rowFor(symbol, vis));
      listWrap.replaceChildren(rowsWrap);
      return;
    }
    const groups: HTMLElement[] = [];
    for (const group of ["crypto", "stocks", "forex", "commodities"] as const) {
      const rows = sortRows(filtered.filter((symbol) => symbolMeta(symbol).group === group));
      if (!rows.length) continue;
      const section = el("section", "kova-wl-group");
      section.dataset.group = group;
      const isCollapsed = collapsed.has(group);
      const head = el("button", "kova-wl-group-head");
      head.type = "button";
      head.setAttribute("aria-expanded", String(!isCollapsed));
      head.append(
        el("span", "kova-wl-group-label", GROUP_LABELS[group]),
        el("span", "kova-wl-group-count", String(rows.length)),
        el("span", "kova-wl-group-chevron", isCollapsed ? "▸" : "▾"),
      );
      head.addEventListener("click", () => {
        if (collapsed.has(group)) collapsed.delete(group);
        else collapsed.add(group);
        renderList();
      });
      section.appendChild(head);
      if (!isCollapsed) {
        const rowsWrap = el("div", "kova-wl-rows");
        for (const symbol of rows) rowsWrap.appendChild(rowFor(symbol, vis));
        section.appendChild(rowsWrap);
      }
      groups.push(section);
    }
    listWrap.replaceChildren(...groups);
  };

  const renderDetails = () => {
    if (disposed) return;
    if (!symbols.length) {
      detailsWrap.replaceChildren(el("p", "kova-panel-empty", "Add a symbol to see its details."));
      return;
    }
    const symbol = active || symbols[0];
    const quote = ensureQuote(symbol);
    const meta = catalogEntry(symbol) ?? symbolMeta(symbol);
    const live = quote.live && quote.source !== "simulated";
    const up = quote.pct >= 0;
    const card = el("section", "kova-wl-details");
    card.dataset.symbol = symbol;

    const head = el("div", "kova-wl-details-head");
    const nameWrap = el("div", "kova-wl-details-name");
    const symbolRow = el("div", "kova-wl-details-symbol-row");
    symbolRow.append(
      symbolBadge(symbol, meta, "kova-wl-details-badge"),
      el("span", "kova-wl-details-symbol", symbol),
    );
    nameWrap.append(symbolRow, el("span", "kova-wl-details-title", `${meta.name} · ${GROUP_LABELS[meta.group]}`));
    const priceWrap = el("div", "kova-wl-details-price");
    const change = quote.price - quote.open;
    const changeText = live
      ? `${change > 0 ? "+" : change < 0 ? "−" : ""}${formatPrice(Math.abs(change))} today`
      : "—";
    priceWrap.append(
      el("span", "kova-wl-details-last", live ? formatPrice(quote.price) : "—"),
      el(
        "span",
        `kova-wl-details-change ${up ? "is-up" : "is-down"}`,
        live ? `${formatPct(quote.pct)} · ${changeText}` : "—",
      ),
    );
    const detailsToggle = el("button", "kova-icon-btn kova-wl-details-toggle", prefs.detailsOpen ? "−" : "+");
    detailsToggle.type = "button";
    detailsToggle.setAttribute(
      "aria-label",
      prefs.detailsOpen ? "Minimize symbol details" : "Maximize symbol details",
    );
    detailsToggle.title = prefs.detailsOpen ? "Minimize symbol details" : "Maximize symbol details";
    detailsToggle.addEventListener("click", () => {
      prefs.detailsOpen = !prefs.detailsOpen;
      savePrefs(prefs);
      renderDetails();
    });
    head.append(nameWrap, priceWrap, detailsToggle);
    card.appendChild(head);

    if (prefs.detailsOpen) {
      const body = el("div", "kova-wl-details-body");
      body.append(radialGauge(quote, live));
      const stats = el("dl", "kova-wl-stats");
      const range = Math.max(0, quote.high - quote.low);
      for (const [label, value] of [
        ["Open", live ? formatPrice(quote.open) : "—"],
        ["High", live ? formatPrice(quote.high) : "—"],
        ["Low", live ? formatPrice(quote.low) : "—"],
        ["Range", live ? formatPrice(range) : "—"],
        ["Volume", live ? formatCompact(quote.volume) : "—"],
      ] as const) {
        const row = el("div", "kova-wl-stat");
        row.append(el("dt", undefined, label), el("dd", undefined, value));
        stats.appendChild(row);
      }
      body.appendChild(stats);
      card.appendChild(body);
      card.appendChild(el("p", "kova-wl-legend", "Open to now, on today's range"));

      const foot = el("div", "kova-wl-details-foot");
      const closeWrap = el("span", "kova-wl-countdown");
      countdownEl.textContent = dailyCloseCountdown(symbol);
      closeWrap.append(el("span", undefined, "Daily candle closes in "), countdownEl);
      const detailStatus = !live
        ? quotesLoaded
          ? "Unavailable"
          : "Loading…"
        : quote.sourceLabel || sourceLabelFor(quote.source) || "Live";
      const statusEl = el("span", `kova-wl-detail-status${live ? " is-live" : ""}`, detailStatus);
      foot.append(closeWrap, statusEl);
      card.appendChild(foot);
    }
    detailsWrap.replaceChildren(card);
  };

  const syncActiveSymbol = () => {
    const next = readActive(ctx);
    if (next === active) return;
    active = next;
    renderList();
    renderDetails();
    if (next) void refreshQuotes([next]);
  };
  window.addEventListener(KOVA_MARKET_EVENT, syncActiveSymbol);

  const onQuoteUpdated = () => {
    if (disposed || quoteRenderQueued) return;
    quoteRenderQueued = true;
    queueMicrotask(() => {
      quoteRenderQueued = false;
      if (disposed) return;
      renderList();
      renderDetails();
    });
  };
  window.addEventListener(KOVA_QUOTE_EVENT, onQuoteUpdated);

  const start = () => {
    if (started) return;
    started = true;
    void refreshQuotes();
    timer = window.setInterval(() => void refreshQuotes(), 15_000);
    countdownTimer = window.setInterval(() => {
      countdownEl.textContent = dailyCloseCountdown(active || symbols[0] || "");
    }, 1000);
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver((entries) => {
        if (disposed) return;
        const width = entries[0]?.contentRect.width ?? 0;
        if (width > 0) panelWidth = width;
        const nextKey = visKey(visibility());
        if (nextKey !== lastVisKey) renderList();
      });
      resizeObserver.observe(root);
    }
  };

  renderList();
  renderDetails();

  return {
    onOpen: () => {
      active = readActive(ctx);
      start();
      renderList();
      renderDetails();
    },
    onChart: () => {
      if (!chartOff) {
        try {
          chartOff = ctx.chart.on("market:changed", syncActiveSymbol);
        } catch {
          /* chart not ready */
        }
      }
      active = readActive(ctx);
      renderList();
      renderDetails();
    },
    destroy: () => {
      disposed = true;
      if (timer != null) window.clearInterval(timer);
      if (countdownTimer != null) window.clearInterval(countdownTimer);
      timer = null;
      countdownTimer = null;
      resizeObserver?.disconnect();
      resizeObserver = null;
      document.removeEventListener("mousedown", onDocPointer);
      window.removeEventListener(KOVA_MARKET_EVENT, syncActiveSymbol);
      window.removeEventListener(KOVA_QUOTE_EVENT, onQuoteUpdated);
      chartOff?.();
      chartOff = null;
    },
  };
}
