/**
 * LuxAlgo Library — Volatility family (4 native indicators).
 * Predictive Ranges, Average Daily Range, NR4 & NR7 with Breakouts,
 * Volatility Contraction Pattern.
 */

import type { DrawingBox, DrawingLine, InputValue, MarkerPoint, NativeIndicatorDescriptor, OHLCV } from "@luxalgo/vela/plugin";
import {
  AMBER,
  AMBER_FILL,
  GREEN,
  ICE,
  ICE_FILL,
  RED,
  RED_FILL,
  atr,
  barInterval,
  clamp,
  highest,
  inputBool,
  inputNumber,
  inputString,
  lineSeries,
  lowest,
  makeBox,
  makeLine,
  makeNative,
  markersSeries,
  pointsFrom,
  sma,
  sourceValues,
  zonedParts,
} from "./kovaLuxMath";

// ── 1. Predictive Ranges ────────────────────────────────────────────────────

export function computePredictiveRanges(
  bars: readonly OHLCV[],
  source: string,
  length: number,
  factor: number,
): {
  r2: Array<number | null>;
  r1: Array<number | null>;
  avg: Array<number | null>;
  s1: Array<number | null>;
  s2: Array<number | null>;
} {
  const src = sourceValues(bars, source);
  const atrArr = atr(bars, length);
  const n = bars.length;
  const r2: Array<number | null> = new Array(n).fill(null);
  const r1: Array<number | null> = new Array(n).fill(null);
  const avgArr: Array<number | null> = new Array(n).fill(null);
  const s1: Array<number | null> = new Array(n).fill(null);
  const s2: Array<number | null> = new Array(n).fill(null);
  if (!n) return { r2, r1, avg: avgArr, s1, s2 };
  let avg = src[0]!;
  let holdAtr = 0;
  for (let i = 0; i < n; i += 1) {
    const atrVal = (atrArr[i] ?? 0) * factor;
    const prevAvg = avg;
    if (src[i]! - avg > atrVal) avg += atrVal;
    else if (avg - src[i]! > atrVal) avg -= atrVal;
    if (i === 0 || avg !== prevAvg) holdAtr = atrVal / 2;
    avgArr[i] = avg;
    r1[i] = avg + holdAtr;
    r2[i] = avg + holdAtr * 2;
    s1[i] = avg - holdAtr;
    s2[i] = avg - holdAtr * 2;
  }
  return { r2, r1, avg: avgArr, s1, s2 };
}

export const predictiveRangesDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.predictive-ranges",
  "Predictive Ranges (LuxAlgo)",
  "Predictive Ranges",
  "price",
  true,
  [
    { key: "length", title: "Length", type: "int", defval: 200, min: 2, max: 500 },
    { key: "factor", title: "Factor", type: "float", defval: 6, min: 0.5, max: 20, step: 0.5 },
    { key: "source", title: "Source", type: "string", defval: "close", options: ["close", "hl2", "hlc3", "ohlc4"] },
  ],
  { length: 200, factor: 6, source: "close" },
  (bars, inputs) => {
    const length = Math.max(2, Math.round(inputNumber(inputs, "length", 200)));
    const factor = Math.max(0.5, inputNumber(inputs, "factor", 6));
    const source = inputString(inputs, "source", "close");
    const result = computePredictiveRanges(bars, source, length, factor);
    return {
      series: [
        lineSeries("pr-r2", "PR Upper 2", pointsFrom(bars, result.r2), "rgba(229,9,20,0.55)", { width: 1, lineStyle: "dashed", overlay: true }),
        lineSeries("pr-r1", "PR Upper 1", pointsFrom(bars, result.r1), RED, { width: 1, overlay: true }),
        lineSeries("pr-avg", "PR Average", pointsFrom(bars, result.avg), ICE, { width: 2, overlay: true }),
        lineSeries("pr-s1", "PR Lower 1", pointsFrom(bars, result.s1), GREEN, { width: 1, overlay: true }),
        lineSeries("pr-s2", "PR Lower 2", pointsFrom(bars, result.s2), "rgba(34,197,94,0.55)", { width: 1, lineStyle: "dashed", overlay: true }),
      ],
      fills: [
        { id: "pr-fill-upper", paneId: "", fromSeriesId: "pr-r2", toSeriesId: "pr-r1", color: RED_FILL, overlay: true },
        { id: "pr-fill-lower", paneId: "", fromSeriesId: "pr-s1", toSeriesId: "pr-s2", color: GREEN_FILL, overlay: true },
      ],
    };
  },
  { multiInstance: true },
);

// ── 2. Average Daily Range ──────────────────────────────────────────────────

interface DayBucket {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  startIndex: number;
  endIndex: number;
}

export function computeAverageDailyRange(
  bars: readonly OHLCV[],
  adrLength: number,
  rangeBasis: string,
): {
  high: Array<number | null>;
  low: Array<number | null>;
  mid: Array<number | null>;
  open: Array<number | null>;
} {
  const n = bars.length;
  const high: Array<number | null> = new Array(n).fill(null);
  const low: Array<number | null> = new Array(n).fill(null);
  const mid: Array<number | null> = new Array(n).fill(null);
  const openArr: Array<number | null> = new Array(n).fill(null);
  if (!n) return { high, low, mid, open: openArr };
  const len = Math.max(1, Math.round(adrLength));
  const buckets: DayBucket[] = [];
  const dayIndex: number[] = new Array(n).fill(0);
  for (let i = 0; i < n; i += 1) {
    const bar = bars[i]!;
    const date = zonedParts(bar.time, "Etc/UTC").date;
    const last = buckets[buckets.length - 1];
    if (!last || last.date !== date) {
      buckets.push({ date, open: bar.open, high: bar.high, low: bar.low, close: bar.close, startIndex: i, endIndex: i });
    } else {
      last.high = Math.max(last.high, bar.high);
      last.low = Math.min(last.low, bar.low);
      last.close = bar.close;
      last.endIndex = i;
    }
    dayIndex[i] = buckets.length - 1;
  }
  const barRanges = bars.map((bar) => bar.high - bar.low);
  const rollingRange = sma(barRanges, len);
  for (let i = 0; i < n; i += 1) {
    const d = dayIndex[i]!;
    const bucket = buckets[d]!;
    let adr: number | null = null;
    if (rangeBasis === "Regular session") {
      adr = rollingRange[i];
    } else {
      const completed = buckets.slice(Math.max(0, d - len), d);
      if (completed.length) {
        adr = completed.reduce((sum, item) => sum + (item.high - item.low), 0) / completed.length;
      }
    }
    if (adr == null) continue;
    const dayOpen = bucket.open;
    openArr[i] = dayOpen;
    high[i] = dayOpen + adr;
    low[i] = dayOpen - adr;
    mid[i] = dayOpen;
  }
  return { high, low, mid, open: openArr };
}

export const averageDailyRangeDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.average-daily-range",
  "Average Daily Range (LuxAlgo)",
  "ADR",
  "price",
  true,
  [
    { key: "adrLength", title: "ADR Length", type: "int", defval: 14, min: 1, max: 100 },
    { key: "rangeBasis", title: "Range Basis", type: "string", defval: "Daily", options: ["Daily", "Regular session"] },
    { key: "showDailyOpen", title: "Show Daily Open", type: "bool", defval: true },
    { key: "showMidpoint", title: "Show ADR Midpoint", type: "bool", defval: true },
  ],
  { adrLength: 14, rangeBasis: "Daily", showDailyOpen: true, showMidpoint: true },
  (bars, inputs) => {
    const adrLength = Math.max(1, Math.round(inputNumber(inputs, "adrLength", 14)));
    const rangeBasis = inputString(inputs, "rangeBasis", "Daily");
    const showDailyOpen = inputBool(inputs, "showDailyOpen", true);
    const showMidpoint = inputBool(inputs, "showMidpoint", true);
    const result = computeAverageDailyRange(bars, adrLength, rangeBasis);
    const series = [
      lineSeries("adr-high", "ADR High", pointsFrom(bars, result.high), RED, { width: 1, lineStyle: "dashed", overlay: true }),
      lineSeries("adr-low", "ADR Low", pointsFrom(bars, result.low), GREEN, { width: 1, lineStyle: "dashed", overlay: true }),
    ];
    if (showMidpoint) series.push(lineSeries("adr-mid", "ADR Midpoint", pointsFrom(bars, result.mid), ICE, { width: 1, lineStyle: "dotted", overlay: true }));
    if (showDailyOpen) series.push(lineSeries("adr-open", "Daily Open", pointsFrom(bars, result.open), AMBER, { width: 1, lineStyle: "dotted", overlay: true }));
    return { series };
  },
  { multiInstance: true },
);

// ── 3. NR4 & NR7 with Breakouts ─────────────────────────────────────────────

interface NrPattern {
  index: number;
  time: number;
  high: number;
  low: number;
  mean: number;
  label: "NR4" | "NR7";
  endIndex: number;
  paused: boolean;
  broken: boolean;
}

export function computeNrPatterns(
  bars: readonly OHLCV[],
  patternType: string,
  maxBars: number,
): { boxes: DrawingBox[]; markers: MarkerPoint[] } {
  const n = bars.length;
  const ranges = bars.map((bar) => bar.high - bar.low);
  const boxes: DrawingBox[] = [];
  const markers: MarkerPoint[] = [];
  const patterns: NrPattern[] = [];
  let active: NrPattern | null = null;
  const interval = barInterval(bars);
  const maxExtend = Math.max(1, Math.round(maxBars));

  const closeActive = (endIndex: number) => {
    if (active) {
      active.endIndex = endIndex;
      patterns.push(active);
      active = null;
    }
  };

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i]!;
    const range = ranges[i]!;
    const isNR4 = i >= 3 && range < Math.min(ranges[i - 1]!, ranges[i - 2]!, ranges[i - 3]!);
    const isNR7 = i >= 6 && range < Math.min(ranges[i - 1]!, ranges[i - 2]!, ranges[i - 3]!, ranges[i - 4]!, ranges[i - 5]!, ranges[i - 6]!);
    const isPattern = patternType === "NR4" ? isNR4 : patternType === "NR7" ? isNR7 : isNR4;
    if (isPattern) {
      closeActive(i);
      active = {
        index: i,
        time: bar.time,
        high: bar.high,
        low: bar.low,
        mean: (bar.high + bar.low) / 2,
        label: isNR7 ? "NR7" : "NR4",
        endIndex: i,
        paused: false,
        broken: false,
      };
    }
    if (active) {
      if (active.paused) {
        if (bar.low <= active.mean && bar.high >= active.mean) active.paused = false;
      } else if (bar.close > active.high) {
        markers.push({ time: bar.time, position: "belowBar", shape: "arrowUp", color: GREEN, text: `${active.label} Breakout ↑`, size: "tiny" });
        active.paused = true;
        active.broken = true;
      } else if (bar.close < active.low) {
        markers.push({ time: bar.time, position: "aboveBar", shape: "arrowDown", color: RED, text: `${active.label} Breakout ↓`, size: "tiny" });
        active.paused = true;
        active.broken = true;
      }
      active.endIndex = i;
      if (i - active.index >= maxExtend) closeActive(i);
    }
  }
  closeActive(n - 1);
  for (const pattern of patterns) {
    const right = Math.max(bars[pattern.endIndex]?.time ?? pattern.time + interval, pattern.time + interval);
    const isNr7 = pattern.label === "NR7";
    boxes.push(
      makeBox(
        `nr-${pattern.index}`,
        pattern.time,
        right,
        pattern.high,
        pattern.low,
        isNr7 ? AMBER_FILL : ICE_FILL,
        isNr7 ? AMBER : ICE,
        pattern.label,
      ),
    );
  }
  return { boxes: boxes.slice(-60), markers };
}

export const nr4Nr7Descriptor: NativeIndicatorDescriptor = makeNative(
  "lux.nr4-nr7",
  "NR4 & NR7 with Breakouts (LuxAlgo)",
  "NR4/NR7",
  "price",
  true,
  [
    { key: "patternType", title: "Pattern Type", type: "string", defval: "Both", options: ["NR4", "NR7", "Both"] },
    { key: "maxBars", title: "Max Extension Bars", type: "int", defval: 20, min: 1, max: 200 },
  ],
  { patternType: "Both", maxBars: 20 },
  (bars, inputs) => {
    const patternType = inputString(inputs, "patternType", "Both");
    const maxBars = Math.max(1, Math.round(inputNumber(inputs, "maxBars", 20)));
    const result = computeNrPatterns(bars, patternType, maxBars);
    const series = result.markers.length ? [markersSeries("nr-markers", "NR Breakouts", result.markers, true)] : [];
    return { series, boxes: result.boxes };
  },
);

// ── 4. Volatility Contraction Pattern ───────────────────────────────────────

interface Pivot {
  index: number;
  time: number;
  price: number;
  type: "H" | "L";
}

interface Contraction {
  highIndex: number;
  highTime: number;
  high: number;
  lowIndex: number;
  lowTime: number;
  low: number;
  depth: number;
}

export function computeVcp(
  bars: readonly OHLCV[],
  swingLength: number,
  minContractions: number,
  maxContractions: number,
  maxDepthRatio: number,
  qualifyUptrend: boolean,
  trendSmaLength: number,
  yearlyLookback: number,
  maxBelowHigh: number,
  minAboveLow: number,
  requireVolume: boolean,
  volumeAvgLength: number,
  breakoutVolumeMult: number,
): { boxes: DrawingBox[]; lines: DrawingLine[]; markers: MarkerPoint[] } {
  const n = bars.length;
  const swing = Math.max(1, Math.round(swingLength));
  const minC = Math.max(1, Math.round(minContractions));
  const maxC = Math.max(minC, Math.round(maxContractions));
  const closes = bars.map((bar) => bar.close);
  const highs = bars.map((bar) => bar.high);
  const lows = bars.map((bar) => bar.low);
  const volumes = bars.map((bar) => bar.volume ?? 0);
  const smaTrend = sma(closes, trendSmaLength);
  const volAvg = sma(volumes, volumeAvgLength);
  const highRange = highest(highs, yearlyLookback);
  const lowRange = lowest(lows, yearlyLookback);

  const pivots: Pivot[] = [];
  const contractions: Contraction[] = [];
  const markers: MarkerPoint[] = [];
  let lastHigh: Pivot | null = null;
  let lastLow: Pivot | null = null;
  let activeBase: { contractions: Contraction[]; pivot: number; stop: number; startIndex: number; valid: boolean } | null = null;
  let lastBreakoutIndex = -1;

  for (let i = 0; i < n; i += 1) {
    const p = i - swing;
    if (p >= swing) {
      let isHigh = true;
      let isLow = true;
      for (let j = p - swing; j <= p + swing; j += 1) {
        if (j === p) continue;
        if (highs[j]! >= highs[p]!) isHigh = false;
        if (lows[j]! <= lows[p]!) isLow = false;
      }
      if (isHigh) {
        const pivot: Pivot = { index: p, time: bars[p]!.time, price: highs[p]!, type: "H" };
        pivots.push(pivot);
        lastHigh = pivot;
      }
      if (isLow) {
        const pivot: Pivot = { index: p, time: bars[p]!.time, price: lows[p]!, type: "L" };
        pivots.push(pivot);
        lastLow = pivot;
        if (lastHigh && lastHigh.index < pivot.index) {
          const depth = lastHigh.price > 0 ? (lastHigh.price - pivot.price) / lastHigh.price : 0;
          contractions.push({
            highIndex: lastHigh.index,
            highTime: lastHigh.time,
            high: lastHigh.price,
            lowIndex: pivot.index,
            lowTime: pivot.time,
            low: pivot.price,
            depth,
          });
          if (contractions.length > maxC * 2) contractions.splice(0, contractions.length - maxC * 2);
        }
      }
    }

    const recent = contractions.slice(-maxC);
    if (recent.length >= minC) {
      let tightening = true;
      for (let j = 1; j < recent.length; j += 1) {
        if (recent[j]!.depth > recent[j - 1]!.depth * maxDepthRatio) {
          tightening = false;
          break;
        }
      }
      const last = recent[recent.length - 1]!;
      const trendOk =
        !qualifyUptrend ||
        (smaTrend[i] != null &&
          closes[i]! > smaTrend[i]! &&
          highRange[i] != null &&
          lowRange[i] != null &&
          closes[i]! >= highRange[i]! * (1 - maxBelowHigh / 100) &&
          closes[i]! >= lowRange[i]! * (1 + minAboveLow / 100));
      const volumeOk = !requireVolume || (volAvg[i] != null && volumes[last.lowIndex]! < volAvg[i]!);
      if (tightening && trendOk && volumeOk) {
        activeBase = { contractions: recent, pivot: last.high, stop: last.low, startIndex: recent[0]!.highIndex, valid: true };
        if (closes[i]! > last.high && i > lastBreakoutIndex) {
          const breakoutVolumeOk = !requireVolume || (volAvg[i] != null && volumes[i]! > volAvg[i]! * breakoutVolumeMult);
          if (breakoutVolumeOk) {
            markers.push({ time: bars[i]!.time, position: "belowBar", shape: "arrowUp", color: GREEN, text: "VCP Breakout", size: "tiny" });
            lastBreakoutIndex = i;
          }
        }
        if (closes[i]! < last.low) activeBase.valid = false;
      } else if (activeBase && closes[i]! < activeBase.stop) {
        activeBase.valid = false;
      }
    } else if (activeBase && closes[i]! < activeBase.stop) {
      activeBase.valid = false;
    }
  }

  const boxes: DrawingBox[] = [];
  const lines: DrawingLine[] = [];
  if (activeBase && activeBase.valid) {
    const base = activeBase;
    const right = bars[n - 1]!.time;
    base.contractions.forEach((contraction, index) => {
      boxes.push(
        makeBox(
          `vcp-t${index + 1}`,
          contraction.highTime,
          contraction.lowTime,
          contraction.high,
          contraction.low,
          index === base.contractions.length - 1 ? GREEN_FILL : ICE_FILL,
          index === base.contractions.length - 1 ? GREEN : ICE,
          `T${index + 1} ${(contraction.depth * 100).toFixed(1)}%`,
        ),
      );
    });
    lines.push(makeLine("vcp-pivot", base.contractions[base.contractions.length - 1]!.highTime, right, base.pivot, AMBER, "dashed", 1));
    lines.push(makeLine("vcp-stop", base.contractions[base.contractions.length - 1]!.lowTime, right, base.stop, RED, "dotted", 1));
  }
  return { boxes: boxes.slice(-8), lines, markers };
}

export const vcpDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.volatility-contraction",
  "Volatility Contraction Pattern (LuxAlgo)",
  "VCP",
  "price",
  true,
  [
    { key: "swingLength", title: "Swing Length", type: "int", defval: 5, min: 1, max: 30 },
    { key: "minContractions", title: "Min Contractions", type: "int", defval: 2, min: 1, max: 6 },
    { key: "maxContractions", title: "Max Contractions", type: "int", defval: 4, min: 1, max: 8 },
    { key: "maxDepthRatio", title: "Max Depth Ratio", type: "float", defval: 0.75, min: 0.1, max: 1, step: 0.05 },
    { key: "qualifyUptrend", title: "Qualify the Uptrend", type: "bool", defval: true },
    { key: "trendSmaLength", title: "Trend SMA Length", type: "int", defval: 200, min: 10, max: 500 },
    { key: "yearlyLookback", title: "Yearly Range Lookback", type: "int", defval: 252, min: 20, max: 500 },
    { key: "maxBelowHigh", title: "Max % Below Range High", type: "float", defval: 25, min: 0, max: 100, step: 1 },
    { key: "minAboveLow", title: "Min % Above Range Low", type: "float", defval: 30, min: 0, max: 500, step: 1 },
    { key: "requireVolume", title: "Require Volume Signature", type: "bool", defval: true },
    { key: "volumeAvgLength", title: "Volume Average Length", type: "int", defval: 50, min: 5, max: 200 },
    { key: "breakoutVolumeMult", title: "Breakout Volume Multiplier", type: "float", defval: 1.5, min: 1, max: 10, step: 0.1 },
  ],
  {
    swingLength: 5,
    minContractions: 2,
    maxContractions: 4,
    maxDepthRatio: 0.75,
    qualifyUptrend: true,
    trendSmaLength: 200,
    yearlyLookback: 252,
    maxBelowHigh: 25,
    minAboveLow: 30,
    requireVolume: true,
    volumeAvgLength: 50,
    breakoutVolumeMult: 1.5,
  },
  (bars, inputs) => {
    const swingLength = Math.max(1, Math.round(inputNumber(inputs, "swingLength", 5)));
    const minContractions = Math.max(1, Math.round(inputNumber(inputs, "minContractions", 2)));
    const maxContractions = Math.max(minContractions, Math.round(inputNumber(inputs, "maxContractions", 4)));
    const maxDepthRatio = clamp(inputNumber(inputs, "maxDepthRatio", 0.75), 0.1, 1);
    const qualifyUptrend = inputBool(inputs, "qualifyUptrend", true);
    const trendSmaLength = Math.max(10, Math.round(inputNumber(inputs, "trendSmaLength", 200)));
    const yearlyLookback = Math.max(20, Math.round(inputNumber(inputs, "yearlyLookback", 252)));
    const maxBelowHigh = inputNumber(inputs, "maxBelowHigh", 25);
    const minAboveLow = inputNumber(inputs, "minAboveLow", 30);
    const requireVolume = inputBool(inputs, "requireVolume", true);
    const volumeAvgLength = Math.max(5, Math.round(inputNumber(inputs, "volumeAvgLength", 50)));
    const breakoutVolumeMult = Math.max(1, inputNumber(inputs, "breakoutVolumeMult", 1.5));
    const result = computeVcp(
      bars,
      swingLength,
      minContractions,
      maxContractions,
      maxDepthRatio,
      qualifyUptrend,
      trendSmaLength,
      yearlyLookback,
      maxBelowHigh,
      minAboveLow,
      requireVolume,
      volumeAvgLength,
      breakoutVolumeMult,
    );
    const series = result.markers.length ? [markersSeries("vcp-markers", "VCP Breakouts", result.markers, true)] : [];
    return { series, boxes: result.boxes, lines: result.lines };
  },
);

export const LUX_VOLATILITY_INDICATORS: NativeIndicatorDescriptor[] = [
  predictiveRangesDescriptor,
  averageDailyRangeDescriptor,
  nr4Nr7Descriptor,
  vcpDescriptor,
];

export const LUX_VOLATILITY_CATALOG = [
  { id: "lux-predictive-ranges", name: "Predictive Ranges", type: "lux.predictive-ranges", family: "Volatility" },
  { id: "lux-adr", name: "Average Daily Range", type: "lux.average-daily-range", family: "Volatility" },
  { id: "lux-nr4-nr7", name: "NR4 & NR7 with Breakouts", type: "lux.nr4-nr7", family: "Volatility" },
  { id: "lux-vcp", name: "Volatility Contraction Pattern", type: "lux.volatility-contraction", family: "Volatility" },
];

export type { InputValue };
