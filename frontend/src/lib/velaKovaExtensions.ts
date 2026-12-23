/**
 * Kova chart extensions registered before the Vela workspace mounts:
 * Hollow Candles and Renko price styles, native technical indicators
 * (KDJ, AMO, SMC, candlestick patterns, RSI divergence, regression channel,
 * order-flow metrics), and heatmaps (estimated liquidations, live depth,
 * footprint, GEX).
 */

import {
  defineHeatmap,
  registerChartType,
  registerNativeIndicator,
  registerRendererLayer,
  type DrawingBox,
  type HeatmapColumn,
  type HeatmapMark,
  type HeatmapPaletteName,
  type HeatmapView,
  type InputSchema,
  type InputValue,
  type MarkerPoint,
  type NativeIndicator,
  type NativeIndicatorContext,
  type NativeIndicatorDescriptor,
  type NativeIndicatorOutput,
  type OHLCV,
  type RendererLayerArgs,
  type SeriesPoint,
  type SeriesSpec,
} from "@luxalgo/vela/plugin";
import { authHeaders } from "@/lib/apiAuth";

const GREEN = "#22C55E";
const RED = "#E50914";
const ICE = "#38BDF8";
const AMBER = "#F59E0B";
const VIOLET = "#A78BFA";

let registered = false;

function num(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function finiteNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function inputNumber(inputs: Record<string, InputValue>, key: string, fallback: number): number {
  return num(inputs[key], fallback);
}

function inputBool(inputs: Record<string, InputValue>, key: string, fallback: boolean): boolean {
  const value = inputs[key];
  return typeof value === "boolean" ? value : fallback;
}

export function sma(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i]!;
    if (i >= period) sum -= values[i - period]!;
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function ema(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (!values.length) return out;
  const k = 2 / (period + 1);
  let prev = values[0]!;
  out[0] = prev;
  for (let i = 1; i < values.length; i += 1) {
    prev = values[i]! * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function rsiSeries(closes: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const delta = closes[i]! - closes[i - 1]!;
    gain += Math.max(delta, 0);
    loss += Math.max(-delta, 0);
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i += 1) {
    const delta = closes[i]! - closes[i - 1]!;
    avgGain = (avgGain * (period - 1) + Math.max(delta, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-delta, 0)) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function lineSeries(
  id: string,
  title: string,
  points: SeriesPoint[],
  color: string,
  options: { width?: number; lineStyle?: "solid" | "dashed" | "dotted"; kind?: "line" | "histogram" | "columns" | "step" | "area"; base?: number; overlay?: boolean } = {},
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

function markersSeries(id: string, title: string, markers: MarkerPoint[], overlay = true): SeriesSpec {
  return { id, title, paneId: "", kind: "markers", markers, ...(overlay ? { overlay: true } : {}) };
}

function pointsFrom(bars: readonly OHLCV[], values: Array<number | null>): SeriesPoint[] {
  return bars.map((bar, index) => ({ time: bar.time, value: values[index] ?? null }));
}

function makeNative(
  type: string,
  title: string,
  shortTitle: string,
  paneHint: "price" | "new",
  overlay: boolean,
  inputsSchema: InputSchema[],
  defaultInputs: Record<string, InputValue>,
  compute: (bars: readonly OHLCV[], inputs: Record<string, InputValue>, meta: unknown) => NativeIndicatorOutput,
  loadMeta?: (ctx: NativeIndicatorContext) => Promise<unknown>,
): NativeIndicatorDescriptor {
  return {
    type,
    title,
    shortTitle,
    paneHint,
    overlay,
    inputsSchema: () => inputsSchema,
    defaultInputs: () => ({ ...defaultInputs }),
    create: (): NativeIndicator => {
      let ctx: NativeIndicatorContext | null = null;
      let inputs: Record<string, InputValue> = { ...defaultInputs };
      let meta: unknown = null;
      let metaRequest = 0;
      const emit = () => {
        if (!ctx) return;
        const bars = ctx.bars();
        if (!bars.length) return;
        ctx.emit(compute(bars, inputs, meta));
      };
      return {
        start(context, initialInputs) {
          ctx = context;
          inputs = { ...defaultInputs, ...initialInputs };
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

// ── Chart types: Hollow Candles and Renko ───────────────────────────────────

interface RenkoBrick {
  time: number;
  open: number;
  close: number;
  direction: 1 | -1;
}

export function computeRenko(bars: readonly OHLCV[], brickPct: number, minBrickSize = 0): RenkoBrick[] {
  if (!bars.length) return [];
  const pct = Math.max(0.01, brickPct) / 100;
  const first = bars[0]!;
  const basePrice = Math.max(1e-9, first.close * pct);
  let brickSize = Math.max(basePrice, minBrickSize);
  let anchor = first.close;
  let direction: 1 | -1 = first.close >= first.open ? 1 : -1;
  let prevClose = first.close;
  const bricks: RenkoBrick[] = [];
  for (const bar of bars) {
    let guard = 0;
    while (guard < 200) {
      guard += 1;
      if (direction === 1) {
        if (bar.close >= anchor + brickSize) {
          const open = anchor;
          const close = anchor + brickSize;
          bricks.push({ time: bar.time, open, close, direction: 1 });
          anchor = close;
          prevClose = close;
          continue;
        }
        if (bar.close <= anchor - 2 * brickSize) {
          direction = -1;
          anchor = anchor - brickSize;
          const open = anchor;
          const close = anchor - brickSize;
          bricks.push({ time: bar.time, open, close, direction: -1 });
          anchor = close;
          prevClose = close;
          continue;
        }
        break;
      }
      if (bar.close <= anchor - brickSize) {
        const open = anchor;
        const close = anchor - brickSize;
        bricks.push({ time: bar.time, open, close, direction: -1 });
        anchor = close;
        prevClose = close;
        continue;
      }
      if (bar.close >= anchor + 2 * brickSize) {
        direction = 1;
        anchor = anchor + brickSize;
        const open = anchor;
        const close = anchor + brickSize;
        bricks.push({ time: bar.time, open, close, direction: 1 });
        anchor = close;
        prevClose = close;
        continue;
      }
      break;
    }
    if (Math.abs(bar.close - prevClose) > brickSize * 8) {
      brickSize = Math.max(basePrice, minBrickSize, Math.abs(bar.close - prevClose) / 8);
    }
  }
  return bricks.slice(-400);
}

function paintHollow(args: RendererLayerArgs, canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  const context = canvas.getContext("2d");
  if (!context) return;
  const dpr = args.coords.dpr || 1;
  const width = args.coords.width;
  const height = args.coords.height;
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
  }
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, width, height);
  if (args.priceStyle !== "hollow") return;
  const bodyWidth = Math.max(1, Math.min(16, args.coords.pxPerBar() * 0.7));
  for (const bar of args.bars) {
    const x = args.coords.timeToX(bar.time);
    if (!Number.isFinite(x) || x < -bodyWidth || x > width + bodyWidth) continue;
    const yOpen = args.coords.priceToY(bar.open, args.scale, args.bounds);
    const yClose = args.coords.priceToY(bar.close, args.scale, args.bounds);
    const yHigh = args.coords.priceToY(bar.high, args.scale, args.bounds);
    const yLow = args.coords.priceToY(bar.low, args.scale, args.bounds);
    const up = bar.close >= bar.open;
    const color = up ? GREEN : RED;
    context.strokeStyle = color;
    context.fillStyle = color;
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(x, yHigh);
    context.lineTo(x, yLow);
    context.stroke();
    const top = Math.min(yOpen, yClose);
    const bottom = Math.max(yOpen, yClose);
    const bodyHeight = Math.max(1, bottom - top);
    if (up) {
      context.strokeRect(x - bodyWidth / 2, top, bodyWidth, bodyHeight);
    } else {
      context.fillRect(x - bodyWidth / 2, top, bodyWidth, bodyHeight);
    }
  }
}

function paintRenko(args: RendererLayerArgs, canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  const context = canvas.getContext("2d");
  if (!context) return;
  const dpr = args.coords.dpr || 1;
  const width = args.coords.width;
  const height = args.coords.height;
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
  }
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, width, height);
  if (args.priceStyle !== "renko") return;
  const brickPct = num(args.settings.brickPct, 0.5);
  let bricks = computeRenko(args.bars, brickPct);
  if (!bricks.length) return;
  const spanFor = (list: RenkoBrick[]) => {
    const firstX = args.coords.timeToX(list[0]!.time);
    const lastX = args.coords.timeToX(list[list.length - 1]!.time);
    const rawSpan = lastX - firstX;
    const minSpan = Math.max(4, (list.length - 1) * 3);
    return { firstX, rawSpan, collapsed: list.length > 1 && rawSpan < minSpan };
  };
  let { firstX, rawSpan, collapsed } = spanFor(bricks);
  if (collapsed) {
    let low = Infinity;
    let high = -Infinity;
    for (const bar of args.bars) {
      if (Number.isFinite(bar.low)) low = Math.min(low, bar.low);
      if (Number.isFinite(bar.high)) high = Math.max(high, bar.high);
    }
    const range = high - low;
    if (Number.isFinite(range) && range > 0) {
      const scaled = computeRenko(args.bars, brickPct, range / 40);
      if (scaled.length) {
        bricks = scaled;
        ({ firstX, rawSpan, collapsed } = spanFor(bricks));
      }
    }
  }
  const plotWidth = Math.max(1, width);
  const visible = collapsed ? bricks.slice(-Math.max(1, Math.floor(plotWidth / 10))) : bricks;
  const spacing = collapsed
    ? visible.length > 1
      ? plotWidth / visible.length
      : Math.max(6, args.coords.pxPerBar())
    : visible.length > 1
      ? Math.max(1, rawSpan) / (visible.length - 1)
      : Math.max(6, args.coords.pxPerBar());
  const brickWidth = Math.max(3, Math.min(28, spacing * 0.82));
  for (let index = 0; index < visible.length; index += 1) {
    const brick = visible[index]!;
    const x = collapsed
      ? (index + 0.5) * spacing
      : visible.length > 1
        ? firstX + (index / (visible.length - 1)) * Math.max(1, rawSpan)
        : firstX;
    if (x < -brickWidth || x > width + brickWidth) continue;
    const yOpen = args.coords.priceToY(brick.open, args.scale, args.bounds);
    const yClose = args.coords.priceToY(brick.close, args.scale, args.bounds);
    let top = Math.min(yOpen, yClose);
    let bottom = Math.max(yOpen, yClose);
    if (collapsed) {
      const minHeight = 3;
      if (bottom - top < minHeight) {
        const mid = (top + bottom) / 2;
        top = mid - minHeight / 2;
        bottom = mid + minHeight / 2;
      }
    }
    const up = brick.direction === 1;
    context.fillStyle = up ? "rgba(34, 197, 94, 0.28)" : "rgba(229, 9, 20, 0.28)";
    context.strokeStyle = up ? GREEN : RED;
    context.lineWidth = 1;
    context.fillRect(x - brickWidth / 2, top, brickWidth, Math.max(1, bottom - top));
    context.strokeRect(x - brickWidth / 2, top, brickWidth, Math.max(1, bottom - top));
  }
}

// ── Native indicators ───────────────────────────────────────────────────────

const kdjDescriptor = makeNative(
  "kdj",
  "KDJ Stochastic",
  "KDJ",
  "new",
  false,
  [
    { key: "length", title: "RSV Length", type: "int", defval: 9, min: 2, max: 100 },
    { key: "kSmooth", title: "K Smooth", type: "int", defval: 3, min: 1, max: 20 },
    { key: "dSmooth", title: "D Smooth", type: "int", defval: 3, min: 1, max: 20 },
  ],
  { length: 9, kSmooth: 3, dSmooth: 3 },
  (bars, inputs) => {
    const length = Math.max(2, Math.round(inputNumber(inputs, "length", 9)));
    const kSmooth = Math.max(1, Math.round(inputNumber(inputs, "kSmooth", 3)));
    const dSmooth = Math.max(1, Math.round(inputNumber(inputs, "dSmooth", 3)));
    const kValues: Array<number | null> = new Array(bars.length).fill(null);
    const dValues: Array<number | null> = new Array(bars.length).fill(null);
    const jValues: Array<number | null> = new Array(bars.length).fill(null);
    let k = 50;
    let d = 50;
    for (let i = 0; i < bars.length; i += 1) {
      if (i < length - 1) continue;
      let high = -Infinity;
      let low = Infinity;
      for (let j = i - length + 1; j <= i; j += 1) {
        high = Math.max(high, bars[j]!.high);
        low = Math.min(low, bars[j]!.low);
      }
      const rsv = high === low ? 50 : ((bars[i]!.close - low) / (high - low)) * 100;
      k = ((kSmooth - 1) * k + rsv) / kSmooth;
      d = ((dSmooth - 1) * d + k) / dSmooth;
      kValues[i] = k;
      dValues[i] = d;
      jValues[i] = 3 * k - 2 * d;
    }
    return {
      series: [
        lineSeries("kdj-k", "K", pointsFrom(bars, kValues), ICE, { width: 1 }),
        lineSeries("kdj-d", "D", pointsFrom(bars, dValues), AMBER, { width: 1 }),
        lineSeries("kdj-j", "J", pointsFrom(bars, jValues), VIOLET, { width: 1 }),
      ],
      priceLines: [
        { id: "kdj-80", paneId: "", price: 80, color: "rgba(229,9,20,0.45)", lineStyle: "dashed", width: 1, title: "80" },
        { id: "kdj-20", paneId: "", price: 20, color: "rgba(34,197,94,0.45)", lineStyle: "dashed", width: 1, title: "20" },
      ],
    };
  },
);

const amoDescriptor = makeNative(
  "amo",
  "AMO Amount",
  "AMO",
  "new",
  false,
  [
    { key: "maLength", title: "MA Length", type: "int", defval: 5, min: 1, max: 60 },
  ],
  { maLength: 5 },
  (bars, inputs) => {
    const maLength = Math.max(1, Math.round(inputNumber(inputs, "maLength", 5)));
    const amounts = bars.map((bar) => ((bar.high + bar.low + bar.close) / 3) * (bar.volume ?? 0));
    const ma = sma(amounts, maLength);
    const points = bars.map((bar, index) => ({ time: bar.time, value: amounts[index] ?? 0 }));
    const maPoints = pointsFrom(bars, ma);
    return {
      series: [
        lineSeries("amo", "Amount", points, ICE, { kind: "columns", width: 1 }),
        lineSeries("amo-ma", `AMO MA${maLength}`, maPoints, AMBER, { width: 1 }),
      ],
    };
  },
);

const smcDescriptor = makeNative(
  "smc",
  "Smart Money Concepts",
  "SMC",
  "price",
  true,
  [
    { key: "pivot", title: "Swing Length", type: "int", defval: 5, min: 2, max: 30 },
    { key: "showFvg", title: "Show FVG", type: "bool", defval: true },
    { key: "showOb", title: "Show Order Blocks", type: "bool", defval: true },
  ],
  { pivot: 5, showFvg: true, showOb: true },
  (bars, inputs) => {
    const pivot = Math.max(2, Math.round(inputNumber(inputs, "pivot", 5)));
    const showFvg = inputBool(inputs, "showFvg", true);
    const showOb = inputBool(inputs, "showOb", true);
    const markers: MarkerPoint[] = [];
    const boxes: DrawingBox[] = [];
    let lastHigh: { index: number; price: number } | null = null;
    let lastLow: { index: number; price: number } | null = null;
    let trend: 1 | -1 | 0 = 0;
    const start = Math.max(pivot, 2);
    for (let i = start; i < bars.length; i += 1) {
      const bar = bars[i]!;
      const highWindow = bars.slice(i - pivot, i);
      const lowWindow = bars.slice(i - pivot, i);
      const swingHigh = highWindow.reduce((max, item) => Math.max(max, item.high), -Infinity);
      const swingLow = lowWindow.reduce((min, item) => Math.min(min, item.low), Infinity);
      const priorHigh = lastHigh;
      const priorLow = lastLow;
      if (bar.high > swingHigh) lastHigh = { index: i, price: bar.high };
      if (bar.low < swingLow) lastLow = { index: i, price: bar.low };
      if (priorHigh && bar.close > priorHigh.price && i > priorHigh.index + 1) {
        const isChoch = trend === -1;
        markers.push({ time: bar.time, position: "aboveBar", shape: "arrowUp", color: isChoch ? AMBER : GREEN, text: isChoch ? "CHoCH" : "BOS", size: "tiny" });
        if (showOb) {
          const ob = findOrderBlock(bars, i, -1);
          if (ob) boxes.push(makeBox(`smc-ob-${i}`, bars[ob.index]!.time, bar.time, ob.high, ob.low, "rgba(34,197,94,0.10)", "rgba(34,197,94,0.55)", "OB"));
        }
        trend = 1;
        lastHigh = null;
      }
      if (priorLow && bar.close < priorLow.price && i > priorLow.index + 1) {
        const isChoch = trend === 1;
        markers.push({ time: bar.time, position: "belowBar", shape: "arrowDown", color: isChoch ? AMBER : RED, text: isChoch ? "CHoCH" : "BOS", size: "tiny" });
        if (showOb) {
          const ob = findOrderBlock(bars, i, 1);
          if (ob) boxes.push(makeBox(`smc-ob-${i}`, bars[ob.index]!.time, bar.time, ob.high, ob.low, "rgba(229,9,20,0.10)", "rgba(229,9,20,0.55)", "OB"));
        }
        trend = -1;
        lastLow = null;
      }
      if (showFvg && i >= 2) {
        const prev2 = bars[i - 2]!;
        if (bar.low > prev2.high) {
          boxes.push(makeBox(`smc-fvg-b-${i}`, prev2.time, bar.time, bar.low, prev2.high, "rgba(34,197,94,0.08)", "rgba(34,197,94,0.35)", "FVG"));
        } else if (bar.high < prev2.low) {
          boxes.push(makeBox(`smc-fvg-s-${i}`, prev2.time, bar.time, prev2.low, bar.high, "rgba(229,9,20,0.08)", "rgba(229,9,20,0.35)", "FVG"));
        }
      }
    }
    return {
      series: markers.length ? [markersSeries("smc-markers", "SMC", markers, true)] : [],
      boxes: boxes.slice(-40),
    };
  },
);

function findOrderBlock(bars: readonly OHLCV[], breakIndex: number, direction: 1 | -1): { index: number; high: number; low: number } | null {
  for (let i = breakIndex - 1; i >= Math.max(0, breakIndex - 12); i -= 1) {
    const bar = bars[i]!;
    const bearish = bar.close < bar.open;
    if ((direction === 1 && bearish) || (direction === -1 && !bearish)) {
      return { index: i, high: bar.high, low: bar.low };
    }
  }
  return null;
}

function makeBox(id: string, left: number, right: number, top: number, bottom: number, bgColor: string, borderColor: string, text: string): DrawingBox {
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
    borderWidth: 1,
    borderStyle: "solid",
    text,
    textColor: borderColor,
    textSize: "tiny",
    hAlign: "left",
    vAlign: "top",
    wrap: false,
    fontFamily: "default",
    bold: false,
    italic: false,
    overlay: true,
  };
}

const patternsDescriptor = makeNative(
  "candlestick-patterns",
  "Candlestick Patterns",
  "Patterns",
  "price",
  true,
  [
    { key: "showLabels", title: "Show Labels", type: "bool", defval: true },
    { key: "maxBars", title: "Scan Last Bars", type: "int", defval: 300, min: 30, max: 2000 },
  ],
  { showLabels: true, maxBars: 300 },
  (bars, inputs) => {
    const showLabels = inputBool(inputs, "showLabels", true);
    const maxBars = Math.max(30, Math.round(inputNumber(inputs, "maxBars", 300)));
    const markers: MarkerPoint[] = [];
    const start = Math.max(0, bars.length - maxBars);
    for (let i = start; i < bars.length; i += 1) {
      const bar = bars[i]!;
      const prev = i >= 1 ? bars[i - 1]! : null;
      const prev2 = i >= 2 ? bars[i - 2]! : null;
      const range = Math.max(1e-12, bar.high - bar.low);
      const body = Math.abs(bar.close - bar.open);
      const upper = bar.high - Math.max(bar.open, bar.close);
      const lower = Math.min(bar.open, bar.close) - bar.low;
      const bull = bar.close >= bar.open;
      const add = (text: string, bullish: boolean) => {
        if (!showLabels) return;
        markers.push({ time: bar.time, position: bullish ? "belowBar" : "aboveBar", shape: bullish ? "arrowUp" : "arrowDown", color: bullish ? GREEN : RED, text, size: "tiny" });
      };
      if (body <= range * 0.1) add("Doji", bull);
      else if (lower >= body * 2 && upper <= body && bull) add("Hammer", true);
      else if (upper >= body * 2 && lower <= body && !bull) add("Shooting Star", false);
      else if (body >= range * 0.9) add(bull ? "Bull Marubozu" : "Bear Marubozu", bull);
      if (prev) {
        const prevBull = prev.close >= prev.open;
        const prevBody = Math.abs(prev.close - prev.open);
        if (!prevBull && bull && bar.open <= prev.close && bar.close >= prev.open && body > prevBody) add("Bull Engulfing", true);
        if (prevBull && !bull && bar.open >= prev.close && bar.close <= prev.open && body > prevBody) add("Bear Engulfing", false);
        if (prev2) {
          const prev2Body = Math.abs(prev2.close - prev2.open);
          if (!prev2Bull(prev2) && prevBody < prev2Body * 0.5 && bull && bar.close > (prev2.open + prev2.close) / 2) add("Morning Star", true);
          if (prev2Bull(prev2) && prevBody < prev2Body * 0.5 && !bull && bar.close < (prev2.open + prev2.close) / 2) add("Evening Star", false);
          if (prev2.close > prev2.open && prev.close > prev.open && bar.close > bar.open && prev.close > prev2.close && bar.close > prev.close) add("Three White Soldiers", true);
          if (prev2.close < prev2.open && prev.close < prev.open && bar.close < bar.open && prev.close < prev2.close && bar.close < prev.close) add("Three Black Crows", false);
        }
        if (prevBody > 0 && body < prevBody && ((prevBull && !bull) || (!prevBull && bull)) && Math.max(bar.open, bar.close) <= Math.max(prev.open, prev.close) && Math.min(bar.open, bar.close) >= Math.min(prev.open, prev.close)) {
          add("Harami", bull);
        }
      }
    }
    return { series: markers.length ? [markersSeries("patterns", "Patterns", markers, true)] : [] };
  },
);

function prev2Bull(bar: OHLCV): boolean {
  return bar.close >= bar.open;
}

const rsiDivergenceDescriptor = makeNative(
  "rsi-divergence",
  "RSI Divergence",
  "RSI Div",
  "new",
  false,
  [
    { key: "length", title: "RSI Length", type: "int", defval: 14, min: 2, max: 100 },
    { key: "pivot", title: "Pivot Length", type: "int", defval: 5, min: 2, max: 30 },
  ],
  { length: 14, pivot: 5 },
  (bars, inputs) => {
    const length = Math.max(2, Math.round(inputNumber(inputs, "length", 14)));
    const pivot = Math.max(2, Math.round(inputNumber(inputs, "pivot", 5)));
    const closes = bars.map((bar) => bar.close);
    const rsi = rsiSeries(closes, length);
    const markers: MarkerPoint[] = [];
    const lows: Array<{ index: number; price: number; rsi: number }> = [];
    const highs: Array<{ index: number; price: number; rsi: number }> = [];
    for (let i = pivot; i < bars.length - pivot; i += 1) {
      const value = rsi[i];
      if (value == null) continue;
      let isLow = true;
      let isHigh = true;
      for (let j = i - pivot; j <= i + pivot; j += 1) {
        if (j === i) continue;
        if (bars[j]!.low < bars[i]!.low) isLow = false;
        if (bars[j]!.high > bars[i]!.high) isHigh = false;
      }
      if (isLow) lows.push({ index: i, price: bars[i]!.low, rsi: value });
      if (isHigh) highs.push({ index: i, price: bars[i]!.high, rsi: value });
    }
    for (let i = 1; i < lows.length; i += 1) {
      const prev = lows[i - 1]!;
      const curr = lows[i]!;
      if (curr.price < prev.price && curr.rsi > prev.rsi) {
        markers.push({ time: bars[curr.index]!.time, position: "belowBar", shape: "arrowUp", color: GREEN, text: "Bull Div", size: "tiny" });
      }
    }
    for (let i = 1; i < highs.length; i += 1) {
      const prev = highs[i - 1]!;
      const curr = highs[i]!;
      if (curr.price > prev.price && curr.rsi < prev.rsi) {
        markers.push({ time: bars[curr.index]!.time, position: "aboveBar", shape: "arrowDown", color: RED, text: "Bear Div", size: "tiny" });
      }
    }
    return {
      series: [
        lineSeries("rsi", `RSI ${length}`, pointsFrom(bars, rsi), ICE, { width: 1 }),
        ...(markers.length ? [markersSeries("rsi-div", "Divergence", markers, false)] : []),
      ],
      priceLines: [
        { id: "rsi-70", paneId: "", price: 70, color: "rgba(229,9,20,0.45)", lineStyle: "dashed", width: 1, title: "70" },
        { id: "rsi-30", paneId: "", price: 30, color: "rgba(34,197,94,0.45)", lineStyle: "dashed", width: 1, title: "30" },
      ],
    };
  },
);

const regressionDescriptor = makeNative(
  "linear-regression-channel",
  "Linear Regression Channel",
  "LinReg",
  "price",
  true,
  [
    { key: "length", title: "Length", type: "int", defval: 100, min: 10, max: 1000 },
    { key: "mult", title: "Std Dev Multiplier", type: "float", defval: 2, min: 0.5, max: 5, step: 0.1 },
  ],
  { length: 100, mult: 2 },
  (bars, inputs) => {
    const length = Math.max(10, Math.round(inputNumber(inputs, "length", 100)));
    const mult = Math.max(0.5, inputNumber(inputs, "mult", 2));
    const mid: Array<number | null> = new Array(bars.length).fill(null);
    const upper: Array<number | null> = new Array(bars.length).fill(null);
    const lower: Array<number | null> = new Array(bars.length).fill(null);
    for (let i = length - 1; i < bars.length; i += 1) {
      const slice = bars.slice(i - length + 1, i + 1);
      const n = slice.length;
      const meanX = (n - 1) / 2;
      const meanY = slice.reduce((sum, bar) => sum + bar.close, 0) / n;
      let num = 0;
      let den = 0;
      for (let j = 0; j < n; j += 1) {
        num += (j - meanX) * (slice[j]!.close - meanY);
        den += (j - meanX) ** 2;
      }
      const slope = den === 0 ? 0 : num / den;
      const intercept = meanY - slope * meanX;
      const value = intercept + slope * (n - 1);
      let variance = 0;
      for (let j = 0; j < n; j += 1) {
        const fitted = intercept + slope * j;
        variance += (slice[j]!.close - fitted) ** 2;
      }
      const std = Math.sqrt(variance / n);
      mid[i] = value;
      upper[i] = value + mult * std;
      lower[i] = value - mult * std;
    }
    return {
      series: [
        lineSeries("linreg-mid", "Mid", pointsFrom(bars, mid), ICE, { width: 1, overlay: true }),
        lineSeries("linreg-upper", "Upper", pointsFrom(bars, upper), GREEN, { width: 1, lineStyle: "dashed", overlay: true }),
        lineSeries("linreg-lower", "Lower", pointsFrom(bars, lower), RED, { width: 1, lineStyle: "dashed", overlay: true }),
      ],
      fills: [
        { id: "linreg-fill", paneId: "", fromSeriesId: "linreg-upper", toSeriesId: "linreg-lower", color: "rgba(56,189,248,0.08)", overlay: true },
      ],
    };
  },
);

const cvdDescriptor = makeNative(
  "cvd",
  "CVD (Cumulative Volume Delta)",
  "CVD",
  "new",
  false,
  [],
  {},
  (bars) => {
    let cumulative = 0;
    const values = bars.map((bar) => {
      const range = bar.high - bar.low;
      const ratio = range > 0 ? (bar.close - bar.open) / range : bar.close >= bar.open ? 1 : -1;
      cumulative += (bar.volume ?? 0) * Math.max(-1, Math.min(1, ratio));
      return cumulative;
    });
    return { series: [lineSeries("cvd", "CVD", pointsFrom(bars, values), ICE, { width: 1 })] };
  },
);

const volzDescriptor = makeNative(
  "volz",
  "Volume Z-Score",
  "VolZ",
  "new",
  false,
  [{ key: "length", title: "Length", type: "int", defval: 20, min: 5, max: 200 }],
  { length: 20 },
  (bars, inputs) => {
    const length = Math.max(5, Math.round(inputNumber(inputs, "length", 20)));
    const volumes = bars.map((bar) => bar.volume ?? 0);
    const values: Array<number | null> = new Array(bars.length).fill(null);
    for (let i = length - 1; i < bars.length; i += 1) {
      const slice = volumes.slice(i - length + 1, i + 1);
      const mean = slice.reduce((sum, value) => sum + value, 0) / length;
      const variance = slice.reduce((sum, value) => sum + (value - mean) ** 2, 0) / length;
      const std = Math.sqrt(variance);
      values[i] = std > 0 ? (volumes[i]! - mean) / std : 0;
    }
    return {
      series: [lineSeries("volz", "VolZ", pointsFrom(bars, values), AMBER, { kind: "columns", width: 1, base: 0 })],
      priceLines: [
        { id: "volz-2", paneId: "", price: 2, color: "rgba(229,9,20,0.4)", lineStyle: "dashed", width: 1, title: "2" },
        { id: "volz--2", paneId: "", price: -2, color: "rgba(34,197,94,0.4)", lineStyle: "dashed", width: 1, title: "-2" },
      ],
    };
  },
);

const sessionDayFormatters = new Map<string, Intl.DateTimeFormat>();

export function sessionDayKey(time: number, timezone: string, session: string): string {
  const match = /^(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(session);
  if (!match) return new Date(time).toISOString().slice(0, 10);
  const startMinutes = Number(match[1]) * 60 + Number(match[2]);
  let formatter = sessionDayFormatters.get(timezone);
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
    sessionDayFormatters.set(timezone, formatter);
  }
  let year = 0;
  let month = 0;
  let dayOfMonth = 0;
  let hour = 0;
  let minute = 0;
  for (const part of formatter.formatToParts(new Date(time))) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") dayOfMonth = Number(part.value);
    else if (part.type === "hour") hour = Number(part.value);
    else if (part.type === "minute") minute = Number(part.value);
  }
  const date = new Date(Date.UTC(year, month - 1, dayOfMonth));
  if (hour * 60 + minute < startMinutes) date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

const svwapDescriptor = makeNative(
  "svwap",
  "Session VWAP",
  "SVWAP",
  "price",
  true,
  [],
  {},
  (bars, _inputs, meta) => {
    const info = meta as { timezone?: string; session?: string } | null;
    const timezone = info?.timezone || "Etc/UTC";
    const session = info?.session || "";
    const values: Array<number | null> = new Array(bars.length).fill(null);
    let day = "";
    let pv = 0;
    let volume = 0;
    for (let i = 0; i < bars.length; i += 1) {
      const bar = bars[i]!;
      // Session VWAP resets at the exchange session open when symbol metadata
      // is available; otherwise it anchors to UTC midnight.
      const currentDay = sessionDayKey(bar.time, timezone, session);
      if (currentDay !== day) {
        day = currentDay;
        pv = 0;
        volume = 0;
      }
      const typical = (bar.high + bar.low + bar.close) / 3;
      const vol = bar.volume ?? 0;
      pv += typical * vol;
      volume += vol;
      values[i] = volume > 0 ? pv / volume : typical;
    }
    return { series: [lineSeries("svwap", "SVWAP", pointsFrom(bars, values), VIOLET, { width: 2, overlay: true })] };
  },
  async (ctx) => {
    const info = await ctx.data.symbolInfo(ctx.symbol);
    if (!info) return null;
    const session =
      ctx.session === "all"
        ? info.session_all ?? info.session_extended ?? info.session
        : ctx.session === "extended"
          ? info.session_extended ?? info.session
          : info.session;
    return { timezone: info.timezone ?? "Etc/UTC", session: session ?? "" };
  },
);

const bigTradesDescriptor = makeNative(
  "bigtrades",
  "Big Trades (Volume Spike)",
  "BigTrades",
  "price",
  true,
  [
    { key: "length", title: "Average Length", type: "int", defval: 20, min: 5, max: 200 },
    { key: "mult", title: "Volume Multiple", type: "float", defval: 3, min: 1.2, max: 20, step: 0.1 },
  ],
  { length: 20, mult: 3 },
  (bars, inputs) => {
    const length = Math.max(5, Math.round(inputNumber(inputs, "length", 20)));
    const mult = Math.max(1.2, inputNumber(inputs, "mult", 3));
    const volumes = bars.map((bar) => bar.volume ?? 0);
    const avg = sma(volumes, length);
    const markers: MarkerPoint[] = [];
    for (let i = length; i < bars.length; i += 1) {
      const mean = avg[i - 1];
      if (mean == null || mean <= 0) continue;
      if (volumes[i]! >= mean * mult) {
        const bullish = bars[i]!.close >= bars[i]!.open;
        markers.push({ time: bars[i]!.time, position: bullish ? "belowBar" : "aboveBar", shape: "circle", color: bullish ? GREEN : RED, text: `${(volumes[i]! / mean).toFixed(1)}x`, size: "tiny" });
      }
    }
    return { series: markers.length ? [markersSeries("bigtrades", "Big Trades", markers, true)] : [] };
  },
);

const obiDescriptor = makeNative(
  "obi",
  "Order Book Imbalance (Bar Proxy)",
  "OBI",
  "new",
  false,
  [{ key: "smooth", title: "Smoothing", type: "int", defval: 5, min: 1, max: 50 }],
  { smooth: 5 },
  (bars, inputs) => {
    const smooth = Math.max(1, Math.round(inputNumber(inputs, "smooth", 5)));
    const raw = bars.map((bar) => {
      const range = bar.high - bar.low;
      if (range <= 0) return 0;
      return ((bar.close - bar.low) - (bar.high - bar.close)) / range;
    });
    const values = ema(raw, smooth);
    return { series: [lineSeries("obi", "OBI", pointsFrom(bars, values), ICE, { width: 1 })], priceLines: [{ id: "obi-0", paneId: "", price: 0, color: "rgba(142,142,149,0.4)", lineStyle: "dashed", width: 1 }] };
  },
);

const microDescriptor = makeNative(
  "micro",
  "Microstructure Bias (Bar Proxy)",
  "Micro",
  "new",
  false,
  [{ key: "smooth", title: "Smoothing", type: "int", defval: 5, min: 1, max: 50 }],
  { smooth: 5 },
  (bars, inputs) => {
    const smooth = Math.max(1, Math.round(inputNumber(inputs, "smooth", 5)));
    const raw = bars.map((bar) => {
      const range = bar.high - bar.low;
      return range > 0 ? (bar.close - bar.open) / range : 0;
    });
    const values = ema(raw, smooth);
    return { series: [lineSeries("micro", "Micro", pointsFrom(bars, values), AMBER, { width: 1 })], priceLines: [{ id: "micro-0", paneId: "", price: 0, color: "rgba(142,142,149,0.4)", lineStyle: "dashed", width: 1 }] };
  },
);

const spcvdDescriptor = makeNative(
  "spcvd",
  "SPCVD (Delta / Volume)",
  "SPCVD",
  "new",
  false,
  [],
  {},
  (bars) => {
    let cumulativeDelta = 0;
    let cumulativeVolume = 0;
    const values = bars.map((bar) => {
      const range = bar.high - bar.low;
      const ratio = range > 0 ? (bar.close - bar.open) / range : bar.close >= bar.open ? 1 : -1;
      const volume = bar.volume ?? 0;
      cumulativeDelta += volume * Math.max(-1, Math.min(1, ratio));
      cumulativeVolume += volume;
      return cumulativeVolume > 0 ? cumulativeDelta / cumulativeVolume : 0;
    });
    return { series: [lineSeries("spcvd", "SPCVD", pointsFrom(bars, values), VIOLET, { width: 1 })], priceLines: [{ id: "spcvd-0", paneId: "", price: 0, color: "rgba(142,142,149,0.4)", lineStyle: "dashed", width: 1 }] };
  },
);

// ── Heatmaps ────────────────────────────────────────────────────────────────

export function niceStep(value: number): number {
  const power = 10 ** Math.floor(Math.log10(Math.max(1e-12, value)));
  const scaled = value / power;
  const factor = scaled < 1.5 ? 1 : scaled < 2.25 ? 2 : scaled < 3.75 ? 2.5 : scaled < 7.5 ? 5 : 10;
  return factor * power;
}

function lookInputs(defaults: { palette: HeatmapPaletteName; mark: HeatmapMark; hover: "readout" | "magnifier" | "none" }): InputSchema[] {
  return [
    { key: "mark", title: "Cells", type: "string", defval: defaults.mark, options: ["tiles", "beads", "ellipses", "smooth"], group: "Look" },
    { key: "palette", title: "Colors", type: "string", defval: defaults.palette, options: ["viridis", "magma", "inferno", "plasma", "cividis", "turbo", "ice", "fire", "mono", "redblue", "redgreen", "coolwarm", "spectral"], group: "Look" },
    { key: "opacity", title: "Opacity", type: "float", defval: 1, min: 0.1, max: 1, step: 0.05, group: "Look" },
    { key: "gap", title: "Cell gap (px)", type: "int", defval: 0, min: 0, max: 4, step: 1, group: "Look" },
    { key: "labels", title: "Values in cells", type: "bool", defval: false, group: "Extras" },
    { key: "profile", title: "Profile of newest column", type: "bool", defval: false, group: "Extras" },
    { key: "colorbar", title: "Color bar", type: "bool", defval: true, group: "Extras" },
    { key: "hover", title: "Pointer", type: "string", defval: defaults.hover, options: ["readout", "magnifier", "none"], group: "Extras" },
  ];
}

function lookView(inputs: Readonly<Record<string, InputValue>>, defaults: { palette: HeatmapPaletteName; mark: HeatmapMark; hover: "readout" | "magnifier" | "none" }): HeatmapView {
  return {
    backend: "auto",
    mark: (inputs.mark as HeatmapMark) ?? defaults.mark,
    opacity: num(inputs.opacity, 1),
    gap: num(inputs.gap, 0),
    labels: inputs.labels === true,
    profile: inputs.profile === true,
    colorbar: inputs.colorbar === true,
    hover: (inputs.hover as HeatmapView["hover"]) ?? defaults.hover,
  };
}

const LIQUIDATION_LEVERAGE: ReadonlyArray<readonly [number, number]> = [
  [100, 0.15],
  [50, 0.3],
  [25, 0.35],
  [10, 0.2],
];

export function liquidationColumns(bars: readonly OHLCV[], step: number): HeatmapColumn[] {
  const alive = new Map<number, number>();
  const out: HeatmapColumn[] = [];
  for (const bar of bars) {
    const lo = Math.floor(bar.low / step);
    const hi = Math.floor(bar.high / step);
    if (hi - lo < alive.size) {
      for (let row = lo; row <= hi; row += 1) alive.delete(row);
    } else {
      for (const row of [...alive.keys()]) if (row >= lo && row <= hi) alive.delete(row);
    }
    const entry = (bar.high + bar.low + bar.close) / 3;
    const volume = (bar.volume ?? 0) * entry;
    for (const [leverage, share] of LIQUIDATION_LEVERAGE) {
      for (const side of [-1, 1]) {
        const row = Math.floor((entry * (1 + side / leverage)) / step);
        alive.set(row, (alive.get(row) ?? 0) + volume * share);
      }
    }
    let min = Infinity;
    let max = -Infinity;
    let peak = 0;
    for (const [row, amount] of alive) {
      if (row < min) min = row;
      if (row > max) max = row;
      if (amount > peak) peak = amount;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) continue;
    const values = new Float32Array(max - min + 1).fill(NaN);
    for (const [row, amount] of alive) {
      const faded = amount * 0.997;
      if (faded < peak * 1e-4) alive.delete(row);
      else {
        alive.set(row, faded);
        values[row - min] = faded;
      }
    }
    out.push({ time: bar.time, from: (min + 0.5) * step, values });
  }
  return out;
}

async function feedGet<T>(path: string, timeoutMs = 12_000): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, { headers: authHeaders(), signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as T;
  } finally {
    window.clearTimeout(timer);
  }
}

function registerLiquidationHeatmap(): void {
  defineHeatmap({
    type: "kova.liquidations",
    title: "Liquidation Levels (Estimated)",
    shortTitle: "Liq. levels",
    pane: "price",
    placement: "behind",
    inputs: [
      { key: "rowPct", title: "Row size (% of price)", type: "float", defval: 0.5, min: 0.05, max: 5, step: 0.05, group: "Data" },
      { key: "threshold", title: "Hide below (quantile)", type: "float", defval: 0.6, min: 0, max: 0.98, step: 0.02, group: "Data" },
      ...lookInputs({ palette: "fire", mark: "tiles", hover: "magnifier" }),
    ],
    view: (inputs) => ({
      ...lookView(inputs, { palette: "fire", mark: "tiles", hover: "magnifier" }),
      extendLast: true,
      scale: {
        palette: (inputs.palette as HeatmapPaletteName) ?? "fire",
        transform: "sqrt",
        robust: [num(inputs.threshold, 0.6), 0.995],
        below: "hide",
      },
      colorbar: inputs.colorbar === true ? { title: "Est. liquidations" } : false,
    }),
    source: (ctx) => {
      let count = -1;
      let head = NaN;
      let step = 0;
      const run = () => {
        const bars = ctx.bars();
        if (!bars.length) return;
        const wanted = niceStep((bars[bars.length - 1]!.close * num(ctx.inputs.rowPct, 0.5)) / 100);
        const columns = liquidationColumns(bars, wanted);
        if (wanted === step && bars.length === count && bars[0]!.time === head) {
          ctx.grid.add(columns[columns.length - 1]!);
        } else if (wanted === step && bars.length === count + 1 && bars[0]!.time === head) {
          ctx.grid.add(columns.slice(-2));
        } else {
          step = wanted;
          ctx.grid.setRows({ step });
          ctx.grid.set(columns);
        }
        count = bars.length;
        head = bars[0]!.time;
        ctx.setStatus("live");
      };
      run();
      return {
        onBars: run,
        onInputs: () => {
          count = -1;
          run();
        },
      };
    },
  });
}

function registerDepthHeatmap(): void {
  defineHeatmap({
    type: "kova.depth",
    title: "Order Book Depth (Live)",
    shortTitle: "Depth",
    pane: "price",
    placement: "behind",
    inputs: [
      { key: "threshold", title: "Hide below (quantile)", type: "float", defval: 0.5, min: 0, max: 0.98, step: 0.02, group: "Data" },
      { key: "twoTone", title: "Bids and asks in two colors", type: "bool", defval: true, group: "Data" },
      ...lookInputs({ palette: "fire", mark: "beads", hover: "readout" }),
    ],
    grid: { bucket: "sum", maxColumns: 2000, columnMs: 5000 },
    view: (inputs) => ({
      ...lookView(inputs, { palette: "fire", mark: "beads", hover: "readout" }),
      scale: {
        palette: (inputs.palette as HeatmapPaletteName) ?? "fire",
        transform: "sqrt",
        robust: [num(inputs.threshold, 0.5), 0.995],
        below: "hide",
        ...(inputs.twoTone === true ? { split: { at: "last" as const, below: "ice" as const } } : {}),
      },
    }),
    source: (ctx) => {
      let timer: number | null = null;
      let stopped = false;
      let rowsSet = false;
      let loading = false;
      const poll = async () => {
        if (loading) return;
        loading = true;
        try {
          const payload = await feedGet<{ ok?: boolean; bids?: Array<[number, number]>; asks?: Array<[number, number]> }>(
            `/api/markets/feed/depth?symbol=${encodeURIComponent(ctx.symbol)}&limit=500`,
          );
          if (stopped) return;
          if (payload.ok === false || !payload.bids?.length || !payload.asks?.length) {
            ctx.grid.clear();
            rowsSet = false;
            ctx.setStatus("idle");
            return;
          }
          const parseLevels = (rows: unknown): number[] => {
            const out: number[] = [];
            if (!Array.isArray(rows)) return out;
            for (const level of rows) {
              if (!Array.isArray(level)) continue;
              const price = finiteNumber(level[0]);
              const size = finiteNumber(level[1]);
              if (price != null && size != null && price > 0 && size > 0) out.push(price, size);
            }
            return out;
          };
          const bidLevels = parseLevels(payload.bids);
          const askLevels = parseLevels(payload.asks);
          if (!bidLevels.length || !askLevels.length) {
            ctx.grid.clear();
            rowsSet = false;
            ctx.setStatus("idle");
            return;
          }
          if (!rowsSet) {
            rowsSet = true;
            ctx.grid.setRows({ step: niceStep(bidLevels[0]! * 0.0002) });
          }
          ctx.grid.add({ time: Math.floor(Date.now() / 5000) * 5000, levels: [...bidLevels, ...askLevels] });
          ctx.setStatus("live");
        } catch {
          ctx.setStatus("idle");
        } finally {
          loading = false;
        }
      };
      void poll();
      timer = window.setInterval(() => void poll(), 5000);
      return {
        suspend: () => {
          if (timer != null) window.clearInterval(timer);
          timer = null;
        },
        resume: () => {
          if (timer == null && !stopped) {
            void poll();
            timer = window.setInterval(() => void poll(), 5000);
          }
        },
        stop: () => {
          stopped = true;
          if (timer != null) window.clearInterval(timer);
          timer = null;
        },
      };
    },
  });
}

function registerFootprintHeatmap(): void {
  defineHeatmap({
    type: "kova.footprint",
    title: "Footprint (Recent Trades)",
    shortTitle: "Footprint",
    pane: "price",
    placement: "behind",
    inputs: [
      { key: "metric", title: "Cell value", type: "string", defval: "delta", options: ["delta", "total"], group: "Data" },
      { key: "limit", title: "Bars", type: "int", defval: 24, min: 4, max: 120, group: "Data" },
      ...lookInputs({ palette: "redgreen", mark: "tiles", hover: "readout" }),
    ],
    grid: { bucket: "sum", maxColumns: 500 },
    view: (inputs) => {
      const metric = String(inputs.metric ?? "delta");
      return {
        ...lookView(inputs, { palette: "redgreen", mark: "tiles", hover: "readout" }),
        scale: {
          palette: (inputs.palette as HeatmapPaletteName) ?? "redgreen",
          transform: "sqrt",
          robust: [0.05, 0.95],
          ...(metric === "delta" ? { mid: 0 } : {}),
        },
        colorbar: inputs.colorbar === true ? { title: metric === "delta" ? "Buy - Sell" : "Volume" } : false,
      };
    },
    source: (ctx) => {
      let stopped = false;
      let timer: number | null = null;
      let lastKey = "";
      let loading = false;
      let lastTitle = "";
      const baseTitle = "Footprint (Recent Trades)";
      const noteText = (value: unknown) => (typeof value === "string" ? value.trim() : "");
      const setTitle = (note: string) => {
        const title = note ? `${baseTitle} · ${note}` : baseTitle;
        if (title === lastTitle) return;
        lastTitle = title;
        ctx.emit({ title });
      };
      const load = async () => {
        if (loading) return;
        loading = true;
        try {
          const limit = Math.max(4, Math.min(120, Math.round(num(ctx.inputs.limit, 24))));
          const payload = await feedGet<{
            ok?: boolean;
            bars?: Array<{ time: number; levels?: Array<{ price: number; buy: number; sell: number; total: number; delta: number }> } | null>;
            coverageNote?: string;
            coveredBars?: number;
            timeframeSupported?: boolean;
            note?: string;
            error?: string;
          }>(
            `/api/markets/feed/footprint?symbol=${encodeURIComponent(ctx.symbol)}&timeframe=${encodeURIComponent(ctx.timeframe)}&limit=${limit}`,
          );
          if (stopped) return;
          const coveredBars = typeof payload.coveredBars === "number" && Number.isFinite(payload.coveredBars) ? payload.coveredBars : null;
          const coverage =
            noteText(payload.coverageNote) ||
            noteText(payload.note) ||
            (coveredBars != null ? `Covered ${coveredBars} bars` : "") ||
            (payload.timeframeSupported === false ? "Limited coverage for this timeframe" : "");
          if (payload.ok === false || !Array.isArray(payload.bars)) {
            ctx.grid.clear();
            lastKey = "";
            ctx.setStatus("idle");
            setTitle(coverage || noteText(payload.error));
            return;
          }
          setTitle(coverage);
          const metric = String(ctx.inputs.metric ?? "delta");
          const lastBar = payload.bars[payload.bars.length - 1];
          const lastLevels = Array.isArray(lastBar?.levels) ? lastBar.levels : [];
          let lastFingerprint = 0;
          for (const level of lastLevels) {
            const value = finiteNumber(metric === "delta" ? level?.delta : level?.total);
            if (value != null) lastFingerprint += value;
          }
          const key = `${metric}:${payload.bars.length}:${payload.bars[0]?.time ?? 0}:${lastBar?.time ?? 0}:${lastFingerprint}`;
          if (key === lastKey) return;
          lastKey = key;
          const columns: HeatmapColumn[] = [];
          for (const bar of payload.bars) {
            if (!bar || !Number.isFinite(Number(bar.time)) || !Array.isArray(bar.levels)) continue;
            const levels = bar.levels.filter((level) => {
              if (!level) return false;
              const price = finiteNumber(level.price);
              const size = finiteNumber(metric === "delta" ? level.delta : level.total);
              return price != null && size != null;
            });
            if (!levels.length) continue;
            columns.push({
              time: Number(bar.time),
              prices: levels.map((level) => Number(level.price)),
              sizes: levels.map((level) => Number(metric === "delta" ? level.delta : level.total)),
            });
          }
          if (columns.length) {
            ctx.grid.set(columns);
            ctx.setStatus("live");
          } else {
            ctx.grid.clear();
            lastKey = "";
            ctx.setStatus("idle");
          }
        } catch {
          ctx.setStatus("idle");
        } finally {
          loading = false;
        }
      };
      void load();
      timer = window.setInterval(() => void load(), 15_000);
      return {
        onInputs: () => {
          lastKey = "";
          void load();
        },
        suspend: () => {
          if (timer != null) window.clearInterval(timer);
          timer = null;
        },
        resume: () => {
          if (timer == null && !stopped) {
            void load();
            timer = window.setInterval(() => void load(), 15_000);
          }
        },
        stop: () => {
          stopped = true;
          if (timer != null) window.clearInterval(timer);
          timer = null;
        },
      };
    },
  });
}

function registerGexHeatmap(): void {
  defineHeatmap({
    type: "kova.gex",
    title: "Gamma Exposure (GEX)",
    shortTitle: "GEX",
    pane: "new",
    placement: "behind",
    inputs: [
      ...lookInputs({ palette: "redgreen", mark: "tiles", hover: "readout" }),
    ],
    grid: { bucket: "sum", maxColumns: 10 },
    view: (inputs) => ({
      ...lookView(inputs, { palette: "redgreen", mark: "tiles", hover: "readout" }),
      scale: {
        palette: (inputs.palette as HeatmapPaletteName) ?? "redgreen",
        transform: "sqrt",
        robust: [0.05, 0.95],
        mid: 0,
      },
      colorbar: inputs.colorbar === true ? { title: "Net GEX" } : false,
    }),
    source: (ctx) => {
      let stopped = false;
      let loading = false;
      let lastLoadAt = 0;
      const load = async () => {
        if (loading) return;
        loading = true;
        try {
          const payload = await feedGet<{ ok?: boolean; strikes?: Array<{ strike: number; netGex: number } | null>; underlyingPrice?: number }>(
            `/api/markets/feed/gex?symbol=${encodeURIComponent(ctx.symbol)}`,
          );
          lastLoadAt = Date.now();
          if (stopped) return;
          if (payload.ok === false || !Array.isArray(payload.strikes) || !payload.strikes.length) {
            ctx.grid.clear();
            ctx.setStatus("idle");
            return;
          }
          const strikes: Array<{ strike: number; netGex: number }> = [];
          for (const row of payload.strikes) {
            const strike = finiteNumber(row?.strike);
            const netGex = finiteNumber(row?.netGex);
            if (strike != null && netGex != null) strikes.push({ strike, netGex });
          }
          if (!strikes.length) {
            ctx.grid.clear();
            ctx.setStatus("idle");
            return;
          }
          const sorted = [...strikes].sort((a, b) => a.strike - b.strike);
          const diffs: number[] = [];
          for (let i = 1; i < sorted.length; i += 1) diffs.push(sorted[i]!.strike - sorted[i - 1]!.strike);
          diffs.sort((a, b) => a - b);
          const step = diffs.length ? diffs[Math.floor(diffs.length / 2)]! : Math.max(0.01, (payload.underlyingPrice ?? 100) * 0.01);
          ctx.grid.setRows({ step: Math.max(0.0001, step) });
          ctx.grid.set([
            {
              time: Date.now(),
              prices: sorted.map((row) => row.strike),
              sizes: sorted.map((row) => row.netGex),
            },
          ]);
          ctx.setStatus("live");
        } catch {
          ctx.setStatus("idle");
        } finally {
          loading = false;
        }
      };
      void load();
      return {
        onBars: () => {
          if (Date.now() - lastLoadAt >= 60_000) void load();
        },
        stop: () => {
          stopped = true;
        },
      };
    },
  });
}

export function registerKovaExtensions(): void {
  if (registered) return;
  registered = true;
  try {
    registerChartType({
      id: "hollow",
      label: "Hollow Candles",
      basePainting: "none",
    });
    registerRendererLayer({
      id: "hollow",
      placement: "above-data",
      create: () => {
        let canvas: HTMLCanvasElement | null = null;
        return {
          mount(nextCanvas) {
            canvas = nextCanvas;
          },
          hasContent: (args) => args.priceStyle === "hollow",
          render: (args) => paintHollow(args, canvas),
        };
      },
    });
  } catch {
    /* hollow chart type may already be registered in a hot-reload session */
  }
  try {
    registerChartType({
      id: "renko",
      label: "Renko",
      basePainting: "none",
      settings: {
        title: "Renko",
        rows: [
          { kind: "number", key: "brickPct", label: "Brick size (%)", defval: 0.5, min: 0.05, max: 10, step: 0.05 },
        ],
      },
    });
    registerRendererLayer({
      id: "renko",
      placement: "above-data",
      create: () => {
        let canvas: HTMLCanvasElement | null = null;
        return {
          mount(nextCanvas) {
            canvas = nextCanvas;
          },
          hasContent: (args) => args.priceStyle === "renko",
          render: (args) => paintRenko(args, canvas),
        };
      },
    });
  } catch {
    /* renko chart type may already be registered in a hot-reload session */
  }
  for (const descriptor of [
    kdjDescriptor,
    amoDescriptor,
    smcDescriptor,
    patternsDescriptor,
    rsiDivergenceDescriptor,
    regressionDescriptor,
    cvdDescriptor,
    volzDescriptor,
    svwapDescriptor,
    bigTradesDescriptor,
    obiDescriptor,
    microDescriptor,
    spcvdDescriptor,
  ]) {
    try {
      registerNativeIndicator(descriptor);
    } catch {
      /* already registered */
    }
  }
  try {
    registerLiquidationHeatmap();
    registerDepthHeatmap();
    registerFootprintHeatmap();
    registerGexHeatmap();
  } catch {
    /* heatmaps may already be registered */
  }
}
