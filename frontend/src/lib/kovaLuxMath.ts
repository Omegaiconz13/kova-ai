/**
 * Shared math, series builders and native-indicator plumbing for the
 * LuxAlgo-library indicators implemented in TypeScript (see kovaLux*.ts).
 *
 * Every helper is causal: a value at bar `i` only reads bars `<= i`.
 */

import type {
  DrawingBox,
  DrawingLine,
  InputSchema,
  InputValue,
  LineStyle,
  MarkerPoint,
  NativeIndicator,
  NativeIndicatorContext,
  NativeIndicatorDescriptor,
  NativeIndicatorOutput,
  OHLCV,
  PriceLine,
  SeriesPoint,
  SeriesSpec,
} from "@luxalgo/vela/plugin";

export const GREEN = "#22C55E";
export const RED = "#E50914";
export const ICE = "#38BDF8";
export const AMBER = "#F59E0B";
export const VIOLET = "#A78BFA";
export const PINK = "#F472B6";
export const TEAL = "#2DD4BF";
export const ORANGE = "#FB923C";
export const MUTED = "rgba(142,142,149,0.45)";
export const GREEN_FILL = "rgba(34,197,94,0.12)";
export const RED_FILL = "rgba(229,9,20,0.12)";
export const ICE_FILL = "rgba(56,189,248,0.10)";
export const AMBER_FILL = "rgba(245,158,11,0.12)";

export function num(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function inputNumber(inputs: Record<string, InputValue>, key: string, fallback: number): number {
  return num(inputs[key], fallback);
}

export function inputBool(inputs: Record<string, InputValue>, key: string, fallback: boolean): boolean {
  const value = inputs[key];
  return typeof value === "boolean" ? value : fallback;
}

export function inputString(inputs: Record<string, InputValue>, key: string, fallback: string): string {
  const value = inputs[key];
  return typeof value === "string" && value.length ? value : fallback;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function safeDiv(a: number, b: number, fallback = 0): number {
  return b === 0 || !Number.isFinite(b) ? fallback : a / b;
}

export function sma(values: readonly number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  const p = Math.max(1, Math.round(period));
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i]!;
    if (i >= p) sum -= values[i - p]!;
    if (i >= p - 1) out[i] = sum / p;
  }
  return out;
}

export function smaNullable(values: ReadonlyArray<number | null>, period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  const p = Math.max(1, Math.round(period));
  let sum = 0;
  let valid = 0;
  for (let i = 0; i < values.length; i += 1) {
    const current = values[i];
    if (current == null) {
      sum = 0;
      valid = 0;
      continue;
    }
    sum += current;
    valid += 1;
    if (i >= p) {
      const dropped = values[i - p];
      if (dropped == null) {
        sum = 0;
        valid = 0;
        for (let j = Math.max(0, i - p + 1); j <= i; j += 1) {
          const value = values[j];
          if (value != null) {
            sum += value;
            valid += 1;
          }
        }
      } else {
        sum -= dropped;
        valid -= 1;
      }
    }
    if (valid === p) out[i] = sum / p;
  }
  return out;
}

export function ema(values: readonly number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (!values.length) return out;
  const p = Math.max(1, Math.round(period));
  const k = 2 / (p + 1);
  let prev = values[0]!;
  out[0] = prev;
  for (let i = 1; i < values.length; i += 1) {
    prev = values[i]! * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function emaNullable(values: ReadonlyArray<number | null>, period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  const p = Math.max(1, Math.round(period));
  const k = 2 / (p + 1);
  let prev: number | null = null;
  for (let i = 0; i < values.length; i += 1) {
    const current = values[i];
    if (current == null) continue;
    prev = prev == null ? current : current * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function rma(values: readonly number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  const p = Math.max(1, Math.round(period));
  if (values.length < p) return out;
  let sum = 0;
  for (let i = 0; i < p; i += 1) sum += values[i]!;
  let prev = sum / p;
  out[p - 1] = prev;
  for (let i = p; i < values.length; i += 1) {
    prev = (prev * (p - 1) + values[i]!) / p;
    out[i] = prev;
  }
  return out;
}

export function rmaNullable(values: ReadonlyArray<number | null>, period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  const p = Math.max(1, Math.round(period));
  let sum = 0;
  let count = 0;
  let prev: number | null = null;
  for (let i = 0; i < values.length; i += 1) {
    const current = values[i];
    if (current == null) {
      sum = 0;
      count = 0;
      prev = null;
      continue;
    }
    if (prev == null) {
      sum += current;
      count += 1;
      if (count === p) {
        prev = sum / p;
        out[i] = prev;
      }
    } else {
      prev = (prev * (p - 1) + current) / p;
      out[i] = prev;
    }
  }
  return out;
}

export function wmaNullable(values: ReadonlyArray<number | null>, period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  const p = Math.max(1, Math.round(period));
  const denom = (p * (p + 1)) / 2;
  for (let i = p - 1; i < values.length; i += 1) {
    let sum = 0;
    let valid = true;
    for (let j = 0; j < p; j += 1) {
      const value = values[i - p + 1 + j];
      if (value == null) {
        valid = false;
        break;
      }
      sum += value * (j + 1);
    }
    if (valid) out[i] = sum / denom;
  }
  return out;
}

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

export function wma(values: readonly number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  const p = Math.max(1, Math.round(period));
  const denom = (p * (p + 1)) / 2;
  for (let i = p - 1; i < values.length; i += 1) {
    let sum = 0;
    for (let j = 0; j < p; j += 1) sum += values[i - p + 1 + j]! * (j + 1);
    out[i] = sum / denom;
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

export function highest(values: readonly number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  const p = Math.max(1, Math.round(period));
  for (let i = 0; i < values.length; i += 1) {
    let max = -Infinity;
    for (let j = Math.max(0, i - p + 1); j <= i; j += 1) max = Math.max(max, values[j]!);
    if (i >= p - 1) out[i] = max;
  }
  return out;
}

export function lowest(values: readonly number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  const p = Math.max(1, Math.round(period));
  for (let i = 0; i < values.length; i += 1) {
    let min = Infinity;
    for (let j = Math.max(0, i - p + 1); j <= i; j += 1) min = Math.min(min, values[j]!);
    if (i >= p - 1) out[i] = min;
  }
  return out;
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

export function hl2(bars: readonly OHLCV[]): number[] {
  return bars.map((bar) => (bar.high + bar.low) / 2);
}

export function hlc3(bars: readonly OHLCV[]): number[] {
  return bars.map((bar) => (bar.high + bar.low + bar.close) / 3);
}

export function ohlc4(bars: readonly OHLCV[]): number[] {
  return bars.map((bar) => (bar.open + bar.high + bar.low + bar.close) / 4);
}

export function sourceValues(bars: readonly OHLCV[], source: string): number[] {
  switch (source) {
    case "open":
      return bars.map((bar) => bar.open);
    case "high":
      return bars.map((bar) => bar.high);
    case "low":
      return bars.map((bar) => bar.low);
    case "hl2":
      return hl2(bars);
    case "hlc3":
      return hlc3(bars);
    case "ohlc4":
      return ohlc4(bars);
    case "close":
    default:
      return bars.map((bar) => bar.close);
  }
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

export function rsi(closes: readonly number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  const p = Math.max(1, Math.round(period));
  if (closes.length <= p) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= p; i += 1) {
    const delta = closes[i]! - closes[i - 1]!;
    gain += Math.max(delta, 0);
    loss += Math.max(-delta, 0);
  }
  let avgGain = gain / p;
  let avgLoss = loss / p;
  out[p] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = p + 1; i < closes.length; i += 1) {
    const delta = closes[i]! - closes[i - 1]!;
    avgGain = (avgGain * (p - 1) + Math.max(delta, 0)) / p;
    avgLoss = (avgLoss * (p - 1) + Math.max(-delta, 0)) / p;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function cci(bars: readonly OHLCV[], period: number, source = "hlc3"): Array<number | null> {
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

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function zonedFormatter(timezone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timezone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat("en-CA", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      });
    } catch {
      formatter = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Etc/UTC",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      });
    }
    formatterCache.set(timezone, formatter);
  }
  return formatter;
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  date: string;
}

export function zonedParts(time: number, timezone = "Etc/UTC"): ZonedParts {
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  for (const part of zonedFormatter(timezone).formatToParts(new Date(time))) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
    else if (part.type === "hour") hour = Number(part.value);
    else if (part.type === "minute") minute = Number(part.value);
  }
  const date = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { year, month, day, hour, minute, date };
}

export function sessionDayKey(time: number, timezone: string, session: string): string {
  const match = /^(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(session);
  if (!match) return zonedParts(time, timezone).date;
  const startMinutes = Number(match[1]) * 60 + Number(match[2]);
  const parts = zonedParts(time, timezone);
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  if (parts.hour * 60 + parts.minute < startMinutes) date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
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

export function lineSeries(
  id: string,
  title: string,
  points: SeriesPoint[],
  color: string,
  options: {
    width?: number;
    lineStyle?: LineStyle;
    kind?: "line" | "histogram" | "columns" | "step" | "area";
    base?: number;
    overlay?: boolean;
  } = {},
): SeriesSpec {
  return {
    id,
    title,
    paneId: "",
    kind: options.kind ?? "line",
    points,
    style: {
      color,
      width: options.width ?? 1,
      lineStyle: options.lineStyle ?? "solid",
      ...(options.base != null ? { base: options.base } : {}),
    },
    ...(options.overlay ? { overlay: true } : {}),
  };
}

export function markersSeries(id: string, title: string, markers: MarkerPoint[], overlay = true): SeriesSpec {
  return { id, title, paneId: "", kind: "markers", markers, ...(overlay ? { overlay: true } : {}) };
}

export function pointsFrom(bars: readonly OHLCV[], values: ReadonlyArray<number | null>): SeriesPoint[] {
  return bars.map((bar, index) => ({ time: bar.time, value: values[index] ?? null }));
}

export function priceLine(
  id: string,
  price: number,
  color: string,
  title?: string,
  lineStyle: LineStyle = "dashed",
  width = 1,
): PriceLine {
  return { id, paneId: "", price, color, lineStyle, width, ...(title ? { title } : {}) };
}

export function makeBox(
  id: string,
  left: number,
  right: number,
  top: number,
  bottom: number,
  bgColor: string,
  borderColor: string,
  text = "",
  options: { borderStyle?: LineStyle; borderWidth?: number; textSize?: "tiny" | "small" | "normal" | "large" | "huge"; hAlign?: "left" | "center" | "right"; vAlign?: "top" | "center" | "bottom" } = {},
): DrawingBox {
  return {
    id,
    paneId: "",
    xloc: "bar_time",
    left,
    right: Math.max(right, left + 1),
    top: Math.max(top, bottom),
    bottom: Math.min(top, bottom),
    extend: "none",
    bgColor,
    borderColor,
    borderWidth: options.borderWidth ?? 1,
    borderStyle: options.borderStyle ?? "solid",
    text,
    textColor: borderColor,
    textSize: options.textSize ?? "tiny",
    hAlign: options.hAlign ?? "left",
    vAlign: options.vAlign ?? "top",
    wrap: false,
    fontFamily: "default",
    bold: false,
    italic: false,
    overlay: true,
  };
}

export function makeLine(
  id: string,
  left: number,
  right: number,
  price: number,
  color: string,
  style: LineStyle = "solid",
  width = 1,
  overlay = true,
): DrawingLine {
  return {
    id,
    paneId: "",
    xloc: "bar_time",
    x1: left,
    y1: price,
    x2: Math.max(right, left + 1),
    y2: price,
    extend: "none",
    color,
    invisible: false,
    width,
    style,
    arrowLeft: false,
    arrowRight: false,
    ...(overlay ? { overlay: true } : {}),
  };
}

export function makeNative(
  type: string,
  title: string,
  shortTitle: string,
  paneHint: "price" | "new",
  overlay: boolean,
  inputsSchema: InputSchema[],
  defaultInputs: Record<string, InputValue>,
  compute: (bars: readonly OHLCV[], inputs: Record<string, InputValue>) => NativeIndicatorOutput,
  extra: Partial<Pick<NativeIndicatorDescriptor, "multiInstance" | "waitsForHistory" | "catalog" | "beta">> = {},
): NativeIndicatorDescriptor {
  return {
    type,
    title,
    shortTitle,
    paneHint,
    overlay,
    ...extra,
    inputsSchema: () => inputsSchema,
    defaultInputs: () => ({ ...defaultInputs }),
    create: (): NativeIndicator => {
      let ctx: NativeIndicatorContext | null = null;
      let inputs: Record<string, InputValue> = { ...defaultInputs };
      const emit = () => {
        if (!ctx) return;
        const bars = ctx.bars();
        if (!bars.length) return;
        ctx.emit(compute(bars, inputs));
      };
      return {
        start(context, initialInputs) {
          ctx = context;
          inputs = { ...defaultInputs, ...initialInputs };
          emit();
        },
        onBars() {
          emit();
        },
        onViewport() {},
        setInputs(nextInputs) {
          inputs = { ...defaultInputs, ...nextInputs };
          emit();
        },
        suspend() {},
        resume() {
          emit();
        },
        stop() {
          ctx = null;
        },
      };
    },
  };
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
