/**
 * LuxAlgo Library — Trend family (8 native indicators).
 * Formulas follow the published LuxAlgo Library descriptions and the
 * standard constructions they document (Halftrend, Gann HiLo, Trend Magic,
 * FRAMA, T3, Coral Trend, Ehlers SuperSmoother, Polynomial Regression Band).
 */

import type { MarkerPoint, NativeIndicatorDescriptor, OHLCV } from "@luxalgo/vela/plugin";
import {
  AMBER,
  GREEN,
  ICE,
  ICE_FILL,
  RED,
  atr,
  clamp,
  ema,
  highest,
  inputBool,
  inputNumber,
  inputString,
  lineSeries,
  lowest,
  makeNative,
  markersSeries,
  pointsFrom,
  polyFit,
  sma,
  sourceValues,
} from "./kovaLuxMath";

function emaNum(values: readonly number[], period: number): number[] {
  return ema(values, period).map((value) => value ?? 0);
}

// ── 1. Halftrend ────────────────────────────────────────────────────────────

export function computeHalftrend(
  bars: readonly OHLCV[],
  amplitude: number,
  channelDeviation: number,
  atrLength: number,
): {
  ht: Array<number | null>;
  up: Array<number | null>;
  down: Array<number | null>;
  atrHigh: Array<number | null>;
  atrLow: Array<number | null>;
  markers: MarkerPoint[];
} {
  const n = bars.length;
  const amp = Math.max(1, Math.round(amplitude));
  const highs = bars.map((bar) => bar.high);
  const lows = bars.map((bar) => bar.low);
  const closes = bars.map((bar) => bar.close);
  const atrArr = atr(bars, atrLength);
  const highma = sma(highs, amp);
  const lowma = sma(lows, amp);
  const highPrice = highest(highs, amp);
  const lowPrice = lowest(lows, amp);

  const ht: Array<number | null> = new Array(n).fill(null);
  const upArr: Array<number | null> = new Array(n).fill(null);
  const downArr: Array<number | null> = new Array(n).fill(null);
  const atrHigh: Array<number | null> = new Array(n).fill(null);
  const atrLow: Array<number | null> = new Array(n).fill(null);
  const markers: MarkerPoint[] = [];

  let trend = 0;
  let nextTrend = 0;
  let maxLowPrice = lows[0] ?? 0;
  let minHighPrice = highs[0] ?? 0;
  let up: number | null = null;
  let down: number | null = null;
  let prevTrend: number | null = null;

  for (let i = 0; i < n; i += 1) {
    const atrVal = atrArr[i] ?? 0;
    const atr2 = atrVal / 2;
    const dev = channelDeviation * atr2;
    const hp = highPrice[i] ?? highs[i]!;
    const lp = lowPrice[i] ?? lows[i]!;
    const hm = highma[i] ?? highs[i]!;
    const lm = lowma[i] ?? lows[i]!;
    const prevLow = i > 0 ? lows[i - 1]! : lows[i]!;
    const prevHigh = i > 0 ? highs[i - 1]! : highs[i]!;
    const trendBefore = prevTrend;

    if (nextTrend === 1) {
      maxLowPrice = Math.max(lp, maxLowPrice);
      if (hm < maxLowPrice && closes[i]! < prevLow) {
        trend = 1;
        nextTrend = 0;
        minHighPrice = hp;
      }
    } else {
      minHighPrice = Math.min(hp, minHighPrice);
      if (lm > minHighPrice && closes[i]! > prevHigh) {
        trend = 0;
        nextTrend = 1;
        maxLowPrice = lp;
      }
    }

    let arrowUp = false;
    let arrowDown = false;
    if (trend === 0) {
      if (trendBefore != null && trendBefore !== 0) {
        up = down;
        arrowUp = true;
      } else {
        up = up == null ? maxLowPrice : Math.max(maxLowPrice, up);
      }
      const value = up ?? maxLowPrice;
      ht[i] = value;
      upArr[i] = value;
      atrHigh[i] = value + dev;
      atrLow[i] = value - dev;
    } else {
      if (trendBefore != null && trendBefore !== 1) {
        down = up;
        arrowDown = true;
      } else {
        down = down == null ? minHighPrice : Math.min(minHighPrice, down);
      }
      const value = down ?? minHighPrice;
      ht[i] = value;
      downArr[i] = value;
      atrHigh[i] = value + dev;
      atrLow[i] = value - dev;
    }

    if (arrowUp && trend === 0 && trendBefore === 1) {
      markers.push({ time: bars[i]!.time, position: "belowBar", shape: "arrowUp", color: GREEN, text: "Buy", size: "tiny" });
    }
    if (arrowDown && trend === 1 && trendBefore === 0) {
      markers.push({ time: bars[i]!.time, position: "aboveBar", shape: "arrowDown", color: RED, text: "Sell", size: "tiny" });
    }
    prevTrend = trend;
  }
  return { ht, up: upArr, down: downArr, atrHigh, atrLow, markers };
}

export const halftrendDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.halftrend",
  "Halftrend (LuxAlgo)",
  "Halftrend",
  "price",
  true,
  [
    { key: "amplitude", title: "Amplitude", type: "int", defval: 2, min: 1, max: 50 },
    { key: "channelDeviation", title: "Channel Deviation", type: "float", defval: 2, min: 0.1, max: 10, step: 0.1 },
    { key: "atrLength", title: "ATR Length", type: "int", defval: 100, min: 10, max: 500 },
  ],
  { amplitude: 2, channelDeviation: 2, atrLength: 100 },
  (bars, inputs) => {
    const amplitude = Math.max(1, Math.round(inputNumber(inputs, "amplitude", 2)));
    const channelDeviation = Math.max(0.1, inputNumber(inputs, "channelDeviation", 2));
    const atrLength = Math.max(10, Math.round(inputNumber(inputs, "atrLength", 100)));
    const result = computeHalftrend(bars, amplitude, channelDeviation, atrLength);
    const series = [
      lineSeries("halftrend-up", "Halftrend Up", pointsFrom(bars, result.up), GREEN, { width: 2, overlay: true }),
      lineSeries("halftrend-down", "Halftrend Down", pointsFrom(bars, result.down), RED, { width: 2, overlay: true }),
      lineSeries("halftrend-atr-high", "ATR High", pointsFrom(bars, result.atrHigh), "rgba(229,9,20,0.55)", { width: 1, lineStyle: "dashed", overlay: true }),
      lineSeries("halftrend-atr-low", "ATR Low", pointsFrom(bars, result.atrLow), "rgba(34,197,94,0.55)", { width: 1, lineStyle: "dashed", overlay: true }),
    ];
    if (result.markers.length) series.push(markersSeries("halftrend-markers", "Halftrend Signals", result.markers, true));
    return {
      series,
      fills: [
        { id: "halftrend-channel", paneId: "", fromSeriesId: "halftrend-atr-high", toSeriesId: "halftrend-atr-low", color: "rgba(56,189,248,0.06)", overlay: true },
      ],
    };
  },
  { multiInstance: true },
);

// ── 2. Gann HiLo Activator ──────────────────────────────────────────────────

function vwmaSeries(values: readonly number[], volumes: readonly number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  const p = Math.max(1, Math.round(period));
  for (let i = p - 1; i < values.length; i += 1) {
    let pv = 0;
    let vol = 0;
    for (let j = i - p + 1; j <= i; j += 1) {
      const v = volumes[j] ?? 0;
      pv += values[j]! * v;
      vol += v;
    }
    out[i] = vol > 0 ? pv / vol : values[i]!;
  }
  return out;
}

export function computeGannHiLo(
  bars: readonly OHLCV[],
  length: number,
  averageType: string,
): { up: Array<number | null>; down: Array<number | null>; markers: MarkerPoint[] } {
  const n = bars.length;
  const p = Math.max(1, Math.round(length));
  const highs = bars.map((bar) => bar.high);
  const lows = bars.map((bar) => bar.low);
  const closes = bars.map((bar) => bar.close);
  const volumes = bars.map((bar) => bar.volume ?? 0);
  const highAvg =
    averageType === "EMA" ? ema(highs, p) : averageType === "VWMA" ? vwmaSeries(highs, volumes, p) : sma(highs, p);
  const lowAvg =
    averageType === "EMA" ? ema(lows, p) : averageType === "VWMA" ? vwmaSeries(lows, volumes, p) : sma(lows, p);

  const up: Array<number | null> = new Array(n).fill(null);
  const down: Array<number | null> = new Array(n).fill(null);
  const markers: MarkerPoint[] = [];
  let trend: 1 | -1 = 1;
  for (let i = 0; i < n; i += 1) {
    const hi = highAvg[i];
    const lo = lowAvg[i];
    if (hi == null || lo == null) continue;
    let flipped: 1 | -1 | 0 = 0;
    if (i > 0) {
      const prevHi = highAvg[i - 1];
      const prevLo = lowAvg[i - 1];
      if (prevHi != null && prevLo != null) {
        if (trend === 1 && closes[i]! < prevLo) {
          trend = -1;
          flipped = -1;
        } else if (trend === -1 && closes[i]! > prevHi) {
          trend = 1;
          flipped = 1;
        }
      }
    }
    const value = trend === 1 ? lo : hi;
    if (trend === 1) up[i] = value;
    else down[i] = value;
    if (flipped === 1) {
      markers.push({ time: bars[i]!.time, position: "belowBar", shape: "arrowUp", color: GREEN, text: "Buy", size: "tiny" });
    } else if (flipped === -1) {
      markers.push({ time: bars[i]!.time, position: "aboveBar", shape: "arrowDown", color: RED, text: "Sell", size: "tiny" });
    }
  }
  return { up, down, markers };
}

export const gannHiLoDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.gann-hilo",
  "Gann HiLo Activator (LuxAlgo)",
  "Gann HiLo",
  "price",
  true,
  [
    { key: "length", title: "Length", type: "int", defval: 3, min: 1, max: 100 },
    { key: "averageType", title: "Average Type", type: "string", defval: "SMA", options: ["SMA", "EMA", "VWMA"] },
    { key: "showMarkers", title: "Flip Markers", type: "bool", defval: true },
  ],
  { length: 3, averageType: "SMA", showMarkers: true },
  (bars, inputs) => {
    const length = Math.max(1, Math.round(inputNumber(inputs, "length", 3)));
    const averageType = inputString(inputs, "averageType", "SMA");
    const showMarkers = inputBool(inputs, "showMarkers", true);
    const result = computeGannHiLo(bars, length, averageType);
    const series = [
      lineSeries("gann-hilo-up", "HiLo Up", pointsFrom(bars, result.up), GREEN, { width: 2, overlay: true }),
      lineSeries("gann-hilo-down", "HiLo Down", pointsFrom(bars, result.down), RED, { width: 2, overlay: true }),
    ];
    if (showMarkers && result.markers.length) series.push(markersSeries("gann-hilo-markers", "HiLo Flips", result.markers, true));
    return { series };
  },
  { multiInstance: true },
);

// ── 3. Trend Magic ──────────────────────────────────────────────────────────

export function computeTrendMagic(
  bars: readonly OHLCV[],
  cciLength: number,
  cciSource: string,
  atrLength: number,
  atrMult: number,
): { up: Array<number | null>; down: Array<number | null>; markers: MarkerPoint[] } {
  const n = bars.length;
  const highs = bars.map((bar) => bar.high);
  const lows = bars.map((bar) => bar.low);
  const cciArr = cciSeries(bars, cciLength, cciSource);
  const atrArr = atr(bars, atrLength);
  const up: Array<number | null> = new Array(n).fill(null);
  const down: Array<number | null> = new Array(n).fill(null);
  const markers: MarkerPoint[] = [];
  let side: 1 | -1 | 0 = 0;
  let trend = 0;
  for (let i = 0; i < n; i += 1) {
    const cciVal = cciArr[i];
    const atrVal = atrArr[i];
    if (cciVal == null || atrVal == null) continue;
    const offset = atrVal * atrMult;
    const prevSide: 1 | -1 | 0 = side;
    if (cciVal >= 0) {
      if (side === 1) trend = Math.max(trend, lows[i]! - offset);
      else {
        trend = lows[i]! - offset;
        side = 1;
      }
    } else if (side === -1) {
      trend = Math.min(trend, highs[i]! + offset);
    } else {
      trend = highs[i]! + offset;
      side = -1;
    }
    if (side === 1) up[i] = trend;
    else down[i] = trend;
    if (prevSide !== 0 && prevSide !== side) {
      if (side === 1) markers.push({ time: bars[i]!.time, position: "belowBar", shape: "arrowUp", color: GREEN, text: "Buy", size: "tiny" });
      else markers.push({ time: bars[i]!.time, position: "aboveBar", shape: "arrowDown", color: RED, text: "Sell", size: "tiny" });
    }
  }
  return { up, down, markers };
}

function cciSeries(bars: readonly OHLCV[], period: number, source: string): Array<number | null> {
  const p = Math.max(2, Math.round(period));
  const tp = sourceValues(bars, source);
  const basis = sma(tp, p);
  const out: Array<number | null> = new Array(bars.length).fill(null);
  for (let i = p - 1; i < bars.length; i += 1) {
    const mean = basis[i];
    if (mean == null) continue;
    let dev = 0;
    for (let j = i - p + 1; j <= i; j += 1) dev += Math.abs(tp[j]! - mean);
    dev /= p;
    out[i] = dev === 0 ? 0 : (tp[i]! - mean) / (0.015 * dev);
  }
  return out;
}

export const trendMagicDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.trend-magic",
  "Trend Magic (LuxAlgo)",
  "Trend Magic",
  "price",
  true,
  [
    { key: "cciLength", title: "CCI Length", type: "int", defval: 20, min: 2, max: 100 },
    { key: "cciSource", title: "CCI Source", type: "string", defval: "hlc3", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "atrLength", title: "ATR Length", type: "int", defval: 5, min: 1, max: 100 },
    { key: "atrMult", title: "ATR Multiplier", type: "float", defval: 1, min: 0.1, max: 10, step: 0.1 },
  ],
  { cciLength: 20, cciSource: "hlc3", atrLength: 5, atrMult: 1 },
  (bars, inputs) => {
    const cciLength = Math.max(2, Math.round(inputNumber(inputs, "cciLength", 20)));
    const cciSource = inputString(inputs, "cciSource", "hlc3");
    const atrLength = Math.max(1, Math.round(inputNumber(inputs, "atrLength", 5)));
    const atrMult = Math.max(0.1, inputNumber(inputs, "atrMult", 1));
    const result = computeTrendMagic(bars, cciLength, cciSource, atrLength, atrMult);
    const series = [
      lineSeries("trend-magic-up", "Trend Magic Up", pointsFrom(bars, result.up), GREEN, { width: 2, overlay: true }),
      lineSeries("trend-magic-down", "Trend Magic Down", pointsFrom(bars, result.down), RED, { width: 2, overlay: true }),
    ];
    if (result.markers.length) series.push(markersSeries("trend-magic-markers", "Trend Magic Flips", result.markers, true));
    return { series };
  },
  { multiInstance: true },
);

// ── 4. FRAMA ────────────────────────────────────────────────────────────────

export function computeFrama(
  bars: readonly OHLCV[],
  source: string,
  window: number,
  flatThreshold: number,
  atrLength: number,
): { values: Array<number | null>; markers: MarkerPoint[]; regime: Array<1 | -1 | 0> } {
  const n = bars.length;
  const src = sourceValues(bars, source);
  const highs = bars.map((bar) => bar.high);
  const lows = bars.map((bar) => bar.low);
  const atrArr = atr(bars, atrLength);
  const win = Math.max(2, Math.floor(window / 2) * 2);
  const half = win / 2;
  const values: Array<number | null> = new Array(n).fill(null);
  const regime: Array<1 | -1 | 0> = new Array(n).fill(0);
  const markers: MarkerPoint[] = [];
  let prevFrama: number | null = null;
  let prevSrc: number | null = null;
  for (let i = win - 1; i < n; i += 1) {
    let highN = -Infinity;
    let lowN = Infinity;
    let high1 = -Infinity;
    let low1 = Infinity;
    let high2 = -Infinity;
    let low2 = Infinity;
    for (let j = i - win + 1; j <= i; j += 1) {
      highN = Math.max(highN, highs[j]!);
      lowN = Math.min(lowN, lows[j]!);
      if (j < i - half + 1) {
        high1 = Math.max(high1, highs[j]!);
        low1 = Math.min(low1, lows[j]!);
      } else {
        high2 = Math.max(high2, highs[j]!);
        low2 = Math.min(low2, lows[j]!);
      }
    }
    const n1 = (high1 - low1) / half;
    const n2 = (high2 - low2) / half;
    const n3 = (highN - lowN) / win;
    const dimension = n1 + n2 > 0 && n3 > 0 ? (Math.log(n1 + n2) - Math.log(n3)) / Math.LN2 : 1;
    const alpha = clamp(Math.exp(-4.6 * (dimension - 1)), 0.01, 1);
    const frama: number = prevFrama == null ? src[i]! : alpha * src[i]! + (1 - alpha) * prevFrama;
    values[i] = frama;
    const slope = prevFrama == null ? 0 : frama - prevFrama;
    const atrVal = atrArr[i] ?? 0;
    regime[i] = slope > flatThreshold * atrVal ? 1 : slope < -flatThreshold * atrVal ? -1 : 0;
    if (prevFrama != null && prevSrc != null) {
      if (prevSrc <= prevFrama && src[i]! > frama) {
        markers.push({ time: bars[i]!.time, position: "belowBar", shape: "triangleUp", color: GREEN, text: "FRAMA ↑", size: "tiny" });
      } else if (prevSrc >= prevFrama && src[i]! < frama) {
        markers.push({ time: bars[i]!.time, position: "aboveBar", shape: "triangleDown", color: RED, text: "FRAMA ↓", size: "tiny" });
      }
    }
    prevFrama = frama;
    prevSrc = src[i]!;
  }
  return { values, markers, regime };
}

export const framaDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.frama",
  "FRAMA (LuxAlgo)",
  "FRAMA",
  "price",
  true,
  [
    { key: "source", title: "Source", type: "string", defval: "hl2", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "window", title: "Window Length", type: "int", defval: 16, min: 4, max: 200 },
    { key: "flatThreshold", title: "Flat Threshold", type: "float", defval: 0.05, min: 0, max: 1, step: 0.01 },
    { key: "atrLength", title: "ATR Normalization Length", type: "int", defval: 14, min: 2, max: 100 },
  ],
  { source: "hl2", window: 16, flatThreshold: 0.05, atrLength: 14 },
  (bars, inputs) => {
    const source = inputString(inputs, "source", "hl2");
    const window = Math.max(4, Math.round(inputNumber(inputs, "window", 16)));
    const flatThreshold = inputNumber(inputs, "flatThreshold", 0.05);
    const atrLength = Math.max(2, Math.round(inputNumber(inputs, "atrLength", 14)));
    const result = computeFrama(bars, source, window, flatThreshold, atrLength);
    const bull = result.values.map((value, i) => (result.regime[i] === 1 ? value : null));
    const bear = result.values.map((value, i) => (result.regime[i] === -1 ? value : null));
    const flat = result.values.map((value, i) => (result.regime[i] === 0 ? value : null));
    const series = [
      lineSeries("frama-bull", "FRAMA Bullish", pointsFrom(bars, bull), GREEN, { width: 2, overlay: true }),
      lineSeries("frama-bear", "FRAMA Bearish", pointsFrom(bars, bear), RED, { width: 2, overlay: true }),
      lineSeries("frama-flat", "FRAMA Flat", pointsFrom(bars, flat), AMBER, { width: 2, overlay: true }),
    ];
    if (result.markers.length) series.push(markersSeries("frama-markers", "FRAMA Crosses", result.markers, true));
    return { series };
  },
  { multiInstance: true },
);

// ── 5. T3 ───────────────────────────────────────────────────────────────────

export function computeT3(values: readonly number[], length: number, volumeFactor: number): Array<number | null> {
  const p = Math.max(1, Math.round(length));
  const b = clamp(volumeFactor, 0, 1);
  const e1 = emaNum(values, p);
  const e2 = emaNum(e1, p);
  const e3 = emaNum(e2, p);
  const e4 = emaNum(e3, p);
  const e5 = emaNum(e4, p);
  const e6 = emaNum(e5, p);
  const b2 = b * b;
  const b3 = b2 * b;
  const c1 = -b3;
  const c2 = 3 * b2 + 3 * b3;
  const c3 = -6 * b2 - 3 * b - 3 * b3;
  const c4 = 1 + 3 * b + b3 + 3 * b2;
  return values.map((_, i) => c1 * e6[i]! + c2 * e5[i]! + c3 * e4[i]! + c4 * e3[i]!);
}

export const t3Descriptor: NativeIndicatorDescriptor = makeNative(
  "lux.t3",
  "T3 (LuxAlgo)",
  "T3",
  "price",
  true,
  [
    { key: "source", title: "Source", type: "string", defval: "close", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "length", title: "T3 Length", type: "int", defval: 14, min: 1, max: 200 },
    { key: "volumeFactor", title: "Volume Factor", type: "float", defval: 0.7, min: 0, max: 1, step: 0.05 },
    { key: "showFast", title: "Fast T3", type: "bool", defval: false },
    { key: "fastLength", title: "Fast T3 Length", type: "int", defval: 5, min: 1, max: 100 },
  ],
  { source: "close", length: 14, volumeFactor: 0.7, showFast: false, fastLength: 5 },
  (bars, inputs) => {
    const source = inputString(inputs, "source", "close");
    const length = Math.max(1, Math.round(inputNumber(inputs, "length", 14)));
    const volumeFactor = clamp(inputNumber(inputs, "volumeFactor", 0.7), 0, 1);
    const showFast = inputBool(inputs, "showFast", false);
    const fastLength = Math.max(1, Math.round(inputNumber(inputs, "fastLength", 5)));
    const src = sourceValues(bars, source);
    const series = [lineSeries("t3", "T3", pointsFrom(bars, computeT3(src, length, volumeFactor)), ICE, { width: 2, overlay: true })];
    if (showFast) {
      series.push(lineSeries("t3-fast", "Fast T3", pointsFrom(bars, computeT3(src, fastLength, volumeFactor)), AMBER, { width: 1, overlay: true }));
    }
    return { series };
  },
  { multiInstance: true },
);

// ── 6. Coral Trend ──────────────────────────────────────────────────────────

export const coralTrendDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.coral-trend",
  "Coral Trend (LuxAlgo)",
  "Coral Trend",
  "price",
  true,
  [
    { key: "source", title: "Source", type: "string", defval: "close", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "period", title: "Smoothing Period", type: "int", defval: 21, min: 1, max: 200 },
    { key: "constantD", title: "Constant D", type: "float", defval: 0.4, min: 0, max: 1, step: 0.05 },
    { key: "showFlips", title: "Flip Markers", type: "bool", defval: true },
  ],
  { source: "close", period: 21, constantD: 0.4, showFlips: true },
  (bars, inputs) => {
    const source = inputString(inputs, "source", "close");
    const period = Math.max(1, Math.round(inputNumber(inputs, "period", 21)));
    const constantD = clamp(inputNumber(inputs, "constantD", 0.4), 0, 1);
    const showFlips = inputBool(inputs, "showFlips", true);
    const src = sourceValues(bars, source);
    const coral = computeT3(src, period, constantD);
    const up: Array<number | null> = new Array(bars.length).fill(null);
    const down: Array<number | null> = new Array(bars.length).fill(null);
    const markers: MarkerPoint[] = [];
    let prevDir = 0;
    for (let i = 0; i < bars.length; i += 1) {
      const value = coral[i];
      if (value == null) continue;
      const prev = i > 0 ? coral[i - 1] : null;
      const dir = prev == null ? 0 : value >= prev ? 1 : -1;
      if (dir === 1) up[i] = value;
      else if (dir === -1) down[i] = value;
      if (showFlips && dir !== 0 && prevDir !== 0 && dir !== prevDir) {
        markers.push({
          time: bars[i]!.time,
          position: dir === 1 ? "belowBar" : "aboveBar",
          shape: dir === 1 ? "circle" : "circle",
          color: dir === 1 ? GREEN : RED,
          text: dir === 1 ? "Coral ↑" : "Coral ↓",
          size: "tiny",
        });
      }
      if (dir !== 0) prevDir = dir;
    }
    const series = [
      lineSeries("coral-up", "Coral Rising", pointsFrom(bars, up), GREEN, { width: 2, overlay: true }),
      lineSeries("coral-down", "Coral Falling", pointsFrom(bars, down), RED, { width: 2, overlay: true }),
    ];
    if (markers.length) series.push(markersSeries("coral-markers", "Coral Flips", markers, true));
    return { series };
  },
  { multiInstance: true },
);

// ── 7. Ehlers SuperSmoother ─────────────────────────────────────────────────

export function computeSuperSmoother(values: readonly number[], cutoff: number, poles: number): number[] {
  const n = values.length;
  const out: number[] = new Array(n).fill(0);
  if (!n) return out;
  const p = Math.max(2, cutoff);
  if (poles >= 3) {
    const arg = Math.PI / p;
    const a1 = Math.exp(-arg);
    const b1 = 2 * a1 * Math.cos(Math.sqrt(3) * Math.PI / p);
    const c1 = a1 * a1;
    const coef2 = b1 + c1;
    const coef3 = -(c1 + b1 * c1);
    const coef4 = c1 * c1;
    const coef1 = 1 - coef2 - coef3 - coef4;
    for (let i = 0; i < n; i += 1) {
      const y1 = i >= 1 ? out[i - 1]! : values[0]!;
      const y2 = i >= 2 ? out[i - 2]! : values[0]!;
      const y3 = i >= 3 ? out[i - 3]! : values[0]!;
      out[i] = coef1 * values[i]! + coef2 * y1 + coef3 * y2 + coef4 * y3;
    }
    return out;
  }
  const arg = Math.SQRT2 * Math.PI / p;
  const a1 = Math.exp(-arg);
  const b1 = 2 * a1 * Math.cos(arg);
  const c2 = b1;
  const c3 = -a1 * a1;
  const c1 = 1 - c2 - c3;
  for (let i = 0; i < n; i += 1) {
    const prev = i >= 1 ? values[i - 1]! : values[i]!;
    const y1 = i >= 1 ? out[i - 1]! : values[0]!;
    const y2 = i >= 2 ? out[i - 2]! : values[0]!;
    out[i] = c1 * (values[i]! + prev) / 2 + c2 * y1 + c3 * y2;
  }
  return out;
}

export const superSmootherDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.supersmoother",
  "Ehlers SuperSmoother (LuxAlgo)",
  "SuperSmoother",
  "price",
  true,
  [
    { key: "source", title: "Source", type: "string", defval: "close", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "cutoff", title: "Cutoff Period", type: "int", defval: 10, min: 2, max: 200 },
    { key: "poles", title: "Poles", type: "int", defval: 2, min: 2, max: 3, step: 1 },
  ],
  { source: "close", cutoff: 10, poles: 2 },
  (bars, inputs) => {
    const source = inputString(inputs, "source", "close");
    const cutoff = Math.max(2, Math.round(inputNumber(inputs, "cutoff", 10)));
    const poles = Math.max(2, Math.min(3, Math.round(inputNumber(inputs, "poles", 2))));
    const src = sourceValues(bars, source);
    const values = computeSuperSmoother(src, cutoff, poles);
    const up: Array<number | null> = new Array(bars.length).fill(null);
    const down: Array<number | null> = new Array(bars.length).fill(null);
    for (let i = 0; i < bars.length; i += 1) {
      const value = values[i]!;
      const prev = i > 0 ? values[i - 1]! : value;
      if (value >= prev) up[i] = value;
      else down[i] = value;
    }
    return {
      series: [
        lineSeries("ss-up", "SuperSmoother Rising", pointsFrom(bars, up), GREEN, { width: 2, overlay: true }),
        lineSeries("ss-down", "SuperSmoother Falling", pointsFrom(bars, down), RED, { width: 2, overlay: true }),
      ],
    };
  },
  { multiInstance: true },
);

// ── 8. Polynomial Regression Band ───────────────────────────────────────────

export function computePolynomialRegressionBand(
  values: readonly number[],
  length: number,
  degree: number,
  bandMult: number,
): { fit: Array<number | null>; upper: Array<number | null>; lower: Array<number | null>; slope: Array<number | null> } {
  const n = values.length;
  const len = Math.max(degree + 2, Math.round(length));
  const fit: Array<number | null> = new Array(n).fill(null);
  const upper: Array<number | null> = new Array(n).fill(null);
  const lower: Array<number | null> = new Array(n).fill(null);
  const slope: Array<number | null> = new Array(n).fill(null);
  for (let i = len - 1; i < n; i += 1) {
    const window = values.slice(i - len + 1, i + 1);
    const result = polyFit(window, degree);
    if (!result) continue;
    const value = result.predict(len - 1);
    const sd = result.residualStd;
    fit[i] = value;
    upper[i] = value + bandMult * sd;
    lower[i] = value - bandMult * sd;
    slope[i] = result.predict(len - 1) - result.predict(len - 2);
  }
  return { fit, upper, lower, slope };
}

export const polynomialRegressionBandDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.polynomial-regression-band",
  "Polynomial Regression Band (LuxAlgo)",
  "Poly Reg Band",
  "price",
  true,
  [
    { key: "source", title: "Source", type: "string", defval: "close", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "length", title: "Length", type: "int", defval: 100, min: 10, max: 500 },
    { key: "degree", title: "Degree", type: "int", defval: 2, min: 1, max: 4 },
    { key: "bandMult", title: "Band Multiplier", type: "float", defval: 2, min: 0.5, max: 5, step: 0.1 },
  ],
  { source: "close", length: 100, degree: 2, bandMult: 2 },
  (bars, inputs) => {
    const source = inputString(inputs, "source", "close");
    const length = Math.max(10, Math.round(inputNumber(inputs, "length", 100)));
    const degree = Math.max(1, Math.min(4, Math.round(inputNumber(inputs, "degree", 2))));
    const bandMult = Math.max(0.5, inputNumber(inputs, "bandMult", 2));
    const src = sourceValues(bars, source);
    const result = computePolynomialRegressionBand(src, length, degree, bandMult);
    const markers: MarkerPoint[] = [];
    for (let i = 1; i < bars.length; i += 1) {
      const prev = result.slope[i - 1];
      const curr = result.slope[i];
      if (prev == null || curr == null) continue;
      if (prev <= 0 && curr > 0) {
        markers.push({ time: bars[i]!.time, position: "belowBar", shape: "triangleUp", color: GREEN, text: "Turn ↑", size: "tiny" });
      } else if (prev >= 0 && curr < 0) {
        markers.push({ time: bars[i]!.time, position: "aboveBar", shape: "triangleDown", color: RED, text: "Turn ↓", size: "tiny" });
      }
    }
    const series = [
      lineSeries("poly-fit", "Poly Fit", pointsFrom(bars, result.fit), ICE, { width: 2, overlay: true }),
      lineSeries("poly-upper", "Upper Band", pointsFrom(bars, result.upper), "rgba(229,9,20,0.7)", { width: 1, lineStyle: "dashed", overlay: true }),
      lineSeries("poly-lower", "Lower Band", pointsFrom(bars, result.lower), "rgba(34,197,94,0.7)", { width: 1, lineStyle: "dashed", overlay: true }),
    ];
    if (markers.length) series.push(markersSeries("poly-markers", "Poly Turns", markers, true));
    return {
      series,
      fills: [{ id: "poly-fill", paneId: "", fromSeriesId: "poly-upper", toSeriesId: "poly-lower", color: ICE_FILL, overlay: true }],
    };
  },
  { multiInstance: true },
);

export const LUX_TREND_INDICATORS: NativeIndicatorDescriptor[] = [
  halftrendDescriptor,
  gannHiLoDescriptor,
  trendMagicDescriptor,
  framaDescriptor,
  t3Descriptor,
  coralTrendDescriptor,
  superSmootherDescriptor,
  polynomialRegressionBandDescriptor,
];

export const LUX_TREND_CATALOG = [
  { id: "lux-halftrend", name: "Halftrend", type: "lux.halftrend", family: "Trend" },
  { id: "lux-gann-hilo", name: "Gann HiLo Activator", type: "lux.gann-hilo", family: "Trend" },
  { id: "lux-trend-magic", name: "Trend Magic", type: "lux.trend-magic", family: "Trend" },
  { id: "lux-frama", name: "FRAMA", type: "lux.frama", family: "Trend" },
  { id: "lux-t3", name: "T3", type: "lux.t3", family: "Trend" },
  { id: "lux-coral-trend", name: "Coral Trend", type: "lux.coral-trend", family: "Trend" },
  { id: "lux-supersmoother", name: "Ehlers SuperSmoother", type: "lux.supersmoother", family: "Trend" },
  { id: "lux-poly-reg-band", name: "Polynomial Regression Band", type: "lux.polynomial-regression-band", family: "Trend" },
];

