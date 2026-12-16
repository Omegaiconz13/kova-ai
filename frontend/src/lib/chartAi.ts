/**
 * AI chart drawing helpers for the /charts workspace.
 *
 * Pure plan generation for the built-in drawing templates, saved-template
 * storage, and visible-bar loading. AI requests go through the backend
 * `/api/charts/ai-draw` route; this module never places orders.
 */

import { api } from "@/lib/api";
import { bareSymbol, isCryptoSymbol } from "@/lib/velaKovaMarket";

export type ChartAiBar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

export type ChartAnchor = { time: number; price: number };

export type ChartDrawingSpec = {
  type: string;
  anchors: ChartAnchor[];
  label?: string;
  text?: string;
  color?: string;
  fillColor?: string;
  lineWidth?: number;
  lineStyle?: "solid" | "dashed" | "dotted" | "dashdot";
  /** Where a two-point line's label sits along the line (chosen to avoid overlaps). */
  labelPlace?: "start" | "middle" | "end";
  /** Which side of the line the label sits on. */
  labelSide?: "above" | "below";
};

export type ChartIndicatorSpec = {
  type: string;
  inputs?: Record<string, string | number | boolean>;
};

export type ChartAiPlan = {
  reply?: string;
  clear?: boolean;
  remove?: string[];
  drawings?: ChartDrawingSpec[];
  indicators?: ChartIndicatorSpec[];
};

export type ChartAiDrawRequest = {
  symbol: string;
  timeframe: string;
  prompt: string;
  bars: ChartAiBar[];
  existing_drawings: Array<Record<string, unknown>>;
  screenshot?: string | null;
  mode?: "draw" | "edit" | "rebuild";
};

export type ChartAiDrawResponse = ChartAiPlan & {
  ok: boolean;
  reply: string;
  clear: boolean;
  remove: string[];
  drawings: ChartDrawingSpec[];
  indicators: ChartIndicatorSpec[];
};

export type ChartDrawingsDocument = {
  version?: number;
  drawings?: unknown[];
  groups?: unknown;
  [key: string]: unknown;
};

export type SavedDrawingTemplate = {
  id: string;
  name: string;
  savedAt: string;
  symbol: string;
  timeframe: string;
  drawings: ChartDrawingsDocument;
  indicators?: ChartIndicatorSpec[];
  sourceTemplateId?: string;
  prompt?: string;
};

export type DrawingTemplateInfo = {
  id: string;
  name: string;
  description: string;
  indicatorsOnly?: boolean;
};

export const SAVED_DRAWING_TEMPLATES_KEY = "kova_chart_drawing_templates_v1";
export const CHART_AI_CHAT_KEY = "kova_chart_ai_chat_v1";

export const DRAWING_TEMPLATES: DrawingTemplateInfo[] = [
  {
    id: "structure-fvg",
    name: "Structure & FVG",
    description: "BOS, CHoCH and the most recent unfilled fair value gaps.",
  },
  {
    id: "fibonacci",
    name: "Fibonacci Retracement",
    description: "A retracement ladder over the main visible swing.",
  },
  {
    id: "support-resistance",
    name: "Support & Resistance",
    description: "The latest swing highs and lows as horizontal levels.",
  },
  {
    id: "trend-channel",
    name: "Trend Channel",
    description: "A regression channel around the visible closes.",
  },
  {
    id: "liquidity",
    name: "Liquidity Levels",
    description: "Recent swing highs and lows where liquidity rests.",
  },
  {
    id: "ema-rsi",
    name: "EMA 9/21 + RSI 14",
    description: "Adds two exponential moving averages and RSI to the chart.",
    indicatorsOnly: true,
  },
];

const GREEN = "#22C55E";
const RED = "#E50914";
const ICE = "#38BDF8";
const AMBER = "#F59E0B";

function cleanBars(input: ChartAiBar[]): ChartAiBar[] {
  return input
    .filter((bar) =>
      bar &&
      [bar.time, bar.open, bar.high, bar.low, bar.close].every((value) => Number.isFinite(value)) &&
      bar.time > 0,
    )
    .slice()
    .sort((a, b) => a.time - b.time);
}

function isoTime(time: number): string {
  return new Date(time).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function priceText(price: number): string {
  const abs = Math.abs(price);
  if (abs >= 1000) return price.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (abs >= 1) return price.toLocaleString(undefined, { maximumFractionDigits: 4 });
  return price.toLocaleString(undefined, { maximumFractionDigits: 8 });
}

type Pivot = { index: number; time: number; price: number; kind: "high" | "low" };

function findPivots(bars: ChartAiBar[], strength = 2): Pivot[] {
  const pivots: Pivot[] = [];
  for (let i = strength; i < bars.length - strength; i += 1) {
    const bar = bars[i];
    let isHigh = true;
    let isLow = true;
    for (let j = i - strength; j <= i + strength; j += 1) {
      if (j === i) continue;
      if (bars[j].high >= bar.high) isHigh = false;
      if (bars[j].low <= bar.low) isLow = false;
    }
    if (isHigh) pivots.push({ index: i, time: bar.time, price: bar.high, kind: "high" });
    else if (isLow) pivots.push({ index: i, time: bar.time, price: bar.low, kind: "low" });
  }
  return pivots;
}

type StructureEvent = {
  kind: "BOS" | "CHoCH";
  direction: "up" | "down";
  fromTime: number;
  time: number;
  level: number;
};

function detectStructure(bars: ChartAiBar[]): StructureEvent[] {
  if (bars.length < 12) return [];
  const pivots = findPivots(bars, 2);
  if (!pivots.length) return [];
  const byIndex = new Map<number, Pivot>();
  for (const pivot of pivots) byIndex.set(pivot.index, pivot);
  const events: StructureEvent[] = [];
  let lastHigh: Pivot | null = null;
  let lastLow: Pivot | null = null;
  let trend: "up" | "down" | null = null;

  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];
    if (lastHigh && i > lastHigh.index && bar.close > lastHigh.price) {
      events.push({
        kind: trend === "down" ? "CHoCH" : "BOS",
        direction: "up",
        fromTime: lastHigh.time,
        time: bar.time,
        level: lastHigh.price,
      });
      trend = "up";
      lastHigh = null;
    }
    if (lastLow && i > lastLow.index && bar.close < lastLow.price) {
      events.push({
        kind: trend === "up" ? "CHoCH" : "BOS",
        direction: "down",
        fromTime: lastLow.time,
        time: bar.time,
        level: lastLow.price,
      });
      trend = "down";
      lastLow = null;
    }
    const pivot = byIndex.get(i);
    if (pivot?.kind === "high") lastHigh = pivot;
    else if (pivot?.kind === "low") lastLow = pivot;
  }
  return events.slice(-4);
}

function structureDrawings(events: StructureEvent[]): ChartDrawingSpec[] {
  return events.map((event) => ({
    type: "trendline",
    anchors: [
      { time: event.fromTime, price: event.level },
      { time: event.time, price: event.level },
    ],
    label: `${event.kind} ${event.direction === "up" ? "Up" : "Down"}`,
    color: event.kind === "CHoCH" ? AMBER : event.direction === "up" ? GREEN : RED,
    lineWidth: 1,
    lineStyle: "dashed",
  }));
}

type FvgZone = {
  startTime: number;
  endTime: number;
  low: number;
  high: number;
  direction: "bull" | "bear";
  levelLabel: string;
};

function detectUnfilledFvg(bars: ChartAiBar[]): FvgZone[] {
  const zones: FvgZone[] = [];
  const lastTime = bars[bars.length - 1]?.time ?? 0;
  for (let i = 2; i < bars.length; i += 1) {
    const first = bars[i - 2];
    const middle = bars[i - 1];
    const third = bars[i];
    let zone: FvgZone | null = null;
    if (third.low > first.high) {
      zone = {
        startTime: middle.time,
        endTime: lastTime,
        low: first.high,
        high: third.low,
        direction: "bull",
        levelLabel: "Bull FVG",
      };
    } else if (third.high < first.low) {
      zone = {
        startTime: middle.time,
        endTime: lastTime,
        low: third.high,
        high: first.low,
        direction: "bear",
        levelLabel: "Bear FVG",
      };
    }
    if (!zone) continue;
    let filled = false;
    for (let j = i + 1; j < bars.length; j += 1) {
      if (zone.direction === "bull" && bars[j].low <= zone.low) {
        filled = true;
        break;
      }
      if (zone.direction === "bear" && bars[j].high >= zone.high) {
        filled = true;
        break;
      }
    }
    if (!filled) zones.push(zone);
  }
  return zones.slice(-4);
}

function fvgDrawings(zones: FvgZone[]): ChartDrawingSpec[] {
  return zones.map((zone) => ({
    type: "box",
    anchors: [
      { time: zone.startTime, price: zone.low },
      { time: zone.endTime, price: zone.high },
    ],
    label: zone.levelLabel,
    color: zone.direction === "bull" ? GREEN : RED,
    fillColor: zone.direction === "bull" ? `${GREEN}24` : `${RED}24`,
    lineWidth: 1,
    lineStyle: "solid",
  }));
}

function describeDrawings(drawings: ChartDrawingSpec[]): string {
  if (!drawings.length) return "";
  const lines = drawings.slice(0, 8).map((drawing) => {
    const anchors = drawing.anchors ?? [];
    const prices = anchors.map((anchor) => anchor.price);
    const low = Math.min(...prices);
    const high = Math.max(...prices);
    const level = low === high ? `${priceText(low)}` : `${priceText(low)} - ${priceText(high)}`;
    const date = anchors[0] ? isoTime(anchors[0].time) : "";
    const label = drawing.label ?? drawing.type;
    return `- ${label} at ${level}${date ? ` (${date})` : ""}`;
  });
  const more = drawings.length > 8 ? `\n...and ${drawings.length - 8} more drawing${drawings.length - 8 === 1 ? "" : "s"}.` : "";
  return lines.join("\n") + more;
}

function supportResistanceDrawings(bars: ChartAiBar[], liquidityStyle = false): ChartDrawingSpec[] {
  if (bars.length < 8) return [];
  const pivots = findPivots(bars, 3);
  if (!pivots.length) return [];
  const lastTime = bars[bars.length - 1].time;
  const highs = pivots.filter((pivot) => pivot.kind === "high").slice(-(liquidityStyle ? 3 : 2)).reverse();
  const lows = pivots.filter((pivot) => pivot.kind === "low").slice(-(liquidityStyle ? 3 : 2)).reverse();
  const specs: ChartDrawingSpec[] = [];
  const priceRange = Math.max(...bars.map((bar) => bar.high)) - Math.min(...bars.map((bar) => bar.low));
  const minGap = Math.max(priceRange * 0.001, Number.EPSILON);
  const addLevel = (price: number, isHigh: boolean) => {
    if (specs.some((spec) => Math.abs((spec.anchors[0]?.price ?? 0) - price) < minGap)) return;
    specs.push({
      type: "hline",
      anchors: [{ time: lastTime, price }],
      label: liquidityStyle
        ? isHigh
          ? "Buy-side liquidity"
          : "Sell-side liquidity"
        : isHigh
          ? "Resistance"
          : "Support",
      color: isHigh ? (liquidityStyle ? ICE : RED) : liquidityStyle ? AMBER : GREEN,
      lineWidth: 1,
      lineStyle: liquidityStyle ? "dashed" : "solid",
    });
  };
  for (const pivot of highs) addLevel(pivot.price, true);
  for (const pivot of lows) addLevel(pivot.price, false);
  return specs.slice(0, liquidityStyle ? 5 : 4);
}

function fibonacciDrawings(bars: ChartAiBar[]): ChartDrawingSpec[] {
  if (bars.length < 3) return [];
  let lowest = bars[0];
  let highest = bars[0];
  let lowIndex = 0;
  let highIndex = 0;
  bars.forEach((bar, index) => {
    if (bar.low < lowest.low) {
      lowest = bar;
      lowIndex = index;
    }
    if (bar.high > highest.high) {
      highest = bar;
      highIndex = index;
    }
  });
  if (highest.high <= lowest.low) return [];
  const upSwing = lowIndex < highIndex;
  const start = upSwing ? lowest : highest;
  const end = upSwing ? highest : lowest;
  return [
    {
      type: "fibretracement",
      anchors: [
        { time: start.time, price: upSwing ? start.low : start.high },
        { time: end.time, price: upSwing ? end.high : end.low },
      ],
      label: upSwing ? "Fib retracement (up swing)" : "Fib retracement (down swing)",
      color: ICE,
      lineWidth: 1,
    },
  ];
}

function regressionChannelDrawings(bars: ChartAiBar[]): ChartDrawingSpec[] {
  if (bars.length < 5) return [];
  const n = bars.length;
  const meanX = (n - 1) / 2;
  const meanY = bars.reduce((sum, bar) => sum + bar.close, 0) / n;
  let numerator = 0;
  let denominator = 0;
  bars.forEach((bar, index) => {
    numerator += (index - meanX) * (bar.close - meanY);
    denominator += (index - meanX) ** 2;
  });
  const slope = denominator ? numerator / denominator : 0;
  const intercept = meanY - slope * meanX;
  const residuals = bars.map((bar, index) => bar.close - (intercept + slope * index));
  const variance = residuals.reduce((sum, value) => sum + value * value, 0) / n;
  const priceRange = Math.max(...bars.map((bar) => bar.high)) - Math.min(...bars.map((bar) => bar.low));
  const width = Math.max(Math.sqrt(variance) * 1.5, priceRange * 0.02 || 0.0001);
  const first = bars[0];
  const last = bars[n - 1];
  const upperStart = intercept + width;
  const upperEnd = intercept + slope * (n - 1) + width;
  const lowerStart = intercept - width;
  const lowerEnd = intercept + slope * (n - 1) - width;
  return [
    {
      type: "trendline",
      anchors: [
        { time: first.time, price: upperStart },
        { time: last.time, price: upperEnd },
      ],
      label: "Channel high",
      color: ICE,
      lineWidth: 1,
      lineStyle: "dashed",
    },
    {
      type: "trendline",
      anchors: [
        { time: first.time, price: lowerStart },
        { time: last.time, price: lowerEnd },
      ],
      label: "Channel low",
      color: ICE,
      lineWidth: 1,
      lineStyle: "dashed",
    },
  ];
}

export function buildTemplatePlan(templateId: string, inputBars: ChartAiBar[]): ChartAiPlan {
  const bars = cleanBars(inputBars);
  if (templateId === "ema-rsi") {
    return {
      reply: "Added EMA 9, EMA 21 and RSI 14 to the active chart.",
      clear: false,
      remove: [],
      drawings: [],
      indicators: [
        { type: "moving-average", inputs: { maType: "EMA", length: 9 } },
        { type: "moving-average", inputs: { maType: "EMA", length: 21 } },
        { type: "rsi", inputs: { length: 14 } },
      ],
    };
  }
  if (bars.length < 8) {
    return {
      reply: "Not enough visible candles to build this template. Zoom out to include more history and try again.",
      clear: false,
      remove: [],
      drawings: [],
      indicators: [],
    };
  }

  let drawings: ChartDrawingSpec[] = [];
  let reply = "";
  if (templateId === "structure-fvg") {
    const events = detectStructure(bars);
    const zones = detectUnfilledFvg(bars);
    drawings = [...structureDrawings(events), ...fvgDrawings(zones)];
    const bos = events.filter((event) => event.kind === "BOS").length;
    const choch = events.filter((event) => event.kind === "CHoCH").length;
    reply = drawings.length
      ? `Marked market structure: ${bos} BOS, ${choch} CHoCH and ${zones.length} unfilled fair value gap${zones.length === 1 ? "" : "s"}.\n${describeDrawings(drawings)}`
      : "No clear structure or unfilled fair value gaps in the visible range. Zoom out to include more history.";
  } else if (templateId === "fibonacci") {
    drawings = fibonacciDrawings(bars);
    reply = drawings.length
      ? `Drew Fibonacci retracement on the visible swing.\n${describeDrawings(drawings)}`
      : "No clear swing range is available in the visible candles.";
  } else if (templateId === "support-resistance") {
    drawings = supportResistanceDrawings(bars);
    reply = drawings.length
      ? `Marked the latest support and resistance levels.\n${describeDrawings(drawings)}`
      : "No clear swing levels are available in the visible candles.";
  } else if (templateId === "trend-channel") {
    drawings = regressionChannelDrawings(bars);
    reply = drawings.length
      ? `Drew a regression channel around the visible closes.\n${describeDrawings(drawings)}`
      : "No clear channel is available in the visible candles.";
  } else if (templateId === "liquidity") {
    drawings = supportResistanceDrawings(bars, true);
    reply = drawings.length
      ? `Marked recent liquidity levels.\n${describeDrawings(drawings)}`
      : "No clear liquidity levels are available in the visible candles.";
  } else {
    reply = "That drawing template is not available.";
  }

  return {
    reply,
    clear: drawings.length > 0,
    remove: [],
    drawings: drawings.length ? optimizeDrawingLabels(drawings, bars) : drawings,
    indicators: [],
  };
}

const LINE_LABEL_TYPES = new Set(["trendline", "ray", "extendedline", "hray"]);

type LabelRect = { x1: number; y1: number; x2: number; y2: number };

/**
 * Pick label positions so structure lines do not pile their text on top of
 * each other, fair value gap boxes, or the candles in the visible range.
 * Works in an approximate pixel space (one bar gap = 8px, median candle = 8px)
 * and only moves a line label when doing so buys real clearance.
 *
 * Pure helper: returns new specs and never mutates the input drawings.
 */
export function optimizeDrawingLabels(
  drawings: ChartDrawingSpec[],
  inputBars: ChartAiBar[],
): ChartDrawingSpec[] {
  const bars = cleanBars(inputBars);
  if (!drawings.length || bars.length < 2) return drawings;
  const priceLow = Math.min(...bars.map((bar) => bar.low));
  const priceHigh = Math.max(...bars.map((bar) => bar.high));
  const priceSpan = priceHigh - priceLow;
  if (!(priceSpan > 0)) return drawings;
  const ranges = bars.map((bar) => bar.high - bar.low).sort((a, b) => a - b);
  const medianRange = ranges[Math.floor(ranges.length / 2)] || priceSpan / 50;
  const pxPerBar = 8;
  const pxPerPrice = 8 / medianRange;
  const LABEL_HEIGHT = 16;

  const xOfTime = (time: number): number => {
    let lo = 0;
    let hi = bars.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].time < time) lo = mid + 1;
      else hi = mid;
    }
    const prev = Math.max(0, lo - 1);
    const a = bars[prev];
    const b = bars[lo];
    if (b.time === a.time) return prev * pxPerBar;
    const t = Math.min(1, Math.max(0, (time - a.time) / (b.time - a.time)));
    return (prev + t) * pxPerBar;
  };
  const yOfPrice = (price: number): number => (priceHigh - price) * pxPerPrice;
  const labelWidth = (label: string): number => label.length * 6.4 + 8;

  const placed: LabelRect[] = [];
  const overlaps = (a: LabelRect, b: LabelRect): boolean =>
    a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
  const rectCost = (rect: LabelRect): number => {
    let cost = 0;
    for (const other of placed) {
      if (!overlaps(rect, other)) continue;
      const ix = Math.min(rect.x2, other.x2) - Math.max(rect.x1, other.x1);
      const iy = Math.min(rect.y2, other.y2) - Math.max(rect.y1, other.y1);
      cost += 500 + ix * iy;
    }
    let candleHits = 0;
    const firstIndex = Math.max(0, Math.floor(rect.x1 / pxPerBar) - 1);
    const lastIndex = Math.min(bars.length - 1, Math.ceil(rect.x2 / pxPerBar) + 1);
    for (let index = firstIndex; index <= lastIndex; index += 1) {
      const bar = bars[index];
      const bx = index * pxPerBar;
      if (bx + 2 < rect.x1 || bx - 2 > rect.x2) continue;
      const top = yOfPrice(bar.high);
      const bottom = yOfPrice(bar.low);
      if (top < rect.y2 && bottom > rect.y1) candleHits += 1;
    }
    return cost + candleHits * 40;
  };

  const result = drawings.map((spec) => ({ ...spec }));

  // Fixed-label drawings (boxes, fibs, channels) keep Vela's default placement:
  // anchored at the first anchor, text above it and growing to the right.
  for (const spec of result) {
    const label = (spec.label ?? spec.text ?? "").trim();
    const anchors = spec.anchors ?? [];
    if (!label || anchors.length < 2 || LINE_LABEL_TYPES.has(spec.type)) continue;
    const x = xOfTime(anchors[0].time);
    const y = yOfPrice(anchors[0].price);
    placed.push({ x1: x, y1: y - LABEL_HEIGHT, x2: x + labelWidth(label), y2: y });
  }

  // Line labels choose place (start/middle/end) and side (above/below).
  for (const spec of result) {
    const label = (spec.label ?? spec.text ?? "").trim();
    const anchors = spec.anchors ?? [];
    if (!label || anchors.length < 2 || !LINE_LABEL_TYPES.has(spec.type)) continue;
    const first = anchors[0];
    const last = anchors[anchors.length - 1];
    const width = labelWidth(label);
    let best: { place: "start" | "middle" | "end"; side: "above" | "below"; rect: LabelRect; cost: number } | null = null;
    for (const place of ["middle", "start", "end"] as const) {
      const t = place === "start" ? 0 : place === "end" ? 1 : 0.5;
      const time = first.time + (last.time - first.time) * t;
      const price = first.price + (last.price - first.price) * t;
      const x = xOfTime(time);
      const y = yOfPrice(price);
      for (const side of ["above", "below"] as const) {
        const x1 = place === "start" ? x : place === "end" ? x - width : x - width / 2;
        const y1 = side === "above" ? y - LABEL_HEIGHT - 2 : y + 2;
        const rect: LabelRect = { x1, y1, x2: x1 + width, y2: y1 + LABEL_HEIGHT };
        // Favour Vela's default (middle, above); only move a label for real clearance.
        const preference = (place === "middle" ? 0 : 4) + (side === "above" ? 0 : 4);
        const cost = rectCost(rect) + preference;
        if (!best || cost < best.cost) best = { place, side, rect, cost };
      }
    }
    if (best) {
      spec.labelPlace = best.place;
      spec.labelSide = best.side;
      placed.push(best.rect);
    }
  }
  return result;
}

export function loadDrawingTemplates(): SavedDrawingTemplate[] {
  try {
    const raw = window.localStorage.getItem(SAVED_DRAWING_TEMPLATES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is SavedDrawingTemplate =>
        Boolean(entry) &&
        typeof (entry as SavedDrawingTemplate).id === "string" &&
        typeof (entry as SavedDrawingTemplate).name === "string" &&
        typeof (entry as SavedDrawingTemplate).savedAt === "string" &&
        typeof (entry as SavedDrawingTemplate).symbol === "string" &&
        typeof (entry as SavedDrawingTemplate).timeframe === "string" &&
        Boolean((entry as SavedDrawingTemplate).drawings),
    );
  } catch {
    return [];
  }
}

export function saveDrawingTemplates(templates: SavedDrawingTemplate[]): void {
  try {
    window.localStorage.setItem(SAVED_DRAWING_TEMPLATES_KEY, JSON.stringify(templates));
  } catch {
    /* storage blocked: the template still exists for this session in React state */
  }
}

export function formatTimeframeLabel(timeframe: string): string {
  const map: Record<string, string> = {
    "1": "1m",
    "5": "5m",
    "15": "15m",
    "30": "30m",
    "60": "1h",
    "240": "4h",
    D: "1D",
    W: "1W",
  };
  return map[timeframe] ?? timeframe;
}

export function templateSummary(plan: ChartAiPlan): string {
  const parts: string[] = [];
  if (plan.drawings?.length) parts.push(`${plan.drawings.length} drawing${plan.drawings.length === 1 ? "" : "s"}`);
  if (plan.indicators?.length) parts.push(`${plan.indicators.length} indicator${plan.indicators.length === 1 ? "" : "s"}`);
  return parts.join(" and ") || "no changes";
}

export function planHasChanges(plan: ChartAiPlan): boolean {
  return Boolean(
    plan.clear ||
    plan.remove?.length ||
    plan.drawings?.length ||
    plan.indicators?.length,
  );
}

const BINANCE_INTERVALS: Record<string, string> = {
  "1": "1m",
  "5": "5m",
  "15": "15m",
  "30": "30m",
  "60": "1h",
  "240": "4h",
  D: "1d",
  W: "1w",
};

async function fetchCryptoBars(
  symbol: string,
  timeframe: string,
  limit: number,
  signal?: AbortSignal,
): Promise<ChartAiBar[]> {
  const interval = BINANCE_INTERVALS[timeframe] ?? "1h";
  const response = await fetch(
    `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${limit}`,
    { signal },
  );
  if (!response.ok) throw new Error(`Could not load ${symbol} candles from Binance.`);
  const rows = (await response.json()) as unknown;
  if (!Array.isArray(rows)) throw new Error(`Unexpected candle response for ${symbol}.`);
  return rows
    .map((row): ChartAiBar | null => {
      if (!Array.isArray(row)) return null;
      const time = Number(row[0]);
      const open = Number(row[1]);
      const high = Number(row[2]);
      const low = Number(row[3]);
      const close = Number(row[4]);
      const volume = Number(row[5]);
      if (![time, open, high, low, close].every((value) => Number.isFinite(value))) return null;
      return { time, open, high, low, close, volume: Number.isFinite(volume) ? volume : 0 };
    })
    .filter((bar): bar is ChartAiBar => bar !== null);
}

async function fetchLseChartBars(
  symbol: string,
  timeframe: string,
  limit: number,
  signal?: AbortSignal,
): Promise<ChartAiBar[]> {
  const payload = await api.marketBars(symbol, timeframe, limit, signal);
  if (payload.needsApiKey) {
    throw new Error(payload.message || "Add your LSE Data API key in Settings to load this market.");
  }
  if (payload.ok === false && payload.message) throw new Error(payload.message);
  const bars = (payload.bars ?? [])
    .filter((bar) =>
      [bar.time, bar.open, bar.high, bar.low, bar.close].every((value) => Number.isFinite(value)) &&
      bar.time > 0,
    )
    .map((bar) => ({
      time: bar.time * 1000,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: Number.isFinite(bar.volume) ? bar.volume : 0,
    }));
  if (!bars.length) throw new Error(payload.message || `No candles are available for ${symbol}.`);
  return bars;
}

/**
 * Fetch the candles currently visible on the active chart (with a small buffer).
 * Uses Binance for crypto and the backend LSE Data route for stocks and FX.
 */
export async function loadAiChartBars(
  rawSymbol: string,
  timeframe: string,
  visibleRange: { from: number; to: number } | null,
  limit = 300,
  signal?: AbortSignal,
): Promise<ChartAiBar[]> {
  const symbol = bareSymbol(rawSymbol) || rawSymbol.trim().toUpperCase();
  if (!symbol) throw new Error("The chart has no active market yet.");
  const fetched = isCryptoSymbol(symbol)
    ? await fetchCryptoBars(symbol, timeframe, limit, signal)
    : await fetchLseChartBars(symbol, timeframe, limit, signal);
  const sorted = cleanBars(fetched);
  if (!sorted.length) throw new Error(`No visible candles are available for ${symbol}.`);
  if (visibleRange && Number.isFinite(visibleRange.from) && Number.isFinite(visibleRange.to)) {
    const span = Math.max(visibleRange.to - visibleRange.from, 1);
    const from = visibleRange.from - span * 0.08;
    const to = visibleRange.to + span * 0.02;
    const inView = sorted.filter((bar) => bar.time >= from && bar.time <= to);
    if (inView.length >= 12) return inView.slice(-280);
  }
  return sorted.slice(-220);
}
