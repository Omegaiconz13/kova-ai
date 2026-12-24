/**
 * LuxAlgo Library — Volume & Order Flow family (4 native indicators).
 * Anchored VWAP, Elastic Volume-weighted MA, Volume-adjusted MA, Absorption.
 */

import type { DrawingBox, MarkerPoint, NativeIndicatorDescriptor, OHLCV } from "@luxalgo/vela/plugin";
import {
  AMBER,
  GREEN,
  GREEN_FILL,
  ICE,
  ICE_FILL,
  RED,
  RED_FILL,
  VIOLET,
  atr,
  clamp,
  ema,
  inputBool,
  inputNumber,
  inputString,
  lineSeries,
  makeBox,
  makeNative,
  markersSeries,
  pointsFrom,
  sma,
  sourceValues,
  swingPivots,
} from "./kovaLuxMath";

// ── 1. Anchored VWAP ────────────────────────────────────────────────────────

export function computeAnchoredVwap(
  bars: readonly OHLCV[],
  source: string,
  anchorBars: number,
  mult: number,
): { vwap: Array<number | null>; upper: Array<number | null>; lower: Array<number | null> } {
  const n = bars.length;
  const src = sourceValues(bars, source);
  const start = Math.max(0, n - Math.max(1, Math.round(anchorBars)));
  const vwap: Array<number | null> = new Array(n).fill(null);
  const upper: Array<number | null> = new Array(n).fill(null);
  const lower: Array<number | null> = new Array(n).fill(null);
  let pv = 0;
  let vol = 0;
  let pv2 = 0;
  let priceSum = 0;
  let count = 0;
  for (let i = start; i < n; i += 1) {
    const price = src[i]!;
    const v = bars[i]!.volume ?? 0;
    pv += price * v;
    pv2 += price * price * v;
    vol += v;
    priceSum += price;
    count += 1;
    const value = vol > 0 ? pv / vol : priceSum / count;
    const variance = vol > 0 ? Math.max(0, pv2 / vol - value * value) : 0;
    const sd = Math.sqrt(variance);
    vwap[i] = value;
    upper[i] = value + mult * sd;
    lower[i] = value - mult * sd;
  }
  return { vwap, upper, lower };
}

export const anchoredVwapDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.anchored-vwap",
  "Anchored VWAP (LuxAlgo)",
  "Anchored VWAP",
  "price",
  true,
  [
    { key: "anchorBars", title: "Anchor (bars back)", type: "int", defval: 100, min: 1, max: 2000 },
    { key: "source", title: "Source", type: "string", defval: "hlc3", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "bands", title: "Bands", type: "bool", defval: false },
    { key: "mult", title: "Multiplier", type: "float", defval: 2, min: 0.5, max: 5, step: 0.1 },
  ],
  (bars, inputs) => {
    const anchorBars = inputNumber(inputs, "anchorBars");
    const source = inputString(inputs, "source");
    const bands = inputBool(inputs, "bands");
    const mult = inputNumber(inputs, "mult");
    const result = computeAnchoredVwap(bars, source, anchorBars, mult);
    const series = [lineSeries("avwap", "Anchored VWAP", pointsFrom(bars, result.vwap), VIOLET, { width: 2, overlay: true })];
    const fills = [];
    if (bands) {
      series.push(
        lineSeries("avwap-upper", "Upper Band", pointsFrom(bars, result.upper), "rgba(56,189,248,0.6)", { width: 1, lineStyle: "dashed", overlay: true }),
        lineSeries("avwap-lower", "Lower Band", pointsFrom(bars, result.lower), "rgba(56,189,248,0.6)", { width: 1, lineStyle: "dashed", overlay: true }),
      );
      fills.push({ id: "avwap-fill", paneId: "", fromSeriesId: "avwap-upper", toSeriesId: "avwap-lower", color: ICE_FILL, overlay: true });
    }
    return { series, fills };
  },
  { multiInstance: true },
);

// ── 2. Elastic Volume-weighted MA ───────────────────────────────────────────

function rollingVolumeSum(volumes: readonly number[], lookback: number): number[] {
  const n = volumes.length;
  const out: number[] = new Array(n).fill(0);
  const p = Math.max(1, Math.round(lookback));
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    sum += volumes[i]!;
    if (i >= p) sum -= volumes[i - p]!;
    out[i] = sum;
  }
  return out;
}

export function computeElasticVwma(
  bars: readonly OHLCV[],
  source: string,
  budgetLookback: number,
  budgetMultiplier: number,
  secondBudgetMultiple: number,
): { fast: Array<number | null>; slow: Array<number | null> } {
  const n = bars.length;
  const src = sourceValues(bars, source);
  const volumes = bars.map((bar) => bar.volume ?? 0);
  const volSum = rollingVolumeSum(volumes, budgetLookback);
  const fast: Array<number | null> = new Array(n).fill(null);
  const slow: Array<number | null> = new Array(n).fill(null);
  if (!n) return { fast, slow };
  let fastPrev = src[0]!;
  let slowPrev = src[0]!;
  fast[0] = fastPrev;
  slow[0] = slowPrev;
  for (let i = 1; i < n; i += 1) {
    const baseBudget = volSum[i]! * budgetMultiplier;
    const budgetFast = baseBudget > 0 ? baseBudget : Math.max(1, budgetLookback);
    const budgetSlow = baseBudget > 0 ? baseBudget * secondBudgetMultiple : Math.max(1, budgetLookback * secondBudgetMultiple);
    const shareFast = clamp(volumes[i]! / budgetFast, 0, 1);
    const shareSlow = clamp(volumes[i]! / budgetSlow, 0, 1);
    fastPrev = fastPrev + shareFast * (src[i]! - fastPrev);
    slowPrev = slowPrev + shareSlow * (src[i]! - slowPrev);
    fast[i] = fastPrev;
    slow[i] = slowPrev;
  }
  return { fast, slow };
}

export const elasticVwmaDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.elastic-vwma",
  "Elastic Volume-weighted MA (LuxAlgo)",
  "Elastic VWMA",
  "price",
  true,
  [
    { key: "source", title: "Source", type: "string", defval: "close", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "budgetLookback", title: "Budget Lookback", type: "int", defval: 20, min: 1, max: 200 },
    { key: "budgetMultiplier", title: "Budget Multiplier", type: "float", defval: 1, min: 0.1, max: 10, step: 0.1 },
    { key: "showSecond", title: "Second eVWMA", type: "bool", defval: false },
    { key: "secondBudgetMultiple", title: "Second Budget Multiple", type: "float", defval: 4, min: 1, max: 20, step: 0.5 },
    { key: "showEma", title: "Comparison EMA", type: "bool", defval: false },
    { key: "emaLength", title: "EMA Length", type: "int", defval: 39, min: 1, max: 200 },
  ],
  (bars, inputs) => {
    const source = inputString(inputs, "source");
    const budgetLookback = inputNumber(inputs, "budgetLookback");
    const budgetMultiplier = inputNumber(inputs, "budgetMultiplier");
    const showSecond = inputBool(inputs, "showSecond");
    const secondBudgetMultiple = inputNumber(inputs, "secondBudgetMultiple");
    const showEma = inputBool(inputs, "showEma");
    const emaLength = inputNumber(inputs, "emaLength");
    const result = computeElasticVwma(bars, source, budgetLookback, budgetMultiplier, secondBudgetMultiple);
    const series = [lineSeries("evwma", "Elastic VWMA", pointsFrom(bars, result.fast), ICE, { width: 2, overlay: true })];
    if (showSecond) series.push(lineSeries("evwma-slow", "Elastic VWMA (Slow)", pointsFrom(bars, result.slow), AMBER, { width: 1, overlay: true }));
    if (showEma) series.push(lineSeries("evwma-ema", `EMA ${emaLength}`, pointsFrom(bars, ema(sourceValues(bars, source), emaLength)), VIOLET, { width: 1, lineStyle: "dashed", overlay: true }));
    return { series };
  },
  { multiInstance: true },
);

// ── 3. Volume-adjusted MA ───────────────────────────────────────────────────

export function computeVolumeAdjustedMa(
  bars: readonly OHLCV[],
  source: string,
  length: number,
  incrementFactor: number,
  sampleMode: string,
  sampleLength: number,
  maxLookback: number,
): Array<number | null> {
  const n = bars.length;
  const src = sourceValues(bars, source);
  const volumes = bars.map((bar) => bar.volume ?? 0);
  const fixedAvg = sampleMode === "Fixed Window" ? sma(volumes, sampleLength) : null;
  const fallback = sma(src, Math.max(1, Math.round(length)));
  const out: Array<number | null> = new Array(n).fill(null);
  let cumulativeVol = 0;
  const maxBars = Math.max(1, Math.round(maxLookback));
  for (let i = 0; i < n; i += 1) {
    cumulativeVol += volumes[i]!;
    const avgVol = sampleMode === "Fixed Window" ? fixedAvg?.[i] ?? null : cumulativeVol / (i + 1);
    if (avgVol == null || avgVol <= 0) {
      out[i] = fallback[i] ?? null;
      continue;
    }
    const increment = avgVol * incrementFactor;
    const budget = Math.max(1, Math.round(length)) * increment;
    if (budget <= 0) {
      out[i] = fallback[i] ?? null;
      continue;
    }
    let remaining = budget;
    let weighted = 0;
    let weight = 0;
    for (let j = i; j >= Math.max(0, i - maxBars + 1); j -= 1) {
      const v = volumes[j]!;
      if (v <= 0) continue;
      const take = Math.min(v, remaining);
      weighted += src[j]! * take;
      weight += take;
      remaining -= take;
      if (remaining <= 0) break;
    }
    out[i] = weight > 0 ? weighted / weight : fallback[i] ?? null;
  }
  return out;
}

export const volumeAdjustedMaDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.volume-adjusted-ma",
  "Volume-adjusted MA (LuxAlgo)",
  "Volume-adj MA",
  "price",
  true,
  [
    { key: "source", title: "Source", type: "string", defval: "close", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "length", title: "Length (Volume Increments)", type: "int", defval: 20, min: 1, max: 200 },
    { key: "incrementFactor", title: "Increment Factor", type: "float", defval: 0.67, min: 0.1, max: 2, step: 0.01 },
    { key: "sampleMode", title: "Average Volume Sample", type: "string", defval: "All Bars", options: ["All Bars", "Fixed Window"] },
    { key: "sampleLength", title: "Sample Length", type: "int", defval: 100, min: 1, max: 500 },
    { key: "maxLookback", title: "Max Lookback (Bars)", type: "int", defval: 500, min: 10, max: 2000 },
    { key: "showSma", title: "Comparison SMA", type: "bool", defval: false },
    { key: "smaLength", title: "SMA Length", type: "int", defval: 20, min: 1, max: 200 },
  ],
  (bars, inputs) => {
    const source = inputString(inputs, "source");
    const length = inputNumber(inputs, "length");
    const incrementFactor = inputNumber(inputs, "incrementFactor");
    const sampleMode = inputString(inputs, "sampleMode");
    const sampleLength = inputNumber(inputs, "sampleLength");
    const maxLookback = inputNumber(inputs, "maxLookback");
    const showSma = inputBool(inputs, "showSma");
    const smaLength = inputNumber(inputs, "smaLength");
    const values = computeVolumeAdjustedMa(bars, source, length, incrementFactor, sampleMode, sampleLength, maxLookback);
    const series = [lineSeries("vama", "Volume-adjusted MA", pointsFrom(bars, values), ICE, { width: 2, overlay: true })];
    if (showSma) series.push(lineSeries("vama-sma", `SMA ${smaLength}`, pointsFrom(bars, sma(sourceValues(bars, source), smaLength)), AMBER, { width: 1, lineStyle: "dashed", overlay: true }));
    return { series };
  },
  { multiInstance: true },
);

// ── 4. Absorption ───────────────────────────────────────────────────────────

interface AbsorptionZone {
  id: string;
  type: "support" | "resistance";
  anchorIndex: number;
  anchorTime: number;
  level: number;
  top: number;
  bottom: number;
  tests: number;
  testIndices: number[];
  flagged: boolean;
  flagIndex: number | null;
  resolved: "held" | "broken" | null;
  resolvedIndex: number | null;
  lastTestIndex: number;
}

export function computeAbsorption(
  bars: readonly OHLCV[],
  options: {
    support: boolean;
    resistance: boolean;
    swingLength: number;
    requiredTests: number;
    avgLength: number;
    elevatedVolume: number;
    narrowSpread: number;
    closeOffExtreme: number;
    zoneWidth: number;
    atrLength: number;
    breakMargin: number;
    departureDistance: number;
    zoneTimeout: number;
    testMarkers: boolean;
    resolvedZonesKept: number;
  },
): { boxes: DrawingBox[]; markers: MarkerPoint[] } {
  const n = bars.length;
  const swing = Math.max(1, Math.round(options.swingLength));
  const volumes = bars.map((bar) => bar.volume ?? 0);
  const ranges = bars.map((bar) => bar.high - bar.low);
  const atrArr = atr(bars, options.atrLength);
  const volAvg = sma(volumes, options.avgLength);
  const rangeAvg = sma(ranges, options.avgLength);
  const active: AbsorptionZone[] = [];
  const resolved: AbsorptionZone[] = [];
  const markers: MarkerPoint[] = [];
  let zoneCounter = 0;
  const pivots = swingPivots(bars, swing);

  const resolveZone = (zone: AbsorptionZone, index: number, status: "held" | "broken") => {
    zone.resolved = status;
    zone.resolvedIndex = index;
    const bar = bars[index]!;
    if (status === "held") {
      markers.push({
        time: bar.time,
        position: zone.type === "support" ? "belowBar" : "aboveBar",
        shape: "circle",
        color: GREEN,
        text: `${zone.type === "support" ? "Support" : "Resistance"} Held`,
        size: "tiny",
      });
    } else {
      markers.push({
        time: bar.time,
        position: zone.type === "support" ? "aboveBar" : "belowBar",
        shape: "circle",
        color: RED,
        text: `${zone.type === "support" ? "Support" : "Resistance"} Broken`,
        size: "tiny",
      });
    }
    const idx = active.indexOf(zone);
    if (idx >= 0) active.splice(idx, 1);
    resolved.push(zone);
    if (resolved.length > options.resolvedZonesKept) resolved.shift();
  };

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i]!;
    const p = i - swing;
    if (p >= swing) {
      const pivot = pivots[p]!;
      const atrVal = atrArr[i] ?? atrArr[p] ?? 0;
      const width = options.zoneWidth * atrVal;
      if (pivot.low && options.support) {
        zoneCounter += 1;
        active.push({
          id: `abs-s-${zoneCounter}`,
          type: "support",
          anchorIndex: p,
          anchorTime: bars[p]!.time,
          level: bars[p]!.low,
          top: bars[p]!.low + width,
          bottom: bars[p]!.low - width,
          tests: 0,
          testIndices: [],
          flagged: false,
          flagIndex: null,
          resolved: null,
          resolvedIndex: null,
          lastTestIndex: -1,
        });
      }
      if (pivot.high && options.resistance) {
        zoneCounter += 1;
        active.push({
          id: `abs-r-${zoneCounter}`,
          type: "resistance",
          anchorIndex: p,
          anchorTime: bars[p]!.time,
          level: bars[p]!.high,
          top: bars[p]!.high + width,
          bottom: bars[p]!.high - width,
          tests: 0,
          testIndices: [],
          flagged: false,
          flagIndex: null,
          resolved: null,
          resolvedIndex: null,
          lastTestIndex: -1,
        });
      }
    }

    for (const zone of [...active]) {
      if (i - zone.anchorIndex > options.zoneTimeout) {
        const idx = active.indexOf(zone);
        if (idx >= 0) active.splice(idx, 1);
        continue;
      }
      if (i <= zone.anchorIndex + swing) continue;
      const touches = bar.low <= zone.top && bar.high >= zone.bottom;
      if (touches && i !== zone.lastTestIndex) {
        const vol = volAvg[i];
        const range = rangeAvg[i];
        const elevated = vol != null && volumes[i]! >= options.elevatedVolume * vol;
        const narrow = range != null && bar.high - bar.low <= options.narrowSpread * range;
        const closeOff =
          zone.type === "support"
            ? bar.close >= bar.low + (options.closeOffExtreme / 100) * (bar.high - bar.low)
            : bar.close <= bar.high - (options.closeOffExtreme / 100) * (bar.high - bar.low);
        if (elevated && (narrow || closeOff)) {
          zone.tests += 1;
          zone.testIndices.push(i);
          zone.lastTestIndex = i;
          if (options.testMarkers) {
            markers.push({
              time: bar.time,
              position: zone.type === "support" ? "belowBar" : "aboveBar",
              shape: "circle",
              color: zone.type === "support" ? GREEN : RED,
              text: `Absorb ${zone.tests}`,
              size: "tiny",
            });
          }
          if (!zone.flagged && zone.tests >= options.requiredTests) {
            zone.flagged = true;
            zone.flagIndex = i;
          }
        }
      }
      const atrVal = atrArr[i] ?? 0;
      if (zone.type === "support") {
        if (bar.close < zone.bottom - options.breakMargin * atrVal) resolveZone(zone, i, "broken");
        else if (bar.close > zone.top + options.departureDistance * atrVal) resolveZone(zone, i, "held");
      } else if (bar.close > zone.top + options.breakMargin * atrVal) resolveZone(zone, i, "broken");
      else if (bar.close < zone.bottom - options.departureDistance * atrVal) resolveZone(zone, i, "held");
    }
  }

  const lastTime = bars[n - 1]?.time ?? 0;
  const boxes: DrawingBox[] = [];
  for (const zone of [...resolved, ...active]) {
    if (!zone.flagged && zone.tests === 0) continue;
    const right = zone.resolvedIndex != null ? bars[zone.resolvedIndex]!.time : lastTime;
    const isSupport = zone.type === "support";
    const status = zone.resolved ? ` · ${zone.resolved}` : zone.flagged ? " · flagged" : "";
    boxes.push(
      makeBox(
        zone.id,
        zone.anchorTime,
        right,
        zone.top,
        zone.bottom,
        isSupport ? GREEN_FILL : RED_FILL,
        isSupport ? GREEN : RED,
        `${isSupport ? "Support" : "Resistance"} ×${zone.tests}${status}`,
        { borderStyle: zone.resolved === "broken" ? "dotted" : "solid" },
      ),
    );
  }
  return { boxes: boxes.slice(-30), markers: markers.slice(-120) };
}

export const absorptionDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.absorption",
  "Absorption (LuxAlgo)",
  "Absorption",
  "price",
  true,
  [
    { key: "support", title: "Support Absorption (Bullish)", type: "bool", defval: true },
    { key: "resistance", title: "Resistance Absorption (Bearish)", type: "bool", defval: true },
    { key: "swingLength", title: "Swing Length", type: "int", defval: 5, min: 1, max: 30 },
    { key: "requiredTests", title: "Required Tests", type: "int", defval: 3, min: 1, max: 10 },
    { key: "avgLength", title: "Average Length", type: "int", defval: 20, min: 2, max: 200 },
    { key: "elevatedVolume", title: "Elevated Volume", type: "float", defval: 1.5, min: 1, max: 10, step: 0.1 },
    { key: "narrowSpread", title: "Narrow Spread", type: "float", defval: 0.75, min: 0.1, max: 2, step: 0.05 },
    { key: "closeOffExtreme", title: "Close Off Extreme %", type: "float", defval: 50, min: 0, max: 100, step: 5 },
    { key: "zoneWidth", title: "Zone Width (ATR)", type: "float", defval: 0.25, min: 0.05, max: 2, step: 0.05 },
    { key: "atrLength", title: "ATR Length", type: "int", defval: 14, min: 2, max: 100 },
    { key: "breakMargin", title: "Break Margin (ATR)", type: "float", defval: 0.5, min: 0, max: 5, step: 0.1 },
    { key: "departureDistance", title: "Departure Distance (ATR)", type: "float", defval: 1, min: 0, max: 10, step: 0.1 },
    { key: "zoneTimeout", title: "Zone Timeout (bars)", type: "int", defval: 500, min: 10, max: 5000 },
    { key: "testMarkers", title: "Test Markers", type: "bool", defval: true },
    { key: "resolvedZonesKept", title: "Resolved Zones Kept", type: "int", defval: 8, min: 0, max: 50 },
  ],
  (bars, inputs) => {
    const result = computeAbsorption(bars, {
      support: inputBool(inputs, "support"),
      resistance: inputBool(inputs, "resistance"),
      swingLength: inputNumber(inputs, "swingLength"),
      requiredTests: inputNumber(inputs, "requiredTests"),
      avgLength: inputNumber(inputs, "avgLength"),
      elevatedVolume: inputNumber(inputs, "elevatedVolume"),
      narrowSpread: inputNumber(inputs, "narrowSpread"),
      closeOffExtreme: inputNumber(inputs, "closeOffExtreme"),
      zoneWidth: inputNumber(inputs, "zoneWidth"),
      atrLength: inputNumber(inputs, "atrLength"),
      breakMargin: inputNumber(inputs, "breakMargin"),
      departureDistance: inputNumber(inputs, "departureDistance"),
      zoneTimeout: inputNumber(inputs, "zoneTimeout"),
      testMarkers: inputBool(inputs, "testMarkers"),
      resolvedZonesKept: inputNumber(inputs, "resolvedZonesKept"),
    });
    const series = result.markers.length ? [markersSeries("absorption-markers", "Absorption Tests", result.markers, true)] : [];
    return { series, boxes: result.boxes };
  });

export const LUX_VOLUME_INDICATORS: NativeIndicatorDescriptor[] = [
  anchoredVwapDescriptor,
  elasticVwmaDescriptor,
  volumeAdjustedMaDescriptor,
  absorptionDescriptor,
];
