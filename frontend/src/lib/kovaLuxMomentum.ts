/**
 * LuxAlgo Library — Momentum & Oscillators family (11 native indicators).
 * Wave Trend, Ultimate RSI, RSI-2, Relative Momentum Index, QQE Weighted,
 * Center of Gravity, Inverse Fisher Transform, Zero-lag MACD, MACD-V,
 * Traders Dynamic Index, Pretty Good Oscillator.
 */

import type { MarkerPoint, NativeIndicatorDescriptor, OHLCV } from "@luxalgo/vela/plugin";
import {
  AMBER,
  GREEN,
  ICE,
  ICE_FILL,
  RED,
  VIOLET,
  atr,
  cci,
  clamp,
  ema,
  emaNullable,
  inputBool,
  inputNumber,
  inputString,
  lineSeries,
  makeNative,
  markersSeries,
  pointsFrom,
  priceLine,
  rma,
  rmaNullable,
  rsi,
  sma,
  smaNullable,
  sourceValues,
  stdevNullable,
  stochastic,
  trueRange,
  wmaNullable,
} from "./kovaLuxMath";

function emaNum(values: readonly number[], period: number): number[] {
  return ema(values, period).map((value) => value ?? 0);
}

function smoothSeries(
  values: readonly number[],
  period: number,
  method: string,
): Array<number | null> {
  const p = Math.max(1, Math.round(period));
  switch (method) {
    case "EMA":
      return ema(values, p);
    case "RMA":
      return rma(values, p);
    case "TMA": {
      const half = Math.ceil(p / 2);
      const full = Math.floor(p / 2) + 1;
      return smaNullable(sma(values, half), full);
    }
    case "SMA":
    default:
      return sma(values, p);
  }
}

function smoothNullable(
  values: ReadonlyArray<number | null>,
  period: number,
  method: string,
): Array<number | null> {
  const p = Math.max(1, Math.round(period));
  switch (method) {
    case "EMA":
      return emaNullable(values, p);
    case "RMA":
      return rmaNullable(values, p);
    case "TMA": {
      const half = Math.ceil(p / 2);
      const full = Math.floor(p / 2) + 1;
      return smaNullable(smaNullable(values, half), full);
    }
    case "SMA":
    default:
      return smaNullable(values, p);
  }
}

// ── 1. Wave Trend Oscillator ────────────────────────────────────────────────

export function computeWaveTrend(
  bars: readonly OHLCV[],
  source: string,
  channelLength: number,
  averageLength: number,
  signalLength: number,
): { wt1: Array<number | null>; wt2: Array<number | null> } {
  const ap = sourceValues(bars, source);
  const esa = emaNum(ap, channelLength);
  const dev = ap.map((value, i) => Math.abs(value - esa[i]!));
  const d = emaNum(dev, channelLength);
  const ci = ap.map((value, i) => (d[i]! === 0 ? 0 : (value - esa[i]!) / (0.015 * d[i]!)));
  const wt1 = emaNum(ci, averageLength);
  const wt2 = sma(wt1, signalLength);
  return { wt1, wt2 };
}

export const waveTrendDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.wave-trend",
  "Wave Trend Oscillator (LuxAlgo)",
  "Wave Trend",
  "new",
  false,
  [
    { key: "source", title: "Source", type: "string", defval: "hlc3", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "channelLength", title: "Channel Length", type: "int", defval: 10, min: 2, max: 100 },
    { key: "averageLength", title: "Average Length", type: "int", defval: 21, min: 2, max: 200 },
    { key: "signalLength", title: "Signal Length", type: "int", defval: 4, min: 1, max: 50 },
    { key: "ob1", title: "Overbought 1", type: "float", defval: 53, min: 10, max: 200, step: 1 },
    { key: "ob2", title: "Overbought 2", type: "float", defval: 60, min: 10, max: 200, step: 1 },
    { key: "os1", title: "Oversold 1", type: "float", defval: -53, min: -200, max: -10, step: 1 },
    { key: "os2", title: "Oversold 2", type: "float", defval: -60, min: -200, max: -10, step: 1 },
    { key: "showMarkers", title: "Extreme Cross Markers", type: "bool", defval: false },
  ],
  { source: "hlc3", channelLength: 10, averageLength: 21, signalLength: 4, ob1: 53, ob2: 60, os1: -53, os2: -60, showMarkers: false },
  (bars, inputs) => {
    const source = inputString(inputs, "source", "hlc3");
    const channelLength = Math.max(2, Math.round(inputNumber(inputs, "channelLength", 10)));
    const averageLength = Math.max(2, Math.round(inputNumber(inputs, "averageLength", 21)));
    const signalLength = Math.max(1, Math.round(inputNumber(inputs, "signalLength", 4)));
    const ob1 = inputNumber(inputs, "ob1", 53);
    const ob2 = inputNumber(inputs, "ob2", 60);
    const os1 = inputNumber(inputs, "os1", -53);
    const os2 = inputNumber(inputs, "os2", -60);
    const showMarkers = inputBool(inputs, "showMarkers", false);
    const { wt1, wt2 } = computeWaveTrend(bars, source, channelLength, averageLength, signalLength);
    const markers: MarkerPoint[] = [];
    if (showMarkers) {
      for (let i = 1; i < bars.length; i += 1) {
        const prev1 = wt1[i - 1]!;
        const prev2 = wt2[i - 1];
        const curr1 = wt1[i]!;
        const curr2 = wt2[i];
        if (prev2 == null || curr2 == null) continue;
        if (prev1 >= prev2 && curr1 < curr2 && curr1 > ob1) {
          markers.push({ time: bars[i]!.time, position: "aboveBar", shape: "circle", color: RED, text: "OB Cross", size: "tiny" });
        } else if (prev1 <= prev2 && curr1 > curr2 && curr1 < os1) {
          markers.push({ time: bars[i]!.time, position: "belowBar", shape: "circle", color: GREEN, text: "OS Cross", size: "tiny" });
        }
      }
    }
    const series = [
      lineSeries("wt1", "WT1", pointsFrom(bars, wt1), ICE, { width: 1 }),
      lineSeries("wt2", "WT2", pointsFrom(bars, wt2), AMBER, { width: 1 }),
    ];
    if (markers.length) series.push(markersSeries("wt-markers", "Extreme Crosses", markers, false));
    return {
      series,
      priceLines: [
        priceLine("wt-ob2", ob2, "rgba(229,9,20,0.45)", "OB2"),
        priceLine("wt-ob1", ob1, "rgba(229,9,20,0.3)", "OB1", "dotted"),
        priceLine("wt-zero", 0, "rgba(142,142,149,0.35)", "0", "solid"),
        priceLine("wt-os1", os1, "rgba(34,197,94,0.3)", "OS1", "dotted"),
        priceLine("wt-os2", os2, "rgba(34,197,94,0.45)", "OS2"),
      ],
    };
  },
  { multiInstance: true },
);

// ── 2. Ultimate RSI ─────────────────────────────────────────────────────────

export function computeUltimateRsi(
  bars: readonly OHLCV[],
  source: string,
  length: number,
  method: string,
  signalSmooth: number,
  signalMethod: string,
): { ursi: Array<number | null>; signal: Array<number | null> } {
  const src = sourceValues(bars, source);
  const p = Math.max(2, Math.round(length));
  const upper = highestSeries(src, p);
  const lower = lowestSeries(src, p);
  const d: number[] = new Array(src.length).fill(0);
  for (let i = 0; i < src.length; i += 1) {
    const hi = upper[i];
    const lo = lower[i];
    if (hi == null || lo == null) continue;
    const range = hi - lo;
    if (src[i]! >= hi) d[i] = range;
    else if (src[i]! <= lo) d[i] = -range;
    else d[i] = i > 0 ? src[i]! - src[i - 1]! : 0;
  }
  const num = smoothSeries(d, p, method);
  const den = smoothSeries(d.map((value) => Math.abs(value)), p, method);
  const ursi: Array<number | null> = new Array(src.length).fill(null);
  for (let i = 0; i < src.length; i += 1) {
    const n = num[i];
    const dd = den[i];
    if (n == null || dd == null) continue;
    ursi[i] = dd === 0 ? 50 : (n / dd) * 50 + 50;
  }
  const signal = smoothNullable(ursi, signalSmooth, signalMethod);
  return { ursi, signal };
}

function highestSeries(values: readonly number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i += 1) {
    let max = -Infinity;
    for (let j = i - period + 1; j <= i; j += 1) max = Math.max(max, values[j]!);
    out[i] = max;
  }
  return out;
}

function lowestSeries(values: readonly number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i += 1) {
    let min = Infinity;
    for (let j = i - period + 1; j <= i; j += 1) min = Math.min(min, values[j]!);
    out[i] = min;
  }
  return out;
}

export const ultimateRsiDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.ultimate-rsi",
  "Ultimate RSI (LuxAlgo)",
  "Ultimate RSI",
  "new",
  false,
  [
    { key: "length", title: "Length", type: "int", defval: 14, min: 2, max: 200 },
    { key: "method", title: "Method", type: "string", defval: "RMA", options: ["EMA", "SMA", "RMA", "TMA"] },
    { key: "source", title: "Source", type: "string", defval: "close", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "signalSmooth", title: "Smooth (signal)", type: "int", defval: 14, min: 1, max: 100 },
    { key: "signalMethod", title: "Method (signal line)", type: "string", defval: "SMA", options: ["EMA", "SMA", "RMA", "TMA"] },
  ],
  { length: 14, method: "RMA", source: "close", signalSmooth: 14, signalMethod: "SMA" },
  (bars, inputs) => {
    const length = Math.max(2, Math.round(inputNumber(inputs, "length", 14)));
    const method = inputString(inputs, "method", "RMA");
    const source = inputString(inputs, "source", "close");
    const signalSmooth = Math.max(1, Math.round(inputNumber(inputs, "signalSmooth", 14)));
    const signalMethod = inputString(inputs, "signalMethod", "SMA");
    const { ursi, signal } = computeUltimateRsi(bars, source, length, method, signalSmooth, signalMethod);
    return {
      series: [
        lineSeries("ursi", "Ultimate RSI", pointsFrom(bars, ursi), ICE, { width: 2 }),
        lineSeries("ursi-signal", "Signal", pointsFrom(bars, signal), AMBER, { width: 1 }),
      ],
      priceLines: [
        priceLine("ursi-70", 70, "rgba(229,9,20,0.45)", "70"),
        priceLine("ursi-50", 50, "rgba(142,142,149,0.35)", "50", "solid"),
        priceLine("ursi-30", 30, "rgba(34,197,94,0.45)", "30"),
      ],
    };
  },
  { multiInstance: true },
);

// ── 3. RSI-2 ────────────────────────────────────────────────────────────────

export const rsi2Descriptor: NativeIndicatorDescriptor = makeNative(
  "lux.rsi-2",
  "RSI-2 (LuxAlgo)",
  "RSI-2",
  "new",
  false,
  [
    { key: "rsiLength", title: "RSI Length", type: "int", defval: 2, min: 2, max: 50 },
    { key: "source", title: "Source", type: "string", defval: "close", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "overbought", title: "Overbought Level", type: "float", defval: 90, min: 50, max: 100, step: 1 },
    { key: "oversold", title: "Oversold Level", type: "float", defval: 10, min: 0, max: 50, step: 1 },
    { key: "consecutive", title: "Consecutive Readings", type: "int", defval: 1, min: 1, max: 10 },
    { key: "trendFilterLength", title: "Trend Filter Length", type: "int", defval: 200, min: 10, max: 500 },
    { key: "exitAverageLength", title: "Exit Average Length", type: "int", defval: 5, min: 1, max: 50 },
    { key: "showMarkers", title: "Setup Markers", type: "bool", defval: true },
  ],
  { rsiLength: 2, source: "close", overbought: 90, oversold: 10, consecutive: 1, trendFilterLength: 200, exitAverageLength: 5, showMarkers: true },
  (bars, inputs) => {
    const rsiLength = Math.max(2, Math.round(inputNumber(inputs, "rsiLength", 2)));
    const source = inputString(inputs, "source", "close");
    const overbought = inputNumber(inputs, "overbought", 90);
    const oversold = inputNumber(inputs, "oversold", 10);
    const consecutive = Math.max(1, Math.round(inputNumber(inputs, "consecutive", 1)));
    const trendFilterLength = Math.max(10, Math.round(inputNumber(inputs, "trendFilterLength", 200)));
    const exitAverageLength = Math.max(1, Math.round(inputNumber(inputs, "exitAverageLength", 5)));
    const showMarkers = inputBool(inputs, "showMarkers", true);
    const closes = sourceValues(bars, source);
    const rsiArr = rsi(closes, rsiLength);
    const trendFilter = sma(closes, trendFilterLength);
    const exitAvg = sma(closes, exitAverageLength);
    const markers: MarkerPoint[] = [];
    let position: 0 | 1 | -1 = 0;
    let longStreak = 0;
    let shortStreak = 0;
    for (let i = 0; i < bars.length; i += 1) {
      const value = rsiArr[i];
      if (value == null) continue;
      longStreak = value < oversold ? longStreak + 1 : 0;
      shortStreak = value > overbought ? shortStreak + 1 : 0;
      const tf = trendFilter[i];
      const ex = exitAvg[i];
      if (position === 0) {
        if (longStreak >= consecutive && tf != null && closes[i]! > tf) {
          position = 1;
          if (showMarkers) markers.push({ time: bars[i]!.time, position: "belowBar", shape: "triangleUp", color: GREEN, text: "RSI-2 Long", size: "tiny" });
        } else if (shortStreak >= consecutive && tf != null && closes[i]! < tf) {
          position = -1;
          if (showMarkers) markers.push({ time: bars[i]!.time, position: "aboveBar", shape: "triangleDown", color: RED, text: "RSI-2 Short", size: "tiny" });
        }
      } else if (position === 1) {
        if (ex != null && closes[i]! > ex) {
          position = 0;
          if (showMarkers) markers.push({ time: bars[i]!.time, position: "aboveBar", shape: "circle", color: AMBER, text: "Exit Long", size: "tiny" });
        }
      } else if (ex != null && closes[i]! < ex) {
        position = 0;
        if (showMarkers) markers.push({ time: bars[i]!.time, position: "belowBar", shape: "circle", color: AMBER, text: "Exit Short", size: "tiny" });
      }
    }
    const series = [
      lineSeries("rsi2", "RSI-2", pointsFrom(bars, rsiArr), ICE, { width: 2 }),
      lineSeries("rsi2-trend", `SMA ${trendFilterLength}`, pointsFrom(bars, trendFilter), AMBER, { width: 1, overlay: true }),
      lineSeries("rsi2-exit", `Exit SMA ${exitAverageLength}`, pointsFrom(bars, exitAvg), VIOLET, { width: 1, overlay: true }),
    ];
    if (markers.length) series.push(markersSeries("rsi2-markers", "RSI-2 Setups", markers, true));
    return {
      series,
      priceLines: [
        priceLine("rsi2-ob", overbought, "rgba(229,9,20,0.45)", String(overbought)),
        priceLine("rsi2-50", 50, "rgba(142,142,149,0.35)", "50", "solid"),
        priceLine("rsi2-os", oversold, "rgba(34,197,94,0.45)", String(oversold)),
      ],
    };
  },
  { multiInstance: true },
);

// ── 4. Relative Momentum Index ──────────────────────────────────────────────

export function computeRmi(
  bars: readonly OHLCV[],
  source: string,
  momentumLength: number,
  smoothingLength: number,
): Array<number | null> {
  const src = sourceValues(bars, source);
  const mom = Math.max(1, Math.round(momentumLength));
  const smooth = Math.max(1, Math.round(smoothingLength));
  const up: number[] = new Array(src.length).fill(0);
  const down: number[] = new Array(src.length).fill(0);
  for (let i = mom; i < src.length; i += 1) {
    const change = src[i]! - src[i - mom]!;
    up[i] = Math.max(change, 0);
    down[i] = Math.max(-change, 0);
  }
  const avgUp = rma(up, smooth);
  const avgDown = rma(down, smooth);
  const out: Array<number | null> = new Array(src.length).fill(null);
  for (let i = 0; i < src.length; i += 1) {
    const u = avgUp[i];
    const d = avgDown[i];
    if (u == null || d == null) continue;
    out[i] = u + d === 0 ? 50 : (100 * u) / (u + d);
  }
  return out;
}

export const rmiDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.relative-momentum-index",
  "Relative Momentum Index (LuxAlgo)",
  "RMI",
  "new",
  false,
  [
    { key: "momentumLength", title: "Momentum Length", type: "int", defval: 5, min: 1, max: 100 },
    { key: "smoothingLength", title: "Smoothing Length", type: "int", defval: 14, min: 1, max: 200 },
    { key: "source", title: "Source", type: "string", defval: "close", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "overbought", title: "Overbought", type: "float", defval: 80, min: 50, max: 100, step: 1 },
    { key: "oversold", title: "Oversold", type: "float", defval: 20, min: 0, max: 50, step: 1 },
    { key: "showMarkers", title: "Zone Exit Markers", type: "bool", defval: false },
  ],
  { momentumLength: 5, smoothingLength: 14, source: "close", overbought: 80, oversold: 20, showMarkers: false },
  (bars, inputs) => {
    const momentumLength = Math.max(1, Math.round(inputNumber(inputs, "momentumLength", 5)));
    const smoothingLength = Math.max(1, Math.round(inputNumber(inputs, "smoothingLength", 14)));
    const source = inputString(inputs, "source", "close");
    const overbought = inputNumber(inputs, "overbought", 80);
    const oversold = inputNumber(inputs, "oversold", 20);
    const showMarkers = inputBool(inputs, "showMarkers", false);
    const values = computeRmi(bars, source, momentumLength, smoothingLength);
    const markers: MarkerPoint[] = [];
    if (showMarkers) {
      for (let i = 1; i < bars.length; i += 1) {
        const prev = values[i - 1];
        const curr = values[i];
        if (prev == null || curr == null) continue;
        if (prev > overbought && curr <= overbought) {
          markers.push({ time: bars[i]!.time, position: "aboveBar", shape: "circle", color: RED, text: "OB Exit", size: "tiny" });
        } else if (prev < oversold && curr >= oversold) {
          markers.push({ time: bars[i]!.time, position: "belowBar", shape: "circle", color: GREEN, text: "OS Exit", size: "tiny" });
        }
      }
    }
    const series = [lineSeries("rmi", "RMI", pointsFrom(bars, values), ICE, { width: 2 })];
    if (markers.length) series.push(markersSeries("rmi-markers", "RMI Exits", markers, false));
    return {
      series,
      priceLines: [
        priceLine("rmi-ob", overbought, "rgba(229,9,20,0.45)", String(overbought)),
        priceLine("rmi-50", 50, "rgba(142,142,149,0.35)", "50", "solid"),
        priceLine("rmi-os", oversold, "rgba(34,197,94,0.45)", String(oversold)),
      ],
    };
  },
  { multiInstance: true },
);

// ── 5. QQE Weighted Oscillator ──────────────────────────────────────────────

export function computeQqeWeighted(
  bars: readonly OHLCV[],
  source: string,
  length: number,
  factor: number,
  smooth: number,
  weight: number,
): { rsi: Array<number | null>; ts: Array<number | null> } {
  const src = sourceValues(bars, source);
  const n = src.length;
  const len = Math.max(1, Math.round(length));
  const sm = Math.max(1, Math.round(smooth));
  const k = 2 / (sm + 1);
  const rsiArr: Array<number | null> = new Array(n).fill(null);
  const tsArr: Array<number | null> = new Array(n).fill(null);
  let numSum = 0;
  let denSum = 0;
  let numRma: number | null = null;
  let denRma: number | null = null;
  let emaNd: number | null = null;
  let diffSum = 0;
  let diffCount = 0;
  let diffRma: number | null = null;
  let rsiPrev: number | null = null;
  let tsPrev: number | null = null;
  for (let i = 0; i < n; i += 1) {
    const delta = i > 0 ? src[i]! - src[i - 1]! : 0;
    const w: number = rsiPrev != null && tsPrev != null && delta * (rsiPrev - tsPrev) > 0 ? weight : 1;
    const dw: number = delta * w;
    if (i < len) {
      numSum += dw;
      denSum += Math.abs(dw);
      if (i === len - 1) {
        numRma = numSum / len;
        denRma = denSum / len;
      }
    } else {
      numRma = ((numRma ?? 0) * (len - 1) + dw) / len;
      denRma = ((denRma ?? 0) * (len - 1) + Math.abs(dw)) / len;
    }
    let rsi: number | null = null;
    if (numRma != null && denRma != null && denRma !== 0) {
      const nd: number = numRma / denRma;
      const prevEma: number | null = emaNd;
      const nextEma: number = prevEma == null ? nd : nd * k + prevEma * (1 - k);
      emaNd = nextEma;
      rsi = 50 * nextEma + 50;
    }
    if (rsi != null) {
      const absDiff = rsiPrev != null ? Math.abs(rsi - rsiPrev) : 0;
      if (diffRma == null) {
        diffSum += absDiff;
        diffCount += 1;
        if (diffCount === len) diffRma = diffSum / len;
      } else {
        diffRma = (diffRma * (len - 1) + absDiff) / len;
      }
    }
    let ts: number | null = null;
    if (rsi != null) {
      if (tsPrev == null) {
        ts = rsi;
      } else {
        const offset = (diffRma ?? 0) * factor;
        const crossover = rsi > tsPrev && (rsiPrev == null || rsiPrev <= tsPrev);
        const crossunder = rsi < tsPrev && (rsiPrev == null || rsiPrev >= tsPrev);
        if (crossover) ts = rsi - offset;
        else if (crossunder) ts = rsi + offset;
        else if (rsi > tsPrev) ts = Math.max(rsi - offset, tsPrev);
        else ts = Math.min(rsi + offset, tsPrev);
      }
    }
    rsiArr[i] = rsi;
    tsArr[i] = ts;
    rsiPrev = rsi;
    tsPrev = ts;
  }
  return { rsi: rsiArr, ts: tsArr };
}

export const qqeWeightedDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.qqe-weighted",
  "QQE Weighted Oscillator (LuxAlgo)",
  "QQE Weighted",
  "new",
  false,
  [
    { key: "length", title: "Length", type: "int", defval: 14, min: 2, max: 100 },
    { key: "factor", title: "Factor", type: "float", defval: 4.236, min: 0.5, max: 20, step: 0.1 },
    { key: "smooth", title: "Smooth", type: "int", defval: 5, min: 1, max: 50 },
    { key: "weight", title: "Weight", type: "float", defval: 2, min: 1, max: 10, step: 0.1 },
    { key: "source", title: "Source", type: "string", defval: "close", options: ["close", "hl2", "hlc3", "ohlc4"] },
  ],
  { length: 14, factor: 4.236, smooth: 5, weight: 2, source: "close" },
  (bars, inputs) => {
    const length = Math.max(2, Math.round(inputNumber(inputs, "length", 14)));
    const factor = Math.max(0.5, inputNumber(inputs, "factor", 4.236));
    const smooth = Math.max(1, Math.round(inputNumber(inputs, "smooth", 5)));
    const weight = Math.max(1, inputNumber(inputs, "weight", 2));
    const source = inputString(inputs, "source", "close");
    const { rsi: rsiArr, ts } = computeQqeWeighted(bars, source, length, factor, smooth, weight);
    const tsBull: Array<number | null> = new Array(bars.length).fill(null);
    const tsBear: Array<number | null> = new Array(bars.length).fill(null);
    for (let i = 0; i < bars.length; i += 1) {
      const r = rsiArr[i];
      const t = ts[i];
      if (r == null || t == null) continue;
      if (r >= t) tsBull[i] = t;
      else tsBear[i] = t;
    }
    return {
      series: [
        lineSeries("qqe-rsi", "RSI", pointsFrom(bars, rsiArr), ICE, { width: 2 }),
        lineSeries("qqe-ts-bull", "Trailing Stop (Bull)", pointsFrom(bars, tsBull), GREEN, { width: 1 }),
        lineSeries("qqe-ts-bear", "Trailing Stop (Bear)", pointsFrom(bars, tsBear), RED, { width: 1 }),
      ],
      priceLines: [
        priceLine("qqe-70", 70, "rgba(229,9,20,0.45)", "70"),
        priceLine("qqe-50", 50, "rgba(142,142,149,0.35)", "50", "solid"),
        priceLine("qqe-30", 30, "rgba(34,197,94,0.45)", "30"),
      ],
    };
  },
  { multiInstance: true },
);

// ── 6. Center of Gravity ────────────────────────────────────────────────────

export function computeCenterOfGravity(
  bars: readonly OHLCV[],
  source: string,
  length: number,
  centerOnZero: boolean,
): { cg: Array<number | null>; trigger: Array<number | null> } {
  const src = sourceValues(bars, source);
  const n = src.length;
  const len = Math.max(1, Math.round(length));
  const cg: Array<number | null> = new Array(n).fill(null);
  const trigger: Array<number | null> = new Array(n).fill(null);
  const offset = centerOnZero ? (len + 1) / 2 : 0;
  for (let i = len - 1; i < n; i += 1) {
    let sum = 0;
    let weighted = 0;
    for (let k = 0; k < len; k += 1) {
      const value = src[i - k]!;
      sum += value;
      weighted += (k + 1) * value;
    }
    cg[i] = sum === 0 ? 0 : -weighted / sum + offset;
    trigger[i] = i > 0 ? cg[i - 1] : null;
  }
  return { cg, trigger };
}

export const centerOfGravityDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.center-of-gravity",
  "Center of Gravity (LuxAlgo)",
  "Center of Gravity",
  "new",
  false,
  [
    { key: "length", title: "Length", type: "int", defval: 10, min: 2, max: 100 },
    { key: "source", title: "Source", type: "string", defval: "hl2", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "centerOnZero", title: "Center on Zero", type: "bool", defval: true },
    { key: "showMarkers", title: "Trigger Cross Markers", type: "bool", defval: false },
  ],
  { length: 10, source: "hl2", centerOnZero: true, showMarkers: false },
  (bars, inputs) => {
    const length = Math.max(2, Math.round(inputNumber(inputs, "length", 10)));
    const source = inputString(inputs, "source", "hl2");
    const centerOnZero = inputBool(inputs, "centerOnZero", true);
    const showMarkers = inputBool(inputs, "showMarkers", false);
    const { cg, trigger } = computeCenterOfGravity(bars, source, length, centerOnZero);
    const markers: MarkerPoint[] = [];
    if (showMarkers) {
      for (let i = 1; i < bars.length; i += 1) {
        const prevCg = cg[i - 1];
        const prevTr = trigger[i - 1];
        const currCg = cg[i];
        const currTr = trigger[i];
        if (prevCg == null || prevTr == null || currCg == null || currTr == null) continue;
        if (prevCg <= prevTr && currCg > currTr) {
          markers.push({ time: bars[i]!.time, position: "belowBar", shape: "circle", color: GREEN, text: "Trough", size: "tiny" });
        } else if (prevCg >= prevTr && currCg < currTr) {
          markers.push({ time: bars[i]!.time, position: "aboveBar", shape: "circle", color: RED, text: "Crest", size: "tiny" });
        }
      }
    }
    const series = [
      lineSeries("cg", "Center of Gravity", pointsFrom(bars, cg), ICE, { width: 2 }),
      lineSeries("cg-trigger", "Trigger", pointsFrom(bars, trigger), AMBER, { width: 1 }),
    ];
    if (markers.length) series.push(markersSeries("cg-markers", "CG Crosses", markers, false));
    return {
      series,
      priceLines: [priceLine("cg-zero", 0, "rgba(142,142,149,0.35)", "0", "solid")],
    };
  },
  { multiInstance: true },
);

// ── 7. Inverse Fisher Transform ─────────────────────────────────────────────

export function computeInverseFisher(
  bars: readonly OHLCV[],
  base: string,
  source: string,
  length: number,
  smiSmoothing: number,
  scale: number,
  smoothing: number,
): Array<number | null> {
  const src = sourceValues(bars, source);
  const p = Math.max(1, Math.round(length));
  let x: Array<number | null>;
  if (base === "Stochastic") {
    const k = stochastic(bars, p, 1, 1).k;
    x = k.map((value) => (value == null ? null : (value - 50) * scale));
  } else if (base === "CCI") {
    const cciArr = cci(bars, p, "hlc3");
    x = cciArr.map((value) => (value == null ? null : value * scale));
  } else if (base === "SMI") {
    const sm = Math.max(1, Math.round(smiSmoothing));
    const change: number[] = src.map((value, i) => (i > 0 ? value - src[i - 1]! : 0));
    const num = emaNum(emaNum(change, sm), sm);
    const den = emaNum(emaNum(change.map((value) => Math.abs(value)), sm), sm);
    x = src.map((_, i) => (den[i]! === 0 ? 0 : (100 * num[i]!) / den[i]!) * scale);
  } else {
    const rsiArr = rsi(src, p);
    x = rsiArr.map((value) => (value == null ? null : (value - 50) * scale));
  }
  const smoothed = smoothing <= 1 ? x : wmaNullable(x, smoothing);
  return smoothed.map((value) => (value == null ? null : Math.tanh(value)));
}

export const inverseFisherDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.inverse-fisher",
  "Inverse Fisher Transform (LuxAlgo)",
  "Inv. Fisher",
  "new",
  false,
  [
    { key: "base", title: "Base Oscillator", type: "string", defval: "RSI", options: ["RSI", "Stochastic", "CCI", "SMI"] },
    { key: "length", title: "Length", type: "int", defval: 5, min: 2, max: 100 },
    { key: "source", title: "Source", type: "string", defval: "close", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "smiSmoothing", title: "SMI Smoothing", type: "int", defval: 3, min: 1, max: 20 },
    { key: "scale", title: "Scale Factor", type: "float", defval: 0.1, min: 0.01, max: 1, step: 0.01 },
    { key: "smoothing", title: "Smoothing Length", type: "int", defval: 9, min: 1, max: 50 },
    { key: "upper", title: "Upper Threshold", type: "float", defval: 0.5, min: 0.1, max: 0.95, step: 0.05 },
    { key: "lower", title: "Lower Threshold", type: "float", defval: -0.5, min: -0.95, max: -0.1, step: 0.05 },
    { key: "showMarkers", title: "Trigger Markers", type: "bool", defval: false },
  ],
  { base: "RSI", length: 5, source: "close", smiSmoothing: 3, scale: 0.1, smoothing: 9, upper: 0.5, lower: -0.5, showMarkers: false },
  (bars, inputs) => {
    const base = inputString(inputs, "base", "RSI");
    const length = Math.max(2, Math.round(inputNumber(inputs, "length", 5)));
    const source = inputString(inputs, "source", "close");
    const smiSmoothing = Math.max(1, Math.round(inputNumber(inputs, "smiSmoothing", 3)));
    const scale = clamp(inputNumber(inputs, "scale", 0.1), 0.01, 1);
    const smoothing = Math.max(1, Math.round(inputNumber(inputs, "smoothing", 9)));
    const upper = inputNumber(inputs, "upper", 0.5);
    const lower = inputNumber(inputs, "lower", -0.5);
    const showMarkers = inputBool(inputs, "showMarkers", false);
    const values = computeInverseFisher(bars, base, source, length, smiSmoothing, scale, smoothing);
    const markers: MarkerPoint[] = [];
    if (showMarkers) {
      for (let i = 1; i < bars.length; i += 1) {
        const prev = values[i - 1];
        const curr = values[i];
        if (prev == null || curr == null) continue;
        if (prev <= upper && curr > upper) {
          markers.push({ time: bars[i]!.time, position: "aboveBar", shape: "circle", color: RED, text: "OB", size: "tiny" });
        } else if (prev >= lower && curr < lower) {
          markers.push({ time: bars[i]!.time, position: "belowBar", shape: "circle", color: GREEN, text: "OS", size: "tiny" });
        }
      }
    }
    const series = [lineSeries("ift", "Inverse Fisher", pointsFrom(bars, values), ICE, { width: 2 })];
    if (markers.length) series.push(markersSeries("ift-markers", "IFT Triggers", markers, false));
    return {
      series,
      priceLines: [
        priceLine("ift-1", 1, "rgba(229,9,20,0.35)", "1", "dotted"),
        priceLine("ift-upper", upper, "rgba(229,9,20,0.5)", String(upper)),
        priceLine("ift-0", 0, "rgba(142,142,149,0.35)", "0", "solid"),
        priceLine("ift-lower", lower, "rgba(34,197,94,0.5)", String(lower)),
        priceLine("ift--1", -1, "rgba(34,197,94,0.35)", "-1", "dotted"),
      ],
    };
  },
  { multiInstance: true },
);

// ── 8. Zero-lag MACD ────────────────────────────────────────────────────────

function zeroLagEma(values: readonly number[], period: number): number[] {
  const e1 = emaNum(values, period);
  const e2 = emaNum(e1, period);
  return values.map((_, i) => 2 * e1[i]! - e2[i]!);
}

export function computeZeroLagMacd(
  bars: readonly OHLCV[],
  source: string,
  fastLength: number,
  slowLength: number,
  signalLength: number,
  delagSignal: boolean,
): { macd: number[]; signal: number[]; hist: number[] } {
  const src = sourceValues(bars, source);
  const fast = zeroLagEma(src, fastLength);
  const slow = zeroLagEma(src, slowLength);
  const macd = fast.map((value, i) => value - slow[i]!);
  const signal = delagSignal ? zeroLagEma(macd, signalLength) : emaNum(macd, signalLength);
  const hist = macd.map((value, i) => value - signal[i]!);
  return { macd, signal, hist };
}

export const zeroLagMacdDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.zero-lag-macd",
  "Zero-lag MACD (LuxAlgo)",
  "ZL MACD",
  "new",
  false,
  [
    { key: "source", title: "Source", type: "string", defval: "close", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "fastLength", title: "Fast Length", type: "int", defval: 12, min: 1, max: 100 },
    { key: "slowLength", title: "Slow Length", type: "int", defval: 26, min: 2, max: 200 },
    { key: "signalLength", title: "Signal Length", type: "int", defval: 9, min: 1, max: 100 },
    { key: "delagSignal", title: "De-lag Signal Line", type: "bool", defval: true },
  ],
  { source: "close", fastLength: 12, slowLength: 26, signalLength: 9, delagSignal: true },
  (bars, inputs) => {
    const source = inputString(inputs, "source", "close");
    const fastLength = Math.max(1, Math.round(inputNumber(inputs, "fastLength", 12)));
    const slowLength = Math.max(2, Math.round(inputNumber(inputs, "slowLength", 26)));
    const signalLength = Math.max(1, Math.round(inputNumber(inputs, "signalLength", 9)));
    const delagSignal = inputBool(inputs, "delagSignal", true);
    const { macd, signal, hist } = computeZeroLagMacd(bars, source, fastLength, slowLength, signalLength, delagSignal);
    const histPos = hist.map((value) => (value >= 0 ? value : null));
    const histNeg = hist.map((value) => (value < 0 ? value : null));
    return {
      series: [
        lineSeries("zlm-hist-pos", "Histogram +", pointsFrom(bars, histPos), GREEN, { kind: "columns", base: 0 }),
        lineSeries("zlm-hist-neg", "Histogram -", pointsFrom(bars, histNeg), RED, { kind: "columns", base: 0 }),
        lineSeries("zlm-macd", "MACD", pointsFrom(bars, macd), ICE, { width: 2 }),
        lineSeries("zlm-signal", "Signal", pointsFrom(bars, signal), AMBER, { width: 1 }),
      ],
      priceLines: [priceLine("zlm-zero", 0, "rgba(142,142,149,0.35)", "0", "solid")],
    };
  },
  { multiInstance: true },
);

// ── 9. MACD-V ───────────────────────────────────────────────────────────────

export function computeMacdV(
  bars: readonly OHLCV[],
  source: string,
  fastLength: number,
  slowLength: number,
  atrLength: number,
  signalLength: number,
): { macdv: Array<number | null>; signal: Array<number | null>; hist: Array<number | null> } {
  const src = sourceValues(bars, source);
  const fast = emaNum(src, fastLength);
  const slow = emaNum(src, slowLength);
  const atrArr = atr(bars, atrLength);
  const macdv: Array<number | null> = new Array(bars.length).fill(null);
  for (let i = 0; i < bars.length; i += 1) {
    const a = atrArr[i];
    if (a == null || a <= 0) continue;
    macdv[i] = ((fast[i]! - slow[i]!) / a) * 100;
  }
  const signal = emaNullable(macdv, signalLength);
  const hist = macdv.map((value, i) => (value == null || signal[i] == null ? null : value - signal[i]!));
  return { macdv, signal, hist };
}

export const macdVDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.macd-v",
  "MACD-V (LuxAlgo)",
  "MACD-V",
  "new",
  false,
  [
    { key: "source", title: "Source", type: "string", defval: "close", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "fastLength", title: "Fast Length", type: "int", defval: 12, min: 1, max: 100 },
    { key: "slowLength", title: "Slow Length", type: "int", defval: 26, min: 2, max: 200 },
    { key: "atrLength", title: "ATR Length", type: "int", defval: 26, min: 2, max: 200 },
    { key: "signalLength", title: "Signal Length", type: "int", defval: 9, min: 1, max: 100 },
    { key: "overbought", title: "Overextension +", type: "float", defval: 150, min: 10, max: 500, step: 5 },
    { key: "oversold", title: "Overextension -", type: "float", defval: -150, min: -500, max: -10, step: 5 },
    { key: "neutralHigh", title: "Neutral Zone +", type: "float", defval: 50, min: 5, max: 200, step: 5 },
    { key: "neutralLow", title: "Neutral Zone -", type: "float", defval: -50, min: -200, max: -5, step: 5 },
  ],
  { source: "close", fastLength: 12, slowLength: 26, atrLength: 26, signalLength: 9, overbought: 150, oversold: -150, neutralHigh: 50, neutralLow: -50 },
  (bars, inputs) => {
    const source = inputString(inputs, "source", "close");
    const fastLength = Math.max(1, Math.round(inputNumber(inputs, "fastLength", 12)));
    const slowLength = Math.max(2, Math.round(inputNumber(inputs, "slowLength", 26)));
    const atrLength = Math.max(2, Math.round(inputNumber(inputs, "atrLength", 26)));
    const signalLength = Math.max(1, Math.round(inputNumber(inputs, "signalLength", 9)));
    const overbought = inputNumber(inputs, "overbought", 150);
    const oversold = inputNumber(inputs, "oversold", -150);
    const neutralHigh = inputNumber(inputs, "neutralHigh", 50);
    const neutralLow = inputNumber(inputs, "neutralLow", -50);
    const { macdv, signal, hist } = computeMacdV(bars, source, fastLength, slowLength, atrLength, signalLength);
    const histPos = hist.map((value) => (value != null && value >= 0 ? value : null));
    const histNeg = hist.map((value) => (value != null && value < 0 ? value : null));
    return {
      series: [
        lineSeries("macdv-hist-pos", "Histogram +", pointsFrom(bars, histPos), GREEN, { kind: "columns", base: 0 }),
        lineSeries("macdv-hist-neg", "Histogram -", pointsFrom(bars, histNeg), RED, { kind: "columns", base: 0 }),
        lineSeries("macdv", "MACD-V", pointsFrom(bars, macdv), ICE, { width: 2 }),
        lineSeries("macdv-signal", "Signal", pointsFrom(bars, signal), AMBER, { width: 1 }),
      ],
      priceLines: [
        priceLine("macdv-ob", overbought, "rgba(229,9,20,0.45)", String(overbought)),
        priceLine("macdv-nh", neutralHigh, "rgba(229,9,20,0.25)", String(neutralHigh), "dotted"),
        priceLine("macdv-0", 0, "rgba(142,142,149,0.35)", "0", "solid"),
        priceLine("macdv-nl", neutralLow, "rgba(34,197,94,0.25)", String(neutralLow), "dotted"),
        priceLine("macdv-os", oversold, "rgba(34,197,94,0.45)", String(oversold)),
      ],
    };
  },
  { multiInstance: true },
);

// ── 10. Traders Dynamic Index ───────────────────────────────────────────────

export const tdiDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.traders-dynamic-index",
  "Traders Dynamic Index (LuxAlgo)",
  "TDI",
  "new",
  false,
  [
    { key: "rsiLength", title: "RSI Length", type: "int", defval: 13, min: 2, max: 100 },
    { key: "source", title: "Source", type: "string", defval: "close", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "priceLineLength", title: "Price Line Length", type: "int", defval: 2, min: 1, max: 50 },
    { key: "signalLineLength", title: "Signal Line Length", type: "int", defval: 7, min: 1, max: 50 },
    { key: "bandsLength", title: "Bands Length", type: "int", defval: 34, min: 2, max: 200 },
    { key: "bandsMultiplier", title: "Bands Multiplier", type: "float", defval: 1.6185, min: 0.5, max: 5, step: 0.1 },
    { key: "overbought", title: "Overbought", type: "float", defval: 68, min: 50, max: 100, step: 1 },
    { key: "oversold", title: "Oversold", type: "float", defval: 32, min: 0, max: 50, step: 1 },
  ],
  { rsiLength: 13, source: "close", priceLineLength: 2, signalLineLength: 7, bandsLength: 34, bandsMultiplier: 1.6185, overbought: 68, oversold: 32 },
  (bars, inputs) => {
    const rsiLength = Math.max(2, Math.round(inputNumber(inputs, "rsiLength", 13)));
    const source = inputString(inputs, "source", "close");
    const priceLineLength = Math.max(1, Math.round(inputNumber(inputs, "priceLineLength", 2)));
    const signalLineLength = Math.max(1, Math.round(inputNumber(inputs, "signalLineLength", 7)));
    const bandsLength = Math.max(2, Math.round(inputNumber(inputs, "bandsLength", 34)));
    const bandsMultiplier = Math.max(0.5, inputNumber(inputs, "bandsMultiplier", 1.6185));
    const overbought = inputNumber(inputs, "overbought", 68);
    const oversold = inputNumber(inputs, "oversold", 32);
    const src = sourceValues(bars, source);
    const rsiArr = rsi(src, rsiLength);
    const tdiPrice = smaNullable(rsiArr, priceLineLength);
    const signalLine = smaNullable(rsiArr, signalLineLength);
    const marketBase = smaNullable(rsiArr, bandsLength);
    const sd = stdevNullable(rsiArr, bandsLength);
    const upper: Array<number | null> = new Array(bars.length).fill(null);
    const lower: Array<number | null> = new Array(bars.length).fill(null);
    for (let i = 0; i < bars.length; i += 1) {
      const base = marketBase[i];
      const dev = sd[i];
      if (base == null || dev == null) continue;
      upper[i] = base + bandsMultiplier * dev;
      lower[i] = base - bandsMultiplier * dev;
    }
    return {
      series: [
        lineSeries("tdi-upper", "Upper Band", pointsFrom(bars, upper), "rgba(56,189,248,0.6)", { width: 1, lineStyle: "dashed" }),
        lineSeries("tdi-lower", "Lower Band", pointsFrom(bars, lower), "rgba(56,189,248,0.6)", { width: 1, lineStyle: "dashed" }),
        lineSeries("tdi-price", "Price Line", pointsFrom(bars, tdiPrice), GREEN, { width: 2 }),
        lineSeries("tdi-signal", "Signal Line", pointsFrom(bars, signalLine), RED, { width: 1 }),
        lineSeries("tdi-base", "Market Base Line", pointsFrom(bars, marketBase), AMBER, { width: 1 }),
      ],
      fills: [{ id: "tdi-fill", paneId: "", fromSeriesId: "tdi-upper", toSeriesId: "tdi-lower", color: ICE_FILL }],
      priceLines: [
        priceLine("tdi-ob", overbought, "rgba(229,9,20,0.45)", String(overbought)),
        priceLine("tdi-50", 50, "rgba(142,142,149,0.35)", "50", "solid"),
        priceLine("tdi-os", oversold, "rgba(34,197,94,0.45)", String(oversold)),
      ],
    };
  },
  { multiInstance: true },
);

// ── 11. Pretty Good Oscillator ──────────────────────────────────────────────

export function computePrettyGood(
  bars: readonly OHLCV[],
  source: string,
  length: number,
  trSmoothing: string,
): Array<number | null> {
  const src = sourceValues(bars, source);
  const p = Math.max(1, Math.round(length));
  const basis = sma(src, p);
  const tr = trueRange(bars);
  const trAvg = trSmoothing === "SMA" ? sma(tr, p) : ema(tr, p);
  const out: Array<number | null> = new Array(bars.length).fill(null);
  for (let i = 0; i < bars.length; i += 1) {
    const b = basis[i];
    const a = trAvg[i];
    if (b == null || a == null || a <= 0) continue;
    out[i] = (src[i]! - b) / a;
  }
  return out;
}

export const prettyGoodDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.pretty-good-oscillator",
  "Pretty Good Oscillator (LuxAlgo)",
  "PGO",
  "new",
  false,
  [
    { key: "length", title: "Length", type: "int", defval: 89, min: 2, max: 500 },
    { key: "source", title: "Source", type: "string", defval: "close", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "trSmoothing", title: "True Range Smoothing", type: "string", defval: "EMA", options: ["EMA", "SMA"] },
    { key: "upper", title: "Upper Threshold", type: "float", defval: 3, min: 0.5, max: 10, step: 0.5 },
    { key: "lower", title: "Lower Threshold", type: "float", defval: -3, min: -10, max: -0.5, step: 0.5 },
  ],
  { length: 89, source: "close", trSmoothing: "EMA", upper: 3, lower: -3 },
  (bars, inputs) => {
    const length = Math.max(2, Math.round(inputNumber(inputs, "length", 89)));
    const source = inputString(inputs, "source", "close");
    const trSmoothing = inputString(inputs, "trSmoothing", "EMA");
    const upper = inputNumber(inputs, "upper", 3);
    const lower = inputNumber(inputs, "lower", -3);
    const values = computePrettyGood(bars, source, length, trSmoothing);
    return {
      series: [lineSeries("pgo", "PGO", pointsFrom(bars, values), ICE, { width: 2 })],
      priceLines: [
        priceLine("pgo-upper", upper, "rgba(229,9,20,0.45)", String(upper)),
        priceLine("pgo-0", 0, "rgba(142,142,149,0.35)", "0", "solid"),
        priceLine("pgo-lower", lower, "rgba(34,197,94,0.45)", String(lower)),
      ],
    };
  },
  { multiInstance: true },
);

export const LUX_MOMENTUM_INDICATORS: NativeIndicatorDescriptor[] = [
  waveTrendDescriptor,
  ultimateRsiDescriptor,
  rsi2Descriptor,
  rmiDescriptor,
  qqeWeightedDescriptor,
  centerOfGravityDescriptor,
  inverseFisherDescriptor,
  zeroLagMacdDescriptor,
  macdVDescriptor,
  tdiDescriptor,
  prettyGoodDescriptor,
];

export const LUX_MOMENTUM_CATALOG = [
  { id: "lux-wave-trend", name: "Wave Trend Oscillator", type: "lux.wave-trend", family: "Momentum" },
  { id: "lux-ultimate-rsi", name: "Ultimate RSI", type: "lux.ultimate-rsi", family: "Momentum" },
  { id: "lux-rsi-2", name: "RSI-2", type: "lux.rsi-2", family: "Momentum" },
  { id: "lux-rmi", name: "Relative Momentum Index", type: "lux.relative-momentum-index", family: "Momentum" },
  { id: "lux-qqe-weighted", name: "QQE Weighted Oscillator", type: "lux.qqe-weighted", family: "Momentum" },
  { id: "lux-cog", name: "Center of Gravity", type: "lux.center-of-gravity", family: "Momentum" },
  { id: "lux-inverse-fisher", name: "Inverse Fisher Transform", type: "lux.inverse-fisher", family: "Momentum" },
  { id: "lux-zero-lag-macd", name: "Zero-lag MACD", type: "lux.zero-lag-macd", family: "Momentum" },
  { id: "lux-macd-v", name: "MACD-V", type: "lux.macd-v", family: "Momentum" },
  { id: "lux-tdi", name: "Traders Dynamic Index", type: "lux.traders-dynamic-index", family: "Momentum" },
  { id: "lux-pgo", name: "Pretty Good Oscillator", type: "lux.pretty-good-oscillator", family: "Momentum" },
];

