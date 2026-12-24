/**
 * LuxAlgo Library — Chart & Candlestick Patterns family (3 native indicators).
 * Abandoned Baby, Internal Candle Strength, Range Breakout Signals (Intrabar).
 */

import type { DrawingBox, InputValue, MarkerPoint, NativeIndicatorDescriptor, OHLCV } from "@luxalgo/vela/plugin";
import {
  AMBER,
  AMBER_FILL,
  GREEN,
  GREEN_FILL,
  ICE,
  RED,
  RED_FILL,
  atr,
  barInterval,
  clamp,
  ema,
  inputBool,
  inputNumber,
  inputString,
  makeBox,
  makeNative,
  markersSeries,
  sma,
} from "./kovaLuxMath";

// ── 1. Abandoned Baby ───────────────────────────────────────────────────────

export function computeAbandonedBaby(
  bars: readonly OHLCV[],
  options: {
    gapRule: string;
    dojiBodyPct: number;
    bodyAvgLength: number;
    firstBodyMult: number;
    thirdPenetration: number;
    requirePriorTrend: boolean;
    trendEmaLength: number;
  },
): { boxes: DrawingBox[]; markers: MarkerPoint[] } {
  const n = bars.length;
  const boxes: DrawingBox[] = [];
  const markers: MarkerPoint[] = [];
  if (n < 3) return { boxes, markers };
  const closes = bars.map((bar) => bar.close);
  const bodies = bars.map((bar) => Math.abs(bar.close - bar.open));
  const avgBody = sma(bodies, options.bodyAvgLength);
  const trendEma = ema(closes, options.trendEmaLength);
  const start = Math.max(2, options.bodyAvgLength, options.trendEmaLength);
  for (let i = start; i < n; i += 1) {
    const first = bars[i - 2]!;
    const doji = bars[i - 1]!;
    const third = bars[i]!;
    const avg = avgBody[i - 2];
    const trend = trendEma[i - 2];
    if (avg == null || trend == null) continue;
    const dojiRange = doji.high - doji.low;
    const dojiBody = Math.abs(doji.close - doji.open);
    const isDoji = dojiRange > 0 && dojiBody <= (options.dojiBodyPct / 100) * dojiRange;
    if (!isDoji) continue;
    const firstBody = Math.abs(first.close - first.open);
    if (firstBody < options.firstBodyMult * avg) continue;
    const strict = options.gapRule === "Strict";
    const pen = options.thirdPenetration / 100;

    const bullTrend = !options.requirePriorTrend || first.close < trend;
    if (bullTrend && first.close < first.open && third.close > third.open) {
      const gapDown = strict ? doji.high < first.low : Math.max(doji.open, doji.close) < Math.min(first.open, first.close);
      const gapUp = strict ? third.low > doji.high : Math.min(third.open, third.close) > Math.max(doji.open, doji.close);
      const penetration = third.close >= first.close + pen * (first.open - first.close);
      if (gapDown && gapUp && penetration) {
        const gap1Top = strict ? first.low : Math.min(first.open, first.close);
        const gap1Bottom = strict ? doji.high : Math.max(doji.open, doji.close);
        const gap2Top = strict ? third.low : Math.min(third.open, third.close);
        const gap2Bottom = strict ? doji.high : Math.max(doji.open, doji.close);
        boxes.push(
          makeBox(`ab-bull-g1-${i}`, first.time, doji.time, gap1Top, gap1Bottom, AMBER_FILL, AMBER, "Gap", { borderStyle: "dotted" }),
          makeBox(`ab-bull-g2-${i}`, doji.time, third.time, gap2Top, gap2Bottom, GREEN_FILL, GREEN, "Gap", { borderStyle: "dotted" }),
        );
        markers.push({ time: third.time, position: "belowBar", shape: "arrowUp", color: GREEN, text: "Bullish Abandoned Baby", size: "tiny" });
        continue;
      }
    }

    const bearTrend = !options.requirePriorTrend || first.close > trend;
    if (bearTrend && first.close > first.open && third.close < third.open) {
      const gapUp = strict ? doji.low > first.high : Math.min(doji.open, doji.close) > Math.max(first.open, first.close);
      const gapDown = strict ? third.high < doji.low : Math.max(third.open, third.close) < Math.min(doji.open, doji.close);
      const penetration = third.close <= first.close - pen * (first.close - first.open);
      if (gapUp && gapDown && penetration) {
        const gap1Top = strict ? doji.low : Math.min(doji.open, doji.close);
        const gap1Bottom = strict ? first.high : Math.max(first.open, first.close);
        const gap2Top = strict ? doji.low : Math.min(doji.open, doji.close);
        const gap2Bottom = strict ? third.high : Math.max(third.open, third.close);
        boxes.push(
          makeBox(`ab-bear-g1-${i}`, first.time, doji.time, gap1Top, gap1Bottom, AMBER_FILL, AMBER, "Gap", { borderStyle: "dotted" }),
          makeBox(`ab-bear-g2-${i}`, doji.time, third.time, gap2Top, gap2Bottom, RED_FILL, RED, "Gap", { borderStyle: "dotted" }),
        );
        markers.push({ time: third.time, position: "aboveBar", shape: "arrowDown", color: RED, text: "Bearish Abandoned Baby", size: "tiny" });
      }
    }
  }
  return { boxes: boxes.slice(-40), markers: markers.slice(-60) };
}

export const abandonedBabyDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.abandoned-baby",
  "Abandoned Baby (LuxAlgo)",
  "Abandoned Baby",
  "price",
  true,
  [
    { key: "gapRule", title: "Gap Rule", type: "string", defval: "Strict", options: ["Strict", "Relaxed"] },
    { key: "dojiBodyPct", title: "Doji Body % of Range", type: "float", defval: 10, min: 1, max: 50, step: 1 },
    { key: "bodyAvgLength", title: "Body Average Length", type: "int", defval: 10, min: 2, max: 50 },
    { key: "firstBodyMult", title: "First Candle Body Multiplier", type: "float", defval: 1, min: 0.5, max: 5, step: 0.1 },
    { key: "thirdPenetration", title: "Third Candle Penetration %", type: "float", defval: 30, min: 10, max: 90, step: 5 },
    { key: "requirePriorTrend", title: "Require Prior Trend", type: "bool", defval: true },
    { key: "trendEmaLength", title: "Trend EMA Length", type: "int", defval: 10, min: 2, max: 100 },
  ],
  { gapRule: "Strict", dojiBodyPct: 10, bodyAvgLength: 10, firstBodyMult: 1, thirdPenetration: 30, requirePriorTrend: true, trendEmaLength: 10 },
  (bars, inputs) => {
    const result = computeAbandonedBaby(bars, {
      gapRule: inputString(inputs, "gapRule", "Strict"),
      dojiBodyPct: clamp(inputNumber(inputs, "dojiBodyPct", 10), 1, 50),
      bodyAvgLength: Math.max(2, Math.round(inputNumber(inputs, "bodyAvgLength", 10))),
      firstBodyMult: Math.max(0.5, inputNumber(inputs, "firstBodyMult", 1)),
      thirdPenetration: clamp(inputNumber(inputs, "thirdPenetration", 30), 10, 90),
      requirePriorTrend: inputBool(inputs, "requirePriorTrend", true),
      trendEmaLength: Math.max(2, Math.round(inputNumber(inputs, "trendEmaLength", 10))),
    });
    const series = result.markers.length ? [markersSeries("ab-markers", "Abandoned Baby", result.markers, true)] : [];
    return { series, boxes: result.boxes };
  },
);

// ── 2. Internal Candle Strength ─────────────────────────────────────────────

export function computeInternalCandleStrength(
  bars: readonly OHLCV[],
  autoRowSize: boolean,
  rowSize: number,
  maxBars: number,
  maxRows: number,
): DrawingBox[] {
  const n = bars.length;
  if (!n) return [];
  const atr200 = atr(bars, 200);
  const interval = barInterval(bars);
  const boxes: DrawingBox[] = [];
  const start = Math.max(0, n - Math.max(1, Math.round(maxBars)));
  const rowLimit = Math.max(1, Math.round(maxRows));
  for (let i = start; i < n; i += 1) {
    const bar = bars[i]!;
    const range = bar.high - bar.low;
    if (range <= 0) continue;
    const height = autoRowSize ? (atr200[i] ?? range) / 10 : rowSize;
    if (height <= 0) continue;
    const rows = clamp(Math.round(range / height), 1, rowLimit);
    const rowHeight = range / rows;
    const closeLoc = (bar.close - bar.low) / range;
    const bodyDir = bar.close >= bar.open ? 1 : -1;
    const right = bar.time + interval * 0.82;
    for (let k = 0; k < rows; k += 1) {
      const rowLow = bar.low + k * rowHeight;
      const rowHigh = rowLow + rowHeight;
      const mid = (rowLow + rowHigh) / 2;
      const p = (mid - bar.low) / range;
      const score = clamp(closeLoc + bodyDir * (p - 0.5) * 0.5, 0, 1) * 100;
      const strength = Math.abs(score - 50) / 50;
      const alpha = 0.12 + 0.5 * strength;
      const bullish = score >= 50;
      const bg = bullish ? `rgba(34,197,94,${alpha.toFixed(3)})` : `rgba(229,9,20,${alpha.toFixed(3)})`;
      const border = bullish ? `rgba(34,197,94,${(alpha + 0.15).toFixed(3)})` : `rgba(229,9,20,${(alpha + 0.15).toFixed(3)})`;
      boxes.push(makeBox(`ics-${i}-${k}`, bar.time, right, rowHigh, rowLow, bg, border, "", { borderWidth: 0 }));
    }
  }
  return boxes;
}

export const internalCandleStrengthDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.internal-candle-strength",
  "Internal Candle Strength (LuxAlgo)",
  "Candle Strength",
  "price",
  true,
  [
    { key: "autoRowSize", title: "Auto Row Size", type: "bool", defval: true },
    { key: "rowSize", title: "Row Size", type: "float", defval: 0, min: 0, max: 1000, step: 0.01 },
    { key: "maxBars", title: "Max Bars", type: "int", defval: 40, min: 5, max: 200 },
    { key: "maxRows", title: "Max Rows", type: "int", defval: 8, min: 2, max: 20 },
  ],
  { autoRowSize: true, rowSize: 0, maxBars: 40, maxRows: 8 },
  (bars, inputs) => {
    const autoRowSize = inputBool(inputs, "autoRowSize", true);
    const rowSize = Math.max(0, inputNumber(inputs, "rowSize", 0));
    const maxBars = Math.max(5, Math.round(inputNumber(inputs, "maxBars", 40)));
    const maxRows = Math.max(2, Math.round(inputNumber(inputs, "maxRows", 8)));
    return { series: [], boxes: computeInternalCandleStrength(bars, autoRowSize, rowSize, maxBars, maxRows) };
  },
);

// ── 3. Range Breakout Signals (Intrabar) ────────────────────────────────────

export function computeRangeBreakoutSignals(
  bars: readonly OHLCV[],
  mode: string,
  filterSuccessive: boolean,
  threshold: number,
): { boxes: DrawingBox[]; markers: MarkerPoint[] } {
  const n = bars.length;
  const boxes: DrawingBox[] = [];
  const markers: MarkerPoint[] = [];
  const interval = barInterval(bars);
  let activeRange: { index: number; high: number; low: number; used: boolean } | null = null;
  let lastSignal = 0;
  for (let i = 0; i < n; i += 1) {
    const bar = bars[i]!;
    const range = bar.high - bar.low;
    if (range <= 0) continue;
    const bodyRatio = Math.abs(bar.close - bar.open) / range;
    const trending = bodyRatio > threshold;
    const right = bar.time + interval * 0.82;
    if (trending) {
      const bullish = bar.close >= bar.open;
      const top = Math.max(bar.open, bar.close);
      const bottom = Math.min(bar.open, bar.close);
      boxes.push(
        makeBox(
          `rbs-t-${i}`,
          bar.time,
          right,
          top,
          bottom,
          bullish ? GREEN_FILL : RED_FILL,
          bullish ? GREEN : RED,
          "",
          { borderWidth: 0 },
        ),
      );
    } else {
      const eps = Math.max(range * 0.04, bar.high * 1e-5);
      boxes.push(
        makeBox(`rbs-h-${i}`, bar.time, right, bar.high + eps, bar.high - eps, "rgba(142,142,149,0.18)", "rgba(142,142,149,0.5)", "", { borderWidth: 0 }),
        makeBox(`rbs-l-${i}`, bar.time, right, bar.low + eps, bar.low - eps, "rgba(142,142,149,0.18)", "rgba(142,142,149,0.5)", "", { borderWidth: 0 }),
      );
      activeRange = { index: i, high: bar.high, low: bar.low, used: false };
    }
    if (activeRange && !activeRange.used && i > activeRange.index) {
      if (bar.high > activeRange.high) {
        activeRange.used = true;
        const dir = mode === "Reversal" ? -1 : 1;
        if (!filterSuccessive || lastSignal !== dir) {
          markers.push({
            time: bar.time,
            position: dir === 1 ? "belowBar" : "aboveBar",
            shape: dir === 1 ? "arrowUp" : "arrowDown",
            color: dir === 1 ? GREEN : RED,
            text: dir === 1 ? "Breakout ↑" : "Reversal ↓",
            size: "tiny",
          });
          lastSignal = dir;
        }
      } else if (bar.low < activeRange.low) {
        activeRange.used = true;
        const dir = mode === "Reversal" ? 1 : -1;
        if (!filterSuccessive || lastSignal !== dir) {
          markers.push({
            time: bar.time,
            position: dir === 1 ? "belowBar" : "aboveBar",
            shape: dir === 1 ? "arrowUp" : "arrowDown",
            color: dir === 1 ? GREEN : RED,
            text: dir === 1 ? "Reversal ↑" : "Breakout ↓",
            size: "tiny",
          });
          lastSignal = dir;
        }
      }
    }
  }
  return { boxes: boxes.slice(-200), markers: markers.slice(-80) };
}

export const rangeBreakoutSignalsDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.range-breakout-signals",
  "Range Breakout Signals (Intrabar) (LuxAlgo)",
  "Range Breakout",
  "price",
  true,
  [
    { key: "mode", title: "Mode", type: "string", defval: "Trend Following", options: ["Trend Following", "Reversal"] },
    { key: "filterSuccessive", title: "Filter Out Successive Signals", type: "bool", defval: true },
    { key: "threshold", title: "Trending Threshold", type: "float", defval: 0.5, min: 0.1, max: 0.9, step: 0.05 },
  ],
  { mode: "Trend Following", filterSuccessive: true, threshold: 0.5 },
  (bars, inputs) => {
    const mode = inputString(inputs, "mode", "Trend Following");
    const filterSuccessive = inputBool(inputs, "filterSuccessive", true);
    const threshold = clamp(inputNumber(inputs, "threshold", 0.5), 0.1, 0.9);
    const result = computeRangeBreakoutSignals(bars, mode, filterSuccessive, threshold);
    const series = result.markers.length ? [markersSeries("rbs-markers", "Range Breakouts", result.markers, true)] : [];
    return { series, boxes: result.boxes };
  },
);

export const LUX_PATTERN_INDICATORS: NativeIndicatorDescriptor[] = [
  abandonedBabyDescriptor,
  internalCandleStrengthDescriptor,
  rangeBreakoutSignalsDescriptor,
];

export const LUX_PATTERN_CATALOG = [
  { id: "lux-abandoned-baby", name: "Abandoned Baby", type: "lux.abandoned-baby", family: "Pattern" },
  { id: "lux-internal-candle-strength", name: "Internal Candle Strength", type: "lux.internal-candle-strength", family: "Pattern" },
  { id: "lux-range-breakout-signals", name: "Range Breakout Signals", type: "lux.range-breakout-signals", family: "Pattern" },
];

export type { InputValue };
