/**
 * LuxAlgo Library — Statistics family (1 native indicator).
 * Correlation Trend Indicator (Ehlers).
 */

import type { Background, InputValue, MarkerPoint, NativeIndicatorDescriptor, OHLCV } from "@luxalgo/vela/plugin";
import {
  GREEN,
  ICE,
  RED,
  barInterval,
  correlation,
  inputBool,
  inputNumber,
  inputString,
  lineSeries,
  makeNative,
  markersSeries,
  pointsFrom,
  priceLine,
  sourceValues,
} from "./kovaLuxMath";

export function computeCorrelationTrend(
  bars: readonly OHLCV[],
  source: string,
  length: number,
): Array<number | null> {
  const src = sourceValues(bars, source);
  const n = src.length;
  const len = Math.max(2, Math.round(length));
  const out: Array<number | null> = new Array(n).fill(null);
  for (let i = len - 1; i < n; i += 1) {
    out[i] = correlation(src.slice(i - len + 1, i + 1));
  }
  return out;
}

export const correlationTrendDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.correlation-trend",
  "Correlation Trend Indicator (LuxAlgo)",
  "Correlation Trend",
  "new",
  false,
  [
    { key: "length", title: "Length", type: "int", defval: 20, min: 2, max: 200 },
    { key: "source", title: "Source", type: "string", defval: "close", options: ["close", "hl2", "hlc3", "ohlc4"] },
    { key: "threshold", title: "Trend Threshold", type: "float", defval: 0.5, min: 0.1, max: 0.9, step: 0.05 },
    { key: "regimeBackground", title: "Regime Background", type: "bool", defval: true },
    { key: "zeroCrossMarkers", title: "Zero Cross Markers", type: "bool", defval: false },
  ],
  { length: 20, source: "close", threshold: 0.5, regimeBackground: true, zeroCrossMarkers: false },
  (bars, inputs) => {
    const length = Math.max(2, Math.round(inputNumber(inputs, "length", 20)));
    const source = inputString(inputs, "source", "close");
    const threshold = inputNumber(inputs, "threshold", 0.5);
    const regimeBackground = inputBool(inputs, "regimeBackground", true);
    const zeroCrossMarkers = inputBool(inputs, "zeroCrossMarkers", false);
    const values = computeCorrelationTrend(bars, source, length);
    const interval = barInterval(bars);
    const backgrounds: Background[] = [];
    if (regimeBackground) {
      for (let i = 0; i < bars.length; i += 1) {
        const value = values[i];
        if (value == null) continue;
        const from = bars[i]!.time;
        const to = i + 1 < bars.length ? bars[i + 1]!.time : from + interval;
        if (value > threshold) {
          backgrounds.push({ id: `cti-bg-${i}`, paneId: "", from, to, color: "rgba(34,197,94,0.10)" });
        } else if (value < -threshold) {
          backgrounds.push({ id: `cti-bg-${i}`, paneId: "", from, to, color: "rgba(229,9,20,0.10)" });
        }
      }
    }
    const markers: MarkerPoint[] = [];
    if (zeroCrossMarkers) {
      for (let i = 1; i < bars.length; i += 1) {
        const prev = values[i - 1];
        const curr = values[i];
        if (prev == null || curr == null) continue;
        if (prev < 0 && curr >= 0) {
          markers.push({ time: bars[i]!.time, position: "belowBar", shape: "circle", color: GREEN, text: "Zero ↑", size: "tiny" });
        } else if (prev > 0 && curr <= 0) {
          markers.push({ time: bars[i]!.time, position: "aboveBar", shape: "circle", color: RED, text: "Zero ↓", size: "tiny" });
        }
      }
    }
    const series = [lineSeries("cti", "Correlation Trend", pointsFrom(bars, values), ICE, { width: 2 })];
    if (markers.length) series.push(markersSeries("cti-markers", "Zero Crosses", markers, false));
    return {
      series,
      backgrounds: backgrounds.slice(-400),
      priceLines: [
        priceLine("cti-1", 1, "rgba(229,9,20,0.25)", "1", "dotted"),
        priceLine("cti-th", threshold, "rgba(229,9,20,0.5)", String(threshold)),
        priceLine("cti-0", 0, "rgba(142,142,149,0.35)", "0", "solid"),
        priceLine("cti-nth", -threshold, "rgba(34,197,94,0.5)", String(-threshold)),
        priceLine("cti--1", -1, "rgba(34,197,94,0.25)", "-1", "dotted"),
      ],
    };
  },
  { multiInstance: true },
);

export const LUX_STATS_INDICATORS: NativeIndicatorDescriptor[] = [correlationTrendDescriptor];

export const LUX_STATS_CATALOG = [
  { id: "lux-correlation-trend", name: "Correlation Trend Indicator", type: "lux.correlation-trend", family: "Statistics" },
];

export type { InputValue };
