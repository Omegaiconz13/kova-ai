export const MAX_VISIBLE_CANDLES = 500;

export type ChartBar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type TimeRange = { from: number; to: number };

export type CandleDirection = "up" | "down" | "flat";
export type CandleBody = "hollow" | "filled";

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Keep valid OHLC bars in chronological order. */
export function normalizeBars(bars: readonly ChartBar[]): ChartBar[] {
  return bars
    .filter(
      (bar) =>
        bar &&
        isFiniteNumber(bar.time) &&
        isFiniteNumber(bar.open) &&
        isFiniteNumber(bar.high) &&
        isFiniteNumber(bar.low) &&
        isFiniteNumber(bar.close),
    )
    .map((bar) => ({ ...bar, volume: isFiniteNumber(bar.volume) ? bar.volume : 0 }))
    .sort((a, b) => a.time - b.time);
}

/** The last `maxBars` bars, or the bars inside `range` when one is given. */
export function visibleBars(
  bars: readonly ChartBar[],
  range: TimeRange | null,
  maxBars = MAX_VISIBLE_CANDLES,
): ChartBar[] {
  const sorted = normalizeBars(bars);
  if (sorted.length === 0) return [];
  if (!range || !isFiniteNumber(range.from) || !isFiniteNumber(range.to) || range.to <= range.from) {
    return sorted.slice(-maxBars);
  }
  const inRange = sorted.filter((bar) => bar.time >= range.from && bar.time <= range.to);
  if (inRange.length === 0) return sorted.slice(-maxBars);
  return inRange.slice(-maxBars);
}

/** The last `maxBars` bars as a range. */
export function resetRange(
  bars: readonly ChartBar[],
  maxBars = MAX_VISIBLE_CANDLES,
): TimeRange | null {
  const sorted = normalizeBars(bars);
  if (sorted.length === 0) return null;
  const kept = sorted.slice(-maxBars);
  return { from: kept[0].time, to: kept[kept.length - 1].time };
}

/**
 * Clamp a range so it never shows more than `maxBars` candles. When the range
 * covers too many bars, keep the most recent `maxBars` inside it.
 */
export function clampVisibleRange(
  bars: readonly ChartBar[],
  range: TimeRange | null,
  maxBars = MAX_VISIBLE_CANDLES,
): TimeRange | null {
  const sorted = normalizeBars(bars);
  if (sorted.length === 0) return null;
  if (!range || !isFiniteNumber(range.from) || !isFiniteNumber(range.to) || range.to <= range.from) {
    return resetRange(sorted, maxBars);
  }
  const inRange = sorted.filter((bar) => bar.time >= range.from && bar.time <= range.to);
  if (inRange.length === 0) return resetRange(sorted, maxBars);
  if (inRange.length <= maxBars) return range;
  const kept = inRange.slice(-maxBars);
  return { from: kept[0].time, to: range.to };
}

/**
 * Zoom the current view by `factor` (below 1 zooms in, above 1 zooms out),
 * anchored on the right edge of the visible window and clamped to `maxBars`.
 */
export function zoomRange(
  bars: readonly ChartBar[],
  current: TimeRange | null,
  factor: number,
  maxBars = MAX_VISIBLE_CANDLES,
): TimeRange | null {
  const sorted = normalizeBars(bars);
  if (sorted.length === 0) return null;
  if (!isFiniteNumber(factor) || factor <= 0) return clampVisibleRange(sorted, current, maxBars);
  const base = clampVisibleRange(sorted, current, maxBars) ?? resetRange(sorted, maxBars);
  if (!base) return null;
  const inRange = sorted.filter((bar) => bar.time >= base.from && bar.time <= base.to);
  if (inRange.length < 2) return resetRange(sorted, maxBars);
  const currentCount = inRange.length;
  const minCount = Math.min(5, currentCount);
  const nextCount = Math.max(minCount, Math.min(maxBars, Math.round(currentCount * factor)));
  if (nextCount >= sorted.length) return resetRange(sorted, maxBars);
  const endIndex = sorted.findIndex((bar) => bar.time === inRange[inRange.length - 1].time);
  const startIndex = Math.max(0, endIndex - nextCount + 1);
  const kept = sorted.slice(startIndex, endIndex + 1);
  return { from: kept[0].time, to: kept[kept.length - 1].time };
}

/** Direction from the candle body; never relies on colour alone. */
export function candleDirection(bar: Pick<ChartBar, "open" | "close">): CandleDirection {
  if (bar.close > bar.open) return "up";
  if (bar.close < bar.open) return "down";
  return "flat";
}

/** Up and flat candles are hollow; down candles are filled (matches the chart). */
export function candleBody(direction: CandleDirection): CandleBody {
  return direction === "down" ? "filled" : "hollow";
}

export function candleDirectionLabel(direction: CandleDirection): string {
  if (direction === "up") return "Up";
  if (direction === "down") return "Down";
  return "Flat";
}

/** Move the keyboard candle selection; returns null for keys it does not handle. */
export function moveSelection(index: number, length: number, key: string): number | null {
  if (length <= 0) return null;
  const current = Math.min(Math.max(index, 0), length - 1);
  switch (key) {
    case "ArrowLeft":
      return Math.max(0, current - 1);
    case "ArrowRight":
      return Math.min(length - 1, current + 1);
    case "Home":
      return 0;
    case "End":
      return length - 1;
    case "PageUp":
      return Math.max(0, current - 10);
    case "PageDown":
      return Math.min(length - 1, current + 10);
    default:
      return null;
  }
}

export function keyboardZoomAction(key: string): "in" | "out" | "reset" | null {
  if (key === "+" || key === "=") return "in";
  if (key === "-" || key === "_") return "out";
  if (key === "0" || key === "r" || key === "R") return "reset";
  return null;
}
