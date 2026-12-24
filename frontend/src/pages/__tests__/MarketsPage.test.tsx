import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getActiveRightPanel,
  resetActiveRightPanel,
  resetMarketsPanel,
  setMarketsPanel,
  takePendingAlertPrice,
} from "@/lib/velaKova";
import { seedQuoteCache } from "@/lib/velaKovaMarket";
import { DEFAULT_CHART_TABS, FAVORITE_INDICATORS, LUX_PICKER_GROUPS, MarketsPage } from "../MarketsPage";
import { LUX_INDICATOR_CATALOG } from "@/lib/kovaLuxIndicators";

type TestBar = { time: number; open: number; high: number; low: number; close: number; volume: number };
type TestReplayState = {
  active: boolean;
  playing: boolean;
  cursorTime: number | null;
  nextTime: number | null;
  remaining: number;
  intervalMs: number;
};

const chartMock = vi.hoisted(() => {
  const state = {
    symbol: "BTCUSDT",
    timeframe: "60",
    replay: {
      active: false,
      playing: false,
      cursorTime: null,
      nextTime: null,
      remaining: 0,
      intervalMs: 800,
    } as TestReplayState,
    bars: [] as TestBar[],
    registered: new Set<string>([
      "volume",
      "moving-average",
      "rsi",
      "macd",
      "bollinger-bands",
      "vwap",
      "kdj",
      "amo",
      "smc",
      "candlestick-patterns",
      "rsi-divergence",
      "linear-regression-channel",
      "cvd",
      "volz",
      "svwap",
      "bigtrades",
      "obi",
      "micro",
      "spcvd",
      "kova.liquidations",
      "kova.depth",
      "kova.footprint",
      "kova.gex",
      "lux.halftrend",
    ]),
    latestProps: null as null | {
      onReady?: () => void;
      onMarketChange?: (symbol: string, timeframe: string) => void;
    },
  };
  const calls = {
    startReplay: 0,
    stopReplay: 0,
    clearReplayMarkers: 0,
    drawReplayMarkers: [] as Array<Array<{ time: number; price: number; side: "buy" | "sell"; label?: string }>>,
    addNativeIndicator: [] as Array<{ type: string; options?: unknown }>,
    toggleReplayPlay: [] as Array<number | undefined>,
    playReplay: [] as number[],
  };
  const reset = () => {
    state.symbol = "BTCUSDT";
    state.timeframe = "60";
    state.replay = {
      active: false,
      playing: false,
      cursorTime: null,
      nextTime: null,
      remaining: 0,
      intervalMs: 800,
    };
    state.bars = [];
    state.latestProps = null;
    calls.startReplay = 0;
    calls.stopReplay = 0;
    calls.clearReplayMarkers = 0;
    calls.drawReplayMarkers = [];
    calls.addNativeIndicator = [];
    calls.toggleReplayPlay = [];
    calls.playReplay = [];
  };
  const handle = {
    runIndicator: vi.fn(async () => ({ ok: true })),
    setMarket: vi.fn(async (next: { symbol?: string; timeframe?: string }) => {
      if (next.symbol) state.symbol = next.symbol;
      if (next.timeframe) state.timeframe = next.timeframe;
    }),
    getSymbol: () => state.symbol,
    getTimeframe: () => state.timeframe,
    startReplay: async () => {
      calls.startReplay += 1;
      state.replay = {
        active: true,
        playing: false,
        cursorTime: state.bars[10]?.time ?? null,
        nextTime: state.bars[11]?.time ?? null,
        remaining: Math.max(0, state.bars.length - 11),
        intervalMs: 800,
      };
      return true;
    },
    getReplayState: () => ({ ...state.replay }),
    subscribeReplay: () => () => {},
    getReplayBounds: () => null,
    seekReplay: async () => false,
    toggleReplayPlay: (intervalMs?: number) => {
      calls.toggleReplayPlay.push(intervalMs);
      if (state.replay.playing) {
        state.replay = { ...state.replay, playing: false };
      } else {
        state.replay = { ...state.replay, playing: true, intervalMs: intervalMs ?? 800 };
      }
    },
    playReplay: (intervalMs: number) => {
      calls.playReplay.push(intervalMs);
      state.replay = { ...state.replay, playing: true, intervalMs };
    },
    stepReplay: vi.fn(),
    stepReplayBack: async () => false,
    stopReplay: () => {
      calls.stopReplay += 1;
      state.replay = {
        active: false,
        playing: false,
        cursorTime: null,
        nextTime: null,
        remaining: 0,
        intervalMs: 800,
      };
    },
    getWorkspaceState: () => ({}),
    applyWorkspaceState: vi.fn(),
    setLayout: vi.fn(),
    getIndicators: () => [],
    applyIndicatorTemplate: async () => ({ ok: true }),
    addNativeIndicator: (type: string, options?: { inputs?: Record<string, unknown> }) => {
      calls.addNativeIndicator.push({ type, options });
      if (!state.registered.has(type)) return false;
      return true;
    },
    drawTradeLevels: vi.fn(() => true),
    drawReplayMarkers: (markers: Array<{ time: number; price: number; side: "buy" | "sell"; label?: string }>) => {
      calls.drawReplayMarkers.push(markers);
      return true;
    },
    clearReplayMarkers: () => {
      calls.clearReplayMarkers += 1;
    },
    getVisibleRange: () => null,
    getBars: () => state.bars.map((bar) => ({ ...bar, volume: bar.volume ?? 0 })),
    setVisibleRange: vi.fn(() => true),
    setPriceStyle: vi.fn(() => true),
    subscribeBars: () => () => {},
    subscribeViewport: () => () => {},
    getDrawings: () => ({ version: 1, drawings: [] }),
    applyDrawingPlan: () => ({ ok: true, addedDrawings: 0, addedIndicators: 0 }),
    restoreDrawings: () => true,
  };
  const emitMarketChange = (symbol: string, timeframe: string) => {
    state.symbol = symbol;
    state.timeframe = timeframe;
    state.latestProps?.onMarketChange?.(symbol, timeframe);
    window.dispatchEvent(new CustomEvent("kova:market-change", { detail: { symbol, timeframe } }));
  };
  return { state, calls, reset, handle, emitMarketChange };
});

const providerMock = vi.hoisted(() => ({
  getBars: vi.fn(),
}));

vi.mock("@/components/charts/VelaPineChart", async () => {
  const React = await import("react");
  const { forwardRef, useEffect, useImperativeHandle } = React;
  return {
    VelaPineChart: forwardRef(function MockVelaPineChart(props: Record<string, unknown>, ref: unknown) {
      chartMock.state.latestProps = props as {
        onReady?: () => void;
        onMarketChange?: (symbol: string, timeframe: string) => void;
      };
      useImperativeHandle(ref as React.Ref<unknown>, () => chartMock.handle, []);
      useEffect(() => {
        (props.onReady as (() => void) | undefined)?.();
      }, []);
      return React.createElement("div", { "data-testid": "mock-vela-chart" });
    }),
  };
});

vi.mock("@/lib/velaKovaProvider", () => ({
  KOVA_STATUS_EVENT: "kova:market-status",
  KOVA_TIMEFRAMES: ["1", "3", "5", "15", "30", "60", "120", "240", "720", "D", "W", "M"],
  KovaMarketProvider: class {
    getBars(...args: unknown[]) {
      return providerMock.getBars(...args);
    }
  },
  dropFormingBars: (bars: Array<{ closed?: boolean }>) => bars.filter((bar) => bar.closed !== false),
  getKovaLastPrice: () => null,
}));

function makeBars(count = 60, stepMs = 3_600_000): TestBar[] {
  const base = 1_700_000_000_000;
  return Array.from({ length: count }, (_, i) => {
    const close = i < 25 ? 100 - i * 0.5 : 87.5 + (i - 24) * 2;
    return {
      time: base + i * stepMs,
      open: close - 0.2,
      high: close + 0.5,
      low: close - 0.5,
      close,
      volume: 10,
    };
  });
}

function renderPage(path = "/charts") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <MarketsPage />
    </MemoryRouter>,
  );
}

async function openReplayPaper() {
  const toggle = await screen.findByRole("button", { name: "Replay paper account" });
  fireEvent.click(toggle);
  await screen.findByRole("button", { name: "Buy / Long" });
}

async function openReplay() {
  renderPage();
  await screen.findByTestId("mock-vela-chart");
  await act(async () => {
    setMarketsPanel("replay");
  });
  await openReplayPaper();
  await waitFor(() => expect(providerMock.getBars).toHaveBeenCalledTimes(1));
  // The first sync tick after loadBars() draws the empty replay marker set;
  // waiting for it guarantees the engine is synced to the loaded bars.
  await waitFor(() => expect(chartMock.calls.drawReplayMarkers.length).toBeGreaterThan(0));
}

beforeEach(() => {
  chartMock.reset();
  chartMock.state.bars = makeBars();
  providerMock.getBars.mockReset();
  providerMock.getBars.mockImplementation(async (_symbol: string, timeframe: string, range?: { limit?: number }) => {
    const count = Math.min(range?.limit ?? 100, 60);
    const stepMs = timeframe === "15" ? 15 * 60_000 : 60 * 60_000;
    const bars = makeBars(count, stepMs);
    chartMock.state.bars = bars;
    return bars;
  });
  localStorage.clear();
  resetMarketsPanel();
});

afterEach(() => {
  act(() => resetMarketsPanel());
  localStorage.clear();
});

describe("FAVORITE_INDICATORS", () => {
  it("uses the native indicator types Vela actually registers", () => {
    const types = new Map(FAVORITE_INDICATORS.map((item) => [item.id, item.type]));
    expect(types.get("patterns")).toBe("candlestick-patterns");
    expect(types.get("regression")).toBe("linear-regression-channel");
    expect(types.get("big-trades")).toBe("bigtrades");
    for (const item of FAVORITE_INDICATORS) {
      expect(item.type).not.toBe("patterns");
      expect(item.type).not.toBe("regression-channel");
      expect(item.type).not.toBe("big-trades");
    }
  });

  it("keeps the default EURUSD tab bare for provider FX normalization", () => {
    expect(DEFAULT_CHART_TABS.find((tab) => tab.id === "tab-eurusd")?.symbol).toBe("EURUSD");
  });
});

describe("MarketsPage replay", () => {
  it("resets the paper account and reloads bars when replay is reopened", async () => {
    await openReplay();
    await waitFor(() => expect(providerMock.getBars).toHaveBeenCalledTimes(1));
    expect(chartMock.calls.startReplay).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Buy / Long" }));
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "Replay paper trading" }).textContent).toContain("Long 0.1 @");
    });

    fireEvent.click(screen.getByRole("button", { name: "Exit replay" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Replay paper trading" })).toBeNull());
    expect(chartMock.calls.stopReplay).toBeGreaterThanOrEqual(1);

    await act(async () => {
      setMarketsPanel("replay");
    });

    await waitFor(() => expect(chartMock.calls.startReplay).toBe(2));
    await waitFor(() => expect(providerMock.getBars).toHaveBeenCalledTimes(2));
    await openReplayPaper();
    await waitFor(() => {
      const card = screen.getByRole("region", { name: "Replay paper trading" });
      expect(card.textContent).not.toContain("Long 0.1 @");
    });
  });

  it("reloads replay bars when the market changes during replay", async () => {
    await openReplay();
    await waitFor(() => expect(providerMock.getBars).toHaveBeenCalledTimes(1));
    expect(providerMock.getBars).toHaveBeenLastCalledWith("BTCUSDT", "60", { limit: 500 });

    act(() => chartMock.emitMarketChange("ETHUSDT", "15"));

    await waitFor(() => expect(providerMock.getBars).toHaveBeenCalledTimes(2));
    expect(providerMock.getBars).toHaveBeenLastCalledWith("ETHUSDT", "15", { limit: 500 });
  });

  it("excludes the forming bar from replay history and backtests", async () => {
    const bars = makeBars(60);
    const formingTime = bars[bars.length - 1]!.time;
    const closedBars = bars.map((bar, index) =>
      index === bars.length - 1
        ? { ...bar, open: 1, high: 1, low: 1, close: 1, closed: false }
        : { ...bar, closed: true },
    );
    providerMock.getBars.mockImplementation(async () => {
      chartMock.state.bars = closedBars;
      return closedBars;
    });
    await openReplay();

    fireEvent.click(screen.getByRole("button", { name: "Run backtest" }));
    await screen.findByText(/Backtest complete/);
    const markers = chartMock.calls.drawReplayMarkers[chartMock.calls.drawReplayMarkers.length - 1] ?? [];
    expect(markers.length).toBeGreaterThan(0);
    expect(markers.every((marker) => marker.time !== formingTime)).toBe(true);
    expect(Math.max(...markers.map((marker) => marker.time))).toBeLessThan(formingTime);
  });

  it("keeps backtest markers across the 250 ms replay sync tick", async () => {
    await openReplay();
    await waitFor(() => expect(providerMock.getBars).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Run backtest" }));
    await screen.findByText(/Backtest complete/);
    const drawCount = chartMock.calls.drawReplayMarkers.length;
    expect(drawCount).toBeGreaterThan(0);
    expect(chartMock.calls.drawReplayMarkers[drawCount - 1]!.length).toBeGreaterThan(0);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(chartMock.calls.drawReplayMarkers.length).toBe(drawCount);
  });

  it("changes speed without starting playback and resumes at the chosen speed", async () => {
    await openReplay();

    const speed = screen.getByLabelText("Replay speed");
    fireEvent.change(speed, { target: { value: "1600" } });
    expect(chartMock.calls.playReplay).toEqual([]);
    expect(chartMock.state.replay.playing).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Play replay" }));
    expect(chartMock.calls.toggleReplayPlay).toEqual([1600]);
  });

  it("retries starting replay while chart history is still loading", async () => {
    const originalStart = chartMock.handle.startReplay;
    let attempts = 0;
    chartMock.handle.startReplay = async () => {
      attempts += 1;
      if (attempts === 1) return false;
      return originalStart();
    };
    try {
      renderPage();
      await screen.findByTestId("mock-vela-chart");
      await act(async () => {
        setMarketsPanel("replay");
      });
      await openReplayPaper();
      expect(attempts).toBeGreaterThanOrEqual(2);
      expect(screen.queryByText("No loaded history to replay yet.")).toBeNull();
    } finally {
      chartMock.handle.startReplay = originalStart;
    }
  });

  it("clears stale backtest stats when the market changes during replay", async () => {
    await openReplay();
    await waitFor(() => expect(providerMock.getBars).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Run backtest" }));
    await screen.findByText(/Backtest complete/);
    expect(screen.getByRole("region", { name: "Replay paper trading" }).textContent).toContain("Trades:");

    act(() => chartMock.emitMarketChange("ETHUSDT", "15"));
    await waitFor(() => expect(providerMock.getBars).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      const card = screen.getByRole("region", { name: "Replay paper trading" });
      expect(card.textContent).not.toContain("Trades:");
      expect(card.textContent).not.toContain("Backtest complete");
    });
  });
});

describe("MarketsPage favorite indicators", () => {
  it("reports a failed add instead of a fake success toast", async () => {
    renderPage();
    await screen.findByTestId("mock-vela-chart");
    act(() => setMarketsPanel("indicators"));

    fireEvent.click(screen.getByRole("button", { name: "+ Candlestick Patterns" }));
    expect(await screen.findByText("Added Candlestick Patterns to the chart.")).toBeInTheDocument();
    expect(chartMock.calls.addNativeIndicator.at(-1)?.type).toBe("candlestick-patterns");

    chartMock.state.registered.delete("bigtrades");
    fireEvent.click(screen.getByRole("button", { name: "+ Big Trades" }));
    expect(await screen.findByText("Could not add Big Trades to the chart.")).toBeInTheDocument();
  });
});

describe("MarketsPage LuxAlgo library picker", () => {
  it("groups every LuxAlgo indicator by family with unique ids and types", () => {
    const grouped = LUX_PICKER_GROUPS.flatMap((group) => group.items.map((item) => ({ ...item, family: group.family })));
    expect(grouped).toHaveLength(38);
    expect(grouped).toHaveLength(LUX_INDICATOR_CATALOG.length);
    expect(new Set(grouped.map((item) => item.id)).size).toBe(38);
    expect(new Set(grouped.map((item) => item.type)).size).toBe(38);
    expect(LUX_PICKER_GROUPS.map((group) => group.family)).toEqual([
      "Trend",
      "Momentum",
      "Volatility",
      "Volume",
      "Session",
      "Pattern",
      "Structure",
      "Statistics",
    ]);
  });

  it("renders all LuxAlgo buttons, filters by search and adds the native indicator", async () => {
    renderPage();
    await screen.findByTestId("mock-vela-chart");
    act(() => setMarketsPanel("indicators"));

    const dialog = screen.getByRole("dialog", { name: "Favorite tools" });
    expect(within(dialog).getByText("38 indicators")).toBeInTheDocument();
    expect(within(dialog).getAllByRole("button", { name: /^\+ / })).toHaveLength(
      FAVORITE_INDICATORS.length + LUX_INDICATOR_CATALOG.length,
    );

    const search = screen.getByRole("searchbox", { name: "Search LuxAlgo indicators" });
    fireEvent.change(search, { target: { value: "halftrend" } });
    expect(within(dialog).getByRole("button", { name: "+ Halftrend" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "+ Wave Trend Oscillator" })).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "+ Halftrend" }));
    expect(await screen.findByText("Added Halftrend to the chart.")).toBeInTheDocument();
    expect(chartMock.calls.addNativeIndicator.at(-1)?.type).toBe("lux.halftrend");

    fireEvent.change(search, { target: { value: "momentum" } });
    expect(within(dialog).getByRole("button", { name: "+ Wave Trend Oscillator" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "+ Halftrend" })).toBeNull();

    fireEvent.change(search, { target: { value: "zzz-nothing" } });
    expect(within(dialog).getByText(/No LuxAlgo indicators match/)).toBeInTheDocument();
  });
});

describe("MarketsPage chart chrome", () => {
  it("does not render the old source badge over the chart", async () => {
    renderPage();
    await screen.findByTestId("mock-vela-chart");
    act(() => {
      window.dispatchEvent(
        new CustomEvent("kova:market-status", {
          detail: { symbol: "BTCUSDT", source: "kova", ok: false, state: "error", updatedAt: Date.now() },
        }),
      );
    });
    expect(screen.queryByTestId("lse-source-badge")).toBeNull();
  });

  it("opens the alerts panel from the price-scale + button with the last price", async () => {
    seedQuoteCache([
      {
        symbol: "BTCUSDT",
        name: "Bitcoin",
        exchange: "Binance · Spot",
        group: "crypto",
        price: 47000,
        pct: 1,
        open: 46500,
        high: 47100,
        low: 46400,
        volume: 1000,
        spark: [46500, 47000],
        live: true,
        updatedAt: Date.now(),
      },
    ]);
    renderPage();
    await screen.findByTestId("mock-vela-chart");
    fireEvent.click(screen.getByRole("button", { name: "Add alert at current price" }));
    expect(getActiveRightPanel()).toBe("alerts");
    expect(takePendingAlertPrice()).toBe(47000);
    act(() => resetActiveRightPanel());
  });
});

describe("MarketsPage chart accessibility", () => {
  it("offers zoom, reset and an OHLC table fallback with direction text", async () => {
    chartMock.state.bars = makeBars(650).map((bar, index) =>
      index % 2 === 0 ? bar : { ...bar, close: bar.open - 0.2 },
    );
    renderPage();
    await screen.findByTestId("mock-vela-chart");

    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset chart view" }));
    expect(chartMock.handle.setVisibleRange).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Data table" }));
    const table = screen.getByRole("table");
    expect(table).toHaveAccessibleName(/OHLC candles for BTCUSDT 60/);
    expect(within(table).getAllByRole("row")).toHaveLength(501);
    expect(within(table).getAllByText("Hollow").length).toBeGreaterThan(0);
    expect(within(table).getAllByText("Filled").length).toBeGreaterThan(0);
  });

  it("reveals candle values when the chart is focused and moved with the keyboard", async () => {
    renderPage();
    await screen.findByTestId("mock-vela-chart");
    const chart = screen.getByTestId("chart-focusable");
    chart.focus();
    expect(chart).toHaveFocus();
    const readout = screen.getByTestId("chart-candle-readout");
    expect(readout).toHaveTextContent(/O /);
    expect(readout).toHaveTextContent(/H /);
    expect(readout).toHaveTextContent(/L /);
    expect(readout).toHaveTextContent(/C /);
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    expect(readout).toHaveTextContent(/Up|Down|Flat/);
  });
});

describe("MarketsPage replay chrome", () => {
  it("keeps the paper account closed by default and shows the bar countdown", async () => {
    renderPage();
    await screen.findByTestId("mock-vela-chart");
    await act(async () => {
      setMarketsPanel("replay");
    });
    await screen.findByRole("button", { name: "Replay paper account" });
    expect(screen.queryByRole("region", { name: "Replay paper trading" })).toBeNull();
    expect(screen.getByText("49 left")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Step one bar back" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Step one bar forward" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose replay start bar" })).toBeInTheDocument();
  });
});
