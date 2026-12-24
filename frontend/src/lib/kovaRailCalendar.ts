/**
 * Calendar rail panel backed by `/api/markets/feed/calendar` (Forex Factory
 * weekly economic calendar). Shows the current week's real events in the
 * user's local timezone with impact and currency filters, a Mon–Sun day strip
 * with per-day counts, and Actual / Forecast / Prior columns.
 */

import type { WidgetContext } from "@luxalgo/vela/plugin";
import { fetchJsonWithTimeout } from "@/lib/fetchTimeout";
import { el } from "@/lib/velaKovaMarket";

type CalendarEvent = {
  title: string;
  currency: string;
  date: string;
  impact: string;
  forecast: string;
  previous: string;
  actual: string;
};

type CalendarPayload = {
  ok?: boolean;
  week?: string;
  events?: CalendarEvent[];
  source?: string;
  sourceLabel?: string;
  error?: string;
};

type ImpactFilter = "all" | "High" | "Medium" | "Low";

const IMPACT_FILTERS: Array<[ImpactFilter, string]> = [
  ["all", "All"],
  ["High", "High"],
  ["Medium", "Medium"],
  ["Low", "Low"],
];

const CURRENCY_FLAGS: Record<string, string> = {
  USD: "🇺🇸", EUR: "🇪🇺", GBP: "🇬🇧", JPY: "🇯🇵", AUD: "🇦🇺", CAD: "🇨🇦",
  CHF: "🇨🇭", NZD: "🇳🇿", CNY: "🇨🇳", HKD: "🇭🇰", SGD: "🇸🇬", ZAR: "🇿🇦",
  MXN: "🇲🇽", INR: "🇮🇳", TRY: "🇹🇷", BRL: "🇧🇷", KRW: "🇰🇷", SEK: "🇸🇪",
  NOK: "🇳🇴", PLN: "🇵🇱", DKK: "🇩🇰", HUF: "🇭🇺", CZK: "🇨🇿", RON: "🇷🇴",
  BGN: "🇧🇬", ILS: "🇮🇱", THB: "🇹🇭", IDR: "🇮🇩", PHP: "🇵🇭", MYR: "🇲🇾",
  CLP: "🇨🇱", COP: "🇨🇴", PEN: "🇵🇪", SAR: "🇸🇦", AED: "🇦🇪", QAR: "🇶🇦",
  KWD: "🇰🇼", ARS: "🇦🇷", NGN: "🇳🇬", KES: "🇰🇪", EGP: "🇪🇬", PKR: "🇵🇰",
  TWD: "🇹🇼", CNH: "🇨🇳",
};

function startOfWeek(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  const day = copy.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diff);
  return copy;
}

function dayKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function normalizeImpact(value: string): "High" | "Medium" | "Low" {
  const text = String(value || "").toLowerCase();
  if (text.startsWith("high")) return "High";
  if (text.startsWith("med")) return "Medium";
  return "Low";
}

export function mountCalendar(_ctx: WidgetContext, body: HTMLElement) {
  const root = el("div", "kova-panel kova-cal");
  body.replaceChildren(root);

  let events: CalendarEvent[] = [];
  let sourceLabel = "Forex Factory";
  let loading = true;
  let errorText = "";
  let disposed = false;
  let impactFilter: ImpactFilter = "all";
  let currencyFilter = "all";
  let weekStart = startOfWeek(new Date());
  let selectedKey = dayKey(new Date());

  const monthRow = el("div", "kova-cal-month-row");
  const monthLabel = el("span", "kova-cal-month");
  const navWrap = el("div", "kova-cal-nav");
  const sourceTag = el("span", "kova-cal-source", "Forex Factory");
  const refreshBtn = el("button", "kova-hdr-btn", "↻");
  refreshBtn.type = "button";
  refreshBtn.title = "Refresh calendar";
  refreshBtn.setAttribute("aria-label", "Refresh calendar");
  refreshBtn.addEventListener("click", () => void load(true));
  navWrap.append(sourceTag, refreshBtn);
  monthRow.append(monthLabel, navWrap);

  const filtersRow = el("div", "kova-cal-filters");
  const chipsWrap = el("div", "kova-cal-chips");
  const chipButtons = new Map<ImpactFilter, HTMLButtonElement>();
  for (const [id, label] of IMPACT_FILTERS) {
    const chip = el("button", "kova-cal-chip", label);
    chip.type = "button";
    chip.dataset.impact = id;
    chip.addEventListener("click", () => {
      impactFilter = id;
      rebuildDayIndex();
      render();
    });
    chipButtons.set(id, chip);
    chipsWrap.appendChild(chip);
  }
  const currencySelect = el("select", "kova-select kova-cal-ccy-select");
  currencySelect.setAttribute("aria-label", "Filter calendar by currency");
  currencySelect.addEventListener("change", () => {
    currencyFilter = currencySelect.value;
    rebuildDayIndex();
    render();
  });
  filtersRow.append(chipsWrap, currencySelect);

  const strip = el("div", "kova-cal-strip");

  const countBar = el("div", "kova-cal-count-bar");
  const selectedLabel = el("span", "kova-cal-selected-date");
  const countLabel = el("span", "kova-cal-count");
  const todayBtn = el("button", "kova-btn kova-cal-today", "Today");
  todayBtn.type = "button";
  todayBtn.addEventListener("click", () => {
    weekStart = startOfWeek(new Date());
    selectedKey = dayKey(new Date());
    render();
  });
  countBar.append(selectedLabel, todayBtn, countLabel);

  const list = el("div", "kova-cal-list");
  const footer = el("p", "kova-cal-footer");
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

  root.append(monthRow, filtersRow, strip, countBar, list, footer);

  let eventsByDay = new Map<string, CalendarEvent[]>();

  const rebuildDayIndex = () => {
    const index = new Map<string, CalendarEvent[]>();
    for (const event of events) {
      if (impactFilter !== "all" && normalizeImpact(event.impact) !== impactFilter) continue;
      if (currencyFilter !== "all" && event.currency !== currencyFilter) continue;
      const when = new Date(event.date);
      if (!Number.isFinite(when.getTime())) continue;
      const key = dayKey(when);
      const bucket = index.get(key);
      if (bucket) bucket.push(event);
      else index.set(key, [event]);
    }
    for (const bucket of index.values()) {
      bucket.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    }
    eventsByDay = index;
  };

  const eventsForDay = (key: string) => eventsByDay.get(key) ?? [];

  const renderCurrencyOptions = () => {
    const codes = [...new Set(events.map((event) => event.currency).filter(Boolean))].sort();
    const signature = codes.join(",");
    if (currencySelect.dataset.options !== signature) {
      currencySelect.dataset.options = signature;
      const options = [el("option", undefined, "All currencies")];
      options[0].value = "all";
      for (const code of codes) {
        const option = el("option", undefined, `${CURRENCY_FLAGS[code] ?? "🌐"} ${code}`);
        option.value = code;
        options.push(option);
      }
      currencySelect.replaceChildren(...options);
    }
    currencySelect.value = currencyFilter;
  };

  const renderStrip = () => {
    const nodes: HTMLElement[] = [];
    for (let offset = 0; offset < 7; offset += 1) {
      const date = new Date(weekStart);
      date.setDate(weekStart.getDate() + offset);
      const key = dayKey(date);
      const count = eventsForDay(key).length;
      const button = el("button", "kova-cal-day");
      button.type = "button";
      button.dataset.offset = String(offset);
      button.setAttribute("aria-pressed", String(key === selectedKey));
      button.setAttribute("aria-label", date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }));
      const isToday = key === dayKey(new Date());
      button.append(
        el("span", "kova-cal-day-name", date.toLocaleDateString(undefined, { weekday: "short" })),
        el("span", `kova-cal-day-num${isToday ? " is-today" : ""}`, String(date.getDate())),
        el("span", `kova-cal-day-count${count ? " has-events" : ""}`, count ? String(count) : "·"),
      );
      button.addEventListener("click", () => {
        selectedKey = key;
        render();
      });
      nodes.push(button);
    }
    strip.replaceChildren(...nodes);
  };

  const renderList = () => {
    const selected = new Date(`${selectedKey}T00:00:00`);
    selectedLabel.textContent = selected.toLocaleDateString(undefined, {
      weekday: "long",
      month: "short",
      day: "numeric",
    });
    if (loading) {
      countLabel.textContent = "Loading…";
      list.replaceChildren(el("p", "kova-panel-empty kova-cal-empty", "Loading economic calendar…"));
      return;
    }
    if (errorText) {
      countLabel.textContent = "Unavailable";
      const retry = el("button", "kova-btn", "Retry");
      retry.type = "button";
      retry.addEventListener("click", () => void load(true));
      const wrap = el("div", "kova-cal-empty");
      wrap.append(el("p", "kova-panel-empty", errorText), retry);
      list.replaceChildren(wrap);
      return;
    }
    const dayEvents = eventsForDay(selectedKey);
    countLabel.textContent = `${dayEvents.length} event${dayEvents.length === 1 ? "" : "s"}`;
    if (!dayEvents.length) {
      const filtered = impactFilter !== "all" || currencyFilter !== "all";
      list.replaceChildren(
        el(
          "p",
          "kova-panel-empty kova-cal-empty",
          filtered
            ? `No events match the current filters on ${selected.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}.`
            : `No economic events scheduled for ${selected.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}.`,
        ),
      );
      return;
    }
    const header = el("div", "kova-cal-row kova-cal-head");
    header.append(
      el("span", undefined, "Time"),
      el("span", undefined, "Event"),
      el("span", undefined, "Actual"),
      el("span", undefined, "Forecast"),
      el("span", undefined, "Prior"),
      el("span", undefined, "Impact"),
    );
    const rows = dayEvents.map((event) => {
      const when = new Date(event.date);
      const impact = normalizeImpact(event.impact);
      const row = el("div", "kova-cal-row");
      row.dataset.impact = impact;
      const timeText = when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
      const time = el("span", "kova-cal-time", timeText);
      time.title = when.toLocaleString();
      const eventCell = el("div", "kova-cal-event");
      const flag = el("span", "kova-cal-flag", CURRENCY_FLAGS[event.currency] ?? "🌐");
      flag.setAttribute("role", "img");
      flag.setAttribute("aria-label", event.currency);
      const titleWrap = el("div", "kova-cal-event-text");
      titleWrap.append(
        el("span", "kova-cal-title", event.title),
        el("span", "kova-cal-ccy", event.currency),
      );
      eventCell.append(flag, titleWrap);
      row.append(
        time,
        eventCell,
        el("span", "kova-cal-val", event.actual || "—"),
        el("span", "kova-cal-val", event.forecast || "—"),
        el("span", "kova-cal-val", event.previous || "—"),
        el("span", `kova-impact is-${impact.toLowerCase()}`, impact),
      );
      return row;
    });
    list.replaceChildren(header, ...rows);
  };

  const render = () => {
    for (const [id, chip] of chipButtons) chip.setAttribute("aria-pressed", String(impactFilter === id));
    monthLabel.textContent = weekStart.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    sourceTag.textContent = sourceLabel;
    renderCurrencyOptions();
    renderStrip();
    renderList();
    footer.textContent = `Times shown in ${timezone} (local) · Source: ${sourceLabel}`;
  };

  const load = async (force = false) => {
    if (disposed) return;
    if (!force && events.length) return;
    loading = true;
    errorText = "";
    render();
    try {
      const payload = await fetchJsonWithTimeout<CalendarPayload>("/api/markets/feed/calendar", {}, 12_000);
      if (disposed) return;
      if (payload.ok === false) throw new Error(payload.error || "Calendar unavailable");
      events = Array.isArray(payload.events) ? payload.events : [];
      sourceLabel = payload.sourceLabel || "Forex Factory";
      weekStart = startOfWeek(new Date());
      if (currencyFilter !== "all" && !events.some((event) => event.currency === currencyFilter)) {
        currencyFilter = "all";
      }
      rebuildDayIndex();
      if (!eventsForDay(selectedKey).length) {
        const todayEvents = eventsForDay(dayKey(new Date()));
        if (!todayEvents.length) {
          const nextDay = [0, 1, 2, 3, 4, 5, 6]
            .map((offset) => {
              const date = new Date(weekStart);
              date.setDate(weekStart.getDate() + offset);
              return dayKey(date);
            })
            .find((key) => eventsForDay(key).length > 0);
          if (nextDay) selectedKey = nextDay;
        }
      }
    } catch (error) {
      if (disposed) return;
      errorText = error instanceof Error ? error.message : "Calendar unavailable.";
    } finally {
      if (!disposed) {
        loading = false;
        render();
      }
    }
  };

  rebuildDayIndex();
  render();
  void load(true);
  const timer = window.setInterval(() => void load(true), 900_000);

  return {
    onOpen: () => void load(false),
    onChart: () => {
      /* calendar is market-wide, not symbol-specific */
    },
    destroy: () => {
      disposed = true;
      window.clearInterval(timer);
    },
  };
}
