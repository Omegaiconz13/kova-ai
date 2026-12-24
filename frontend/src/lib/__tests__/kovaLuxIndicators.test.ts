import { beforeAll, describe, expect, it, vi } from "vitest";
import type { OHLCV } from "@luxalgo/vela/plugin";

const captured = vi.hoisted(() => ({
  natives: [] as Array<Record<string, any>>,
}));

vi.mock("@luxalgo/vela/plugin", () => ({
  defineHeatmap: () => () => {},
  registerChartType: () => {},
  registerNativeIndicator: (def: Record<string, any>) => {
    captured.natives.push(def);
  },
  registerRendererLayer: () => {},
}));

import {
  LUX_INDICATOR_CATALOG,
  LUX_INDICATOR_FAMILIES,
  LUX_INDICATORS,
  computeAbandonedBaby,
  computeAbsorption,
  computeAnchoredVwap,
  computeAverageDailyRange,
  computeCenterOfGravity,
  computeCorrelationTrend,
  computeEightAmRange,
  computeElasticVwma,
  computeEqhEql,
  computeFrama,
  computeGannHiLo,
  computeHalftrend,
  computeInstitutionalTrap,
  computeInternalCandleStrength,
  computeInverseFisher,
  computeLiquiditySweeps,
  computeMacdV,
  computeNrPatterns,
  computeOpeningRange,
  computePolynomialRegressionBand,
  computePredictiveRanges,
  computePremiumDiscount,
  computePrettyGood,
  computePreviousHighsLows,
  computeQqeWeighted,
  computeRangeBreakoutSignals,
  computeRmi,
  computeSuperSmoother,
  computeT3,
  computeTrendMagic,
  computeUltimateRsi,
  computeVcp,
  computeVolumeAdjustedMa,
  computeWaveTrend,
  computeZeroLagMacd,
} from "@/lib/kovaLuxIndicators";
import { atr, correlation, ema, linReg, polyFit, rma, sma, stdev, trueRange, wma } from "@/lib/kovaLuxMath";
import { registerKovaExtensions } from "@/lib/velaKovaExtensions";

function bar(time: number, open: number, high: number, low: number, close: number, volume = 100): OHLCV {
  return { time, open, high, low, close, volume };
}

function trendBars(count: number, start = 100, step = 1, volume = 100): OHLCV[] {
  const bars: OHLCV[] = [];
  for (let i = 0; i < count; i += 1) {
    const price = start + i * step;
    bars.push(bar(1_700_000_000_000 + i * 60_000, price, price + 0.8, price - 0.8, price + 0.4, volume));
  }
  return bars;
}

function flatBars(count: number, price = 100, volume = 100): OHLCV[] {
  return Array.from({ length: count }, (_, i) => bar(1_700_000_000_000 + i * 60_000, price, price + 0.5, price - 0.5, price, volume));
}

function runDescriptor(def: Record<string, any>, bars: OHLCV[], inputs: Record<string, unknown> = {}) {
  const instance = def.create();
  const emits: Array<Record<string, any>> = [];
  const ctx = {
    id: "test",
    symbol: "BTCUSDT",
    timeframe: "60",
    live: false,
    bars: () => bars,
    data: { symbolInfo: async () => undefined },
    emit: (out: Record<string, any>) => emits.push(out),
    pushData: () => {},
    setStatus: () => {},
  };
  instance.start(ctx, { ...def.defaultInputs(), ...inputs });
  return { instance, emits, output: () => emits[emits.length - 1] ?? { series: [] } };
}

function seriesValues(output: Record<string, any>, id: string): Array<number | null> {
  const series = (output.series as Array<Record<string, any>>).find((item) => item.id === id);
  if (!series) throw new Error(`missing series ${id}`);
  return series.points.map((point: Record<string, any>) => point.value);
}

function finiteValues(values: Array<number | null>): number[] {
  return values.filter((value): value is number => value != null && Number.isFinite(value));
}

describe("LuxAlgo indicator pack registration", () => {
  beforeAll(() => {
    registerKovaExtensions();
  });

  it("registers 38 unique LuxAlgo natives alongside the Kova extensions", () => {
    expect(LUX_INDICATORS).toHaveLength(38);
    expect(LUX_INDICATOR_CATALOG).toHaveLength(38);
    const types = new Set(LUX_INDICATORS.map((item) => item.type));
    expect(types.size).toBe(38);
    for (const entry of LUX_INDICATOR_CATALOG) {
      expect(types.has(entry.type)).toBe(true);
      expect(LUX_INDICATOR_FAMILIES).toContain(entry.family);
    }
    const registered = new Set(captured.natives.map((def) => def.type));
    for (const type of types) expect(registered.has(type)).toBe(true);
  });

  it("every descriptor exposes a schema, defaults and a working factory", () => {
    for (const def of LUX_INDICATORS) {
      expect(def.title.length).toBeGreaterThan(0);
      expect(def.inputsSchema().length).toBeGreaterThan(0);
      const defaults = def.defaultInputs();
      for (const input of def.inputsSchema()) {
        expect(defaults).toHaveProperty(input.key);
      }
      expect(typeof def.create).toBe("function");
    }
  });

  it("emits finite series values for every indicator on a 160-bar series", () => {
    const bars = trendBars(160, 100, 0.5);
    for (const def of LUX_INDICATORS) {
      const { output } = runDescriptor(def, bars);
      for (const series of output.series ?? []) {
        if (series.kind === "markers") continue;
        for (const point of series.points ?? []) {
          if (point.value != null) expect(Number.isFinite(point.value)).toBe(true);
        }
      }
    }
  });

  it("does not look ahead: truncated history matches the full-history prefix", () => {
    const bars = trendBars(140, 100, 0.4);
    const cut = 90;
    for (const def of LUX_INDICATORS) {
      if (def.type === "lux.anchored-vwap") continue;
      const full = runDescriptor(def, bars).output();
      const prefix = runDescriptor(def, bars.slice(0, cut)).output();
      for (const series of prefix.series ?? []) {
        if (series.kind === "markers") continue;
        const fullSeries = (full.series ?? []).find((item: Record<string, any>) => item.id === series.id);
        if (!fullSeries) continue;
        for (let i = 0; i < cut; i += 1) {
          const a = series.points[i]?.value ?? null;
          const b = fullSeries.points[i]?.value ?? null;
          if (a == null && b == null) continue;
          expect(a, `${def.type} ${series.id} bar ${i}`).toBeCloseTo(b as number, 8);
        }
      }
    }
  });
});

describe("shared math helpers", () => {
  it("sma, ema, rma, wma and stdev match reference values", () => {
    const values = [1, 2, 3, 4, 5];
    expect(sma(values, 3)).toEqual([null, null, 2, 3, 4]);
    expect(ema(values, 3)[4]).toBeCloseTo(4.0625, 10);
    const rmaValues = rma(values, 3);
    expect(rmaValues[0]).toBeNull();
    expect(rmaValues[1]).toBeNull();
    expect(rmaValues[2]).toBeCloseTo(2, 10);
    expect(rmaValues[3]).toBeCloseTo(8 / 3, 10);
    expect(rmaValues[4]).toBeCloseTo(31 / 9, 10);
    expect(wma(values, 3)[2]).toBeCloseTo((1 * 1 + 2 * 2 + 3 * 3) / 6, 10);
    expect(stdev([2, 4, 4, 4, 5, 5, 7, 9], 8)[7]).toBeCloseTo(2, 10);
  });

  it("trueRange and atr handle gaps and flat bars", () => {
    const bars = [bar(1, 10, 11, 9, 10), bar(2, 10, 13, 10, 12), bar(3, 12, 12, 11, 11)];
    expect(trueRange(bars)).toEqual([2, 3, 1]);
    expect(atr(bars, 2)[2]).toBeCloseTo(1.75, 10);
  });

  it("linReg, polyFit and correlation match least-squares references", () => {
    const linear = [1, 2, 3, 4, 5, 6];
    const reg = linReg(linear, 4);
    expect(reg.value[5]).toBeCloseTo(6, 10);
    expect(reg.slope[5]).toBeCloseTo(1, 10);
    expect(reg.r2[5]).toBeCloseTo(1, 10);
    expect(reg.stdErr[5]).toBeCloseTo(0, 10);
    const fit = polyFit(linear, 2);
    expect(fit).not.toBeNull();
    expect(fit!.predict(5)).toBeCloseTo(6, 8);
    expect(fit!.residualStd).toBeCloseTo(0, 8);
    expect(correlation(linear)).toBeCloseTo(1, 10);
    expect(correlation([6, 5, 4, 3, 2, 1])).toBeCloseTo(-1, 10);
    expect(correlation([3, 3, 3, 3])).toBe(0);
  });
});

describe("trend indicators", () => {
  it("T3 reduces to the triple EMA cascade at volume factor 0 and preserves constants", () => {
    const flat = flatBars(30).map((item) => item.close);
    expect(computeT3(flat, 5, 0.7).every((value) => Math.abs((value ?? 0) - 100) < 1e-9)).toBe(true);
    const values = trendBars(30, 100, 1).map((item) => item.close);
    const e1 = ema(values, 5).map((value) => value ?? 0);
    const e2 = ema(e1, 5).map((value) => value ?? 0);
    const e3 = ema(e2, 5).map((value) => value ?? 0);
    const t3 = computeT3(values, 5, 0);
    for (let i = 0; i < values.length; i += 1) expect(t3[i]).toBeCloseTo(e3[i]!, 8);
  });

  it("SuperSmoother preserves a constant and stays finite for 2 and 3 poles", () => {
    const flat = flatBars(40).map((item) => item.close);
    for (const poles of [2, 3]) {
      const values = computeSuperSmoother(flat, 10, poles);
      expect(values.every((value) => Math.abs(value - 100) < 1e-6)).toBe(true);
    }
    const rising = trendBars(40, 100, 1).map((item) => item.close);
    expect(finiteValues(computeSuperSmoother(rising, 10, 2)).length).toBe(40);
    expect(finiteValues(computeSuperSmoother(rising, 10, 3)).length).toBe(40);
  });

  it("FRAMA holds a constant and turns bullish on a steady rise", () => {
    const flat = flatBars(40).map((item) => item.close);
    const flatResult = computeFrama(flatBars(40), "close", 16, 0.05, 14);
    expect(flatResult.values.slice(15).every((value) => value != null && Math.abs(value - 100) < 1e-6)).toBe(true);
    const rising = computeFrama(trendBars(60, 100, 1), "close", 16, 0.05, 14);
    expect(rising.regime[rising.regime.length - 1]).toBe(1);
    expect(flatResult.regime[flatResult.regime.length - 1]).toBe(0);
  });

  it("Gann HiLo flips on closes through the previous averages", () => {
    const bars = [
      bar(1, 9, 10, 8, 9),
      bar(2, 10, 11, 9, 10),
      bar(3, 8, 10, 6, 7),
      bar(4, 10, 12, 10, 11),
    ];
    const result = computeGannHiLo(bars, 1, "SMA");
    expect(result.up[0]).toBe(8);
    expect(result.up[1]).toBe(9);
    expect(result.down[2]).toBe(10);
    expect(result.up[3]).toBe(10);
    expect(result.markers.map((marker) => marker.text)).toEqual(["Sell", "Buy"]);
  });

  it("Trend Magic ratchets below price while CCI is positive and flips above when negative", () => {
    const rising = trendBars(40, 100, 1);
    const upResult = computeTrendMagic(rising, 20, "hlc3", 5, 1);
    const lastUp = upResult.up[upResult.up.length - 1];
    expect(lastUp).not.toBeNull();
    expect(lastUp!).toBeLessThan(rising[rising.length - 1]!.close);
    const falling = trendBars(40, 140, -1);
    const downResult = computeTrendMagic(falling, 20, "hlc3", 5, 1);
    const lastDown = downResult.down[downResult.down.length - 1];
    expect(lastDown).not.toBeNull();
    expect(lastDown!).toBeGreaterThan(falling[falling.length - 1]!.close);
  });

  it("Halftrend produces a continuous trail and flip markers on a reversal", () => {
    const up = trendBars(40, 100, 1);
    const down = Array.from({ length: 40 }, (_, i) => {
      const price = 140 - i;
      return bar(1_700_000_000_000 + (40 + i) * 60_000, price, price + 0.8, price - 0.8, price - 0.4);
    });
    const bars = [...up, ...down];
    const result = computeHalftrend(bars, 2, 2, 100);
    expect(finiteValues(result.ht).length).toBeGreaterThan(10);
    expect(result.markers.length).toBeGreaterThan(0);
  });

  it("Polynomial Regression Band fits a linear series exactly", () => {
    const values = Array.from({ length: 40 }, (_, i) => 100 + i);
    const result = computePolynomialRegressionBand(values, 20, 2, 2);
    expect(result.fit[39]).toBeCloseTo(139, 6);
    expect(result.upper[39]).toBeCloseTo(139, 6);
    expect(result.lower[39]).toBeCloseTo(139, 6);
  });
});

describe("momentum indicators", () => {
  it("Wave Trend is zero on a flat series", () => {
    const { wt1, wt2 } = computeWaveTrend(flatBars(40), "hlc3", 10, 21, 4);
    expect(wt1.every((value) => Math.abs(value) < 1e-9)).toBe(true);
    expect(wt2.every((value) => Math.abs(value ?? 0) < 1e-9)).toBe(true);
  });

  it("Ultimate RSI reaches 100 on a steady rise, 0 on a steady fall and 50 on flat data", () => {
    const rising = computeUltimateRsi(trendBars(40, 100, 1), "close", 14, "RMA", 14, "SMA");
    expect(rising.ursi[39]).toBeCloseTo(100, 6);
    const falling = computeUltimateRsi(trendBars(40, 140, -1), "close", 14, "RMA", 14, "SMA");
    expect(falling.ursi[39]).toBeCloseTo(0, 6);
    const flat = computeUltimateRsi(flatBars(40), "close", 14, "RMA", 14, "SMA");
    expect(flat.ursi[39]).toBeCloseTo(50, 6);
  });

  it("Relative Momentum Index matches the 100/0/50 extremes", () => {
    expect(computeRmi(trendBars(40, 100, 1), "close", 5, 14)[39]).toBeCloseTo(100, 6);
    expect(computeRmi(trendBars(40, 140, -1), "close", 5, 14)[39]).toBeCloseTo(0, 6);
    expect(computeRmi(flatBars(40), "close", 5, 14)[39]).toBeCloseTo(50, 6);
  });

  it("QQE Weighted Oscillator stays finite and tracks a steady rise above 50", () => {
    const result = computeQqeWeighted(trendBars(80, 100, 1), "close", 14, 4.236, 5, 2);
    const lastRsi = result.rsi[79];
    const lastTs = result.ts[79];
    expect(lastRsi).not.toBeNull();
    expect(lastTs).not.toBeNull();
    expect(lastRsi!).toBeGreaterThan(50);
    expect(Number.isFinite(lastTs!)).toBe(true);
  });

  it("Center of Gravity centers flat prices at zero and matches the weighted centroid", () => {
    const flat = computeCenterOfGravity(flatBars(20), "hl2", 10, true);
    expect(flat.cg[19]).toBeCloseTo(0, 10);
    const bars = [bar(1, 1, 1, 1, 1), bar(2, 2, 2, 2, 2), bar(3, 3, 3, 3, 3)];
    const result = computeCenterOfGravity(bars, "hl2", 3, true);
    expect(result.cg[2]).toBeCloseTo(1 / 3, 10);
    expect(result.trigger[2]).toBeNull();
  });

  it("Inverse Fisher Transform saturates toward +1 on a rise and -1 on a fall", () => {
    const rising = computeInverseFisher(trendBars(60, 100, 1), "RSI", "close", 5, 3, 0.1, 9);
    const falling = computeInverseFisher(trendBars(60, 160, -1), "RSI", "close", 5, 3, 0.1, 9);
    expect(rising[59]!).toBeGreaterThan(0.9);
    expect(falling[59]!).toBeLessThan(-0.9);
    for (const value of [...rising, ...falling]) {
      if (value != null) expect(Math.abs(value)).toBeLessThanOrEqual(1);
    }
  });

  it("Zero-lag MACD and MACD-V are zero on flat data and positive on a rise", () => {
    const flat = computeZeroLagMacd(flatBars(60), "close", 12, 26, 9, true);
    expect(flat.macd[59]).toBeCloseTo(0, 8);
    const rising = computeZeroLagMacd(trendBars(60, 100, 1), "close", 12, 26, 9, true);
    expect(rising.macd[59]).toBeGreaterThan(0);
    const macdvFlat = computeMacdV(flatBars(60), "close", 12, 26, 26, 9);
    expect(macdvFlat.macdv[59]).toBeCloseTo(0, 8);
    const macdvRise = computeMacdV(trendBars(60, 100, 1), "close", 12, 26, 26, 9);
    expect(macdvRise.macdv[59]!).toBeGreaterThan(0);
  });

  it("Pretty Good Oscillator is zero on flat data and positive on a rise", () => {
    expect(computePrettyGood(flatBars(120), "close", 89, "EMA")[119]).toBeCloseTo(0, 8);
    expect(computePrettyGood(trendBars(120, 100, 1), "close", 89, "EMA")[119]!).toBeGreaterThan(0);
  });
});

describe("volatility indicators", () => {
  it("Predictive Ranges keeps flat prices centered and steps by ATR * factor", () => {
    const flat = computePredictiveRanges(flatBars(30), "close", 10, 6);
    expect(flat.avg[29]).toBeCloseTo(100, 8);
    expect(flat.r1[29]).toBeCloseTo(100, 8);
    const bars = flatBars(30);
    bars[29] = bar(bars[29]!.time, 100, 101, 99, 100);
    const result = computePredictiveRanges(bars, "close", 10, 6);
    expect(result.avg[29]).toBeCloseTo(100, 8);
  });

  it("Average Daily Range projects the prior day's range from today's open", () => {
    const day1 = [
      bar(Date.UTC(2026, 0, 5, 0, 0), 100, 110, 90, 105),
      bar(Date.UTC(2026, 0, 5, 1, 0), 105, 108, 95, 100),
    ];
    const day2 = [
      bar(Date.UTC(2026, 0, 6, 0, 0), 100, 102, 99, 101),
      bar(Date.UTC(2026, 0, 6, 1, 0), 101, 103, 98, 102),
    ];
    const result = computeAverageDailyRange([...day1, ...day2], 1, "Daily");
    expect(result.high[2]).toBeCloseTo(120, 8);
    expect(result.low[2]).toBeCloseTo(80, 8);
    expect(result.mid[2]).toBeCloseTo(100, 8);
  });

  it("NR4/NR7 boxes a narrow bar and flags a close beyond its range", () => {
    const bars = [
      bar(1, 100, 105, 95, 100),
      bar(2, 100, 104, 96, 100),
      bar(3, 100, 103, 97, 100),
      bar(4, 100, 101, 99, 100),
      bar(5, 100, 103, 99, 102.5),
    ];
    const result = computeNrPatterns(bars, "NR4", 10);
    expect(result.boxes.some((box) => box.text === "NR4")).toBe(true);
    expect(result.markers.some((marker) => marker.text?.includes("Breakout ↑"))).toBe(true);
  });

  it("VCP detects tightening contractions and a breakout", () => {
    const bars = [
      bar(1, 10, 10, 9, 9.5),
      bar(2, 11, 12, 11, 11.5),
      bar(3, 10, 11, 9, 9.5),
      bar(4, 10.5, 11.5, 10.5, 11),
      bar(5, 10.8, 11, 10.4, 10.6),
      bar(6, 10.8, 11.2, 10.6, 11),
      bar(7, 11.5, 12.5, 11.5, 12.4),
    ];
    const result = computeVcp(bars, 1, 2, 3, 0.75, false, 200, 252, 25, 30, false, 50, 1.5);
    expect(result.boxes.length).toBeGreaterThanOrEqual(2);
    expect(result.markers.some((marker) => marker.text === "VCP Breakout")).toBe(true);
  });
});

describe("volume indicators", () => {
  it("Anchored VWAP matches the volume-weighted average and bands", () => {
    const bars = [bar(1, 10, 10, 10, 10, 1), bar(2, 20, 20, 20, 20, 2), bar(3, 30, 30, 30, 30, 3)];
    const result = computeAnchoredVwap(bars, "close", 3, 2);
    expect(result.vwap[2]).toBeCloseTo(140 / 6, 10);
    expect(result.upper[2]).toBeGreaterThanOrEqual(result.vwap[2]!);
    expect(result.lower[2]).toBeLessThanOrEqual(result.vwap[2]!);
  });

  it("Elastic VWMA weights each bar by its share of the volume budget", () => {
    const bars = [bar(1, 100, 100, 100, 100, 100), bar(2, 110, 110, 110, 110, 100), bar(3, 120, 120, 120, 120, 100)];
    const result = computeElasticVwma(bars, "close", 2, 1, 4);
    expect(result.fast[1]).toBeCloseTo(105, 10);
    expect(result.fast[2]).toBeCloseTo(112.5, 10);
  });

  it("Volume-adjusted MA spends a fixed volume budget walking backwards", () => {
    const bars = [bar(1, 10, 10, 10, 10, 100), bar(2, 20, 20, 20, 20, 100), bar(3, 30, 30, 30, 30, 100)];
    const result = computeVolumeAdjustedMa(bars, "close", 2, 0.67, "All Bars", 100, 500);
    const expected = (30 * 100 + 20 * 34) / 134;
    expect(result[2]).toBeCloseTo(expected, 8);
  });

  it("Absorption flags a swing low after three heavy-volume narrow tests", () => {
    const bars: OHLCV[] = [];
    for (let i = 0; i < 8; i += 1) bars.push(bar(i + 1, 9.5, 10, 9, 9.5, 100));
    bars.push(bar(9, 9, 10, 8, 9, 100));
    bars.push(bar(10, 9, 10, 9, 9.5, 100));
    bars.push(bar(11, 9.5, 10, 8.1, 9.6, 300));
    bars.push(bar(12, 9.5, 10, 8.1, 9.6, 300));
    bars.push(bar(13, 9.5, 10, 8.1, 9.6, 300));
    bars.push(bar(14, 9.6, 10.5, 9.5, 10.4, 100));
    const result = computeAbsorption(bars, {
      support: true,
      resistance: false,
      swingLength: 1,
      requiredTests: 3,
      avgLength: 10,
      elevatedVolume: 1.5,
      narrowSpread: 0.75,
      closeOffExtreme: 50,
      zoneWidth: 0.25,
      atrLength: 5,
      breakMargin: 0.5,
      departureDistance: 3,
      zoneTimeout: 500,
      testMarkers: true,
      resolvedZonesKept: 8,
    });
    expect(result.boxes.some((box) => box.text?.includes("Support ×3"))).toBe(true);
    expect(result.markers.some((marker) => marker.text?.startsWith("Absorb"))).toBe(true);
  });
});

describe("session indicators", () => {
  it("Opening Range boxes the first 30 minutes and flags a breakout", () => {
    const base = Date.UTC(2026, 0, 5, 0, 0);
    const bars = [
      bar(base, 100, 102, 99, 101),
      bar(base + 15 * 60_000, 101, 103, 100, 102),
      bar(base + 30 * 60_000, 102, 104, 101, 103),
      bar(base + 45 * 60_000, 103, 105, 102, 104.5),
    ];
    const result = computeOpeningRange(bars, 30, 50, 3, true, false, 20);
    expect(result.boxes.some((box) => box.text === "ORH")).toBe(true);
    expect(result.markers.some((marker) => marker.text === "ORB Up")).toBe(true);
  });

  it("Previous Highs & Lows labels the prior day's high and low", () => {
    const bars = [
      bar(Date.UTC(2026, 0, 5, 0, 0), 100, 110, 90, 105),
      bar(Date.UTC(2026, 0, 5, 1, 0), 105, 108, 95, 100),
      bar(Date.UTC(2026, 0, 6, 0, 0), 100, 102, 99, 101),
    ];
    const boxes = computePreviousHighsLows(bars, "Day", 1, false);
    expect(boxes.some((box) => box.text === "H1")).toBe(true);
    expect(boxes.some((box) => box.text === "L1")).toBe(true);
    expect(boxes.some((box) => box.text === "H0")).toBe(true);
  });

  it("8AM 1H Range marks the 08:00-09:00 New York range and its break", () => {
    const base = Date.UTC(2026, 0, 5, 13, 0);
    const bars = [
      bar(base, 100, 102, 99, 101),
      bar(base + 30 * 60_000, 101, 103, 100, 102),
      bar(base + 90 * 60_000, 102, 104, 101, 103.5),
    ];
    const result = computeEightAmRange(bars, "America/New_York", "0800-0900", true, true, 5, 20);
    expect(result.boxes.some((box) => box.text === "8AM High")).toBe(true);
    expect(result.markers.some((marker) => marker.text === "High Break")).toBe(true);
  });
});

describe("pattern indicators", () => {
  it("Abandoned Baby detects a bullish three-candle reversal with gaps", () => {
    const bars: OHLCV[] = [];
    for (let i = 0; i < 9; i += 1) {
      const price = 100 - i;
      bars.push(bar(i + 1, price, price + 0.5, price - 0.5, price - 0.2));
    }
    bars.push(bar(10, 92, 92.5, 88, 88.5));
    bars.push(bar(11, 87.5, 87.8, 87.2, 87.52));
    bars.push(bar(12, 88.2, 90.5, 88.1, 90.2));
    const result = computeAbandonedBaby(bars, {
      gapRule: "Strict",
      dojiBodyPct: 10,
      bodyAvgLength: 10,
      firstBodyMult: 1,
      thirdPenetration: 30,
      requirePriorTrend: true,
      trendEmaLength: 10,
    });
    expect(result.markers.some((marker) => marker.text === "Bullish Abandoned Baby")).toBe(true);
    expect(result.boxes.length).toBeGreaterThanOrEqual(2);
  });

  it("Internal Candle Strength emits scored row boxes", () => {
    const boxes = computeInternalCandleStrength(trendBars(10, 100, 1), true, 0, 10, 8);
    expect(boxes.length).toBeGreaterThan(0);
    expect(boxes.every((box) => typeof box.bgColor === "string")).toBe(true);
  });

  it("Range Breakout Signals hides ranging bodies and flags a breakout", () => {
    const bars = [
      bar(1, 10, 11, 9, 10.1),
      bar(2, 10, 12, 9.9, 11.9),
      bar(3, 11.9, 12.5, 11.5, 12.2),
    ];
    const result = computeRangeBreakoutSignals(bars, "Trend Following", true, 0.5);
    expect(result.boxes.some((box) => box.id.startsWith("rbs-t-1"))).toBe(true);
    expect(result.boxes.some((box) => box.id.startsWith("rbs-h-0"))).toBe(true);
    expect(result.markers.some((marker) => marker.text === "Breakout ↑")).toBe(true);
  });
});

describe("market structure indicators", () => {
  it("Liquidity Sweeps flags a wick through a confirmed swing high", () => {
    const bars = [
      bar(1, 9.5, 10, 9, 9.5),
      bar(2, 10.5, 11, 10, 10.5),
      bar(3, 11.5, 12, 11, 11.5),
      bar(4, 10.5, 11, 10, 10.5),
      bar(5, 9.5, 10, 9, 9.5),
      bar(6, 11.5, 12.5, 11, 11.5),
    ];
    const result = computeLiquiditySweeps(bars, 2, "Wicks + Outbreaks & Retest", true, 10);
    expect(result.markers.some((marker) => marker.text === "Wick Sweep ↓")).toBe(true);
    expect(result.boxes.length).toBeGreaterThan(0);
  });

  it("3-Step Institutional Trap fires after sweep, rejection and trigger break", () => {
    const bars = [
      bar(1, 10, 11, 9, 10),
      bar(2, 10, 12, 9.5, 11),
      bar(3, 11, 11.5, 10, 10.5),
      bar(4, 10.5, 12.5, 10.5, 11.5),
      bar(5, 11.5, 11.8, 10.8, 11.2),
      bar(6, 11.2, 11.4, 10.2, 10.4),
    ];
    const result = computeInstitutionalTrap(bars, 3, 2, 2);
    expect(result.markers.some((marker) => marker.text === "Trap Sell")).toBe(true);
  });

  it("Premium & Discount builds a dealing range with OTE and BOS", () => {
    const bars = [
      bar(1, 8.5, 9, 8, 8.5),
      bar(2, 8.5, 10, 7, 9),
      bar(3, 9, 11, 8, 10),
      bar(4, 10, 12, 9, 11),
      bar(5, 11, 11.5, 9, 10),
      bar(6, 11, 13, 10.5, 12.5),
    ];
    const result = computePremiumDiscount(bars, 1, "Close", true, true, 0.62, 0.79, true);
    expect(result.boxes.some((box) => box.text === "Bullish Dealing Range")).toBe(true);
    expect(result.boxes.some((box) => box.text === "OTE")).toBe(true);
    expect(result.markers.some((marker) => marker.text === "BOS ↑")).toBe(true);
  });

  it("EQH/EQL merges equal pivot highs into a 2x zone", () => {
    const bars = [
      bar(1, 9, 10, 8, 9),
      bar(2, 11, 12, 10, 11),
      bar(3, 9, 10, 8, 9),
      bar(4, 9, 10, 8, 9),
      bar(5, 11, 12, 10, 11),
      bar(6, 9, 10, 8, 9),
    ];
    const result = computeEqhEql(bars, 1, 0.5, 10, true, false, true);
    expect(result.boxes.some((box) => box.text?.includes("2x EQH"))).toBe(true);
  });
});

describe("statistics indicators", () => {
  it("Correlation Trend Indicator returns +1/-1/0 for linear, falling and flat windows", () => {
    expect(computeCorrelationTrend(trendBars(30, 100, 1), "close", 20)[29]).toBeCloseTo(1, 8);
    expect(computeCorrelationTrend(trendBars(30, 130, -1), "close", 20)[29]).toBeCloseTo(-1, 8);
    expect(computeCorrelationTrend(flatBars(30), "close", 20)[29]).toBeCloseTo(0, 8);
  });
});
