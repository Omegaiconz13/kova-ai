/**
 * LuxAlgo-library math helpers beyond the shared native-indicator toolkit
 * (see nativeIndicatorKit.ts): regression, correlation, stochastic, period
 * keys and bar intervals.
 *
 * Every helper is causal: a value at bar `i` only reads bars `<= i`.
 */

import type { OHLCV } from "@luxalgo/vela/plugin";
import { clamp, highest, lowest, rma, smaNullable, wma, zonedParts } from "./nativeIndicatorKit";

export {
  AMBER,
  AMBER_FILL,
  GREEN,
  GREEN_FILL,
  ICE,
  ICE_FILL,
  MUTED,
  ORANGE,
  PINK,
  RED,
  RED_FILL,
  TEAL,
  VIOLET,
  cci,
  clamp,
  ema,
  emaNum,
  emaNullable,
  highest,
  hl2,
  hlc3,
  inputBool,
  inputNumber,
  inputString,
  lineSeries,
  lowest,
  makeBox,
  makeLine,
  makeNative,
  markersSeries,
  num,
  ohlc4,
  pointsFrom,
  priceLine,
  readInputs,
  rma,
  rmaNullable,
  rsi,
  safeDiv,
  sessionDayKey,
  sma,
  smaNullable,
  sourceValues,
  swingPivots,
  wma,
  wmaNullable,
  zonedParts,
} from "./nativeIndicatorKit";
export type { SwingPivot, ZonedParts } from "./nativeIndicatorKit";

export function stdevNullable(values: ReadonlyArray<number | null>, period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  const p = Math.max(1, Math.round(period));
  for (let i = p - 1; i < values.length; i += 1) {
    let mean = 0;
    let valid = true;
    for (let j = i - p + 1; j <= i; j += 1) {
      const value = values[j];
      if (value == null) {
        valid = false;
        break;
      }
      mean += value;
    }
    if (!valid) continue;
    mean /= p;
    let variance = 0;
    for (let j = i - p + 1; j <= i; j += 1) variance += (values[j]! - mean) ** 2;
    out[i] = Math.sqrt(variance / p);
  }
  return out;
}

export function stdev(values: readonly number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  const p = Math.max(1, Math.round(period));
  for (let i = p - 1; i < values.length; i += 1) {
    let mean = 0;
    for (let j = i - p + 1; j <= i; j += 1) mean += values[j]!;
    mean /= p;
    let variance = 0;
    for (let j = i - p + 1; j <= i; j += 1) variance += (values[j]! - mean) ** 2;
    out[i] = Math.sqrt(variance / p);
  }
  return out;
}

export function hma(values: readonly number[], period: number): Array<number | null> {
  const p = Math.max(1, Math.round(period));
  const half = Math.max(1, Math.round(p / 2));
  const sqrtP = Math.max(1, Math.round(Math.sqrt(p)));
  const wmaHalf = wma(values, half);
  const wmaFull = wma(values, p);
  const raw: number[] = values.map((_, i) => {
    const a = wmaHalf[i];
    const b = wmaFull[i];
    return a == null || b == null ? NaN : 2 * a - b;
  });
  const out: Array<number | null> = new Array(values.length).fill(null);
  for (let i = sqrtP - 1; i < values.length; i += 1) {
    let sum = 0;
    let weight = 0;
    let valid = true;
    for (let j = 0; j < sqrtP; j += 1) {
      const value = raw[i - sqrtP + 1 + j]!;
      if (!Number.isFinite(value)) {
        valid = false;
        break;
      }
      sum += value * (j + 1);
      weight += j + 1;
    }
    if (valid && weight > 0) out[i] = sum / weight;
  }
  return out;
}

export function trueRange(bars: readonly OHLCV[]): number[] {
  const out: number[] = new Array(bars.length).fill(0);
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i]!;
    if (i === 0) {
      out[i] = bar.high - bar.low;
      continue;
    }
    const prevClose = bars[i - 1]!.close;
    out[i] = Math.max(bar.high - bar.low, Math.abs(bar.high - prevClose), Math.abs(bar.low - prevClose));
  }
  return out;
}

export function atr(bars: readonly OHLCV[], period: number): Array<number | null> {
  return rma(trueRange(bars), period);
}

export function highestIndex(values: readonly number[], period: number): number[] {
  const p = Math.max(1, Math.round(period));
  const out: number[] = new Array(values.length).fill(0);
  for (let i = 0; i < values.length; i += 1) {
    let best = -Infinity;
    let bestIndex = Math.max(0, i - p + 1);
    for (let j = Math.max(0, i - p + 1); j <= i; j += 1) {
      if (values[j]! > best) {
        best = values[j]!;
        bestIndex = j;
      }
    }
    out[i] = bestIndex;
  }
  return out;
}

export function lowestIndex(values: readonly number[], period: number): number[] {
  const p = Math.max(1, Math.round(period));
  const out: number[] = new Array(values.length).fill(0);
  for (let i = 0; i < values.length; i += 1) {
    let best = Infinity;
    let bestIndex = Math.max(0, i - p + 1);
    for (let j = Math.max(0, i - p + 1); j <= i; j += 1) {
      if (values[j]! < best) {
        best = values[j]!;
        bestIndex = j;
      }
    }
    out[i] = bestIndex;
  }
  return out;
}

export interface LinRegResult {
  value: Array<number | null>;
  slope: Array<number | null>;
  intercept: Array<number | null>;
  r2: Array<number | null>;
  stdErr: Array<number | null>;
}

export function linReg(values: readonly number[], period: number): LinRegResult {
  const n = values.length;
  const p = Math.max(2, Math.round(period));
  const value: Array<number | null> = new Array(n).fill(null);
  const slope: Array<number | null> = new Array(n).fill(null);
  const intercept: Array<number | null> = new Array(n).fill(null);
  const r2: Array<number | null> = new Array(n).fill(null);
  const stdErr: Array<number | null> = new Array(n).fill(null);
  const meanX = (p - 1) / 2;
  let den = 0;
  for (let j = 0; j < p; j += 1) den += (j - meanX) ** 2;
  for (let i = p - 1; i < n; i += 1) {
    let meanY = 0;
    for (let j = 0; j < p; j += 1) meanY += values[i - p + 1 + j]!;
    meanY /= p;
    let num = 0;
    let varY = 0;
    for (let j = 0; j < p; j += 1) {
      const y = values[i - p + 1 + j]!;
      num += (j - meanX) * (y - meanY);
      varY += (y - meanY) ** 2;
    }
    const m = den === 0 ? 0 : num / den;
    const b = meanY - m * meanX;
    let sse = 0;
    for (let j = 0; j < p; j += 1) {
      const fitted = b + m * j;
      sse += (values[i - p + 1 + j]! - fitted) ** 2;
    }
    value[i] = b + m * (p - 1);
    slope[i] = m;
    intercept[i] = b;
    r2[i] = varY === 0 ? 0 : clamp((num * num) / (den * varY), 0, 1);
    stdErr[i] = Math.sqrt(sse / p);
  }
  return { value, slope, intercept, r2, stdErr };
}

export interface PolyFitResult {
  predict: (x: number) => number;
  residualStd: number;
  coefficients: number[];
}

export function polyFit(values: readonly number[], degree: number): PolyFitResult | null {
  const n = values.length;
  const d = Math.max(1, Math.min(6, Math.round(degree)));
  if (n < d + 1) return null;
  const center = (n - 1) / 2;
  const scale = Math.max(1, center);
  const size = d + 1;
  const matrix: number[][] = Array.from({ length: size }, () => new Array<number>(size + 1).fill(0));
  for (let i = 0; i < n; i += 1) {
    const x = (i - center) / scale;
    const powers = new Array<number>(size).fill(1);
    for (let k = 1; k < size; k += 1) powers[k] = powers[k - 1]! * x;
    const y = values[i]!;
    for (let row = 0; row < size; row += 1) {
      for (let col = 0; col < size; col += 1) matrix[row]![col] += powers[row]! * powers[col]!;
      matrix[row]![size] += powers[row]! * y;
    }
  }
  for (let col = 0; col < size; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < size; row += 1) {
      if (Math.abs(matrix[row]![col]!) > Math.abs(matrix[pivot]![col]!)) pivot = row;
    }
    if (Math.abs(matrix[pivot]![col]!) < 1e-12) return null;
    if (pivot !== col) {
      const temp = matrix[col]!;
      matrix[col] = matrix[pivot]!;
      matrix[pivot] = temp;
    }
    const divisor = matrix[col]![col]!;
    for (let k = col; k <= size; k += 1) matrix[col]![k] /= divisor;
    for (let row = 0; row < size; row += 1) {
      if (row === col) continue;
      const factor = matrix[row]![col]!;
      if (factor === 0) continue;
      for (let k = col; k <= size; k += 1) matrix[row]![k] -= factor * matrix[col]![k]!;
    }
  }
  const coefficients = matrix.map((row) => row[size]!);
  const predict = (x: number): number => {
    const xn = (x - center) / scale;
    let result = 0;
    let power = 1;
    for (let k = 0; k < coefficients.length; k += 1) {
      result += coefficients[k]! * power;
      power *= xn;
    }
    return result;
  };
  let sse = 0;
  for (let i = 0; i < n; i += 1) sse += (values[i]! - predict(i)) ** 2;
  return { predict, residualStd: Math.sqrt(sse / n), coefficients };
}

export function correlation(values: readonly number[]): number {
  const n = values.length;
  if (n < 2) return 0;
  const meanX = (n - 1) / 2;
  let meanY = 0;
  for (const value of values) meanY += value;
  meanY /= n;
  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = i - meanX;
    const dy = values[i]! - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }
  if (varX === 0 || varY === 0) return 0;
  return clamp(cov / Math.sqrt(varX * varY), -1, 1);
}

export interface StochasticResult {
  k: Array<number | null>;
  d: Array<number | null>;
}

export function stochastic(bars: readonly OHLCV[], period: number, smoothK = 1, smoothD = 3): StochasticResult {
  const p = Math.max(1, Math.round(period));
  const highs = bars.map((bar) => bar.high);
  const lows = bars.map((bar) => bar.low);
  const hh = highest(highs, p);
  const ll = lowest(lows, p);
  const raw: Array<number | null> = bars.map((bar, i) => {
    const high = hh[i];
    const low = ll[i];
    if (high == null || low == null) return null;
    return high === low ? 50 : ((bar.close - low) / (high - low)) * 100;
  });
  const k = smoothK <= 1 ? raw : smaNullable(raw, smoothK);
  const d = smoothD <= 1 ? k : smaNullable(k, smoothD);
  return { k, d };
}

export function periodKey(time: number, frequency: string, timezone = "Etc/UTC"): string {
  const parts = zonedParts(time, timezone);
  switch (frequency) {
    case "Hour":
      return `${parts.date} ${String(parts.hour).padStart(2, "0")}`;
    case "Week": {
      const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
      const weekday = date.getUTCDay();
      date.setUTCDate(date.getUTCDate() - ((weekday + 6) % 7));
      return date.toISOString().slice(0, 10);
    }
    case "Month":
      return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}`;
    case "Year":
      return String(parts.year).padStart(4, "0");
    case "Day":
    default:
      return parts.date;
  }
}

export function barInterval(bars: readonly OHLCV[]): number {
  if (bars.length < 2) return 60_000;
  const diffs: number[] = [];
  for (let i = 1; i < bars.length; i += 1) {
    const diff = bars[i]!.time - bars[i - 1]!.time;
    if (diff > 0) diffs.push(diff);
  }
  if (!diffs.length) return 60_000;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)]!;
}

export function lastValue(values: ReadonlyArray<number | null>): number | null {
  for (let i = values.length - 1; i >= 0; i -= 1) {
    if (values[i] != null) return values[i]!;
  }
  return null;
}

export function finiteOrNull(value: number): number | null {
  return Number.isFinite(value) ? value : null;
}
