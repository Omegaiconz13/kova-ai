/**
 * Shared toolkit for Kova's native indicators: input readers, series/marker/
 * line/drawing builders, base math, session helpers, swing pivots and the
 * `makeNative` descriptor factory.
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

export function inputNumber(inputs: Record<string, InputValue>, key: string, fallback = 0): number {
  return num(inputs[key], fallback);
}

export function inputBool(inputs: Record<string, InputValue>, key: string, fallback = false): boolean {
  const value = inputs[key];
  return typeof value === "boolean" ? value : fallback;
}

export function inputString(inputs: Record<string, InputValue>, key: string, fallback = ""): string {
  const value = inputs[key];
  return typeof value === "string" && value.length ? value : fallback;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function safeDiv(a: number, b: number, fallback = 0): number {
  return b === 0 || !Number.isFinite(b) ? fallback : a / b;
}

export function defaultInputsFromSchema(schema: readonly InputSchema[]): Record<string, InputValue> {
  const out: Record<string, InputValue> = {};
  for (const input of schema) out[input.key] = input.defval;
  return out;
}

export function readInputs(
  schema: readonly InputSchema[],
  inputs: Record<string, InputValue>,
): Record<string, InputValue> {
  const out: Record<string, InputValue> = {};
  for (const input of schema) {
    const raw = inputs[input.key] ?? input.defval;
    if (input.type === "int" || input.type === "float") {
      let value = num(raw, num(input.defval));
      if (input.type === "int") value = Math.round(value);
      if (input.min != null) value = Math.max(input.min, value);
      if (input.max != null) value = Math.min(input.max, value);
      out[input.key] = value;
    } else if (input.type === "bool") {
      out[input.key] = typeof raw === "boolean" ? raw : Boolean(input.defval);
    } else if (input.type === "string") {
      const value = typeof raw === "string" && raw.length ? raw : String(input.defval ?? "");
      out[input.key] =
        input.options && input.options.length && !input.options.includes(value) ? input.defval : value;
    } else {
      out[input.key] = raw;
    }
  }
  return out;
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

export function emaNum(values: readonly number[], period: number): number[] {
  return ema(values, period).map((value) => value ?? 0);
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

export interface SwingPivot {
  high: boolean;
  low: boolean;
}

export function swingPivots(bars: readonly OHLCV[], swingLength: number): SwingPivot[] {
  const swing = Math.max(1, Math.round(swingLength));
  const out: SwingPivot[] = bars.map(() => ({ high: false, low: false }));
  for (let p = swing; p + swing < bars.length; p += 1) {
    let isHigh = true;
    let isLow = true;
    for (let j = p - swing; j <= p + swing; j += 1) {
      if (j === p) continue;
      if (bars[j]!.high >= bars[p]!.high) isHigh = false;
      if (bars[j]!.low <= bars[p]!.low) isLow = false;
    }
    out[p] = { high: isHigh, low: isLow };
  }
  return out;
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
  options: {
    borderStyle?: LineStyle;
    borderWidth?: number;
    textSize?: "tiny" | "small" | "normal" | "large" | "huge";
    hAlign?: "left" | "center" | "right";
    vAlign?: "top" | "center" | "bottom";
  } = {},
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
  compute: (bars: readonly OHLCV[], inputs: Record<string, InputValue>, meta: unknown) => NativeIndicatorOutput,
  extra: Partial<Pick<NativeIndicatorDescriptor, "multiInstance" | "waitsForHistory" | "catalog" | "beta">> = {},
  loadMeta?: (ctx: NativeIndicatorContext) => Promise<unknown>,
): NativeIndicatorDescriptor {
  const defaults = defaultInputsFromSchema(inputsSchema);
  return {
    type,
    title,
    shortTitle,
    paneHint,
    overlay,
    ...extra,
    inputsSchema: () => inputsSchema,
    defaultInputs: () => ({ ...defaults }),
    create: (): NativeIndicator => {
      let ctx: NativeIndicatorContext | null = null;
      let inputs: Record<string, InputValue> = { ...defaults };
      let meta: unknown = null;
      let metaRequest = 0;
      const emit = () => {
        if (!ctx) return;
        const bars = ctx.bars();
        if (!bars.length) return;
        ctx.emit(compute(bars, inputs, meta));
      };
      const resolve = (next: Record<string, InputValue>) => readInputs(inputsSchema, { ...defaults, ...next });
      return {
        start(context, initialInputs) {
          ctx = context;
          inputs = resolve(initialInputs);
          meta = null;
          emit();
          if (loadMeta) {
            const current = context;
            const request = ++metaRequest;
            void loadMeta(current)
              .then((value) => {
                if (ctx !== current || request !== metaRequest) return;
                meta = value;
                emit();
              })
              .catch(() => {});
          }
        },
        onBars() {
          emit();
        },
        onViewport() {},
        setInputs(nextInputs) {
          inputs = resolve(nextInputs);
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
