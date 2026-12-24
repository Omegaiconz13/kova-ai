/**
 * LuxAlgo Library — Market Structure / Smart Money family (4 native indicators).
 * Liquidity Sweeps, 3-Step Institutional Trap, Premium & Discount Dealing Range,
 * EQH/EQL Liquidity Zones.
 */

import type { DrawingBox, DrawingLine, InputValue, MarkerPoint, NativeIndicatorDescriptor, OHLCV } from "@luxalgo/vela/plugin";
import {
  AMBER,
  AMBER_FILL,
  GREEN,
  GREEN_FILL,
  ICE,
  ICE_FILL,
  MUTED,
  RED,
  RED_FILL,
  barInterval,
  clamp,
  inputBool,
  inputNumber,
  inputString,
  makeBox,
  makeLine,
  makeNative,
  markersSeries,
} from "./kovaLuxMath";

function formatCompact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${(value / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
  return value.toFixed(0);
}

// ── 1. Liquidity Sweeps ─────────────────────────────────────────────────────

interface LiquidityLevel {
  id: number;
  type: "high" | "low";
  price: number;
  time: number;
  index: number;
  broken: boolean;
  brokenIndex: number;
}

export function computeLiquiditySweeps(
  bars: readonly OHLCV[],
  swings: number,
  options: string,
  extend: boolean,
  maxBars: number,
): { boxes: DrawingBox[]; lines: DrawingLine[]; markers: MarkerPoint[] } {
  const n = bars.length;
  const swing = Math.max(1, Math.round(swings));
  const interval = barInterval(bars);
  const boxes: DrawingBox[] = [];
  const lines: DrawingLine[] = [];
  const markers: MarkerPoint[] = [];
  const levels: LiquidityLevel[] = [];
  let levelId = 0;
  const allowWicks = options !== "Only Outbreaks & Retest";
  const allowRetest = options !== "Only Wicks";
  const maxExtend = Math.max(1, Math.round(maxBars));

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i]!;
    const p = i - swing;
    if (p >= swing) {
      let isHigh = true;
      let isLow = true;
      for (let j = p - swing; j <= p + swing; j += 1) {
        if (j === p) continue;
        if (bars[j]!.high >= bars[p]!.high) isHigh = false;
        if (bars[j]!.low <= bars[p]!.low) isLow = false;
      }
      if (isHigh) {
        levelId += 1;
        levels.push({ id: levelId, type: "high", price: bars[p]!.high, time: bars[p]!.time, index: p, broken: false, brokenIndex: -1 });
      }
      if (isLow) {
        levelId += 1;
        levels.push({ id: levelId, type: "low", price: bars[p]!.low, time: bars[p]!.time, index: p, broken: false, brokenIndex: -1 });
      }
      if (levels.length > 30) levels.splice(0, levels.length - 30);
    }

    for (const level of [...levels]) {
      if (level.index >= i) continue;
      const right = extend ? bar.time + maxExtend * interval : bar.time + interval;
      if (level.type === "high") {
        if (allowWicks && bar.high > level.price && bar.close < level.price) {
          boxes.push(makeBox(`ls-wick-${level.id}-${i}`, bar.time, right, bar.high, level.price, RED_FILL, RED, "Sweep Area"));
          lines.push(makeLine(`ls-line-${level.id}-${i}`, level.time, bar.time, level.price, RED, "dotted", 1));
          markers.push({ time: bar.time, position: "aboveBar", shape: "arrowDown", color: RED, text: "Wick Sweep ↓", size: "tiny" });
          levels.splice(levels.indexOf(level), 1);
          continue;
        }
        if (allowRetest) {
          if (!level.broken && bar.close > level.price) {
            level.broken = true;
            level.brokenIndex = i;
          } else if (level.broken && bar.low <= level.price && bar.close > level.price) {
            boxes.push(makeBox(`ls-retest-${level.id}-${i}`, bar.time, right, level.price, bar.low, GREEN_FILL, GREEN, "Retest Area"));
            lines.push(makeLine(`ls-line-${level.id}-${i}`, level.time, bar.time, level.price, GREEN, "dashed", 1));
            markers.push({ time: bar.time, position: "belowBar", shape: "arrowUp", color: GREEN, text: "Breakout Retest ↑", size: "tiny" });
            levels.splice(levels.indexOf(level), 1);
            continue;
          }
        }
      } else {
        if (allowWicks && bar.low < level.price && bar.close > level.price) {
          boxes.push(makeBox(`ls-wick-${level.id}-${i}`, bar.time, right, level.price, bar.low, GREEN_FILL, GREEN, "Sweep Area"));
          lines.push(makeLine(`ls-line-${level.id}-${i}`, level.time, bar.time, level.price, GREEN, "dotted", 1));
          markers.push({ time: bar.time, position: "belowBar", shape: "arrowUp", color: GREEN, text: "Wick Sweep ↑", size: "tiny" });
          levels.splice(levels.indexOf(level), 1);
          continue;
        }
        if (allowRetest) {
          if (!level.broken && bar.close < level.price) {
            level.broken = true;
            level.brokenIndex = i;
          } else if (level.broken && bar.high >= level.price && bar.close < level.price) {
            boxes.push(makeBox(`ls-retest-${level.id}-${i}`, bar.time, right, bar.high, level.price, RED_FILL, RED, "Retest Area"));
            lines.push(makeLine(`ls-line-${level.id}-${i}`, level.time, bar.time, level.price, RED, "dashed", 1));
            markers.push({ time: bar.time, position: "aboveBar", shape: "arrowDown", color: RED, text: "Breakout Retest ↓", size: "tiny" });
            levels.splice(levels.indexOf(level), 1);
            continue;
          }
        }
      }
    }
  }
  return { boxes: boxes.slice(-40), lines: lines.slice(-40), markers: markers.slice(-60) };
}

export const liquiditySweepsDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.liquidity-sweeps",
  "Liquidity Sweeps (LuxAlgo)",
  "Liquidity Sweeps",
  "price",
  true,
  [
    { key: "swings", title: "Swings", type: "int", defval: 5, min: 1, max: 50 },
    { key: "options", title: "Options", type: "string", defval: "Wicks + Outbreaks & Retest", options: ["Only Wicks", "Only Outbreaks & Retest", "Wicks + Outbreaks & Retest"] },
    { key: "extend", title: "Extend", type: "bool", defval: true },
    { key: "maxBars", title: "Max Bars", type: "int", defval: 50, min: 5, max: 500 },
  ],
  { swings: 5, options: "Wicks + Outbreaks & Retest", extend: true, maxBars: 50 },
  (bars, inputs) => {
    const result = computeLiquiditySweeps(
      bars,
      Math.max(1, Math.round(inputNumber(inputs, "swings", 5))),
      inputString(inputs, "options", "Wicks + Outbreaks & Retest"),
      inputBool(inputs, "extend", true),
      Math.max(5, Math.round(inputNumber(inputs, "maxBars", 50))),
    );
    const series = result.markers.length ? [markersSeries("ls-markers", "Liquidity Sweeps", result.markers, true)] : [];
    return { series, boxes: result.boxes, lines: result.lines };
  },
);

// ── 2. 3-Step Institutional Trap ────────────────────────────────────────────

interface TrapSetup {
  direction: 1 | -1;
  level: number;
  sweepIndex: number;
  sweepTime: number;
  sweepExtreme: number;
  stage: 1 | 2;
  rejectionIndex: number | null;
  trigger: number | null;
}

export function computeInstitutionalTrap(
  bars: readonly OHLCV[],
  lookback: number,
  maxRejectionBars: number,
  maxShiftBars: number,
): { boxes: DrawingBox[]; markers: MarkerPoint[] } {
  const n = bars.length;
  const lb = Math.max(2, Math.round(lookback));
  const boxes: DrawingBox[] = [];
  const markers: MarkerPoint[] = [];
  let setup: TrapSetup | null = null;

  const finishSetup = (endIndex: number, outcome: "signal" | "expired") => {
    if (!setup) return;
    const right = bars[Math.min(n - 1, endIndex)]!.time;
    const isBull = setup.direction === 1;
    boxes.push(
      makeBox(
        `trap-${setup.sweepIndex}`,
        setup.sweepTime,
        right,
        isBull ? setup.level : setup.sweepExtreme,
        isBull ? setup.sweepExtreme : setup.level,
        isBull ? GREEN_FILL : RED_FILL,
        isBull ? GREEN : RED,
        outcome === "signal" ? "Trap" : "Trap (expired)",
        { borderStyle: outcome === "signal" ? "solid" : "dotted" },
      ),
    );
    setup = null;
  };

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i]!;
    if (setup) {
      if (setup.stage === 1) {
        if (i - setup.sweepIndex > maxRejectionBars) {
          finishSetup(i, "expired");
        } else {
          const rejected = setup.direction === -1 ? bar.close < setup.level : bar.close > setup.level;
          if (rejected) {
            setup.stage = 2;
            setup.rejectionIndex = i;
            setup.trigger = setup.direction === -1 ? bar.low : bar.high;
            markers.push({
              time: bar.time,
              position: setup.direction === -1 ? "aboveBar" : "belowBar",
              shape: "circle",
              color: AMBER,
              text: "2",
              size: "tiny",
            });
          }
        }
      } else if (setup.stage === 2 && setup.rejectionIndex != null && setup.trigger != null) {
        if (i - setup.rejectionIndex > maxShiftBars) {
          finishSetup(i, "expired");
        } else {
          const triggered = setup.direction === 1 ? bar.close > setup.trigger : bar.close < setup.trigger;
          if (triggered) {
            markers.push({
              time: bar.time,
              position: setup.direction === 1 ? "belowBar" : "aboveBar",
              shape: setup.direction === 1 ? "arrowUp" : "arrowDown",
              color: setup.direction === 1 ? GREEN : RED,
              text: setup.direction === 1 ? "Trap Buy" : "Trap Sell",
              size: "tiny",
            });
            finishSetup(i, "signal");
          }
        }
      }
    }
    if (!setup && i >= lb) {
      let recentHigh = -Infinity;
      let recentLow = Infinity;
      for (let j = i - lb; j < i; j += 1) {
        recentHigh = Math.max(recentHigh, bars[j]!.high);
        recentLow = Math.min(recentLow, bars[j]!.low);
      }
      if (bar.high > recentHigh) {
        setup = {
          direction: -1,
          level: recentHigh,
          sweepIndex: i,
          sweepTime: bar.time,
          sweepExtreme: bar.high,
          stage: 1,
          rejectionIndex: null,
          trigger: null,
        };
        markers.push({ time: bar.time, position: "aboveBar", shape: "circle", color: RED, text: "1", size: "tiny" });
      } else if (bar.low < recentLow) {
        setup = {
          direction: 1,
          level: recentLow,
          sweepIndex: i,
          sweepTime: bar.time,
          sweepExtreme: bar.low,
          stage: 1,
          rejectionIndex: null,
          trigger: null,
        };
        markers.push({ time: bar.time, position: "belowBar", shape: "circle", color: GREEN, text: "1", size: "tiny" });
      }
    }
  }
  if (setup) finishSetup(n - 1, "expired");
  return { boxes: boxes.slice(-20), markers: markers.slice(-80) };
}

export const institutionalTrapDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.3-step-institutional-trap",
  "3-Step Institutional Trap (LuxAlgo)",
  "Institutional Trap",
  "price",
  true,
  [
    { key: "lookback", title: "Lookback Period", type: "int", defval: 20, min: 5, max: 100 },
    { key: "maxRejectionBars", title: "Max Bars for Rejection (Step 2)", type: "int", defval: 5, min: 1, max: 30 },
    { key: "maxShiftBars", title: "Max Bars for Shift (Step 3)", type: "int", defval: 5, min: 1, max: 30 },
  ],
  { lookback: 20, maxRejectionBars: 5, maxShiftBars: 5 },
  (bars, inputs) => {
    const result = computeInstitutionalTrap(
      bars,
      Math.max(5, Math.round(inputNumber(inputs, "lookback", 20))),
      Math.max(1, Math.round(inputNumber(inputs, "maxRejectionBars", 5))),
      Math.max(1, Math.round(inputNumber(inputs, "maxShiftBars", 5))),
    );
    const series = result.markers.length ? [markersSeries("trap-markers", "Institutional Trap", result.markers, true)] : [];
    return { series, boxes: result.boxes };
  },
);

// ── 3. Premium & Discount Dealing Range ─────────────────────────────────────

export function computePremiumDiscount(
  bars: readonly OHLCV[],
  swingLength: number,
  breakConfirmation: string,
  showQuadrants: boolean,
  showOte: boolean,
  oteShallow: number,
  oteDeep: number,
  zoneEntryMarks: boolean,
): { boxes: DrawingBox[]; lines: DrawingLine[]; markers: MarkerPoint[] } {
  const n = bars.length;
  const swing = Math.max(1, Math.round(swingLength));
  const boxes: DrawingBox[] = [];
  const lines: DrawingLine[] = [];
  const markers: MarkerPoint[] = [];
  let lastSwingHigh: { index: number; time: number; price: number } | null = null;
  let lastSwingLow: { index: number; time: number; price: number } | null = null;
  let rangeLow = 0;
  let rangeHigh = 0;
  let rangeStartTime = 0;
  let direction: 1 | -1 = 1;
  let initialized = false;
  let entryMarked = false;

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i]!;
    const p = i - swing;
    if (p >= swing) {
      let isHigh = true;
      let isLow = true;
      for (let j = p - swing; j <= p + swing; j += 1) {
        if (j === p) continue;
        if (bars[j]!.high >= bars[p]!.high) isHigh = false;
        if (bars[j]!.low <= bars[p]!.low) isLow = false;
      }
      if (isHigh) {
        lastSwingHigh = { index: p, time: bars[p]!.time, price: bars[p]!.high };
        if (lastSwingLow && lastSwingLow.index < p) {
          if (!initialized) {
            rangeLow = lastSwingLow.price;
            rangeHigh = lastSwingHigh.price;
            rangeStartTime = lastSwingLow.time;
            direction = 1;
            initialized = true;
          } else if (lastSwingHigh.price > rangeHigh) {
            rangeHigh = lastSwingHigh.price;
            if (direction === -1) {
              direction = 1;
              rangeLow = lastSwingLow.price;
              rangeStartTime = lastSwingLow.time;
              entryMarked = false;
            }
          }
        }
      }
      if (isLow) {
        lastSwingLow = { index: p, time: bars[p]!.time, price: bars[p]!.low };
        if (lastSwingHigh && lastSwingHigh.index < p) {
          if (!initialized) {
            rangeLow = lastSwingLow.price;
            rangeHigh = lastSwingHigh.price;
            rangeStartTime = lastSwingHigh.time;
            direction = -1;
            initialized = true;
          } else if (lastSwingLow.price < rangeLow) {
            rangeLow = lastSwingLow.price;
            if (direction === 1) {
              direction = -1;
              rangeHigh = lastSwingHigh.price;
              rangeStartTime = lastSwingHigh.time;
              entryMarked = false;
            }
          }
        }
      }
    }
    if (!initialized) continue;
    const breakUp = breakConfirmation === "Wick" ? bar.high > rangeHigh : bar.close > rangeHigh;
    const breakDown = breakConfirmation === "Wick" ? bar.low < rangeLow : bar.close < rangeLow;
    if (breakUp) {
      const isChoch = direction === -1;
      markers.push({
        time: bar.time,
        position: "belowBar",
        shape: "arrowUp",
        color: isChoch ? AMBER : GREEN,
        text: isChoch ? "CHoCH ↑" : "BOS ↑",
        size: "tiny",
      });
      direction = 1;
      rangeLow = lastSwingLow && lastSwingLow.index < i ? lastSwingLow.price : rangeLow;
      rangeHigh = Math.max(rangeHigh, bar.high);
      rangeStartTime = lastSwingLow && lastSwingLow.index < i ? lastSwingLow.time : rangeStartTime;
      entryMarked = false;
    } else if (breakDown) {
      const isChoch = direction === 1;
      markers.push({
        time: bar.time,
        position: "aboveBar",
        shape: "arrowDown",
        color: isChoch ? AMBER : RED,
        text: isChoch ? "CHoCH ↓" : "BOS ↓",
        size: "tiny",
      });
      direction = -1;
      rangeHigh = lastSwingHigh && lastSwingHigh.index < i ? lastSwingHigh.price : rangeHigh;
      rangeLow = Math.min(rangeLow, bar.low);
      rangeStartTime = lastSwingHigh && lastSwingHigh.index < i ? lastSwingHigh.time : rangeStartTime;
      entryMarked = false;
    }
    if (zoneEntryMarks && !entryMarked && rangeHigh > rangeLow) {
      const equilibrium = (rangeHigh + rangeLow) / 2;
      if (direction === 1 && bar.low <= equilibrium) {
        markers.push({ time: bar.time, position: "belowBar", shape: "circle", color: GREEN, text: "Discount Entry", size: "tiny" });
        entryMarked = true;
      } else if (direction === -1 && bar.high >= equilibrium) {
        markers.push({ time: bar.time, position: "aboveBar", shape: "circle", color: RED, text: "Premium Entry", size: "tiny" });
        entryMarked = true;
      }
    }
  }

  if (initialized && rangeHigh > rangeLow) {
    const lastTime = bars[n - 1]!.time;
    const range = rangeHigh - rangeLow;
    const equilibrium = (rangeHigh + rangeLow) / 2;
    const bullish = direction === 1;
    boxes.push(
      makeBox(
        "pd-range",
        rangeStartTime,
        lastTime,
        rangeHigh,
        rangeLow,
        bullish ? "rgba(34,197,94,0.06)" : "rgba(229,9,20,0.06)",
        bullish ? GREEN : RED,
        bullish ? "Bullish Dealing Range" : "Bearish Dealing Range",
        { borderStyle: "solid" },
      ),
    );
    lines.push(makeLine("pd-eq", rangeStartTime, lastTime, equilibrium, ICE, "dashed", 1));
    if (showQuadrants) {
      lines.push(makeLine("pd-q75", rangeStartTime, lastTime, rangeLow + 0.75 * range, MUTED, "dotted", 1));
      lines.push(makeLine("pd-q25", rangeStartTime, lastTime, rangeLow + 0.25 * range, MUTED, "dotted", 1));
    }
    if (showOte) {
      const shallow = clamp(oteShallow, 0.5, 0.95);
      const deep = clamp(oteDeep, shallow, 0.99);
      const oteTop = bullish ? rangeHigh - shallow * range : rangeLow + deep * range;
      const oteBottom = bullish ? rangeHigh - deep * range : rangeLow + shallow * range;
      boxes.push(
        makeBox("pd-ote", rangeStartTime, lastTime, oteTop, oteBottom, AMBER_FILL, AMBER, "OTE", { borderStyle: "dotted" }),
      );
    }
  }
  return { boxes, lines, markers: markers.slice(-80) };
}

export const premiumDiscountDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.premium-discount",
  "Premium & Discount Dealing Range (LuxAlgo)",
  "Premium/Discount",
  "price",
  true,
  [
    { key: "swingLength", title: "Swing Length", type: "int", defval: 5, min: 1, max: 50 },
    { key: "breakConfirmation", title: "Break Confirmation", type: "string", defval: "Close", options: ["Close", "Wick"] },
    { key: "showQuadrants", title: "Quadrants (25% / 75%)", type: "bool", defval: true },
    { key: "showOte", title: "OTE Band", type: "bool", defval: true },
    { key: "oteShallow", title: "OTE Shallow", type: "float", defval: 0.62, min: 0.5, max: 0.9, step: 0.01 },
    { key: "oteDeep", title: "OTE Deep", type: "float", defval: 0.79, min: 0.5, max: 0.95, step: 0.01 },
    { key: "zoneEntryMarks", title: "Zone Entry Marks", type: "bool", defval: true },
  ],
  { swingLength: 5, breakConfirmation: "Close", showQuadrants: true, showOte: true, oteShallow: 0.62, oteDeep: 0.79, zoneEntryMarks: true },
  (bars, inputs) => {
    const result = computePremiumDiscount(
      bars,
      Math.max(1, Math.round(inputNumber(inputs, "swingLength", 5))),
      inputString(inputs, "breakConfirmation", "Close"),
      inputBool(inputs, "showQuadrants", true),
      inputBool(inputs, "showOte", true),
      inputNumber(inputs, "oteShallow", 0.62),
      inputNumber(inputs, "oteDeep", 0.79),
      inputBool(inputs, "zoneEntryMarks", true),
    );
    const series = result.markers.length ? [markersSeries("pd-markers", "Structure Events", result.markers, true)] : [];
    return { series, boxes: result.boxes, lines: result.lines };
  },
);

// ── 4. EQH/EQL Liquidity Zones ──────────────────────────────────────────────

interface EqZone {
  id: number;
  type: "EQH" | "EQL";
  top: number;
  bottom: number;
  price: number;
  count: number;
  volume: number;
  left: number;
  right: number;
  swept: boolean;
  sweptIndex: number | null;
}

export function computeEqhEql(
  bars: readonly OHLCV[],
  pivotLength: number,
  equalityThresholdPct: number,
  maxActiveZones: number,
  showMidline: boolean,
  showVolume: boolean,
  deleteOnSweep: boolean,
): { boxes: DrawingBox[]; lines: DrawingLine[]; markers: MarkerPoint[] } {
  const n = bars.length;
  const pivot = Math.max(1, Math.round(pivotLength));
  const threshold = Math.max(0.001, equalityThresholdPct) / 100;
  const zones: EqZone[] = [];
  const boxes: DrawingBox[] = [];
  const lines: DrawingLine[] = [];
  const markers: MarkerPoint[] = [];
  let zoneId = 0;

  const addPivot = (type: "EQH" | "EQL", price: number, time: number, volume: number, confirmTime: number) => {
    let match: EqZone | null = null;
    for (const zone of zones) {
      if (zone.swept || zone.type !== type) continue;
      if (Math.abs(price - zone.price) / Math.max(1e-9, zone.price) <= threshold) {
        match = zone;
        break;
      }
    }
    if (match) {
      match.count += 1;
      match.volume += volume;
      match.top = Math.max(match.top, price);
      match.bottom = Math.min(match.bottom, price);
      match.price = (match.top + match.bottom) / 2;
      match.right = confirmTime;
    } else {
      zoneId += 1;
      zones.push({
        id: zoneId,
        type,
        top: price,
        bottom: price,
        price,
        count: 1,
        volume,
        left: time,
        right: confirmTime,
        swept: false,
        sweptIndex: null,
      });
    }
    const active = zones.filter((zone) => !zone.swept);
    if (active.length > maxActiveZones) {
      const oldest = active[0]!;
      const idx = zones.indexOf(oldest);
      if (idx >= 0) zones.splice(idx, 1);
    }
  };

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i]!;
    const p = i - pivot;
    if (p >= pivot) {
      let isHigh = true;
      let isLow = true;
      for (let j = p - pivot; j <= p + pivot; j += 1) {
        if (j === p) continue;
        if (bars[j]!.high >= bars[p]!.high) isHigh = false;
        if (bars[j]!.low <= bars[p]!.low) isLow = false;
      }
      if (isHigh) addPivot("EQH", bars[p]!.high, bars[p]!.time, bars[p]!.volume ?? 0, bar.time);
      if (isLow) addPivot("EQL", bars[p]!.low, bars[p]!.time, bars[p]!.volume ?? 0, bar.time);
    }
    for (const zone of [...zones]) {
      if (zone.swept) continue;
      zone.right = bar.time;
      if (zone.type === "EQH" && bar.high > zone.top) {
        zone.swept = true;
        zone.sweptIndex = i;
        markers.push({ time: bar.time, position: "aboveBar", shape: "circle", color: RED, text: "EQH Swept", size: "tiny" });
        if (deleteOnSweep) zones.splice(zones.indexOf(zone), 1);
      } else if (zone.type === "EQL" && bar.low < zone.bottom) {
        zone.swept = true;
        zone.sweptIndex = i;
        markers.push({ time: bar.time, position: "belowBar", shape: "circle", color: GREEN, text: "EQL Swept", size: "tiny" });
        if (deleteOnSweep) zones.splice(zones.indexOf(zone), 1);
      }
    }
  }

  for (const zone of zones) {
    const pad = Math.max(zone.price * 0.0005, (zone.price * threshold) / 2);
    const top = zone.top === zone.bottom ? zone.top + pad : zone.top;
    const bottom = zone.top === zone.bottom ? zone.bottom - pad : zone.bottom;
    const isEqh = zone.type === "EQH";
    const right = zone.sweptIndex != null ? bars[zone.sweptIndex]!.time : zone.right;
    boxes.push(
      makeBox(
        `eq-${zone.id}`,
        zone.left,
        right,
        top,
        bottom,
        isEqh ? RED_FILL : GREEN_FILL,
        isEqh ? RED : GREEN,
        `${zone.count}x ${zone.type}${showVolume ? ` · ${formatCompact(zone.volume)}` : ""}`,
        { borderStyle: zone.swept ? "dotted" : "solid" },
      ),
    );
    if (showMidline) {
      lines.push(makeLine(`eq-mid-${zone.id}`, zone.left, right, (top + bottom) / 2, isEqh ? RED : GREEN, "dashed", 1));
    }
  }
  return { boxes: boxes.slice(-40), lines: lines.slice(-40), markers: markers.slice(-60) };
}

export const eqhEqlDescriptor: NativeIndicatorDescriptor = makeNative(
  "lux.eqh-eql",
  "EQH/EQL Liquidity Zones (LuxAlgo)",
  "EQH/EQL",
  "price",
  true,
  [
    { key: "pivotLength", title: "Pivot Left/Right Length", type: "int", defval: 5, min: 1, max: 50 },
    { key: "equalityThresholdPct", title: "Equality Threshold (%)", type: "float", defval: 0.1, min: 0.01, max: 5, step: 0.01 },
    { key: "maxActiveZones", title: "Max Active Zones", type: "int", defval: 10, min: 1, max: 50 },
    { key: "showMidline", title: "Show Midline", type: "bool", defval: true },
    { key: "showVolume", title: "Show Volume", type: "bool", defval: false },
    { key: "deleteOnSweep", title: "Delete on Sweep", type: "bool", defval: true },
  ],
  { pivotLength: 5, equalityThresholdPct: 0.1, maxActiveZones: 10, showMidline: true, showVolume: false, deleteOnSweep: true },
  (bars, inputs) => {
    const result = computeEqhEql(
      bars,
      Math.max(1, Math.round(inputNumber(inputs, "pivotLength", 5))),
      Math.max(0.01, inputNumber(inputs, "equalityThresholdPct", 0.1)),
      Math.max(1, Math.round(inputNumber(inputs, "maxActiveZones", 10))),
      inputBool(inputs, "showMidline", true),
      inputBool(inputs, "showVolume", false),
      inputBool(inputs, "deleteOnSweep", true),
    );
    const series = result.markers.length ? [markersSeries("eq-markers", "EQH/EQL Sweeps", result.markers, true)] : [];
    return { series, boxes: result.boxes, lines: result.lines };
  },
);

export const LUX_STRUCTURE_INDICATORS: NativeIndicatorDescriptor[] = [
  liquiditySweepsDescriptor,
  institutionalTrapDescriptor,
  premiumDiscountDescriptor,
  eqhEqlDescriptor,
];

export const LUX_STRUCTURE_CATALOG = [
  { id: "lux-liquidity-sweeps", name: "Liquidity Sweeps", type: "lux.liquidity-sweeps", family: "Structure" },
  { id: "lux-institutional-trap", name: "3-Step Institutional Trap", type: "lux.3-step-institutional-trap", family: "Structure" },
  { id: "lux-premium-discount", name: "Premium & Discount Range", type: "lux.premium-discount", family: "Structure" },
  { id: "lux-eqh-eql", name: "EQH/EQL Liquidity Zones", type: "lux.eqh-eql", family: "Structure" },
];

export type { InputValue };
