/**
 * Economic & Market Calendar rail panel: Economic / Earnings / Dividends /
 * Splits / IPO / Holidays tabs, a Month Year header with week navigation, a
 * 7-day Mon–Sun date strip, a Today + event-count bar, event rows with
 * Actual/Forecast/Prior + impact badges, and the user's local timezone.
 */

import type { WidgetContext } from "@luxalgo/vela/plugin";
import { el } from "@/lib/velaKovaMarket";

type CalCategory = "economic" | "earnings" | "dividends" | "splits" | "ipo" | "holidays";
type Impact = "High" | "Medium" | "Low";
type CalSeed = {
  offset: number;
  time: string;
  country: string;
  flag: string;
  title: string;
  actual: string;
  forecast: string;
  prior: string;
  impact: Impact;
};

const CATEGORY_TABS: Array<[CalCategory, string]> = [
  ["economic", "Economic"],
  ["earnings", "Earnings"],
  ["dividends", "Dividends"],
  ["splits", "Splits"],
  ["ipo", "IPO"],
  ["holidays", "Holidays"],
];

const EVENT_SEEDS: Record<CalCategory, CalSeed[]> = {
  economic: [
    // Monday
    { offset: 0, time: "02:00", country: "CN", flag: "🇨🇳", title: "Industrial Production (YoY)", actual: "—", forecast: "5.2%", prior: "4.9%", impact: "Medium" },
    { offset: 0, time: "02:00", country: "CN", flag: "🇨🇳", title: "Retail Sales (YoY)", actual: "—", forecast: "3.1%", prior: "2.8%", impact: "Medium" },
    { offset: 0, time: "10:00", country: "EU", flag: "🇪🇺", title: "Industrial Production (MoM)", actual: "—", forecast: "0.4%", prior: "-0.2%", impact: "Low" },
    { offset: 0, time: "13:00", country: "US", flag: "🇺🇸", title: "NAHB Housing Market Index", actual: "—", forecast: "37", prior: "36", impact: "Low" },
    { offset: 0, time: "15:30", country: "JP", flag: "🇯🇵", title: "20-Year Bond Auction", actual: "—", forecast: "—", prior: "1.82%", impact: "Low" },

    // Tuesday
    { offset: 1, time: "07:00", country: "GB", flag: "🇬🇧", title: "Unemployment Rate", actual: "—", forecast: "4.3%", prior: "4.3%", impact: "Medium" },
    { offset: 1, time: "08:00", country: "DE", flag: "🇩🇪", title: "ZEW Economic Sentiment", actual: "—", forecast: "31.5", prior: "26.8", impact: "Medium" },
    { offset: 1, time: "08:00", country: "EU", flag: "🇪🇺", title: "ZEW Economic Sentiment Index", actual: "—", forecast: "31.5", prior: "26.8", impact: "Medium" },
    { offset: 1, time: "10:00", country: "EU", flag: "🇪🇺", title: "Inflation Rate (YoY)", actual: "—", forecast: "2.4%", prior: "2.3%", impact: "High" },
    { offset: 1, time: "10:00", country: "DE", flag: "🇩🇪", title: "CPI (MoM) Final", actual: "—", forecast: "0.1%", prior: "0.1%", impact: "Low" },
    { offset: 1, time: "12:30", country: "US", flag: "🇺🇸", title: "10-Year Bond Auction", actual: "—", forecast: "—", prior: "4.18%", impact: "Low" },
    { offset: 1, time: "13:30", country: "US", flag: "🇺🇸", title: "Retail Sales (MoM)", actual: "—", forecast: "0.3%", prior: "-0.1%", impact: "High" },
    { offset: 1, time: "14:15", country: "US", flag: "🇺🇸", title: "Industrial Production (MoM)", actual: "—", forecast: "0.2%", prior: "0.1%", impact: "Medium" },
    { offset: 1, time: "21:30", country: "US", flag: "🇺🇸", title: "API Crude Oil Stock Change", actual: "—", forecast: "-1.2M", prior: "2.4M", impact: "Low" },

    // Wednesday
    { offset: 2, time: "07:00", country: "GB", flag: "🇬🇧", title: "CPI (YoY)", actual: "—", forecast: "2.6%", prior: "2.7%", impact: "High" },
    { offset: 2, time: "07:00", country: "GB", flag: "🇬🇧", title: "Core CPI (YoY)", actual: "—", forecast: "3.2%", prior: "3.3%", impact: "Medium" },
    { offset: 2, time: "09:00", country: "EU", flag: "🇪🇺", title: "GDP Growth Rate (QoQ)", actual: "—", forecast: "0.2%", prior: "0.2%", impact: "Medium" },
    { offset: 2, time: "10:00", country: "EU", flag: "🇪🇺", title: "CPI (YoY) Final", actual: "—", forecast: "2.4%", prior: "2.3%", impact: "Medium" },
    { offset: 2, time: "12:30", country: "US", flag: "🇺🇸", title: "Building Permits", actual: "—", forecast: "1.38M", prior: "1.41M", impact: "Low" },
    { offset: 2, time: "13:30", country: "US", flag: "🇺🇸", title: "Housing Starts", actual: "—", forecast: "1.33M", prior: "1.36M", impact: "Low" },
    { offset: 2, time: "14:30", country: "US", flag: "🇺🇸", title: "EIA Crude Oil Inventories", actual: "—", forecast: "-1.8M", prior: "+3.2M", impact: "Medium" },
    { offset: 2, time: "18:00", country: "US", flag: "🇺🇸", title: "FOMC Meeting Minutes", actual: "—", forecast: "—", prior: "—", impact: "High" },
    { offset: 2, time: "18:00", country: "US", flag: "🇺🇸", title: "Fed Interest Rate Decision", actual: "—", forecast: "4.25%", prior: "4.25%", impact: "High" },
    { offset: 2, time: "19:00", country: "US", flag: "🇺🇸", title: "Fed Press Conference", actual: "—", forecast: "—", prior: "—", impact: "High" },
    { offset: 2, time: "22:00", country: "US", flag: "🇺🇸", title: "20-Year Bond Auction", actual: "—", forecast: "—", prior: "4.45%", impact: "Low" },

    // Thursday
    { offset: 3, time: "00:30", country: "AU", flag: "🇦🇺", title: "Unemployment Rate", actual: "—", forecast: "4.2%", prior: "4.1%", impact: "Medium" },
    { offset: 3, time: "07:00", country: "CH", flag: "🇨🇭", title: "SNB Interest Rate Decision", actual: "—", forecast: "1.25%", prior: "1.25%", impact: "High" },
    { offset: 3, time: "09:30", country: "DE", flag: "🇩🇪", title: "30-Year Bond Auction", actual: "—", forecast: "—", prior: "2.68%", impact: "Low" },
    { offset: 3, time: "12:00", country: "GB", flag: "🇬🇧", title: "BoE Interest Rate Decision", actual: "—", forecast: "4.50%", prior: "4.50%", impact: "High" },
    { offset: 3, time: "12:30", country: "US", flag: "🇺🇸", title: "Initial Jobless Claims", actual: "—", forecast: "221K", prior: "219K", impact: "Medium" },
    { offset: 3, time: "12:30", country: "US", flag: "🇺🇸", title: "Philadelphia Fed Manufacturing Index", actual: "—", forecast: "4.2", prior: "1.8", impact: "Medium" },
    { offset: 3, time: "14:00", country: "US", flag: "🇺🇸", title: "Existing Home Sales", actual: "—", forecast: "4.08M", prior: "4.12M", impact: "Low" },
    { offset: 3, time: "14:30", country: "US", flag: "🇺🇸", title: "EIA Natural Gas Storage", actual: "—", forecast: "-95B", prior: "-120B", impact: "Low" },
    { offset: 3, time: "21:30", country: "US", flag: "🇺🇸", title: "30-Year Bond Auction", actual: "—", forecast: "—", prior: "4.64%", impact: "Low" },

    // Friday
    { offset: 4, time: "00:30", country: "JP", flag: "🇯🇵", title: "CPI (YoY)", actual: "—", forecast: "2.8%", prior: "2.9%", impact: "Medium" },
    { offset: 4, time: "07:00", country: "GB", flag: "🇬🇧", title: "Retail Sales (MoM)", actual: "—", forecast: "0.2%", prior: "-0.4%", impact: "Medium" },
    { offset: 4, time: "08:00", country: "EU", flag: "🇪🇺", title: "Manufacturing PMI Flash", actual: "—", forecast: "47.2", prior: "46.9", impact: "Medium" },
    { offset: 4, time: "08:00", country: "DE", flag: "🇩🇪", title: "Manufacturing PMI Flash", actual: "—", forecast: "44.1", prior: "43.6", impact: "Medium" },
    { offset: 4, time: "09:00", country: "EU", flag: "🇪🇺", title: "Trade Balance", actual: "—", forecast: "€14.2B", prior: "€13.6B", impact: "Low" },
    { offset: 4, time: "12:30", country: "US", flag: "🇺🇸", title: "Nonfarm Payrolls", actual: "—", forecast: "175K", prior: "143K", impact: "High" },
    { offset: 4, time: "12:30", country: "US", flag: "🇺🇸", title: "Unemployment Rate", actual: "—", forecast: "4.1%", prior: "4.1%", impact: "High" },
    { offset: 4, time: "12:30", country: "US", flag: "🇺🇸", title: "Average Hourly Earnings (MoM)", actual: "—", forecast: "0.3%", prior: "0.2%", impact: "Medium" },
    { offset: 4, time: "14:00", country: "US", flag: "🇺🇸", title: "Michigan Consumer Sentiment", actual: "—", forecast: "73.2", prior: "72.8", impact: "Low" },
    { offset: 4, time: "14:00", country: "US", flag: "🇺🇸", title: "Factory Orders", actual: "—", forecast: "-0.2%", prior: "0.4%", impact: "Low" },
  ],
  earnings: [
    { offset: 0, time: "20:00", country: "US", flag: "🇺🇸", title: "Oracle Q2 Earnings (EPS)", actual: "—", forecast: "$1.48", prior: "$1.39", impact: "Medium" },
    { offset: 0, time: "20:00", country: "US", flag: "🇺🇸", title: "NVIDIA Q4 Earnings (EPS)", actual: "—", forecast: "$0.82", prior: "$0.76", impact: "High" },
    { offset: 1, time: "20:00", country: "US", flag: "🇺🇸", title: "Apple Q1 Earnings (EPS)", actual: "—", forecast: "$2.35", prior: "$2.18", impact: "High" },
    { offset: 1, time: "20:00", country: "US", flag: "🇺🇸", title: "Broadcom Q4 Earnings (EPS)", actual: "—", forecast: "$1.52", prior: "$1.41", impact: "Medium" },
    { offset: 2, time: "20:00", country: "US", flag: "🇺🇸", title: "Tesla Q4 Earnings (EPS)", actual: "—", forecast: "$0.75", prior: "$0.71", impact: "High" },
    { offset: 2, time: "20:00", country: "US", flag: "🇺🇸", title: "Micron Q1 Earnings (EPS)", actual: "—", forecast: "$1.88", prior: "$1.79", impact: "Medium" },
    { offset: 3, time: "20:00", country: "US", flag: "🇺🇸", title: "Amazon Q4 Earnings (EPS)", actual: "—", forecast: "$1.48", prior: "$1.36", impact: "Medium" },
    { offset: 3, time: "20:00", country: "US", flag: "🇺🇸", title: "Nike Q2 Earnings (EPS)", actual: "—", forecast: "$0.63", prior: "$0.78", impact: "Medium" },
    { offset: 4, time: "20:00", country: "US", flag: "🇺🇸", title: "Meta Platforms Q4 Earnings (EPS)", actual: "—", forecast: "$6.25", prior: "$5.33", impact: "High" },
    { offset: 4, time: "20:00", country: "US", flag: "🇺🇸", title: "Costco Q1 Earnings (EPS)", actual: "—", forecast: "$3.82", prior: "$3.58", impact: "Medium" },
  ],
  dividends: [
    { offset: 0, time: "09:30", country: "US", flag: "🇺🇸", title: "Microsoft Ex-Dividend", actual: "—", forecast: "$0.83", prior: "$0.75", impact: "Low" },
    { offset: 1, time: "09:30", country: "US", flag: "🇺🇸", title: "Visa Ex-Dividend", actual: "—", forecast: "$0.59", prior: "$0.52", impact: "Low" },
    { offset: 2, time: "09:30", country: "US", flag: "🇺🇸", title: "Johnson & Johnson Ex-Dividend", actual: "—", forecast: "$1.24", prior: "$1.19", impact: "Low" },
    { offset: 3, time: "09:30", country: "US", flag: "🇺🇸", title: "Coca-Cola Ex-Dividend", actual: "—", forecast: "$0.51", prior: "$0.485", impact: "Low" },
    { offset: 4, time: "09:30", country: "US", flag: "🇺🇸", title: "Apple Ex-Dividend", actual: "—", forecast: "$0.25", prior: "$0.25", impact: "Medium" },
  ],
  splits: [
    { offset: 0, time: "09:30", country: "US", flag: "🇺🇸", title: "NVIDIA Stock Split (10-for-1)", actual: "—", forecast: "—", prior: "—", impact: "Medium" },
    { offset: 2, time: "09:30", country: "US", flag: "🇺🇸", title: "Apple Stock Split (4-for-1)", actual: "—", forecast: "—", prior: "—", impact: "Medium" },
    { offset: 3, time: "09:30", country: "US", flag: "🇺🇸", title: "Tesla Stock Split (3-for-1)", actual: "—", forecast: "—", prior: "—", impact: "Low" },
    { offset: 4, time: "09:30", country: "US", flag: "🇺🇸", title: "Amazon Stock Split (20-for-1)", actual: "—", forecast: "—", prior: "—", impact: "Medium" },
  ],
  ipo: [
    { offset: 0, time: "09:30", country: "US", flag: "🇺🇸", title: "Reddit IPO — Pricing", actual: "—", forecast: "$31–$34", prior: "—", impact: "High" },
    { offset: 1, time: "09:30", country: "US", flag: "🇺🇸", title: "Stripe IPO — Filing", actual: "—", forecast: "—", prior: "—", impact: "Medium" },
    { offset: 2, time: "09:30", country: "US", flag: "🇺🇸", title: "Circle IPO — Pricing", actual: "—", forecast: "$24–$26", prior: "—", impact: "High" },
    { offset: 3, time: "09:30", country: "GB", flag: "🇬🇧", title: "Arm Holdings IPO — Filing", actual: "—", forecast: "—", prior: "—", impact: "Medium" },
    { offset: 4, time: "09:30", country: "US", flag: "🇺🇸", title: "Klarna IPO — Pricing", actual: "—", forecast: "$18–$21", prior: "—", impact: "Medium" },
  ],
  holidays: [
    { offset: 0, time: "All day", country: "JP", flag: "🇯🇵", title: "Bank Holiday — Tokyo Markets Closed", actual: "—", forecast: "—", prior: "—", impact: "Low" },
    { offset: 1, time: "All day", country: "IN", flag: "🇮🇳", title: "Guru Nanak Jayanti — NSE Closed", actual: "—", forecast: "—", prior: "—", impact: "Low" },
    { offset: 2, time: "All day", country: "US", flag: "🇺🇸", title: "Federal Reserve Holiday — Bond Desk Closed", actual: "—", forecast: "—", prior: "—", impact: "Low" },
    { offset: 3, time: "13:00", country: "GB", flag: "🇬🇧", title: "Christmas Eve — Early Close", actual: "—", forecast: "—", prior: "—", impact: "Medium" },
    { offset: 3, time: "13:00", country: "DE", flag: "🇩🇪", title: "Christmas Eve — Xetra Early Close", actual: "—", forecast: "—", prior: "—", impact: "Medium" },
    { offset: 4, time: "All day", country: "US", flag: "🇺🇸", title: "Christmas Day — Markets Closed", actual: "—", forecast: "—", prior: "—", impact: "High" },
    { offset: 4, time: "All day", country: "GB", flag: "🇬🇧", title: "Christmas Day — LSE Closed", actual: "—", forecast: "—", prior: "—", impact: "High" },
    { offset: 4, time: "All day", country: "EU", flag: "🇪🇺", title: "Christmas Day — Eurex Closed", actual: "—", forecast: "—", prior: "—", impact: "High" },
    { offset: 5, time: "All day", country: "GB", flag: "🇬🇧", title: "Boxing Day — LSE Closed", actual: "—", forecast: "—", prior: "—", impact: "High" },
    { offset: 5, time: "All day", country: "CA", flag: "🇨🇦", title: "Boxing Day — TSX Closed", actual: "—", forecast: "—", prior: "—", impact: "Medium" },
    { offset: 6, time: "All day", country: "AU", flag: "🇦🇺", title: "Boxing Day Observed — ASX Closed", actual: "—", forecast: "—", prior: "—", impact: "Medium" },
  ],
};

function startOfWeek(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  const day = copy.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diff);
  return copy;
}

export function mountCalendar(_ctx: WidgetContext, body: HTMLElement) {
  const root = el("div", "kova-panel kova-cal");
  body.replaceChildren(root);

  let category: CalCategory = "economic";
  let weekStart = startOfWeek(new Date());
  const todayOffset = () => {
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    return Math.round((now.getTime() - weekStart.getTime()) / 86_400_000);
  };
  let selectedOffset = Math.min(6, Math.max(0, todayOffset()));
  let showSample = false;

  const tabsRow = el("div", "kova-tabs kova-cal-tabs");
  const tabButtons = new Map<CalCategory, HTMLButtonElement>();
  for (const [id, label] of CATEGORY_TABS) {
    const button = el("button", "kova-tab", label);
    button.type = "button";
    button.addEventListener("click", () => {
      category = id;
      render();
    });
    tabButtons.set(id, button);
    tabsRow.appendChild(button);
  }

  // Month / year header with week navigation above the 7-day strip.
  const monthRow = el("div", "kova-cal-month-row");
  const monthLabel = el("span", "kova-cal-month");
  const navWrap = el("div", "kova-cal-nav");
  const prevBtn = el("button", "kova-hdr-btn", "‹");
  prevBtn.type = "button";
  prevBtn.setAttribute("aria-label", "Previous week");
  prevBtn.title = "Previous week";
  prevBtn.addEventListener("click", () => {
    const next = new Date(weekStart);
    next.setDate(next.getDate() - 7);
    weekStart = next;
    render();
  });
  const nextBtn = el("button", "kova-hdr-btn", "›");
  nextBtn.type = "button";
  nextBtn.setAttribute("aria-label", "Next week");
  nextBtn.title = "Next week";
  nextBtn.addEventListener("click", () => {
    const next = new Date(weekStart);
    next.setDate(next.getDate() + 7);
    weekStart = next;
    render();
  });
  navWrap.append(prevBtn, nextBtn);
  monthRow.append(monthLabel, navWrap);

  const strip = el("div", "kova-cal-strip");

  const countBar = el("div", "kova-cal-count-bar");
  const selectedLabel = el("span", "kova-cal-selected-date");
  const countLabel = el("span", "kova-cal-count");
  const todayBtn = el("button", "kova-btn kova-cal-today", "Today");
  todayBtn.type = "button";
  todayBtn.addEventListener("click", () => {
    weekStart = startOfWeek(new Date());
    selectedOffset = Math.min(6, Math.max(0, todayOffset()));
    render();
  });
  countBar.append(selectedLabel, todayBtn, countLabel);

  const sampleBar = el("div", "kova-cal-sample-bar");
  const sampleNote = el("p", "kova-cal-sample-note");
  const sampleToggle = el("button", "kova-btn kova-cal-sample-toggle");
  sampleToggle.type = "button";
  sampleToggle.addEventListener("click", () => {
    showSample = !showSample;
    render();
  });
  sampleBar.append(sampleNote, sampleToggle);

  const list = el("div", "kova-cal-list");
  const footer = el("p", "kova-cal-footer");
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  footer.textContent = `Times shown in ${timezone} (local time)`;

  root.append(tabsRow, monthRow, strip, countBar, sampleBar, list, footer);

  const selectedDate = () => {
    const selected = new Date(weekStart);
    selected.setDate(weekStart.getDate() + selectedOffset);
    return selected;
  };

  const seedsForDay = () =>
    EVENT_SEEDS[category]
      .filter((seed) => seed.offset === selectedOffset)
      .sort((a, b) => a.time.localeCompare(b.time));

  const renderStrip = () => {
    const nodes: HTMLElement[] = [];
    for (let offset = 0; offset < 7; offset += 1) {
      const date = new Date(weekStart);
      date.setDate(weekStart.getDate() + offset);
      const button = el("button", "kova-cal-day");
      button.type = "button";
      button.dataset.offset = String(offset);
      button.setAttribute("aria-pressed", String(offset === selectedOffset));
      button.setAttribute("aria-label", date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }));
      const isToday = offset === todayOffset();
      button.append(
        el("span", "kova-cal-day-name", date.toLocaleDateString(undefined, { weekday: "short" })),
        el("span", `kova-cal-day-num${isToday ? " is-today" : ""}`, String(date.getDate())),
      );
      button.addEventListener("click", () => {
        selectedOffset = offset;
        render();
      });
      nodes.push(button);
    }
    strip.replaceChildren(...nodes);
  };

  const renderList = () => {
    const selected = selectedDate();
    selectedLabel.textContent = selected.toLocaleDateString(undefined, {
      weekday: "long",
      month: "short",
      day: "numeric",
    });
    if (!showSample) {
      countLabel.textContent = "Not connected";
      sampleNote.textContent = "Live economic calendar is not connected. Sample events are available for layout preview only.";
      sampleToggle.textContent = "Show sample events";
      sampleToggle.setAttribute("aria-pressed", "false");
      list.replaceChildren(
        el("p", "kova-panel-empty kova-cal-empty", "Live economic calendar is not connected."),
      );
      return;
    }
    const seeds = seedsForDay();
    countLabel.textContent = `${seeds.length} sample events`;
    sampleNote.textContent = "Sample data — illustrative events, not live economic data.";
    sampleToggle.textContent = "Hide sample events";
    sampleToggle.setAttribute("aria-pressed", "true");
    if (!seeds.length) {
      const categoryLabel: Record<CalCategory, string> = {
        economic: "economic",
        earnings: "earnings",
        dividends: "dividend",
        splits: "split",
        ipo: "IPO",
        holidays: "holiday",
      };
      list.replaceChildren(
        el(
          "p",
          "kova-panel-empty kova-cal-empty",
          `No ${categoryLabel[category]} events scheduled for ${selected.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}.`,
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
    const rows = seeds.map((seed) => {
      const row = el("div", "kova-cal-row");
      row.dataset.impact = seed.impact;
      let timeText = seed.time;
      if (seed.time !== "All day") {
        const [hours, minutes] = seed.time.split(":").map(Number);
        const when = new Date(selected);
        when.setHours(hours, minutes, 0, 0);
        timeText = when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
      }
      const time = el("span", "kova-cal-time", timeText);
      const eventCell = el("div", "kova-cal-event");
      const flag = el("span", "kova-cal-flag", seed.flag);
      flag.setAttribute("role", "img");
      flag.setAttribute("aria-label", seed.country);
      eventCell.append(flag, el("span", "kova-cal-title", seed.title));
      row.append(
        time,
        eventCell,
        el("span", "kova-cal-val", seed.actual),
        el("span", "kova-cal-val", seed.forecast),
        el("span", "kova-cal-val", seed.prior),
        el("span", `kova-impact is-${seed.impact.toLowerCase()}`, seed.impact),
      );
      return row;
    });
    list.replaceChildren(header, ...rows);
  };

  const render = () => {
    for (const [id, button] of tabButtons) button.setAttribute("aria-pressed", String(category === id));
    monthLabel.textContent = weekStart.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    renderStrip();
    renderList();
  };

  render();

  return {
    onOpen: () => render(),
    onChart: () => {
      /* calendar is market-wide, not symbol-specific */
    },
  };
}
