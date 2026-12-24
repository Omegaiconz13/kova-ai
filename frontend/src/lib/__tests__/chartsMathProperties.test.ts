import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { OHLCV, SidePanelHeader, WidgetContext } from "@luxalgo/vela/plugin";

const captured = vi.hoisted(() => ({
  chartTypes: [] as Array<Record<string, any>>,
  renderers: [] as Array<Record<string, any>>,
  natives: [] as Array<Record<string, any>>,
  heatmaps: [] as Array<Record<string, any>>,
}));

vi.mock("@luxalgo/vela/plugin", () => ({
  defineHeatmap: (def: Record<string, any>) => {
    captured.heatmaps.push(def);
    return () => {};
  },
  registerChartType: (def: Record<string, any>) => {
    captured.chartTypes.push(def);
  },
  registerNativeIndicator: (def: Record<string, any>) => {
    captured.natives.push(def);
  },
  registerRendererLayer: (def: Record<string, any>) => {
    captured.renderers.push(def);
  },
}));

import {
  computeRenko,
  ema as extEma,
  liquidationColumns,
  niceStep,
  registerKovaExtensions,
  rsiSeries,
  sessionDayKey,
  sma,
} from "@/lib/velaKovaExtensions";
import {
  DEFAULT_WATCHLIST,
  JOURNAL_EVENT,
  KOVA_MARKET_EVENT,
  PAPER_EVENT,
  PAPER_KEY,
  QUOTE_MAX_AGE_MS,
  WATCHLIST_KEY,
  bareSymbol,
  binanceSymbol,
  computePaperStats,
  ema as marketEma,
  fallbackQuote,
  fallbackSpark,
  fetchCloses,
  formatCompact,
  formatPct,
  formatPrice,
  getCachedQuote,
  isCryptoSymbol,
  loadPaperAccount,
  loadQuote,
  loadQuotes,
  lsePayloadToQuote,
  placePaperOrder,
  readWatchlist,
  resetPaperAccount,
  rsi as marketRsi,
  savePaperAccount,
  seedQuoteCache,
  signedMoney,
  sourceLabelFor,
  symbolMeta,
  timeAgo,
  writeWatchlist,
  type Quote,
} from "@/lib/velaKovaMarket";
import { cryptoIconUrl, lseIconUrl, symbolIconUrl } from "@/lib/velaKovaIcons";
import { dailyCloseCountdown, mountWatchlist } from "@/lib/kovaRailWatchlist";
import {
  RIGHT_PANEL_TO_VELA,
  VELA_TO_RIGHT_PANEL,
  getActiveRightPanel,
  resetActiveRightPanel,
  syncActiveRightPanelFromVela,
} from "@/lib/velaKova";
import { mountOrderBook } from "@/lib/kovaRailOrderBook";
import { mountNews } from "@/lib/kovaRailNews";
import { mountCalendar } from "@/lib/kovaRailCalendar";

type AnyRecord = Record<string, any>;

const natives = new Map<string, AnyRecord>();
const heatmaps = new Map<string, AnyRecord>();
const renderers = new Map<string, AnyRecord>();
const activeSources: Array<{ stop?: () => void }> = [];

beforeAll(() => {
  registerKovaExtensions();
  for (const def of captured.natives) natives.set(def.type, def);
  for (const def of captured.heatmaps) heatmaps.set(def.type, def);
  for (const def of captured.renderers) renderers.set(def.id, def);
});

function bar(time: number, open: number, high: number, low: number, close: number, volume = 100): OHLCV {
  return { time, open, high, low, close, volume };
}

function runNative(type: string, bars: OHLCV[], inputs: Record<string, unknown> = {}) {
  const def = natives.get(type);
  if (!def) throw new Error(`missing native ${type}`);
  const instance = def.create();
  const emits: AnyRecord[] = [];
  const ctx = {
    id: "test",
    symbol: "BTCUSDT",
    timeframe: "60",
    live: false,
    bars: () => bars,
    data: { symbolInfo: async () => undefined },
    emit: (out: AnyRecord) => {
      emits.push(out);
    },
    pushData: () => {},
    setStatus: () => {},
  };
  instance.start(ctx, { ...def.defaultInputs(), ...inputs });
  return { def, instance, ctx, emits, output: () => emits[emits.length - 1] };
}

function seriesValues(output: AnyRecord, id: string): Array<number | null> {
  const series = (output.series as AnyRecord[]).find((item) => item.id === id);
  if (!series) throw new Error(`missing series ${id}`);
  return series.points.map((point: AnyRecord) => point.value);
}

function markersOf(output: AnyRecord): AnyRecord[] {
  const series = (output.series as AnyRecord[]).find((item) => item.kind === "markers");
  return series?.markers ?? [];
}

function heatmapDefaults(def: AnyRecord): Record<string, unknown> {
  const inputs = (def.inputs ?? []) as Array<{ key: string; defval: unknown }>;
  return Object.fromEntries(inputs.map((input) => [input.key, input.defval]));
}

function makeGrid() {
  return {
    setRows: vi.fn(),
    set: vi.fn(),
    add: vi.fn(),
    clear: vi.fn(),
  };
}

function runHeatmap(type: string, overrides: AnyRecord = {}) {
  const def = heatmaps.get(type);
  if (!def) throw new Error(`missing heatmap ${type}`);
  const grid = overrides.grid ?? makeGrid();
  const ctx: AnyRecord = {
    id: "heatmap",
    symbol: "BTCUSDT",
    timeframe: "60",
    live: true,
    grid,
    inputs: { ...heatmapDefaults(def), ...(overrides.inputs ?? {}) },
    bars: () => [],
    data: {},
    emit: vi.fn(),
    setStatus: vi.fn(),
    ...overrides,
  };
  const source = def.source(ctx);
  activeSources.push(source);
  return { def, ctx, grid, source };
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  for (const source of activeSources.splice(0)) source.stop?.();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("extension registration", () => {
  it("registers chart types, renderer layers, native indicators and heatmaps once", () => {
    expect(captured.chartTypes.map((def) => def.id)).toEqual(["hollow", "renko"]);
    expect(captured.renderers.map((def) => def.id)).toEqual(["hollow", "renko"]);
    expect([...natives.keys()].sort()).toEqual(
      [
        "amo",
        "bigtrades",
        "candlestick-patterns",
        "cvd",
        "kdj",
        "linear-regression-channel",
        "micro",
        "obi",
        "rsi-divergence",
        "smc",
        "spcvd",
        "svwap",
        "volz",
        "lux.halftrend",
        "lux.gann-hilo",
        "lux.trend-magic",
        "lux.frama",
        "lux.t3",
        "lux.coral-trend",
        "lux.supersmoother",
        "lux.polynomial-regression-band",
        "lux.wave-trend",
        "lux.ultimate-rsi",
        "lux.rsi-2",
        "lux.relative-momentum-index",
        "lux.qqe-weighted",
        "lux.center-of-gravity",
        "lux.inverse-fisher",
        "lux.zero-lag-macd",
        "lux.macd-v",
        "lux.traders-dynamic-index",
        "lux.pretty-good-oscillator",
        "lux.predictive-ranges",
        "lux.average-daily-range",
        "lux.nr4-nr7",
        "lux.volatility-contraction",
        "lux.anchored-vwap",
        "lux.elastic-vwma",
        "lux.volume-adjusted-ma",
        "lux.absorption",
        "lux.opening-range-breakout",
        "lux.previous-highs-lows",
        "lux.8am-range",
        "lux.abandoned-baby",
        "lux.internal-candle-strength",
        "lux.range-breakout-signals",
        "lux.liquidity-sweeps",
        "lux.3-step-institutional-trap",
        "lux.premium-discount",
        "lux.eqh-eql",
        "lux.correlation-trend",
      ].sort(),
    );
    expect([...heatmaps.keys()].sort()).toEqual(["kova.depth", "kova.footprint", "kova.gex", "kova.liquidations"]);
    const before = captured.natives.length;
    registerKovaExtensions();
    expect(captured.natives.length).toBe(before);
  });

  it("renderer layers only claim their own price style", () => {
    for (const id of ["hollow", "renko"]) {
      const layer = renderers.get(id)!.create();
      expect(layer.hasContent({ priceStyle: id })).toBe(true);
      expect(layer.hasContent({ priceStyle: id === "hollow" ? "renko" : "hollow" })).toBe(false);
    }
  });
});

describe("computeRenko reference bricks", () => {
  it("builds bricks from closes with 1% brick size, two-brick reversals and no wicks", () => {
    const bars = [
      bar(1, 100, 100, 100, 100),
      bar(2, 100, 101.2, 99.8, 101),
      bar(3, 101, 102.8, 100.8, 102.5),
      bar(4, 102, 102.2, 100.4, 100.5),
      bar(5, 100.5, 100.6, 99.8, 100),
      bar(6, 100, 100.2, 97.8, 98),
      bar(7, 98.5, 100.6, 98.4, 100.5),
    ];
    const bricks = computeRenko(bars, 1);
    expect(bricks).toEqual([
      { time: 2, open: 100, close: 101, direction: 1 },
      { time: 3, open: 101, close: 102, direction: 1 },
      { time: 5, open: 101, close: 100, direction: -1 },
      { time: 6, open: 100, close: 99, direction: -1 },
      { time: 6, open: 99, close: 98, direction: -1 },
      { time: 7, open: 99, close: 100, direction: 1 },
    ]);
    for (const brick of bricks) {
      expect(Object.keys(brick).sort()).toEqual(["close", "direction", "open", "time"]);
      expect(Math.abs(brick.close - brick.open)).toBeCloseTo(1, 10);
    }
    // Reversal bricks are offset by one brick; same-direction bricks are contiguous.
    expect(bricks[2]!.open).toBe(bricks[1]!.close - 1);
    expect(bricks[3]!.open).toBe(bricks[2]!.close);
    expect(bricks[5]!.open).toBe(bricks[4]!.close + 1);
  });

  it("honours minBrickSize and the 0.01% floor", () => {
    const bars = [bar(1, 100, 100, 100, 100), bar(2, 100, 101.2, 99.8, 101)];
    expect(computeRenko(bars, 0.01, 1)).toEqual([{ time: 2, open: 100, close: 101, direction: 1 }]);
    const tiny = [bar(1, 100, 100, 100, 100), bar(2, 100, 100.02, 99.99, 100.01)];
    expect(computeRenko(tiny, 0)).toEqual([{ time: 2, open: 100, close: 100.01, direction: 1 }]);
    expect(computeRenko([], 1)).toEqual([]);
  });

  it("does not reverse until price moves two brick sizes against the trend", () => {
    const bars = [
      bar(1, 100, 100, 100, 100),
      bar(2, 100, 101.1, 99.9, 101),
      bar(3, 101, 101.1, 99.1, 99.5), // 1.5 bricks below 101: no reversal
      bar(4, 99.5, 99.6, 98.9, 99), // exactly 2 bricks below 101: reversal
    ];
    const bricks = computeRenko(bars, 1);
    expect(bricks).toEqual([
      { time: 2, open: 100, close: 101, direction: 1 },
      { time: 4, open: 100, close: 99, direction: -1 },
    ]);
  });
});

describe("sessionDayKey across timezones and DST", () => {
  const t = (iso: string) => Date.parse(iso);

  it("anchors US equities to the 09:30 New York session open across DST", () => {
    expect(sessionDayKey(t("2026-01-15T14:00:00Z"), "America/New_York", "0930-1600")).toBe("2026-01-14");
    expect(sessionDayKey(t("2026-01-15T14:30:00Z"), "America/New_York", "0930-1600")).toBe("2026-01-15");
    expect(sessionDayKey(t("2026-01-15T21:00:00Z"), "America/New_York", "0930-1600")).toBe("2026-01-15");
    expect(sessionDayKey(t("2026-07-15T13:00:00Z"), "America/New_York", "0930-1600")).toBe("2026-07-14");
    expect(sessionDayKey(t("2026-07-15T13:30:00Z"), "America/New_York", "0930-1600")).toBe("2026-07-15");
  });

  it("handles Asia/Shanghai, Asia/Kolkata, Europe/London and UTC sessions", () => {
    expect(sessionDayKey(t("2026-01-15T01:00:00Z"), "Asia/Shanghai", "0930-1500")).toBe("2026-01-14");
    expect(sessionDayKey(t("2026-01-15T01:30:00Z"), "Asia/Shanghai", "0930-1500")).toBe("2026-01-15");
    expect(sessionDayKey(t("2026-01-15T03:30:00Z"), "Asia/Kolkata", "0915-1530")).toBe("2026-01-14");
    expect(sessionDayKey(t("2026-01-15T03:45:00Z"), "Asia/Kolkata", "0915-1530")).toBe("2026-01-15");
    expect(sessionDayKey(t("2026-01-15T07:30:00Z"), "Europe/London", "0800-1630")).toBe("2026-01-14");
    expect(sessionDayKey(t("2026-01-15T08:00:00Z"), "Europe/London", "0800-1630")).toBe("2026-01-15");
    expect(sessionDayKey(t("2026-07-15T06:59:00Z"), "Europe/London", "0800-1630")).toBe("2026-07-14");
    expect(sessionDayKey(t("2026-07-15T07:00:00Z"), "Europe/London", "0800-1630")).toBe("2026-07-15");
    expect(sessionDayKey(t("2026-01-15T00:00:00Z"), "UTC", "24x7")).toBe("2026-01-15");
    expect(sessionDayKey(t("2026-01-15T23:59:00Z"), "Etc/UTC", "24x7")).toBe("2026-01-15");
  });

  it("handles overnight futures sessions and invalid metadata fallbacks", () => {
    expect(sessionDayKey(t("2026-01-15T10:00:00Z"), "America/Chicago", "1700-1600")).toBe("2026-01-14");
    expect(sessionDayKey(t("2026-01-15T23:30:00Z"), "America/Chicago", "1700-1600")).toBe("2026-01-15");
    expect(sessionDayKey(t("2026-01-15T14:00:00Z"), "Not/AZone", "0930-1600")).toBe("2026-01-15");
    expect(sessionDayKey(t("2026-01-15T14:00:00Z"), "America/New_York", "")).toBe("2026-01-15");
  });
});

describe("indicator math reference values", () => {
  it("sma and ema match hand-computed values", () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
    expect(sma([1, 2], 5)).toEqual([null, null]);
    expect(extEma([1, 2, 3, 4, 5], 3)).toEqual([1, 1.5, 2.25, 3.125, 4.0625]);
    expect(extEma([], 3)).toEqual([]);
  });

  it("rsiSeries matches Wilder's reference calculation", () => {
    const closes = [10, 11, 12, 11, 12, 13, 14, 13, 12, 11, 12, 13, 14, 15, 16];
    const rsi = rsiSeries(closes, 14);
    expect(rsi.slice(0, 14).every((value) => value === null)).toBe(true);
    expect(rsi[14]).toBeCloseTo(71.4285714286, 8);
    expect(rsiSeries([1, 2, 3, 4, 5], 3)[3]).toBe(100);
    expect(rsiSeries([5, 4, 3, 2, 1], 3)[3]).toBe(0);
    expect(rsiSeries([1, 2], 5)).toEqual([null, null]);
  });

  it("niceStep rounds to 1/2/2.5/5/10 times a power of ten", () => {
    expect(niceStep(0)).toBeCloseTo(1e-12, 20);
    expect(niceStep(0.5)).toBeCloseTo(0.5, 12);
    expect(niceStep(0.7)).toBeCloseTo(0.5, 12);
    expect(niceStep(1)).toBe(1);
    expect(niceStep(1.4)).toBe(1);
    expect(niceStep(1.5)).toBe(2);
    expect(niceStep(2.2)).toBe(2);
    expect(niceStep(2.25)).toBe(2.5);
    expect(niceStep(3.7)).toBe(2.5);
    expect(niceStep(3.75)).toBe(5);
    expect(niceStep(7.4)).toBe(5);
    expect(niceStep(7.5)).toBe(10);
  });

  it("liquidationColumns sweeps swept rows, accumulates per row and fades by 0.997", () => {
    const bars = [
      bar(1000, 100, 110, 90, 100, 10),
      bar(2000, 100, 105, 95, 100, 10),
    ];
    const columns = liquidationColumns(bars, 10);
    expect(columns).toHaveLength(2);
    expect(columns[0]!.time).toBe(1000);
    expect(columns[0]!.from).toBe(95);
    expect(Array.from(columns[0]!.values as Float32Array)).toEqual([
      expect.closeTo(997, 3),
      expect.closeTo(797.6, 2),
      expect.closeTo(199.4, 2),
    ]);
    expect(columns[1]!.from).toBe(95);
    expect(Array.from(columns[1]!.values as Float32Array)).toEqual([
      expect.closeTo(997, 3),
      expect.closeTo(797.6, 2),
      expect.closeTo(398.2018, 2),
    ]);
  });
});

describe("native indicators", () => {
  it("KDJ matches the 2/3 smoothing reference with a 50 seed", () => {
    const bars = [
      bar(1, 9, 10, 8, 9),
      bar(2, 10, 11, 9, 10),
      bar(3, 11, 12, 10, 11),
      bar(4, 12, 13, 11, 12),
    ];
    const { output } = runNative("kdj", bars, { length: 3, kSmooth: 3, dSmooth: 3 });
    const k = seriesValues(output(), "kdj-k");
    const d = seriesValues(output(), "kdj-d");
    const j = seriesValues(output(), "kdj-j");
    expect(k[0]).toBeNull();
    expect(k[1]).toBeNull();
    expect(k[2]).toBeCloseTo(58.3333333333, 8);
    expect(d[2]).toBeCloseTo(52.7777777778, 8);
    expect(j[2]).toBeCloseTo(69.4444444444, 8);
    expect(k[3]).toBeCloseTo(63.8888888889, 8);
    expect(d[3]).toBeCloseTo(56.4814814815, 8);
    expect(j[3]).toBeCloseTo(78.7037037037, 8);
  });

  it("KDJ uses RSV 50 on flat ranges", () => {
    const bars = [bar(1, 10, 10, 10, 10), bar(2, 10, 10, 10, 10), bar(3, 10, 10, 10, 10)];
    const { output } = runNative("kdj", bars, { length: 3 });
    expect(seriesValues(output(), "kdj-k")[2]).toBe(50);
    expect(seriesValues(output(), "kdj-d")[2]).toBe(50);
    expect(seriesValues(output(), "kdj-j")[2]).toBe(50);
  });

  it("AMO computes typical-price amount and its moving average", () => {
    const bars = [bar(1, 10, 10, 8, 9, 100), bar(2, 10, 10, 8, 9, 200)];
    const { output } = runNative("amo", bars, { maLength: 2 });
    expect(seriesValues(output(), "amo")).toEqual([900, 1800]);
    expect(seriesValues(output(), "amo-ma")).toEqual([null, 1350]);
  });

  it("VolZ matches the population z-score reference", () => {
    const bars = [1, 2, 3, 4, 5].map((volume, index) => bar(index + 1, 10, 11, 9, 10, volume));
    const { output } = runNative("volz", bars, { length: 5 });
    const values = seriesValues(output(), "volz");
    expect(values.slice(0, 4)).toEqual([null, null, null, null]);
    expect(values[4]).toBeCloseTo(Math.SQRT2, 10);
    const flat = [5, 5, 5, 5, 5].map((volume, index) => bar(index + 1, 10, 11, 9, 10, volume));
    expect(seriesValues(runNative("volz", flat, { length: 5 }).output(), "volz")[4]).toBe(0);
  });

  it("CVD and SPCVD clamp delta ratio and accumulate volume", () => {
    const bars = [
      bar(1, 10, 13, 9, 12, 100), // range 4, ratio +0.5 -> +50
      bar(2, 12, 13, 9, 10, 100), // range 4, ratio -0.5 -> -50
      bar(3, 10, 10, 10, 10, 50), // flat bullish -> +50
    ];
    const cvd = seriesValues(runNative("cvd", bars).output(), "cvd");
    expect(cvd).toEqual([50, 0, 50]);
    const spcvd = seriesValues(runNative("spcvd", bars).output(), "spcvd");
    expect(spcvd[0]).toBeCloseTo(0.5, 10);
    expect(spcvd[1]).toBeCloseTo(0, 10);
    expect(spcvd[2]).toBeCloseTo(50 / 250, 10);
  });

  it("OBI and Micro match their bar-proxy formulas and EMA smoothing", () => {
    const bars = [
      bar(1, 9, 10, 8, 9.5, 10),
      bar(2, 9, 10, 8, 8.5, 10),
    ];
    expect(seriesValues(runNative("obi", bars, { smooth: 1 }).output(), "obi")).toEqual([0.5, -0.5]);
    expect(seriesValues(runNative("obi", bars, { smooth: 2 }).output(), "obi")[1]).toBeCloseTo(-1 / 6, 10);
    expect(seriesValues(runNative("micro", bars, { smooth: 1 }).output(), "micro")).toEqual([0.25, -0.25]);
  });

  it("linear regression channel matches least-squares reference values", () => {
    const closes = [1, 2, 3, 4, 5, 6, 7, 8, 9, 20];
    const bars = closes.map((close, index) => bar(index + 1, close, close, close, close));
    const { output } = runNative("linear-regression-channel", bars, { length: 10, mult: 2 });
    const mid = seriesValues(output(), "linreg-mid");
    const upper = seriesValues(output(), "linreg-upper");
    const lower = seriesValues(output(), "linreg-lower");
    expect(mid.slice(0, 9)).toEqual([null, null, null, null, null, null, null, null, null]);
    expect(mid[9]).toBeCloseTo(13.4545454545, 8);
    expect(upper[9]).toBeCloseTo(18.5713626471, 8);
    expect(lower[9]).toBeCloseTo(8.337728262, 8);
  });

  it("Big Trades compares each bar against the prior average and flags 3x spikes", () => {
    const bars = [10, 10, 10, 10, 10, 50, 25].map((volume, index) => bar(index + 1, 10, 11, 9, 10.5, volume));
    const { output } = runNative("bigtrades", bars, { length: 5, mult: 3 });
    const markers = markersOf(output());
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ time: 6, text: "5.0x", position: "belowBar" });
  });

  it("candlestick patterns detect early-bar and short-series formations", () => {
    const doji = runNative("candlestick-patterns", [bar(1, 10, 11, 9, 10.05)]).output();
    expect(markersOf(doji).map((m) => m.text)).toContain("Doji");

    const hammer = runNative("candlestick-patterns", [bar(1, 10, 10.3, 9.5, 10.2)]).output();
    expect(markersOf(hammer).map((m) => m.text)).toContain("Hammer");

    const shooting = runNative("candlestick-patterns", [bar(1, 10.2, 10.9, 9.9, 10)]).output();
    expect(markersOf(shooting).map((m) => m.text)).toContain("Shooting Star");

    const marubozu = runNative("candlestick-patterns", [bar(1, 10, 11, 10, 11)]).output();
    expect(markersOf(marubozu).map((m) => m.text)).toContain("Bull Marubozu");

    const bullEngulf = runNative("candlestick-patterns", [bar(1, 11, 11.2, 9.8, 10), bar(2, 9.5, 12, 9, 11.5)]).output();
    expect(markersOf(bullEngulf).map((m) => m.text)).toContain("Bull Engulfing");

    const bearEngulf = runNative("candlestick-patterns", [bar(1, 10, 11.2, 9.8, 11), bar(2, 11.5, 12, 9, 9.5)]).output();
    expect(markersOf(bearEngulf).map((m) => m.text)).toContain("Bear Engulfing");

    const morningStar = runNative("candlestick-patterns", [
      bar(1, 12, 12.2, 9.8, 10),
      bar(2, 10.1, 10.4, 9.9, 10.2),
      bar(3, 10.3, 11.6, 10.2, 11.5),
    ]).output();
    expect(markersOf(morningStar).map((m) => m.text)).toContain("Morning Star");

    const eveningStar = runNative("candlestick-patterns", [
      bar(1, 10, 12.2, 9.8, 12),
      bar(2, 11.9, 12.1, 11.6, 11.8),
      bar(3, 11.7, 11.8, 10.4, 10.5),
    ]).output();
    expect(markersOf(eveningStar).map((m) => m.text)).toContain("Evening Star");

    const soldiers = runNative("candlestick-patterns", [
      bar(1, 10, 11.8, 9.8, 11),
      bar(2, 11, 12.8, 10.8, 12),
      bar(3, 12, 13.8, 11.8, 13),
    ]).output();
    expect(markersOf(soldiers).map((m) => m.text)).toContain("Three White Soldiers");

    const crows = runNative("candlestick-patterns", [
      bar(1, 13, 13.2, 11.8, 12),
      bar(2, 12, 12.2, 10.8, 11),
      bar(3, 11, 11.2, 9.8, 10),
    ]).output();
    expect(markersOf(crows).map((m) => m.text)).toContain("Three Black Crows");

    const harami = runNative("candlestick-patterns", [bar(1, 10, 12.2, 9.8, 12), bar(2, 11.5, 12, 10, 10.5)]).output();
    expect(markersOf(harami).map((m) => m.text)).toContain("Harami");
  });

  it("SMC emits BOS/CHoCH markers, order blocks and FVGs on structure breaks", () => {
    const bars = [
      bar(1, 9, 10, 8, 9),
      bar(2, 9, 11, 8, 10),
      bar(3, 10, 12, 9, 11), // swing high 12
      bar(4, 11, 11.5, 9.5, 11),
      bar(5, 11, 13, 10, 12.5), // closes above 12 -> BOS
      bar(6, 12, 12.5, 10, 11),
      bar(7, 11, 11, 8, 9), // swing low 8
      bar(8, 9, 9.5, 8.5, 9),
      bar(9, 9, 9.5, 7, 7.5), // closes below 8 -> CHoCH
    ];
    const { output } = runNative("smc", bars, { pivot: 2, showFvg: true, showOb: true });
    const out = output();
    const markers = markersOf(out);
    expect(markers.map((m) => `${m.time}:${m.text}`)).toEqual(["5:BOS", "9:CHoCH"]);
    expect(markers[0]).toMatchObject({ position: "aboveBar", shape: "arrowUp", color: "#22C55E" });
    expect(markers[1]).toMatchObject({ position: "belowBar", shape: "arrowDown", color: "#F59E0B" });
    const boxes = out.boxes as AnyRecord[];
    expect(boxes.some((box) => box.text === "OB" && box.left === 4 && box.right === 5)).toBe(true);
    expect(boxes.some((box) => box.text === "OB" && box.left === 7 && box.right === 9)).toBe(true);
  });

  it("SMC draws bullish and bearish FVG boxes", () => {
    const bars = [
      bar(1, 10, 10, 9, 9.5),
      bar(2, 9.5, 11, 9.4, 10.8),
      bar(3, 10.8, 12, 11.2, 11.8), // low 11.2 > bar1 high 10 -> bullish FVG
      bar(4, 11.8, 11.9, 10.5, 10.6),
      bar(5, 10.6, 10.7, 9, 9.2),
      bar(6, 9.2, 9.3, 8, 8.2), // high 9.3 < bar4 low 10.5 -> bearish FVG
    ];
    const { output } = runNative("smc", bars, { pivot: 2, showFvg: true, showOb: false });
    const boxes = output().boxes as AnyRecord[];
    const bull = boxes.find((box) => box.id === "smc-fvg-b-2");
    expect(bull).toMatchObject({ left: 1, right: 3, top: 11.2, bottom: 10, text: "FVG" });
    const bear = boxes.find((box) => box.id === "smc-fvg-s-5");
    expect(bear).toMatchObject({ left: 4, right: 6, top: 10.5, bottom: 9.3, text: "FVG" });
  });

  it("RSI divergence flags lower lows with higher RSI and higher highs with lower RSI", () => {
    const bullCloses = [100, 90, 80, 70, 60, 65, 70, 75, 72, 68, 60, 55, 50, 52, 54, 56, 58, 60, 62, 64];
    const bullBars = bullCloses.map((close, index) => bar((index + 1) * 1000, close, close + 1, close - 1, close));
    const bull = runNative("rsi-divergence", bullBars, { length: 3, pivot: 2 }).output();
    expect(markersOf(bull).map((m) => `${m.time}:${m.text}`)).toEqual(["13000:Bull Div"]);

    const bearCloses = [100, 110, 120, 130, 140, 135, 130, 125, 128, 132, 140, 145, 150, 148, 146, 144, 142, 140, 138, 136];
    const bearBars = bearCloses.map((close, index) => bar((index + 1) * 1000, close, close + 1, close - 1, close));
    const bear = runNative("rsi-divergence", bearBars, { length: 3, pivot: 2 }).output();
    expect(markersOf(bear).map((m) => `${m.time}:${m.text}`)).toEqual(["13000:Bear Div"]);
  });

  it("SVWAP resets at the exchange session open and ignores stale metadata after restart", async () => {
    const bars = [
      bar(Date.parse("2026-01-15T14:00:00Z"), 10, 10, 10, 10, 1), // 09:00 EST -> prior session
      bar(Date.parse("2026-01-15T14:30:00Z"), 20, 20, 20, 20, 1), // 09:30 EST -> new session
      bar(Date.parse("2026-01-15T15:00:00Z"), 30, 30, 30, 30, 1),
    ];
    const def = natives.get("svwap")!;
    const instance = def.create();
    let output: AnyRecord | null = null;
    let emits = 0;
    const ctx = {
      id: "svwap",
      symbol: "NVDA",
      timeframe: "60",
      live: false,
      bars: () => bars,
      data: {
        symbolInfo: async () => ({ timezone: "America/New_York", session: "0930-1600" }),
      },
      emit: (out: AnyRecord) => {
        output = out;
        emits += 1;
      },
      pushData: () => {},
      setStatus: () => {},
    };
    instance.start(ctx, {});
    await vi.waitFor(() => expect(emits).toBeGreaterThanOrEqual(2));
    expect(seriesValues(output!, "svwap")).toEqual([10, 20, 25]);

    // Restart with a pending old metadata request; the new context must win.
    let resolveOld: (value: AnyRecord) => void = () => {};
    const oldPromise = new Promise<AnyRecord>((resolve) => {
      resolveOld = resolve;
    });
    const oldCtx = { ...ctx, data: { symbolInfo: () => oldPromise }, emit: (out: AnyRecord) => { output = out; } };
    instance.start(oldCtx, {});
    instance.stop();
    const newCtx = {
      ...ctx,
      data: { symbolInfo: async () => ({ timezone: "UTC", session: "24x7" }) },
      emit: (out: AnyRecord) => { output = out; },
    };
    instance.start(newCtx, {});
    await vi.waitFor(() => expect(seriesValues(output!, "svwap")).toEqual([10, 15, 20]));
    resolveOld({ timezone: "America/New_York", session: "0930-1600" });
    await flush();
    expect(seriesValues(output!, "svwap")).toEqual([10, 15, 20]);
  });

  it("SVWAP honours the extended session selection", async () => {
    const bars = [
      bar(Date.parse("2026-01-15T08:00:00Z"), 10, 10, 10, 10, 1), // 03:00 EST -> prior day
      bar(Date.parse("2026-01-15T09:00:00Z"), 20, 20, 20, 20, 1), // 04:00 EST -> new extended session
    ];
    const def = natives.get("svwap")!;
    const instance = def.create();
    let output: AnyRecord | null = null;
    let emits = 0;
    const ctx = {
      id: "svwap",
      symbol: "NVDA",
      timeframe: "60",
      live: false,
      session: "extended",
      bars: () => bars,
      data: {
        symbolInfo: async () => ({
          timezone: "America/New_York",
          session: "0930-1600",
          session_extended: "0400-2000",
        }),
      },
      emit: (out: AnyRecord) => {
        output = out;
        emits += 1;
      },
      pushData: () => {},
      setStatus: () => {},
    };
    instance.start(ctx, {});
    await vi.waitFor(() => expect(emits).toBeGreaterThanOrEqual(2));
    expect(seriesValues(output!, "svwap")).toEqual([10, 20]);
  });
});

describe("heatmap payload handling", () => {
  it("liquidation heatmap sets rows/columns, then appends incrementally", () => {
    const bars = [bar(1000, 100, 110, 90, 100, 10)];
    const { ctx, grid, source } = runHeatmap("kova.liquidations", { bars: () => bars });
    expect(grid.setRows).toHaveBeenCalledWith({ step: 0.5 });
    expect(grid.set).toHaveBeenCalledTimes(1);
    expect(grid.set.mock.calls[0]![0]).toHaveLength(1);
    source.onBars!();
    expect(grid.add).toHaveBeenCalledTimes(1);
    expect(grid.add.mock.calls[0]![0]).toMatchObject({ time: 1000 });
    bars.push(bar(2000, 100, 110, 90, 100, 10));
    source.onBars!();
    expect(grid.add).toHaveBeenCalledTimes(2);
    expect(grid.add.mock.calls[1]![0]).toHaveLength(2);
    source.onInputs!({ rowPct: 1 });
    expect(grid.set).toHaveBeenCalledTimes(2);
    expect(ctx.setStatus).toHaveBeenCalledWith("live");
  });

  it("depth heatmap validates the best bid and filters malformed levels", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          bids: [null, ["bad", 2], [100, 1]],
          asks: [[101, 2], [102, -1]],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { grid, source, ctx } = runHeatmap("kova.depth");
    await vi.waitFor(() => expect(grid.add).toHaveBeenCalled());
    expect(grid.setRows).toHaveBeenCalledWith({ step: 0.02 });
    expect(grid.add.mock.calls[0]![0].levels).toEqual([100, 1, 101, 2]);
    expect(ctx.setStatus).toHaveBeenCalledWith("live");
    source.stop!();
  });

  it("depth heatmap clears and goes idle on empty or unsupported payloads", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: false, code: "unsupported", error: "not crypto" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { grid, source, ctx } = runHeatmap("kova.depth");
    await vi.waitFor(() => expect(grid.clear).toHaveBeenCalled());
    expect(ctx.setStatus).toHaveBeenCalledWith("idle");
    source.stop!();
  });

  it("footprint heatmap skips malformed bars, maps delta/total and refreshes intra-bar changes", async () => {
    let payload = {
      ok: true,
      bars: [
        null,
        { time: 1000, levels: [{ price: 10, buy: 2, sell: 1, total: 3, delta: 1 }] },
        { time: 2000, levels: [{ price: 11, buy: 4, sell: 1, total: 5, delta: 3 }] },
      ],
      coverageNote: "Covered 2 bars",
    };
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { grid, source, ctx } = runHeatmap("kova.footprint", { inputs: { metric: "delta" } });
    await vi.waitFor(() => expect(grid.set).toHaveBeenCalledTimes(1));
    expect(grid.set.mock.calls[0]![0]).toEqual([
      { time: 1000, prices: [10], sizes: [1] },
      { time: 2000, prices: [11], sizes: [3] },
    ]);
    expect(ctx.emit).toHaveBeenCalledWith({ title: "Footprint (Recent Trades) · Covered 2 bars" });
    expect(ctx.setStatus).toHaveBeenCalledWith("live");

    payload = {
      ...payload,
      bars: [
        null,
        { time: 1000, levels: [{ price: 10, buy: 2, sell: 1, total: 3, delta: 1 }] },
        { time: 2000, levels: [{ price: 11, buy: 6, sell: 1, total: 7, delta: 5 }] },
      ],
    };
    source.onInputs!({ metric: "delta" });
    await vi.waitFor(() => expect(grid.set).toHaveBeenCalledTimes(2));
    expect(grid.set.mock.calls[1]![0][1]).toEqual({ time: 2000, prices: [11], sizes: [5] });
    source.stop!();
  });

  it("footprint heatmap uses total sizes, clears on empty bars and reports errors", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          bars: [{ time: 1000, levels: [{ price: 10, buy: 2, sell: 1, total: 3, delta: 1 }] }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { grid, source, ctx } = runHeatmap("kova.footprint", { inputs: { metric: "total" } });
    await vi.waitFor(() => expect(grid.set).toHaveBeenCalledTimes(1));
    expect(grid.set.mock.calls[0]![0][0].sizes).toEqual([3]);
    source.stop!();

    const emptyFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, bars: [] }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    vi.stubGlobal("fetch", emptyFetch);
    const empty = runHeatmap("kova.footprint");
    await vi.waitFor(() => expect(empty.grid.clear).toHaveBeenCalled());
    expect(empty.ctx.setStatus).toHaveBeenCalledWith("idle");
    empty.source.stop!();

    const errorFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: false, error: "footprint unavailable" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", errorFetch);
    const errored = runHeatmap("kova.footprint");
    await vi.waitFor(() => expect(errored.grid.clear).toHaveBeenCalled());
    expect(errored.ctx.emit).toHaveBeenCalledWith({ title: "Footprint (Recent Trades) · footprint unavailable" });
    errored.source.stop!();
  });

  it("GEX heatmap filters invalid strikes, sets rows and retries network failures on the next bar", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            strikes: [
              { strike: 110, netGex: -3 },
              { strike: null, netGex: 1 },
              { strike: 100, netGex: 5 },
              { strike: 120, netGex: "bad" },
            ],
            underlyingPrice: 105,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    const { grid, source, ctx } = runHeatmap("kova.gex");
    await vi.waitFor(() => expect(ctx.setStatus).toHaveBeenCalledWith("idle"));
    expect(grid.set).not.toHaveBeenCalled();
    source.onBars!();
    await vi.waitFor(() => expect(grid.set).toHaveBeenCalledTimes(1));
    expect(grid.setRows).toHaveBeenCalledWith({ step: 10 });
    expect(grid.set.mock.calls[0]![0][0].prices).toEqual([100, 110]);
    expect(grid.set.mock.calls[0]![0][0].sizes).toEqual([5, -3]);
    expect(ctx.setStatus).toHaveBeenCalledWith("live");
    source.stop!();
  });

  it("GEX heatmap goes idle when every strike is invalid and throttles after a response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, strikes: [{ strike: null, netGex: 1 }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { grid, source, ctx } = runHeatmap("kova.gex");
    await vi.waitFor(() => expect(ctx.setStatus).toHaveBeenCalledWith("idle"));
    expect(grid.set).not.toHaveBeenCalled();
    source.onBars!();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    source.stop!();
  });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function quote(symbol: string, price: number, pct: number, extra: Partial<Quote> = {}): Quote {
  const meta = symbolMeta(symbol);
  return {
    symbol: meta.symbol,
    name: meta.name,
    exchange: meta.exchange,
    group: meta.group,
    price,
    pct,
    open: price / (1 + pct / 100),
    high: price * 1.01,
    low: price * 0.99,
    volume: 1000,
    spark: [price * 0.98, price],
    live: true,
    updatedAt: 1,
    source: "kova",
    ...extra,
  };
}

describe("velaKovaMarket symbol helpers", () => {
  it("normalizes provider prefixes, whitespace and Yahoo FX aliases", () => {
    expect(bareSymbol("  lse:NVDA  ")).toBe("NVDA");
    expect(bareSymbol("hyperliquid:btc")).toBe("BTC");
    expect(bareSymbol("EURUSD=X")).toBe("EURUSD");
    expect(bareSymbol("lse:EURUSD=X")).toBe("EURUSD");
    expect(bareSymbol(undefined)).toBe("");
    expect(bareSymbol("BTCUSDT.P")).toBe("BTCUSDT.P");
  });

  it("classifies crypto, FX, stocks and venue-qualified crypto", () => {
    expect(binanceSymbol("BTCUSDT")).toBe("BTCUSDT");
    expect(binanceSymbol("BTCUSDC")).toBe("BTCUSDT");
    expect(binanceSymbol("BTCUSD")).toBe("BTCUSDT");
    expect(binanceSymbol("BTC-USD.COINBASE")).toBe("BTCUSDT");
    expect(binanceSymbol("BTCUSDT.P")).toBe("BTCUSDT");
    expect(binanceSymbol("BTCUSDT.BYBIT.P")).toBe("BTCUSDT");
    expect(binanceSymbol("BTC-USDT.OKX")).toBe("BTCUSDT");
    expect(binanceSymbol("BTC.HYPERLIQUID")).toBe("BTCUSDT");
    expect(binanceSymbol("BTC-PERPETUAL.DERIBIT")).toBe("BTCUSDT");
    expect(binanceSymbol("BTCUSD_PERP")).toBe("BTCUSDT");
    expect(binanceSymbol("XBTUSD.KRAKEN")).toBe("BTCUSDT");
    expect(binanceSymbol("ETH")).toBe("ETHUSDT");
    expect(binanceSymbol("UNKNOWNUSDT")).toBe("UNKNOWNUSDT");
    expect(binanceSymbol("EURUSD")).toBeNull();
    expect(binanceSymbol("EURUSD=X")).toBeNull();
    expect(binanceSymbol("EURUSD.P")).toBeNull();
    expect(binanceSymbol("XAUUSD")).toBeNull();
    expect(binanceSymbol("NVDA")).toBeNull();
    expect(binanceSymbol("SPY")).toBeNull();
    expect(binanceSymbol("")).toBeNull();

    expect(isCryptoSymbol("BTCUSDT.P")).toBe(true);
    expect(isCryptoSymbol("BTC-USD.COINBASE")).toBe(true);
    expect(isCryptoSymbol("UNKNOWN-USD.COINBASE")).toBe(true);
    expect(isCryptoSymbol("EURUSD")).toBe(false);
    expect(isCryptoSymbol("EURUSD=X")).toBe(false);
    expect(isCryptoSymbol("NVDA")).toBe(false);
    expect(isCryptoSymbol("BRK.B")).toBe(false);
  });

  it("builds symbol metadata for venue-qualified crypto and FX aliases", () => {
    expect(symbolMeta("EURUSD=X")).toMatchObject({ symbol: "EURUSD", group: "forex", name: "Euro / US Dollar" });
    expect(symbolMeta("EUR/USD")).toMatchObject({ symbol: "EUR/USD", group: "forex" });
    expect(symbolMeta("BTCUSDT.P")).toMatchObject({ symbol: "BTCUSDT.P", group: "crypto", name: "BTC / USDT" });
    expect(symbolMeta("BTC-USD.COINBASE")).toMatchObject({ symbol: "BTC-USD.COINBASE", group: "crypto", name: "BTC / USD" });
    expect(symbolMeta("BTC.HYPERLIQUID")).toMatchObject({ symbol: "BTC.HYPERLIQUID", group: "crypto" });
    expect(symbolMeta("NVDA")).toMatchObject({ group: "stocks", exchange: "NASDAQ" });
    expect(symbolMeta("^GSPC")).toMatchObject({ group: "stocks" });
  });

  it("formats prices, percentages and compact volumes", () => {
    expect(formatPrice(null)).toBe("—");
    expect(formatPrice(NaN)).toBe("—");
    expect(formatPrice(1234.5678)).toBe("1,234.57");
    expect(formatPrice(12.34567)).toBe("12.3457");
    expect(formatPrice(0.1234567)).toBe("0.123457");
    expect(formatPct(1.234)).toBe("+1.23%");
    expect(formatPct(-1.234)).toBe("-1.23%");
    expect(formatPct(0)).toBe("0.00%");
    expect(formatPct(NaN)).toBe("—");
    expect(formatCompact(0)).toBe("—");
    expect(formatCompact(-5)).toBe("—");
    expect(formatCompact(999)).toBe("999.00");
    expect(formatCompact(1500)).toBe("1.5K");
    expect(formatCompact(2_500_000)).toBe("2.50M");
    expect(formatCompact(3_200_000_000)).toBe("3.20B");
    expect(formatCompact(4_500_000_000_000)).toBe("4.50T");
    expect(signedMoney(12.5)).toBe("+$12.50");
    expect(signedMoney(-12.5)).toBe("-$12.50");
    expect(signedMoney(NaN)).toBe("$0.00");
  });

  it("formats relative times", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-15T12:00:00Z"));
    try {
      const now = Date.now();
      expect(timeAgo(now - 10_000)).toBe("just now");
      expect(timeAgo(now - 5 * 60_000)).toBe("5m ago");
      expect(timeAgo(now - 3 * 3_600_000)).toBe("3h ago");
      expect(timeAgo(now - 2 * 86_400_000)).toBe("2d ago");
      expect(timeAgo(now + 60_000)).toBe("just now");
    } finally {
      vi.useRealTimers();
    }
  });

  it("produces deterministic finite fallback quotes and sparks", () => {
    const spark = fallbackSpark("BTCUSDT", 96_000, 24);
    expect(spark).toHaveLength(24);
    expect(spark[23]).toBe(96_000);
    expect(spark.every((value) => Number.isFinite(value) && value > 0)).toBe(true);
    expect(fallbackSpark("BTCUSDT", 96_000, 0)).toEqual([]);
    const q = fallbackQuote("EURUSD=X");
    expect(q).toMatchObject({ symbol: "EURUSD", group: "forex", live: false, source: "simulated" });
    expect(q.spark).toHaveLength(24);
    expect(q.price).toBeGreaterThan(0);
    expect(q.high).toBeGreaterThanOrEqual(q.price);
    expect(q.low).toBeLessThanOrEqual(q.price);
  });

  it("maps LSE payloads and falls back for invalid prices or short sparks", () => {
    expect(lsePayloadToQuote("NVDA", { symbol: "NVDA", price: 0, pct: 0, open: 0, high: 0, low: 0, volume: 0, spark: [] })).toBeNull();
    const mapped = lsePayloadToQuote("NVDA", {
      symbol: "NVDA",
      price: 150,
      pct: 2.5,
      open: 145,
      high: 151,
      low: 144,
      volume: 1000,
      spark: [145, 150],
      live: true,
    });
    expect(mapped).toMatchObject({
      symbol: "NVDA",
      group: "stocks",
      price: 150,
      pct: 2.5,
      open: 145,
      high: 151,
      low: 144,
      volume: 1000,
      live: true,
      source: "lse-data",
    });
    expect(mapped!.spark).toEqual([145, 150]);
    const fallback = lsePayloadToQuote("NVDA", {
      symbol: "NVDA",
      price: 150,
      pct: 1,
      open: 0,
      high: 0,
      low: 0,
      volume: 0,
      spark: [150],
    });
    expect(fallback!.spark).toHaveLength(24);
    expect(fallback!.open).toBe(150);
    expect(fallback!.live).toBe(true);
  });

  it("computes EMA and RSI helpers", () => {
    expect(marketEma([1, 2, 3, 4, 5], 3)).toEqual([1, 1.5, 2.25, 3.125, 4.0625]);
    expect(marketEma([], 3)).toEqual([]);
    expect(marketRsi([1, 2, 3, 4, 5], 3)[3]).toBe(100);
    expect(marketRsi([5, 4, 3, 2, 1], 3)[3]).toBe(0);
    expect(marketRsi([1, 2], 5)).toEqual([50, 50]);
  });
});

describe("velaKovaMarket quote loading", () => {
  it("loads unified quotes and fetches a real spark when the cache only has a simulated quote", async () => {
    seedQuoteCache([fallbackQuote("BTCUSDT")]);
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.startsWith("/api/markets/feed/quotes")) {
        return jsonResponse({
          ok: true,
          quotes: [
            {
              symbol: "BTCUSDT",
              price: 100,
              open: 90,
              high: 105,
              low: 88,
              volume: 500,
              changePercent: 11.11,
              source: "binance",
              sourceLabel: "Binance",
            },
          ],
        });
      }
      if (url.startsWith("/api/markets/feed/bars")) {
        return jsonResponse({
          ok: true,
          bars: [
            { time: 1, open: 1, high: 1, low: 1, close: 80 },
            { time: 2, open: 1, high: 1, low: 1, close: 90 },
            { time: 3, open: 1, high: 1, low: 1, close: 95 },
          ],
        });
      }
      return jsonResponse({ ok: false });
    });
    vi.stubGlobal("fetch", fetchMock);
    const quotes = await loadQuotes(["BTCUSDT"]);
    const loaded = quotes.BTCUSDT!;
    expect(loaded).toMatchObject({
      symbol: "BTCUSDT",
      price: 100,
      pct: 11.11,
      open: 90,
      high: 105,
      low: 88,
      volume: 500,
      live: true,
      source: "binance",
      sourceLabel: "Binance",
    });
    await vi.waitFor(() => expect(loaded.spark).toEqual([80, 90, 100]));
    expect(fetchMock.mock.calls.some((call) => String(call[0]).startsWith("/api/markets/feed/bars"))).toBe(true);
  });

  it("normalizes Yahoo FX aliases when loading a quote", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.startsWith("/api/markets/feed/quotes")) {
        return jsonResponse({
          ok: true,
          quotes: [
            { symbol: "EURUSD", price: 1.09, open: 1.08, high: 1.1, low: 1.07, volume: 0, changePercent: 0.93, source: "yahoo" },
          ],
        });
      }
      if (url.startsWith("/api/markets/feed/bars")) {
        return jsonResponse({ ok: true, bars: [{ time: 1, close: 1.08 }, { time: 2, close: 1.09 }] });
      }
      return jsonResponse({ ok: false });
    });
    vi.stubGlobal("fetch", fetchMock);
    const loaded = await loadQuote("EURUSD=X");
    expect(loaded).toMatchObject({ symbol: "EURUSD", group: "forex", price: 1.09, live: true });
    const url = String(fetchMock.mock.calls[0]![0]);
    expect(url).toContain("symbols=EURUSD");
    expect(url).not.toContain("%3DX");
  });

  it("computes a percentage from open when changePercent is null", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.startsWith("/api/markets/feed/quotes")) {
        return jsonResponse({
          ok: true,
          quotes: [{ symbol: "NVDA", price: 110, open: 100, high: 111, low: 99, volume: 10, changePercent: null, source: "yahoo" }],
        });
      }
      return jsonResponse({
        ok: true,
        bars: [
          { time: 1, close: 100 },
          { time: 2, close: 110 },
        ],
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const loaded = await loadQuote("NVDA");
    expect(loaded.pct).toBeCloseTo(10, 8);
  });

  it("falls back to a simulated quote when every source fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const loaded = await loadQuote("AMZN");
    expect(loaded).toMatchObject({ symbol: "AMZN", group: "stocks", live: false, source: "simulated" });
    expect(loaded.price).toBeGreaterThan(0);
  });
});

describe("paper trading account", () => {
  it("places a paper order, charges the fee, records a journal trade and dispatches events", async () => {
    const paperEvents: Event[] = [];
    const journalEvents: Event[] = [];
    const onPaper = (event: Event) => paperEvents.push(event);
    const onJournal = (event: Event) => journalEvents.push(event);
    window.addEventListener(PAPER_EVENT, onPaper);
    window.addEventListener(JOURNAL_EVENT, onJournal);
    const result = await placePaperOrder({
      symbol: "eurusd=x",
      side: "buy",
      qty: 2,
      orderType: "market",
      price: 100,
      sl: 90,
      tp: 110,
    });
    window.removeEventListener(PAPER_EVENT, onPaper);
    window.removeEventListener(JOURNAL_EVENT, onJournal);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.fill).toMatchObject({
      symbol: "EURUSD",
      side: "buy",
      qty: 2,
      price: 100,
      orderType: "market",
      sl: 90,
      tp: 110,
      fee: 0.1,
    });
    expect(result.account.balance).toBeCloseTo(100_000 - 0.1, 8);
    expect(result.account.positions[0]).toMatchObject({
      symbol: "EURUSD",
      side: "buy",
      qty: 2,
      entry: 100,
      sl: 90,
      tp: 110,
    });
    expect(result.trade).toMatchObject({
      symbol: "EURUSD",
      side: "LONG",
      entryPrice: 100,
      exitPrice: 100,
      size: 2,
      fees: 0.1,
      pnl: 0,
      setupTag: "Paper fill",
    });
    expect(paperEvents).toHaveLength(1);
    expect(journalEvents).toHaveLength(1);
    expect(loadPaperAccount().positions).toHaveLength(1);
    const stored = JSON.parse(localStorage.getItem(PAPER_KEY) ?? "{}");
    expect(stored.balance).toBeCloseTo(100_000 - 0.1, 8);
  });

  it("rejects limit and stop paper orders instead of filling them at the typed price", async () => {
    expect(await placePaperOrder({ symbol: "NVDA", side: "buy", qty: 1, orderType: "limit", price: 100 })).toEqual({
      ok: false,
      error: "Limit and stop paper orders are not supported yet — use a market order.",
    });
    expect(await placePaperOrder({ symbol: "NVDA", side: "sell", qty: 1, orderType: "stop", price: 90 })).toEqual({
      ok: false,
      error: "Limit and stop paper orders are not supported yet — use a market order.",
    });
  });

  it("does not reuse a stale cached live quote for a paper fill", async () => {
    const stale: Quote = {
      ...fallbackQuote("NVDA"),
      live: true,
      source: "kova",
      price: 123,
      updatedAt: Date.now() - QUOTE_MAX_AGE_MS - 1_000,
    };
    seedQuoteCache([stale]);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const loaded = await loadQuote("NVDA");
    expect(loaded.live).toBe(false);
    expect(loaded.source).toBe("simulated");
    const result = await placePaperOrder({ symbol: "NVDA", side: "buy", qty: 1, orderType: "market" });
    expect(result).toEqual({
      ok: false,
      error: "Live quote unavailable — paper orders are blocked until a real price loads.",
    });
  });

  it("reuses a fresh cached live quote when every source fails", async () => {
    const fresh: Quote = {
      ...fallbackQuote("NVDA"),
      live: true,
      source: "kova",
      price: 123,
      updatedAt: Date.now(),
    };
    seedQuoteCache([fresh]);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const loaded = await loadQuote("NVDA");
    expect(loaded).toMatchObject({ live: true, price: 123 });
  });

  it("rejects invalid orders, kill switch and simulated fill prices", async () => {
    expect(await placePaperOrder({ symbol: "", side: "buy", qty: 1, orderType: "market", price: 10 })).toEqual({
      ok: false,
      error: "No active chart symbol.",
    });
    expect(await placePaperOrder({ symbol: "NVDA", side: "buy", qty: 0, orderType: "market", price: 10 })).toEqual({
      ok: false,
      error: "Quantity must be greater than zero.",
    });
    expect(await placePaperOrder({ symbol: "NVDA", side: "buy", qty: NaN, orderType: "market", price: 10 })).toEqual({
      ok: false,
      error: "Quantity must be greater than zero.",
    });
    const account = loadPaperAccount();
    savePaperAccount({ ...account, killSwitch: true });
    expect(await placePaperOrder({ symbol: "NVDA", side: "buy", qty: 1, orderType: "market", price: 10 })).toEqual({
      ok: false,
      error: "Kill switch is on — paper orders are blocked.",
    });
    savePaperAccount({ ...account, killSwitch: false });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const simulated = await placePaperOrder({ symbol: "META", side: "buy", qty: 1, orderType: "market" });
    expect(simulated).toEqual({
      ok: false,
      error: "Live quote unavailable — paper orders are blocked until a real price loads.",
    });
  });

  it("resets the paper account and computes stats from live quotes only", () => {
    const account = loadPaperAccount();
    savePaperAccount({
      ...account,
      balance: 90_000,
      positions: [{ id: "pos-1", symbol: "NVDA", side: "buy", qty: 10, entry: 100, orderType: "market", openedAt: 1 }],
      fills: [],
      killSwitch: true,
    });
    seedQuoteCache([fallbackQuote("NVDA")]);
    const simulatedStats = computePaperStats(loadPaperAccount(), {});
    expect(simulatedStats.openPnl).toBe(0);
    expect(simulatedStats.equity).toBe(90_000);
    const liveQuote: Quote = { ...fallbackQuote("NVDA"), live: true, source: "kova", price: 110 };
    const liveStats = computePaperStats(loadPaperAccount(), { NVDA: liveQuote });
    expect(liveStats.openPnl).toBe(100);
    expect(liveStats.equity).toBe(90_100);
    expect(liveStats.unrealized["pos-1"]).toBe(100);
    const reset = resetPaperAccount();
    expect(reset).toMatchObject({ balance: 100_000, positions: [], fills: [], killSwitch: false });
  });
});

describe("watchlist storage", () => {
  it("normalizes stored symbols and falls back to defaults", () => {
    localStorage.clear();
    expect(readWatchlist()).toEqual(DEFAULT_WATCHLIST);
    writeWatchlist(["eurusd=x", "lse:NVDA", "BTCUSDT", "BTCUSDT"]);
    expect(readWatchlist()).toEqual(["EURUSD", "NVDA", "BTCUSDT"]);
    localStorage.setItem(WATCHLIST_KEY, "not-json");
    expect(readWatchlist()).toEqual(DEFAULT_WATCHLIST);
    localStorage.removeItem(WATCHLIST_KEY);
    localStorage.setItem("kova_vela_watchlist", JSON.stringify(["SOLUSDT"]));
    const legacy = readWatchlist();
    expect(legacy[0]).toBe("SOLUSDT");
    expect(legacy).toContain("BTCUSDT");
  });
});

describe("symbol icons", () => {
  it("resolves known crypto pairs across quote and venue suffixes", () => {
    for (const symbol of [
      "BTCUSDT",
      "BTCUSDC",
      "BTCUSD",
      "BTC-USD",
      "BTC/USD",
      "BTC_USD",
      "BTCFDUSD",
      "BTCUSD1",
      "BTCUSDS",
      "BTCEUR",
      "BTCBUSD",
      "BTCUSDT.P",
      "BTC-USDT.OKX",
      "BTC-USD.COINBASE",
      "BTC-PERPETUAL.DERIBIT",
      "BTCUSDT.BYBIT.P",
      "BTCUSDT.BINANCE",
      "BTCUSDT.SPOT",
      "BTCUSDT.MEXC",
      "BTCUSDT.KUCOIN",
      "BTCUSDT.KRAKEN",
      "BTCUSDT.BITSTAMP",
      "BTCUSDT.DERIBIT",
      "BTCUSDT.HYPERLIQUID",
      "BTCUSDT.PERP",
      "BTCUSDT.PERPETUAL",
      "BTCUSDT.P.P",
      "BTC-PERP",
      "BTC-SWAP",
      "BTCUSD_PERP",
      "XBTUSD.KRAKEN",
    ]) {
      expect(cryptoIconUrl(symbol)).toBe("/symbol-icons/btc.svg");
    }
    expect(cryptoIconUrl("ETHUSDT")).toBe("/symbol-icons/eth.svg");
    expect(cryptoIconUrl("SOLUSDT")).toBe("/symbol-icons/sol.svg");
    expect(cryptoIconUrl("")).toBe("/symbol-icons/crypto.svg");
  });

  it("returns inline monograms for unknown crypto without external URLs", () => {
    for (const base of ["SHIB", "NEAR", "APT", "ARB", "OP", "SUI", "INJ", "PEPE", "TIA", "WIF", "TON", "UNKNOWN"]) {
      const url = cryptoIconUrl(`${base}USDT`);
      expect(url.startsWith("data:image/svg+xml")).toBe(true);
      expect(url).not.toMatch(/^https?:/);
      expect(url).not.toContain("cdn.jsdelivr.net");
      expect(decodeURIComponent(url)).toContain(`>${base.slice(0, 4)}<`);
    }
  });

  it("resolves FX, stocks, commodities, indices and futures icons", () => {
    expect(lseIconUrl("EURUSD")).toBe("/symbol-icons/eurusd.svg");
    expect(lseIconUrl("EURUSD=X")).toBe("/symbol-icons/eurusd.svg");
    expect(lseIconUrl("GBPUSD")).toBe("/symbol-icons/gbpusd.svg");
    expect(lseIconUrl("USDJPY")).toBe("/symbol-icons/usdjpy.svg");
    expect(lseIconUrl("AUDUSD")).toBe("/symbol-icons/audusd.svg");
    expect(lseIconUrl("XAUUSD")).toBe("/symbol-icons/xauusd.svg");
    expect(lseIconUrl("XAGUSD")).toBe("/symbol-icons/xagusd.svg");
    expect(lseIconUrl("NVDA")).toBe("/symbol-icons/nvda.svg");
    expect(lseIconUrl("lse:AAPL")).toBe("/symbol-icons/aapl.svg");
    expect(lseIconUrl("NASDAQ:TSLA")).toBe("/symbol-icons/tsla.svg");
    expect(decodeURIComponent(lseIconUrl("EURJPY"))).toContain(">EUJP<");
    expect(decodeURIComponent(lseIconUrl("GBPJPY"))).toContain(">GBJP<");
    expect(decodeURIComponent(lseIconUrl("ACME"))).toContain(">ACME<");
    expect(decodeURIComponent(lseIconUrl("^GSPC"))).toContain(">GSPC<");
    expect(decodeURIComponent(lseIconUrl("GC=F"))).toContain(">GCF<");
    expect(decodeURIComponent(lseIconUrl("0700.HK"))).toContain(">0700<");
    for (const symbol of ["EURJPY", "ACME", "^GSPC", "GC=F", "0700.HK"]) {
      expect(lseIconUrl(symbol).startsWith("data:image/svg+xml")).toBe(true);
    }
    expect(lseIconUrl("BTCUSDT")).toBe("/symbol-icons/btc.svg");
    expect(lseIconUrl("BTC-USD")).toBe("/symbol-icons/btc.svg");
    expect(lseIconUrl("ETHUSD")).toBe("/symbol-icons/eth.svg");
  });

  it("routes symbolIconUrl by venue suffix, group hint and catalog", () => {
    expect(symbolIconUrl("BTCUSDT.P")).toBe("/symbol-icons/btc.svg");
    expect(symbolIconUrl("BTC-USD.COINBASE")).toBe("/symbol-icons/btc.svg");
    expect(symbolIconUrl("BTCUSDT", "crypto")).toBe("/symbol-icons/btc.svg");
    expect(symbolIconUrl("SHIBUSDT", "crypto")).toMatch(/^data:image\/svg\+xml/);
    expect(symbolIconUrl("EURUSD", "forex")).toBe("/symbol-icons/eurusd.svg");
    expect(symbolIconUrl("EURUSD=X", "forex")).toBe("/symbol-icons/eurusd.svg");
    expect(symbolIconUrl("NVDA", "stocks")).toBe("/symbol-icons/nvda.svg");
    expect(symbolIconUrl("XAUUSD", "commodities")).toBe("/symbol-icons/xauusd.svg");
    expect(symbolIconUrl("EURUSD")).toBe("/symbol-icons/eurusd.svg");
    expect(symbolIconUrl("EURUSD=X")).toBe("/symbol-icons/eurusd.svg");
    expect(symbolIconUrl("NVDA")).toBe("/symbol-icons/nvda.svg");
    expect(symbolIconUrl("XAUUSD")).toBe("/symbol-icons/xauusd.svg");
    expect(decodeURIComponent(symbolIconUrl("ACME"))).toContain(">ACME<");
    expect(symbolIconUrl("ACME").startsWith("data:image/svg+xml")).toBe(true);
  });

  it("escapes or strips markup from monogram labels", () => {
    const script = cryptoIconUrl("<script>alert(1)</script>USDT");
    expect(script.startsWith("data:image/svg+xml")).toBe(true);
    const decoded = decodeURIComponent(script);
    expect(decoded).not.toContain("<script");
    expect(decoded).not.toContain("alert(1)");
    const img = cryptoIconUrl('"><img src=x onerror=alert(1)>USDT');
    const decodedImg = decodeURIComponent(img);
    expect(decodedImg).not.toContain("<img");
    expect(decodedImg).not.toContain("onerror");
    const markup = symbolIconUrl("<svg onload=alert(1)>");
    expect(markup.startsWith("data:image/svg+xml")).toBe(true);
    const decodedMarkup = decodeURIComponent(markup);
    expect(decodedMarkup).not.toContain("onload");
    expect(decodedMarkup).not.toContain("alert(1)");
    expect(decodedMarkup).toContain(">SVGO<");
  });
});

function makeCtx(symbol = "BTCUSDT") {
  let current = symbol;
  const listeners: Record<string, Array<(...args: any[]) => void>> = {};
  const ctx = {
    get symbol() {
      return current;
    },
    set symbol(value: string) {
      current = value;
    },
    chart: {
      on: vi.fn((event: string, handler: (...args: any[]) => void) => {
        (listeners[event] ??= []).push(handler);
        return () => {
          listeners[event] = (listeners[event] ?? []).filter((item) => item !== handler);
        };
      }),
    },
    setSymbol: vi.fn((value: string) => {
      current = value;
    }),
  };
  return {
    ctx: ctx as unknown as WidgetContext,
    setSymbol: (value: string) => {
      current = value;
    },
    emit: (event: string) => {
      for (const handler of listeners[event] ?? []) handler();
    },
  };
}

describe("watchlist rail", () => {
  let panels: Array<{ destroy: () => void; onOpen?: () => void; onChart?: () => void }> = [];
  afterEach(() => {
    for (const panel of panels.splice(0)) panel.destroy();
    document.body.innerHTML = "";
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  function mount(symbols: string[], quotes: Record<string, Quote> = {}) {
    writeWatchlist(symbols);
    seedQuoteCache(quotes);
    const body = document.createElement("div");
    document.body.appendChild(body);
    const slot = document.createElement("div");
    const { ctx, setSymbol, emit } = makeCtx(symbols[0] ?? "BTCUSDT");
    const panel = mountWatchlist(ctx, body, { slot } as unknown as SidePanelHeader);
    panels.push(panel);
    return { body, slot, ctx, setSymbol, emit, panel };
  }

  it("renders grouped rows and selects a symbol on click", () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const { body, ctx } = mount(["BTCUSDT", "NVDA", "EURUSD"], {
      BTCUSDT: quote("BTCUSDT", 100, 2),
      NVDA: quote("NVDA", 200, -1),
      EURUSD: quote("EURUSD", 1.1, 0.5),
    });
    expect(body.querySelectorAll(".kova-wl-row")).toHaveLength(3);
    expect([...body.querySelectorAll(".kova-wl-group")].map((el) => (el as HTMLElement).dataset.group)).toEqual([
      "crypto",
      "stocks",
      "forex",
    ]);
    const nvdaRow = body.querySelector('.kova-wl-row[data-symbol="NVDA"]') as HTMLButtonElement;
    nvdaRow.click();
    expect((ctx as any).setSymbol).toHaveBeenCalledWith("NVDA");
    expect(body.querySelector(".kova-wl-details")?.getAttribute("data-symbol")).toBe("NVDA");
    expect(body.querySelector('.kova-wl-row[data-symbol="NVDA"]')?.classList.contains("is-active")).toBe(true);
  });

  it("sorts by price and filters gainers, losers and search", () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    localStorage.setItem("kova_vela_watchlist_prefs_v1", JSON.stringify({ sortBy: "price", groupBy: "none" }));
    const { body } = mount(["BTCUSDT", "NVDA", "EURUSD"], {
      BTCUSDT: quote("BTCUSDT", 100, 2),
      NVDA: quote("NVDA", 200, -1),
      EURUSD: quote("EURUSD", 1.1, 0.5),
    });
    expect([...body.querySelectorAll(".kova-wl-row")].map((el) => (el as HTMLElement).dataset.symbol)).toEqual([
      "NVDA",
      "BTCUSDT",
      "EURUSD",
    ]);
    const tabs = [...body.querySelectorAll(".kova-tab")] as HTMLButtonElement[];
    tabs.find((tab) => tab.textContent === "Gainers")!.click();
    expect([...body.querySelectorAll(".kova-wl-row")].map((el) => (el as HTMLElement).dataset.symbol)).toEqual(["BTCUSDT", "EURUSD"]);
    tabs.find((tab) => tab.textContent === "Losers")!.click();
    expect([...body.querySelectorAll(".kova-wl-row")].map((el) => (el as HTMLElement).dataset.symbol)).toEqual(["NVDA"]);
    tabs.find((tab) => tab.textContent === "All")!.click();
    const search = body.querySelector(".kova-wl-search") as HTMLInputElement;
    search.value = "euro";
    search.dispatchEvent(new Event("input"));
    expect([...body.querySelectorAll(".kova-wl-row")].map((el) => (el as HTMLElement).dataset.symbol)).toEqual(["EURUSD"]);
  });

  it("adds and removes symbols and persists the watchlist", () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const { body, slot } = mount(["BTCUSDT"], { BTCUSDT: quote("BTCUSDT", 100, 2) });
    const addBtn = slot.querySelector("button") as HTMLButtonElement;
    addBtn.click();
    const addInput = body.querySelector(".kova-wl-add-input") as HTMLInputElement;
    addInput.value = "NVDA";
    addInput.dispatchEvent(new Event("input"));
    const addRow = body.querySelector('.kova-wl-add-row[data-symbol="NVDA"]') as HTMLButtonElement;
    expect(addRow).toBeTruthy();
    addRow.click();
    expect(readWatchlist()).toEqual(["NVDA", "BTCUSDT"]);
    expect(body.querySelectorAll(".kova-wl-row")).toHaveLength(2);
    const remove = body.querySelector('[aria-label="Remove BTCUSDT from watchlist"]') as HTMLButtonElement;
    remove.click();
    expect(readWatchlist()).toEqual(["NVDA"]);
    expect(body.querySelectorAll(".kova-wl-row")).toHaveLength(1);
  });

  it("refreshes quotes on open and follows chart market changes", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.startsWith("/api/markets/feed/quotes")) {
        return jsonResponse({
          ok: true,
          quotes: [{ symbol: "BTCUSDT", price: 123, open: 120, high: 125, low: 119, volume: 10, changePercent: 2.5, source: "binance" }],
        });
      }
      if (url.startsWith("/api/markets/feed/bars")) {
        return jsonResponse({
          ok: true,
          bars: [
            { time: 1, close: 120 },
            { time: 2, close: 123 },
          ],
        });
      }
      return jsonResponse({ ok: false });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { body, ctx, emit, panel } = mount(["BTCUSDT"], { BTCUSDT: quote("BTCUSDT", 100, 0) });
    panel.onOpen!();
    panel.onChart!();
    await vi.waitFor(() => expect(body.querySelector(".kova-wl-row .kova-wl-price")?.textContent).toBe("123"));
    (ctx as any).symbol = "NVDA";
    emit("market:changed");
    expect(body.querySelector(".kova-wl-details")?.getAttribute("data-symbol")).toBe("NVDA");
  });
});

describe("order book rail", () => {
  let panels: Array<{ destroy: () => void; onOpen?: () => void }> = [];
  afterEach(() => {
    for (const panel of panels.splice(0)) panel.destroy();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  function mount(symbol = "BTCUSDT") {
    const body = document.createElement("div");
    document.body.appendChild(body);
    const { ctx, emit, setSymbol } = makeCtx(symbol);
    const panel = mountOrderBook(ctx, body);
    panels.push(panel);
    return { body, ctx, emit, setSymbol, panel };
  }

  it("renders 12 levels with cumulative totals, reversed asks and a spread strip", async () => {
    const bids = Array.from({ length: 12 }, (_, index) => [100 - index, index + 1]);
    const asks = Array.from({ length: 12 }, (_, index) => [101 + index, index + 1]);
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/feed/depth")) return jsonResponse({ ok: true, bids, asks, sourceLabel: "Binance" });
      return jsonResponse({
        ok: true,
        trades: [
          { price: 100, size: 2, side: "buy", time: 1_700_000_000_000 },
          { price: 101, size: 1, side: "sell", time: 1_700_000_001_000 },
        ],
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { body, panel } = mount("BTCUSDT");
    panel.onOpen!();
    await vi.waitFor(() => expect(body.querySelectorAll(".kova-ob-bids .kova-ob-row")).toHaveLength(12));
    const bidRows = [...body.querySelectorAll(".kova-ob-bids .kova-ob-row")];
    expect(bidRows[0]!.querySelector(".kova-ob-price")?.textContent).toBe("100");
    expect(bidRows[0]!.querySelector(".kova-ob-total")?.textContent).toBe("1");
    expect(bidRows[11]!.querySelector(".kova-ob-price")?.textContent).toBe("89");
    expect(bidRows[11]!.querySelector(".kova-ob-total")?.textContent).toBe("78");
    const askRows = [...body.querySelectorAll(".kova-ob-asks .kova-ob-row")];
    expect(askRows).toHaveLength(12);
    expect(askRows[0]!.querySelector(".kova-ob-price")?.textContent).toBe("112");
    expect(askRows[0]!.querySelector(".kova-ob-total")?.textContent).toBe("78");
    expect(askRows[11]!.querySelector(".kova-ob-price")?.textContent).toBe("101");
    expect(askRows[11]!.querySelector(".kova-ob-total")?.textContent).toBe("1");
    const spreadText = body.querySelector(".kova-ob-spread")?.textContent ?? "";
    expect(spreadText).toContain("Spread");
    expect(spreadText).toContain("100.5");
    expect(spreadText).toContain("1 · 0.995%");
    expect(spreadText).toContain("Bids 50%");
    expect(body.querySelectorAll(".kova-trade-row")).toHaveLength(2);
    expect(body.querySelector(".kova-live-badge")?.textContent).toContain("Live");
  });

  it("keeps a nonzero price ladder for sub-cent tokens", async () => {
    const bids = [
      [0.000007, 1000],
      [0.00000699, 2000],
      [0.00000698, 3000],
    ];
    const asks = [
      [0.00000701, 1500],
      [0.00000702, 2500],
    ];
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/feed/depth")) return jsonResponse({ ok: true, bids, asks, sourceLabel: "Binance" });
      return jsonResponse({ ok: true, trades: [{ price: 0.000007, size: 1000, side: "buy", time: 1_700_000_000_000 }] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { body, panel } = mount("PEPEUSDT");
    panel.onOpen!();
    await vi.waitFor(() => expect(body.querySelectorAll(".kova-ob-bids .kova-ob-row")).toHaveLength(3));
    const prices = [...body.querySelectorAll(".kova-ob-price")].map((node) =>
      Number((node.textContent ?? "").replace(/,/g, "")),
    );
    expect(prices).toHaveLength(5);
    expect(prices.every((price) => price > 0)).toBe(true);
    expect(new Set(prices).size).toBe(prices.length);
  });

  it("shows the explanatory empty state when switching to a non-crypto symbol", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("symbol=BTCUSDT")) {
        if (url.includes("/feed/depth")) return jsonResponse({ ok: true, bids: [[100, 1]], asks: [[101, 1]], sourceLabel: "Binance" });
        return jsonResponse({ ok: true, trades: [{ price: 100, size: 1, side: "buy", time: 1_700_000_000_000 }] });
      }
      return jsonResponse({ ok: false, code: "unsupported", error: "NVDA is not a crypto market" });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { body, emit, setSymbol, panel } = mount("BTCUSDT");
    panel.onOpen!();
    await vi.waitFor(() => expect(body.querySelectorAll(".kova-ob-bids .kova-ob-row")).toHaveLength(1));
    setSymbol("NVDA");
    emit("market:changed");
    await vi.waitFor(() => expect(body.querySelector(".kova-empty-state")?.hasAttribute("hidden")).toBe(false));
    expect(body.querySelector(".kova-empty-title")?.textContent).toBe("No L2 book for NVDA");
    expect(body.querySelector(".kova-ob")?.hasAttribute("hidden")).toBe(true);
  });

  it("tolerates malformed depth and trade rows", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/feed/depth")) {
        return jsonResponse({ ok: true, bids: [null, ["bad", 1], [100, 2]], asks: [[101, 3], null], sourceLabel: "Binance" });
      }
      return jsonResponse({
        ok: true,
        trades: [null, { price: "bad", size: 1, side: "buy", time: 1 }, { price: 100, size: 2, side: "sell", time: 1_700_000_000 }],
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { body, panel } = mount("BTCUSDT");
    panel.onOpen!();
    await vi.waitFor(() => expect(body.querySelectorAll(".kova-ob-bids .kova-ob-row")).toHaveLength(1));
    expect(body.querySelector(".kova-ob-bids .kova-ob-price")?.textContent).toBe("100");
    expect(body.querySelectorAll(".kova-trade-row")).toHaveLength(1);
    expect(body.querySelector(".kova-trade-row")?.classList.contains("is-down")).toBe(true);
  });

  it("shows retry on network errors and hides the badge when no symbol is active", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const { body, emit, setSymbol, panel } = mount("BTCUSDT");
    panel.onOpen!();
    await vi.waitFor(() => expect(body.querySelector(".kova-live-badge")?.textContent).toBe("Reconnecting…"));
    setSymbol("");
    emit("market:changed");
    expect(body.querySelector(".kova-live-badge")?.hasAttribute("hidden")).toBe(true);
    expect(body.querySelector(".kova-empty-title")?.textContent).toBe("No active symbol");
  });
});

describe("news rail", () => {
  let panels: Array<{ destroy: () => void }> = [];
  afterEach(() => {
    for (const panel of panels.splice(0)) panel.destroy();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  function mount(symbol = "NVDA") {
    const body = document.createElement("div");
    document.body.appendChild(body);
    const { ctx } = makeCtx(symbol);
    const panel = mountNews(ctx, body);
    panels.push(panel);
    return { body, ctx, panel };
  }

  it("renders headlines, publishers and safe links", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        ok: true,
        symbol: "NVDA",
        items: [
          {
            title: "Nvidia rallies",
            publisher: "Wire",
            link: "https://example.com/story",
            publishedAt: 1_700_000_000,
            summary: "Summary text",
          },
          { title: "Second", publisher: "Wire", link: "javascript:alert(1)", publishedAt: 1_700_000_000_000 },
          { title: "", link: "" },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { body } = mount("NVDA");
    await vi.waitFor(() => expect(body.querySelectorAll(".kova-news-item")).toHaveLength(2));
    const links = [...body.querySelectorAll(".kova-news-headline")] as HTMLAnchorElement[];
    expect(links[0]!.getAttribute("href")).toBe("https://example.com/story");
    expect(links[0]!.getAttribute("target")).toBe("_blank");
    expect(links[0]!.getAttribute("rel")).toBe("noopener noreferrer");
    expect(links[1]!.getAttribute("href")).toBeNull();
    expect(body.querySelector(".kova-news-summary")?.textContent).toBe("Summary text");
    expect(body.querySelector(".kova-news-status")?.hasAttribute("hidden")).toBe(true);
    expect(String(fetchMock.mock.calls[0]![0])).toBe("/api/markets/feed/news?symbol=NVDA&limit=20");
  });

  it("shows the feed note for empty items and an error state for failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ ok: true, symbol: "EURUSD", items: [], note: "News feed is wired for equities and indices." })),
    );
    const first = mount("EURUSD");
    await vi.waitFor(() =>
      expect(first.body.querySelector(".kova-empty-state")?.textContent).toBe("News feed is wired for equities and indices."),
    );
    first.panel.destroy();

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ ok: false, error: "news unavailable" })));
    const second = mount("NVDA");
    await vi.waitFor(() => expect(second.body.querySelector(".kova-news-status")?.textContent).toBe("news unavailable"));
    expect(second.body.querySelector(".kova-empty-state")?.textContent).toBe("Headlines could not load.");
  });

  it("refreshes on button click and follows market changes", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) =>
      jsonResponse({
        ok: true,
        symbol: url.includes("NVDA") ? "NVDA" : "AAPL",
        items: [{ title: url.includes("NVDA") ? "NVDA news" : "AAPL news", link: "https://example.com" }],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { body, ctx } = mount("NVDA");
    await vi.waitFor(() => expect(body.querySelector(".kova-news-headline")?.textContent).toBe("NVDA news"));
    const refresh = body.querySelector('button[aria-label="Refresh news"]') as HTMLButtonElement;
    refresh.click();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    (ctx as any).symbol = "AAPL";
    window.dispatchEvent(new CustomEvent(KOVA_MARKET_EVENT));
    await vi.waitFor(() => expect(body.querySelector(".kova-news-headline")?.textContent).toBe("AAPL news"));
  });

  it("handles a throwing symbol getter and an empty active symbol", async () => {
    const body = document.createElement("div");
    document.body.appendChild(body);
    const ctx = {
      get symbol(): string {
        throw new Error("no active cell");
      },
      chart: { on: vi.fn() },
      setSymbol: vi.fn(),
    } as unknown as WidgetContext;
    const panel = mountNews(ctx, body);
    panels.push(panel);
    await vi.waitFor(() => expect(body.querySelector(".kova-news-status")?.textContent).toBe("No active symbol."));
    expect(body.querySelector(".kova-empty-state")).toBeNull();
  });
});

describe("calendar rail", () => {
  let panels: Array<{ destroy?: () => void; onOpen?: () => void; onChart?: () => void }> = [];
  afterEach(() => {
    for (const panel of panels.splice(0)) panel.destroy?.();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  const mount = () => {
    const body = document.createElement("div");
    document.body.appendChild(body);
    const ctx = { chart: { on: vi.fn() }, setSymbol: vi.fn() } as unknown as WidgetContext;
    const panel = mountCalendar(ctx, body);
    panels.push(panel);
    return { body, panel };
  };

  it("renders real feed events with impact and currency filters", async () => {
    const now = new Date().toISOString();
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        ok: true,
        week: "this",
        source: "forexfactory",
        sourceLabel: "Forex Factory",
        events: [
          { title: "CPI y/y", currency: "USD", date: now, impact: "High", forecast: "2.6%", previous: "2.7%", actual: "" },
          { title: "Retail Sales", currency: "EUR", date: now, impact: "Low", forecast: "0.2%", previous: "0.1%", actual: "" },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { body } = mount();
    await vi.waitFor(() => expect(body.querySelectorAll(".kova-cal-row:not(.kova-cal-head)")).toHaveLength(2));
    expect(String(fetchMock.mock.calls[0]![0])).toBe("/api/markets/feed/calendar?week=this");
    expect(body.querySelector(".kova-cal-source")?.textContent).toBe("Forex Factory");
    expect(body.querySelector(".kova-cal-count")?.textContent).toBe("2 events");
    expect([...body.querySelectorAll(".kova-cal-title")].map((node) => node.textContent)).toEqual([
      "CPI y/y",
      "Retail Sales",
    ]);

    (body.querySelector('.kova-cal-chip[data-impact="High"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(body.querySelectorAll(".kova-cal-row:not(.kova-cal-head)")).toHaveLength(1));
    expect(body.querySelector(".kova-cal-title")?.textContent).toBe("CPI y/y");

    (body.querySelector('.kova-cal-chip[data-impact="all"]') as HTMLButtonElement).click();
    const select = body.querySelector(".kova-cal-ccy-select") as HTMLSelectElement;
    select.value = "EUR";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(body.querySelector(".kova-cal-title")?.textContent).toBe("Retail Sales"));
  });

  it("shows an error state when the calendar feed fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ ok: false, error: "calendar unavailable" })));
    const { body } = mount();
    await vi.waitFor(() => expect(body.querySelector(".kova-cal-empty")?.textContent).toContain("calendar unavailable"));
    expect(body.querySelectorAll(".kova-cal-row:not(.kova-cal-head)")).toHaveLength(0);
  });
});

describe("quote provenance and batching", () => {
  let panels: Array<{ destroy: () => void; onOpen?: () => void; onChart?: () => void }> = [];
  afterEach(() => {
    for (const panel of panels.splice(0)) panel.destroy();
    document.body.innerHTML = "";
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("maps backend source labels and preserves them through lsePayloadToQuote", () => {
    expect(sourceLabelFor("yahoo")).toBe("Yahoo Finance");
    expect(sourceLabelFor("lse-data")).toBe("LSE Data");
    expect(sourceLabelFor("kova")).toBe("Kova Unified");
    expect(sourceLabelFor("custom-vendor")).toBe("custom-vendor");
    expect(sourceLabelFor(undefined)).toBe("");
    const yahoo = lsePayloadToQuote("XAUUSD", {
      symbol: "XAUUSD",
      price: 2650,
      pct: 1,
      open: 2600,
      high: 2660,
      low: 2590,
      volume: 10,
      spark: [2600, 2650],
      source: "yahoo",
      sourceLabel: "Yahoo Finance",
    });
    expect(yahoo).toMatchObject({ source: "yahoo", sourceLabel: "Yahoo Finance" });
    const derived = lsePayloadToQuote("NVDA", {
      symbol: "NVDA",
      price: 100,
      pct: 1,
      open: 99,
      high: 101,
      low: 98,
      volume: 10,
      spark: [99, 100],
      source: "yahoo",
    });
    expect(derived).toMatchObject({ source: "yahoo", sourceLabel: "Yahoo Finance" });
    const legacy = lsePayloadToQuote("NVDA", {
      symbol: "NVDA",
      price: 100,
      pct: 1,
      open: 99,
      high: 101,
      low: 98,
      volume: 10,
      spark: [99, 100],
    });
    expect(legacy).toMatchObject({ source: "lse-data", sourceLabel: "LSE Data" });
  });

  it("keeps backend provenance through loadQuotes and the watchlist rail", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url.startsWith("/api/markets/feed/quotes")) return jsonResponse({ ok: false, quotes: [] });
        if (url.startsWith("/api/markets/feed/quote?")) return jsonResponse({ ok: false });
        if (url.startsWith("/api/markets/quotes")) {
          return jsonResponse({
            ok: true,
            source: "lse-data",
            quotes: {
              XAUUSD: {
                symbol: "XAUUSD",
                price: 2650,
                pct: 1.2,
                open: 2618,
                high: 2660,
                low: 2610,
                volume: 100,
                spark: [2618, 2650],
                source: "yahoo",
                sourceLabel: "Yahoo Finance",
                live: true,
              },
            },
          });
        }
        return jsonResponse({ ok: false });
      }),
    );
    const loaded = await loadQuotes(["XAUUSD"]);
    expect(loaded.XAUUSD).toMatchObject({ source: "yahoo", sourceLabel: "Yahoo Finance", live: true });
    writeWatchlist(["XAUUSD"]);
    seedQuoteCache(loaded);
    const body = document.createElement("div");
    document.body.appendChild(body);
    const slot = document.createElement("div");
    const { ctx } = makeCtx("XAUUSD");
    const panel = mountWatchlist(ctx, body, { slot } as unknown as SidePanelHeader);
    panels.push(panel);
    expect(body.querySelector(".kova-wl-exchange")?.textContent).toBe("COMEX · Yahoo Finance");
    expect(body.querySelector(".kova-wl-detail-status")?.textContent).toBe("Yahoo Finance");
    expect(body.textContent).not.toContain("LSE Data");
  });

  it("loads unified quotes in batches of four and never calls Binance directly", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        calls.push(url);
        if (url.startsWith("/api/markets/feed/quotes")) {
          const symbols = decodeURIComponent(url.split("symbols=")[1] ?? "").split(",");
          return jsonResponse({
            ok: true,
            quotes: symbols.map((symbol) => ({
              symbol,
              price: 100,
              open: 99,
              high: 101,
              low: 98,
              volume: 10,
              changePercent: 1,
              source: "kova",
              sourceLabel: "Kova",
            })),
          });
        }
        if (url.startsWith("/api/markets/feed/bars")) {
          return jsonResponse({
            ok: true,
            bars: [
              { time: 1, close: 99 },
              { time: 2, close: 100 },
            ],
          });
        }
        return jsonResponse({ ok: false });
      }),
    );
    const symbols = [
      "BTCUSDT",
      "ETHUSDT",
      "SOLUSDT",
      "BNBUSDT",
      "XRPUSDT",
      "DOGEUSDT",
      "NVDA",
      "AAPL",
      "TSLA",
      "EURUSD",
      "GBPUSD",
      "XAUUSD",
    ];
    const loaded = await loadQuotes(symbols);
    expect(Object.keys(loaded)).toHaveLength(12);
    const batchCalls = calls.filter((url) => url.startsWith("/api/markets/feed/quotes"));
    expect(batchCalls).toHaveLength(3);
    for (const url of batchCalls) {
      const batch = decodeURIComponent(url.split("symbols=")[1] ?? "").split(",");
      expect(batch.length).toBeLessThanOrEqual(4);
    }
    expect(calls.some((url) => url.includes("api.binance.com"))).toBe(false);
  });

  it("retries missing crypto symbols against the single feed quote endpoint", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        calls.push(url);
        if (url.startsWith("/api/markets/feed/quotes")) return jsonResponse({ ok: false, quotes: [] });
        if (url.startsWith("/api/markets/feed/quote?symbol=BTCUSDT")) {
          return jsonResponse({
            ok: true,
            symbol: "BTCUSDT",
            price: 47209,
            open: 47000,
            high: 47500,
            low: 46800,
            volume: 100,
            changePercent: 0.44,
            source: "binance",
            sourceLabel: "Binance",
          });
        }
        if (url.startsWith("/api/markets/feed/bars")) {
          return jsonResponse({
            ok: true,
            bars: [
              { time: 1, close: 47000 },
              { time: 2, close: 47209 },
            ],
          });
        }
        return jsonResponse({ ok: false });
      }),
    );
    const loaded = await loadQuotes(["BTCUSDT"]);
    expect(loaded.BTCUSDT).toMatchObject({ price: 47209, live: true, source: "binance", sourceLabel: "Binance" });
    expect(calls.some((url) => url.startsWith("/api/markets/feed/quote?symbol=BTCUSDT"))).toBe(true);
    expect(calls.some((url) => url.includes("api.binance.com"))).toBe(false);
  });

  it("fetchCloses uses the backend feed and never calls api.binance.com", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        calls.push(url);
        if (url.startsWith("/api/markets/feed/bars")) return jsonResponse({ ok: false, bars: [] });
        if (url.startsWith("/api/markets/bars")) {
          return jsonResponse({ ok: true, bars: [{ close: 1 }, { close: 2 }, { close: 3 }, { close: 4 }] });
        }
        return jsonResponse({ ok: false });
      }),
    );
    expect(await fetchCloses("PEPEUSDT")).toEqual([]);
    expect(calls.some((url) => url.includes("api.binance.com"))).toBe(false);
    const closes = await fetchCloses("NVDA");
    expect(closes).toEqual([1, 2, 3, 4]);
    expect(calls.some((url) => url.includes("api.binance.com"))).toBe(false);
  });

  it("shows a loading state before the first quote load and unavailable placeholders when it fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    writeWatchlist(["MSFT"]);
    const body = document.createElement("div");
    document.body.appendChild(body);
    const slot = document.createElement("div");
    const { ctx } = makeCtx("MSFT");
    const panel = mountWatchlist(ctx, body, { slot } as unknown as SidePanelHeader);
    panels.push(panel);
    expect(body.querySelector(".kova-wl-price")?.textContent).toBe("—");
    expect(body.querySelector(".kova-wl-pct")?.textContent).toBe("—");
    expect(body.querySelector(".kova-wl-exchange")?.textContent).toBe("NASDAQ · Loading…");
    expect(body.querySelector(".kova-wl-row")?.classList.contains("is-loading")).toBe(true);
    expect(body.querySelector(".kova-wl-details-last")?.textContent).toBe("—");
    expect(body.querySelector(".kova-wl-details-change")?.textContent).toBe("—");
    expect(body.querySelector(".kova-wl-detail-status")?.textContent).toBe("Loading…");
    expect(body.querySelector(".kova-wl-spark")).toBeNull();
    expect(body.textContent).not.toContain("428.2");
    panel.onOpen!();
    await vi.waitFor(() => expect(body.querySelector(".kova-wl-exchange")?.textContent).toBe("NASDAQ · Unavailable"));
    expect(body.querySelector(".kova-wl-detail-status")?.textContent).toBe("Unavailable");
    expect(body.querySelector(".kova-wl-row")?.classList.contains("is-loading")).toBe(false);
  });

  it("uses a cached live quote when the feed fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    writeWatchlist(["MSFT"]);
    seedQuoteCache([
      {
        ...fallbackQuote("MSFT"),
        live: true,
        source: "yahoo",
        sourceLabel: "Yahoo Finance",
        price: 430.5,
        pct: 1.5,
        open: 424.1,
        high: 432,
        low: 423,
        volume: 1000,
        spark: [424.1, 430.5],
      },
    ]);
    const body = document.createElement("div");
    document.body.appendChild(body);
    const slot = document.createElement("div");
    const { ctx } = makeCtx("MSFT");
    const panel = mountWatchlist(ctx, body, { slot } as unknown as SidePanelHeader);
    panels.push(panel);
    panel.onOpen!();
    await vi.waitFor(() => expect(body.querySelector(".kova-wl-price")?.textContent).toBe("430.5"));
    expect(body.querySelector(".kova-wl-exchange")?.textContent).toBe("NASDAQ · Yahoo Finance");
    expect(body.querySelector(".kova-wl-detail-status")?.textContent).toBe("Yahoo Finance");
  });

  it("publishes quote prices before sparklines hydrate and reports partial batches", async () => {
    seedQuoteCache([fallbackQuote("BTCUSDT"), fallbackQuote("ETHUSDT")]);
    let releaseBars: (() => void) | null = null;
    const barsGate = new Promise<void>((resolve) => {
      releaseBars = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url.startsWith("/api/markets/feed/quotes")) {
          const symbols = decodeURIComponent(url.split("symbols=")[1] ?? "").split(",");
          return jsonResponse({
            ok: true,
            quotes: symbols.map((symbol) => ({
              symbol,
              price: 100,
              open: 99,
              high: 101,
              low: 98,
              volume: 10,
              changePercent: 1,
              source: "kova",
              sourceLabel: "Kova Unified",
            })),
          });
        }
        if (url.startsWith("/api/markets/feed/bars")) {
          await barsGate;
          return jsonResponse({
            ok: true,
            bars: [
              { time: 1, close: 99 },
              { time: 2, close: 100 },
            ],
          });
        }
        return jsonResponse({ ok: false });
      }),
    );
    const updates: Array<Record<string, Quote>> = [];
    const loaded = await loadQuotes(["BTCUSDT", "ETHUSDT"], { onUpdate: (partial) => updates.push(partial) });
    expect(loaded.BTCUSDT).toMatchObject({ price: 100, live: true, spark: [100] });
    expect(loaded.ETHUSDT).toMatchObject({ price: 100, live: true, spark: [100] });
    expect(updates.length).toBeGreaterThanOrEqual(1);
    expect(updates[0]!.BTCUSDT).toMatchObject({ price: 100, live: true });
    releaseBars!();
    await vi.waitFor(() => expect(loaded.BTCUSDT!.spark).toEqual([99, 100]));
    expect(loaded.ETHUSDT!.spark).toEqual([99, 100]);
  });

  it("renders live watchlist prices as soon as a quote batch lands", async () => {
    seedQuoteCache([fallbackQuote("MSFT")]);
    let releaseBars: (() => void) | null = null;
    const barsGate = new Promise<void>((resolve) => {
      releaseBars = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url.startsWith("/api/markets/feed/quotes")) {
          return jsonResponse({
            ok: true,
            quotes: [
              {
                symbol: "MSFT",
                price: 430.5,
                open: 424.1,
                high: 432,
                low: 423,
                volume: 1000,
                changePercent: 1.5,
                source: "kova",
                sourceLabel: "Kova Unified",
              },
            ],
          });
        }
        if (url.startsWith("/api/markets/feed/bars")) {
          await barsGate;
          return jsonResponse({ ok: true, bars: [{ time: 1, close: 424.1 }, { time: 2, close: 430.5 }] });
        }
        return jsonResponse({ ok: false });
      }),
    );
    writeWatchlist(["MSFT"]);
    const body = document.createElement("div");
    document.body.appendChild(body);
    const slot = document.createElement("div");
    const { ctx } = makeCtx("MSFT");
    const panel = mountWatchlist(ctx, body, { slot } as unknown as SidePanelHeader);
    panels.push(panel);
    expect(body.querySelector(".kova-wl-exchange")?.textContent).toBe("NASDAQ · Loading…");
    panel.onOpen!();
    await vi.waitFor(() => expect(body.querySelector(".kova-wl-price")?.textContent).toBe("430.5"));
    expect(body.querySelector(".kova-wl-exchange")?.textContent).toBe("NASDAQ");
    expect(body.querySelector(".kova-wl-detail-status")?.textContent).toBe("Kova Unified");
    expect(body.querySelector(".kova-wl-row")?.classList.contains("is-loading")).toBe(false);
    releaseBars!();
    await vi.waitFor(() => expect(body.querySelector(".kova-wl-spark")).not.toBeNull());
  });

  it("follows chart symbol changes from the window market event", () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    writeWatchlist(["600519.SH"]);
    const body = document.createElement("div");
    document.body.appendChild(body);
    const slot = document.createElement("div");
    const { ctx, setSymbol } = makeCtx("600519.SH");
    const panel = mountWatchlist(ctx, body, { slot } as unknown as SidePanelHeader);
    panels.push(panel);
    expect(body.querySelector(".kova-wl-details")?.getAttribute("data-symbol")).toBe("600519.SH");
    setSymbol("00700.HK");
    window.dispatchEvent(new CustomEvent(KOVA_MARKET_EVENT));
    expect(body.querySelector(".kova-wl-details")?.getAttribute("data-symbol")).toBe("00700.HK");
    setSymbol("GC=F");
    window.dispatchEvent(new CustomEvent(KOVA_MARKET_EVENT));
    expect(body.querySelector(".kova-wl-details")?.getAttribute("data-symbol")).toBe("GC=F");
  });
});

describe("daily close countdown", () => {
  it("counts to UTC midnight for 24/7 markets", () => {
    expect(dailyCloseCountdown("BTCUSDT", new Date("2026-01-15T12:00:00Z"))).toBe("12h 00m UTC");
    expect(dailyCloseCountdown("EURUSD", new Date("2026-01-15T23:30:00Z"))).toBe("0h 30m UTC");
    expect(dailyCloseCountdown("", new Date("2026-01-15T12:00:00Z"))).toBe("12h 00m UTC");
  });

  it("counts to the US cash close in New York time for stocks and commodities", () => {
    expect(dailyCloseCountdown("NVDA", new Date("2026-01-15T12:00:00Z"))).toBe("9h 00m EST");
    expect(dailyCloseCountdown("XAUUSD", new Date("2026-01-15T12:00:00Z"))).toBe("10h 00m EST");
    expect(dailyCloseCountdown("GC=F", new Date("2026-01-15T12:00:00Z"))).toBe("10h 00m EST");
    expect(dailyCloseCountdown("NVDA", new Date("2026-07-15T12:00:00Z"))).toBe("8h 00m EDT");
    expect(dailyCloseCountdown("NVDA", new Date("2026-01-16T22:00:00Z"))).toBe("71h 00m EST");
    expect(dailyCloseCountdown("NVDA", new Date("2026-01-17T15:00:00Z"))).toBe("54h 00m EST");
  });

  it("uses the local exchange close for international listings", () => {
    expect(dailyCloseCountdown("00700.HK", new Date("2026-01-15T00:00:00Z"))).toBe("8h 00m GMT+8");
    expect(dailyCloseCountdown("RELIANCE.NS", new Date("2026-01-15T04:00:00Z"))).toBe("6h 00m GMT+5:30");
    expect(dailyCloseCountdown("600519.SH", new Date("2026-01-15T00:00:00Z"))).toBe("7h 00m GMT+8");
  });
});

describe("right panel bridge", () => {
  afterEach(() => resetActiveRightPanel());

  it("maps order flow, screener and news panels", () => {
    expect(RIGHT_PANEL_TO_VELA.orderflow).toBe("kova.orderflow");
    expect(RIGHT_PANEL_TO_VELA.screener).toBe("kova.screener");
    expect(RIGHT_PANEL_TO_VELA.news).toBe("kova.news");
    expect(VELA_TO_RIGHT_PANEL["kova.orderflow"]).toBe("orderflow");
    expect(VELA_TO_RIGHT_PANEL["kova.screener"]).toBe("screener");
    expect(VELA_TO_RIGHT_PANEL["kova.news"]).toBe("news");
    syncActiveRightPanelFromVela("news");
    expect(getActiveRightPanel()).toBe("news");
    syncActiveRightPanelFromVela("orderflow");
    expect(getActiveRightPanel()).toBe("orderflow");
    syncActiveRightPanelFromVela("screener");
    expect(getActiveRightPanel()).toBe("screener");
  });
});

describe("order book late active symbol", () => {
  let panels: Array<{ destroy: () => void; onOpen?: () => void }> = [];
  afterEach(() => {
    for (const panel of panels.splice(0)) panel.destroy();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("updates once the active chart symbol becomes available", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/feed/depth")) return jsonResponse({ ok: true, bids: [[100, 1]], asks: [[101, 1]], sourceLabel: "Binance" });
      return jsonResponse({ ok: true, trades: [{ price: 100, size: 1, side: "buy", time: 1_700_000_000_000 }] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const body = document.createElement("div");
    document.body.appendChild(body);
    const { ctx, setSymbol } = makeCtx("");
    const panel = mountOrderBook(ctx, body);
    panels.push(panel);
    panel.onOpen!();
    expect(body.querySelector(".kova-empty-title")?.textContent).toBe("No active symbol");
    setSymbol("BTCUSDT");
    window.dispatchEvent(new CustomEvent(KOVA_MARKET_EVENT));
    await vi.waitFor(() => expect(body.querySelectorAll(".kova-ob-bids .kova-ob-row")).toHaveLength(1));
    expect(body.querySelector(".kova-panel-symbol")?.textContent).toBe("BTCUSDT");
    expect(body.querySelector(".kova-empty-state")?.hasAttribute("hidden")).toBe(true);
  });

  it("retries when the active symbol arrives without a market event", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation(async (url: string) => {
          if (url.includes("/feed/depth")) return jsonResponse({ ok: true, bids: [[100, 1]], asks: [[101, 1]], sourceLabel: "Binance" });
          return jsonResponse({ ok: true, trades: [] });
        }),
      );
      const body = document.createElement("div");
      document.body.appendChild(body);
      const { ctx, setSymbol } = makeCtx("");
      const panel = mountOrderBook(ctx, body);
      panels.push(panel);
      panel.onOpen!();
      expect(body.querySelector(".kova-empty-title")?.textContent).toBe("No active symbol");
      setSymbol("BTCUSDT");
      await vi.advanceTimersByTimeAsync(600);
      expect(body.querySelector(".kova-panel-symbol")?.textContent).toBe("BTCUSDT");
    } finally {
      vi.useRealTimers();
    }
  });
});
