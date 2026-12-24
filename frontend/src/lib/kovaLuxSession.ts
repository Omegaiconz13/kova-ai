/**
 * LuxAlgo Library — Time, Sessions & Seasonality family (3 native indicators).
 * Opening Range with Breakouts & Targets, Previous Highs & Lows,
 * 8AM 1H Range & Breaks.
 */

import type { DrawingBox, InputValue, MarkerPoint, NativeIndicatorDescriptor, OHLCV } from "@luxalgo/vela/plugin";
import {
  AMBER,
  AMBER_FILL,
  GREEN,
  GREEN_FILL,
  ICE,
  ICE_FILL,
  RED,
  RED_FILL,
  barInterval,
  inputBool,
  inputNumber,
  inputString,
  lineSeries,
  makeBox,
  makeNative,
  markersSeries,
  periodKey,
  pointsFrom,
  zonedParts,
} from "./kovaLuxMath";

// ── 1. Opening Range with Breakouts & Targets ───────────────────────────────

interface SessionBucket {
  key: string;
  startIndex: number;
  endIndex: number;
  startTime: number;
  endTime: number;
}

function sessionBuckets(bars: readonly OHLCV[], keyOf: (bar: OHLCV) => string): SessionBucket[] {
  const buckets: SessionBucket[] = [];
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i]!;
    const key = keyOf(bar);
    const last = buckets[buckets.length - 1];
    if (!last || last.key !== key) {
      buckets.push({ key, startIndex: i, endIndex: i, startTime: bar.time, endTime: bar.time });
    } else {
      last.endIndex = i;
      last.endTime = bar.time;
    }
  }
  return buckets;
}

export function computeOpeningRange(
  bars: readonly OHLCV[],
  timePeriodMinutes: number,
  targetPct: number,
  targetCount: number,
  showHistorical: boolean,
  showSessionMa: boolean,
  sessionMaLen: number,
): { boxes: DrawingBox[]; markers: MarkerPoint[]; sessionMa: Array<number | null> } {
  const n = bars.length;
  const buckets = sessionBuckets(bars, (bar) => zonedParts(bar.time, "Etc/UTC").date);
  const boxes: DrawingBox[] = [];
  const markers: MarkerPoint[] = [];
  const sessionMa: Array<number | null> = new Array(n).fill(null);
  const periodMs = Math.max(1, timePeriodMinutes) * 60_000;
  const firstBucket = showHistorical ? 0 : Math.max(0, buckets.length - 1);

  for (let b = firstBucket; b < buckets.length; b += 1) {
    const bucket = buckets[b]!;
    const windowEnd = bucket.startTime + periodMs;
    let orHigh = -Infinity;
    let orLow = Infinity;
    let orEndIndex = bucket.startIndex;
    let orEndTime = bucket.startTime;
    for (let i = bucket.startIndex; i <= bucket.endIndex; i += 1) {
      const bar = bars[i]!;
      if (bar.time < windowEnd) {
        orHigh = Math.max(orHigh, bar.high);
        orLow = Math.min(orLow, bar.low);
        orEndIndex = i;
        orEndTime = bar.time;
      } else break;
    }
    if (!Number.isFinite(orHigh) || !Number.isFinite(orLow)) continue;
    const range = orHigh - orLow;
    if (range <= 0) continue;
    const sessionEndTime = bucket.endTime;
    const eps = Math.max(range * 0.015, orHigh * 1e-4);
    boxes.push(
      makeBox(`orb-h-${b}`, bucket.startTime, sessionEndTime, orHigh + eps, orHigh - eps, RED_FILL, RED, "ORH", { borderStyle: "dashed" }),
      makeBox(`orb-l-${b}`, bucket.startTime, sessionEndTime, orLow + eps, orLow - eps, GREEN_FILL, GREEN, "ORL", { borderStyle: "dashed" }),
    );
    let broken: 1 | -1 | 0 = 0;
    let breakoutIndex = -1;
    for (let i = orEndIndex + 1; i <= bucket.endIndex; i += 1) {
      const bar = bars[i]!;
      if (broken === 0) {
        if (bar.close > orHigh) {
          broken = 1;
          breakoutIndex = i;
          markers.push({ time: bar.time, position: "belowBar", shape: "arrowUp", color: GREEN, text: "ORB Up", size: "tiny" });
        } else if (bar.close < orLow) {
          broken = -1;
          breakoutIndex = i;
          markers.push({ time: bar.time, position: "aboveBar", shape: "arrowDown", color: RED, text: "ORB Down", size: "tiny" });
        }
      }
      if (broken !== 0 && breakoutIndex >= 0) {
        const step = (targetPct / 100) * range;
        for (let k = 1; k <= targetCount; k += 1) {
          const target = broken === 1 ? orHigh + k * step : orLow - k * step;
          const tEps = Math.max(eps * 0.6, target * 1e-4);
          boxes.push(
            makeBox(
              `orb-t-${b}-${k}`,
              bars[breakoutIndex]!.time,
              sessionEndTime,
              target + tEps,
              target - tEps,
              broken === 1 ? GREEN_FILL : RED_FILL,
              broken === 1 ? GREEN : RED,
              `T${k}`,
              { borderStyle: "dotted" },
            ),
          );
        }
        break;
      }
    }
    if (showSessionMa) {
      const len = Math.max(1, Math.round(sessionMaLen));
      let sum = 0;
      for (let i = bucket.startIndex; i <= bucket.endIndex; i += 1) {
        sum += bars[i]!.close;
        if (i - bucket.startIndex >= len) sum -= bars[i - len]!.close;
        const count = Math.min(len, i - bucket.startIndex + 1);
        sessionMa[i] = sum / count;
      }
    }
  }
  return { boxes: boxes.slice(-120), markers, sessionMa };
}

export const openingRangeDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.opening-range-breakout",
  "Opening Range with Breakouts & Targets (LuxAlgo)",
  "Opening Range",
  "price",
  true,
  [
    { key: "timePeriod", title: "Time Period (minutes)", type: "int", defval: 30, min: 5, max: 240 },
    { key: "targetPct", title: "Target % of Range", type: "float", defval: 50, min: 10, max: 200, step: 5 },
    { key: "targetCount", title: "Targets", type: "int", defval: 3, min: 1, max: 5 },
    { key: "showHistorical", title: "Show Historical Data", type: "bool", defval: true },
    { key: "showSessionMa", title: "Session Moving Average", type: "bool", defval: false },
    { key: "sessionMaLen", title: "Session MA Length", type: "int", defval: 20, min: 1, max: 200 },
  ],
  { timePeriod: 30, targetPct: 50, targetCount: 3, showHistorical: true, showSessionMa: false, sessionMaLen: 20 },
  (bars, inputs) => {
    const timePeriod = Math.max(5, Math.round(inputNumber(inputs, "timePeriod", 30)));
    const targetPct = Math.max(10, inputNumber(inputs, "targetPct", 50));
    const targetCount = Math.max(1, Math.round(inputNumber(inputs, "targetCount", 3)));
    const showHistorical = inputBool(inputs, "showHistorical", true);
    const showSessionMa = inputBool(inputs, "showSessionMa", false);
    const sessionMaLen = Math.max(1, Math.round(inputNumber(inputs, "sessionMaLen", 20)));
    const result = computeOpeningRange(bars, timePeriod, targetPct, targetCount, showHistorical, showSessionMa, sessionMaLen);
    const series = result.markers.length ? [markersSeries("orb-markers", "ORB Breakouts", result.markers, true)] : [];
    if (showSessionMa) series.push(lineSeries("orb-session-ma", "Session MA", pointsFrom(bars, result.sessionMa), AMBER, { width: 1, overlay: true }));
    return { series, boxes: result.boxes };
  },
);

// ── 2. Previous Highs & Lows ────────────────────────────────────────────────

export function computePreviousHighsLows(
  bars: readonly OHLCV[],
  frequency: string,
  showLast: number,
  filterByPosition: boolean,
): DrawingBox[] {
  const n = bars.length;
  if (!n) return [];
  const buckets = sessionBuckets(bars, (bar) => periodKey(bar.time, frequency, "Etc/UTC"));
  const boxes: DrawingBox[] = [];
  const lastClose = bars[n - 1]!.close;
  const lastTime = bars[n - 1]!.time;
  const current = buckets[buckets.length - 1]!;
  const currentHigh = Math.max(...bars.slice(current.startIndex, current.endIndex + 1).map((bar) => bar.high));
  const currentLow = Math.min(...bars.slice(current.startIndex, current.endIndex + 1).map((bar) => bar.low));
  const epsFor = (price: number) => Math.max(price * 0.0004, 1e-6);
  boxes.push(
    makeBox("phl-h0", current.startTime, lastTime, currentHigh + epsFor(currentHigh), currentHigh - epsFor(currentHigh), "rgba(56,189,248,0.06)", ICE, "H0", { borderStyle: "dashed" }),
    makeBox("phl-l0", current.startTime, lastTime, currentLow + epsFor(currentLow), currentLow - epsFor(currentLow), "rgba(56,189,248,0.06)", ICE, "L0", { borderStyle: "dashed" }),
  );
  const count = Math.max(1, Math.round(showLast));
  for (let k = 1; k <= count; k += 1) {
    const bucket = buckets[buckets.length - 1 - k];
    if (!bucket) break;
    let high = -Infinity;
    let low = Infinity;
    for (let i = bucket.startIndex; i <= bucket.endIndex; i += 1) {
      high = Math.max(high, bars[i]!.high);
      low = Math.min(low, bars[i]!.low);
    }
    const highOk = !filterByPosition || high > lastClose;
    const lowOk = !filterByPosition || low < lastClose;
    if (highOk) {
      boxes.push(
        makeBox(`phl-h${k}`, current.startTime, lastTime, high + epsFor(high), high - epsFor(high), RED_FILL, RED, `H${k}`, { borderStyle: "solid" }),
      );
    }
    if (lowOk) {
      boxes.push(
        makeBox(`phl-l${k}`, current.startTime, lastTime, low + epsFor(low), low - epsFor(low), GREEN_FILL, GREEN, `L${k}`, { borderStyle: "solid" }),
      );
    }
  }
  return boxes;
}

export const previousHighsLowsDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.previous-highs-lows",
  "Previous Highs & Lows (LuxAlgo)",
  "Prev H/L",
  "price",
  true,
  [
    { key: "showLast", title: "Show Last", type: "int", defval: 3, min: 1, max: 10 },
    { key: "frequency", title: "Frequency", type: "string", defval: "Day", options: ["Hour", "Day", "Week", "Month", "Year"] },
    { key: "filterByPosition", title: "Filter Based On Position", type: "bool", defval: false },
  ],
  { showLast: 3, frequency: "Day", filterByPosition: false },
  (bars, inputs) => {
    const showLast = Math.max(1, Math.round(inputNumber(inputs, "showLast", 3)));
    const frequency = inputString(inputs, "frequency", "Day");
    const filterByPosition = inputBool(inputs, "filterByPosition", false);
    return { series: [], boxes: computePreviousHighsLows(bars, frequency, showLast, filterByPosition) };
  },
);

// ── 3. 8AM 1H Range & Breaks ────────────────────────────────────────────────

interface Zone {
  id: string;
  kind: "OB" | "IFVG";
  direction: 1 | -1;
  top: number;
  bottom: number;
  left: number;
  right: number;
  mitigated: boolean;
}

export function computeEightAmRange(
  bars: readonly OHLCV[],
  timezone: string,
  session: string,
  showIFVG: boolean,
  showOB: boolean,
  maxZones: number,
  zoneExtensionBars: number,
): { boxes: DrawingBox[]; markers: MarkerPoint[] } {
  const n = bars.length;
  if (!n) return { boxes: [], markers: [] };
  const match = /^(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(session);
  const startMinutes = match ? Number(match[1]) * 60 + Number(match[2]) : 8 * 60;
  const endMinutes = match ? Number(match[3]) * 60 + Number(match[4]) : 9 * 60;
  const buckets = sessionBuckets(bars, (bar) => zonedParts(bar.time, timezone).date);
  const interval = barInterval(bars);
  const boxes: DrawingBox[] = [];
  const markers: MarkerPoint[] = [];
  const zones: Zone[] = [];
  let zoneId = 0;

  const addZone = (kind: "OB" | "IFVG", direction: 1 | -1, top: number, bottom: number, left: number, right: number) => {
    zoneId += 1;
    zones.push({ id: `e8-${kind}-${zoneId}`, kind, direction, top: Math.max(top, bottom), bottom: Math.min(top, bottom), left, right, mitigated: false });
  };

  for (const bucket of buckets) {
    let rangeHigh = -Infinity;
    let rangeLow = Infinity;
    let rangeStartTime = 0;
    let rangeEndTime = 0;
    let rangeEndIndex = -1;
    for (let i = bucket.startIndex; i <= bucket.endIndex; i += 1) {
      const bar = bars[i]!;
      const parts = zonedParts(bar.time, timezone);
      const minutes = parts.hour * 60 + parts.minute;
      if (minutes >= startMinutes && minutes < endMinutes) {
        if (!rangeStartTime) rangeStartTime = bar.time;
        rangeHigh = Math.max(rangeHigh, bar.high);
        rangeLow = Math.min(rangeLow, bar.low);
        rangeEndTime = bar.time;
        rangeEndIndex = i;
      }
    }
    if (!Number.isFinite(rangeHigh) || !Number.isFinite(rangeLow) || rangeEndIndex < 0) continue;
    const eps = Math.max((rangeHigh - rangeLow) * 0.015, rangeHigh * 1e-4);
    boxes.push(
      makeBox(`e8-h-${bucket.key}`, rangeStartTime, rangeEndTime, rangeHigh + eps, rangeHigh - eps, RED_FILL, RED, "8AM High", { borderStyle: "dashed" }),
      makeBox(`e8-l-${bucket.key}`, rangeStartTime, rangeEndTime, rangeLow + eps, rangeLow - eps, GREEN_FILL, GREEN, "8AM Low", { borderStyle: "dashed" }),
    );
    let breakDir: 1 | -1 | 0 = 0;
    let breakIndex = -1;
    for (let i = rangeEndIndex + 1; i <= bucket.endIndex; i += 1) {
      const bar = bars[i]!;
      if (bar.high > rangeHigh) {
        breakDir = 1;
        breakIndex = i;
        markers.push({ time: bar.time, position: "belowBar", shape: "arrowUp", color: GREEN, text: "High Break", size: "tiny" });
        break;
      }
      if (bar.low < rangeLow) {
        breakDir = -1;
        breakIndex = i;
        markers.push({ time: bar.time, position: "aboveBar", shape: "arrowDown", color: RED, text: "Low Break", size: "tiny" });
        break;
      }
    }
    if (breakDir === 0 || breakIndex < 0) continue;
    const breakTime = bars[breakIndex]!.time;
    const right = breakTime + Math.max(1, zoneExtensionBars) * interval;
    if (showOB) {
      for (let j = breakIndex - 1; j >= bucket.startIndex; j -= 1) {
        const bar = bars[j]!;
        const opposite = breakDir === 1 ? bar.close < bar.open : bar.close > bar.open;
        if (opposite) {
          addZone("OB", breakDir === 1 ? -1 : 1, bar.high, bar.low, bar.time, right);
          break;
        }
      }
    }
    if (showIFVG) {
      for (let j = breakIndex; j >= Math.max(bucket.startIndex + 2, breakIndex - 20); j -= 1) {
        const bar = bars[j]!;
        const prev2 = bars[j - 2]!;
        if (breakDir === 1 && bar.high < prev2.low) {
          addZone("IFVG", -1, prev2.low, bar.high, prev2.time, right);
          break;
        }
        if (breakDir === -1 && bar.low > prev2.high) {
          addZone("IFVG", 1, bar.low, prev2.high, prev2.time, right);
          break;
        }
      }
    }
  }

  for (const zone of zones) {
    for (let i = 0; i < n; i += 1) {
      const bar = bars[i]!;
      if (bar.time <= zone.right) continue;
      if (zone.direction === -1 && bar.high > zone.top) {
        zone.right = bar.time;
        zone.mitigated = true;
        break;
      }
      if (zone.direction === 1 && bar.low < zone.bottom) {
        zone.right = bar.time;
        zone.mitigated = true;
        break;
      }
    }
  }
  const obZones = zones.filter((zone) => zone.kind === "OB").slice(-Math.max(1, maxZones));
  const ifvgZones = zones.filter((zone) => zone.kind === "IFVG").slice(-Math.max(1, maxZones));
  for (const zone of [...obZones, ...ifvgZones]) {
    const bearish = zone.direction === -1;
    boxes.push(
      makeBox(
        zone.id,
        zone.left,
        zone.right,
        zone.top,
        zone.bottom,
        bearish ? RED_FILL : GREEN_FILL,
        bearish ? RED : GREEN,
        `${bearish ? "Bearish" : "Bullish"} ${zone.kind}${zone.mitigated ? " (mitigated)" : ""}`,
        { borderStyle: zone.mitigated ? "dotted" : "solid" },
      ),
    );
  }
  return { boxes: boxes.slice(-80), markers };
}

export const eightAmRangeDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.8am-range",
  "8AM 1H Range & Breaks (LuxAlgo)",
  "8AM 1H Range",
  "price",
  true,
  [
    { key: "timezone", title: "Timezone", type: "string", defval: "America/New_York", options: ["America/New_York", "Europe/London", "Asia/Tokyo", "Etc/UTC"] },
    { key: "session", title: "Session Time", type: "string", defval: "0800-0900" },
    { key: "showIFVG", title: "Show IFVGs", type: "bool", defval: true },
    { key: "showOB", title: "Show Order Blocks", type: "bool", defval: true },
    { key: "maxZones", title: "Max Zones Displayed (per type)", type: "int", defval: 5, min: 1, max: 20 },
    { key: "zoneExtensionBars", title: "Zone Extension Bars", type: "int", defval: 20, min: 1, max: 200 },
  ],
  { timezone: "America/New_York", session: "0800-0900", showIFVG: true, showOB: true, maxZones: 5, zoneExtensionBars: 20 },
  (bars, inputs) => {
    const timezone = inputString(inputs, "timezone", "America/New_York");
    const session = inputString(inputs, "session", "0800-0900");
    const showIFVG = inputBool(inputs, "showIFVG", true);
    const showOB = inputBool(inputs, "showOB", true);
    const maxZones = Math.max(1, Math.round(inputNumber(inputs, "maxZones", 5)));
    const zoneExtensionBars = Math.max(1, Math.round(inputNumber(inputs, "zoneExtensionBars", 20)));
    const result = computeEightAmRange(bars, timezone, session, showIFVG, showOB, maxZones, zoneExtensionBars);
    const series = result.markers.length ? [markersSeries("e8-markers", "8AM Breaks", result.markers, true)] : [];
    return { series, boxes: result.boxes };
  },
);

export const LUX_SESSION_INDICATORS: NativeIndicatorDescriptor[] = [
  openingRangeDescriptor,
  previousHighsLowsDescriptor,
  eightAmRangeDescriptor,
];

export const LUX_SESSION_CATALOG = [
  { id: "lux-opening-range", name: "Opening Range Breakout", type: "lux.opening-range-breakout", family: "Session" },
  { id: "lux-previous-hl", name: "Previous Highs & Lows", type: "lux.previous-highs-lows", family: "Session" },
  { id: "lux-8am-range", name: "8AM 1H Range & Breaks", type: "lux.8am-range", family: "Session" },
];

export type { InputValue };
