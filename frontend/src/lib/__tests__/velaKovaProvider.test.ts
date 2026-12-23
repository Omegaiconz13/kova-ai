import { afterEach, describe, expect, it, vi } from "vitest";
import { setApiAuthKey } from "@/lib/apiAuth";
import { formatTimeframeLabel, loadAiChartBars } from "@/lib/chartAi";
import { cryptoIconUrl, lseIconUrl, symbolIconUrl } from "@/lib/velaKovaIcons";
import { DataUnavailableError } from "@luxalgo/vela";
import { KOVA_STATUS_EVENT, KovaMarketProvider, dropFormingBars, getKovaStatus, isFormingBar, notifyKovaStatus, resetStreamHealth, streamPlan, toVelaBars } from "@/lib/velaKovaProvider";

vi.mock("@luxalgo/vela", () => ({
  DataUnavailableError: class DataUnavailableError extends Error {
    constructor(_details: unknown, message?: string) {
      super(message ?? "data unavailable");
    }
  },
}));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("streamPlan", () => {
  it("streams major spot pairs over Binance WebSocket", () => {
    expect(streamPlan("BTCUSDT", "60")).toEqual({
      kind: "binance",
      futures: false,
      symbol: "BTCUSDT",
      interval: "1h",
    });
    expect(streamPlan("ETHUSDT", "1")).toEqual({
      kind: "binance",
      futures: false,
      symbol: "ETHUSDT",
      interval: "1m",
    });
    expect(streamPlan("SOLUSDT", "5")).toEqual({
      kind: "binance",
      futures: false,
      symbol: "SOLUSDT",
      interval: "5m",
    });
    expect(streamPlan("DOGEUSDT", "15")).toEqual({
      kind: "binance",
      futures: false,
      symbol: "DOGEUSDT",
      interval: "15m",
    });
    expect(streamPlan("AVAXUSDT", "60")).toEqual({
      kind: "binance",
      futures: false,
      symbol: "AVAXUSDT",
      interval: "1h",
    });
    expect(streamPlan("BTCUSDC", "60")).toEqual({
      kind: "binance",
      futures: false,
      symbol: "BTCUSDC",
      interval: "1h",
    });
  });

  it("maps all twelve chart timeframes to Binance intervals", () => {
    const expected: Record<string, string> = {
      "1": "1m",
      "3": "3m",
      "5": "5m",
      "15": "15m",
      "30": "30m",
      "60": "1h",
      "120": "2h",
      "240": "4h",
      "720": "12h",
      D: "1d",
      W: "1w",
      M: "1M",
    };
    for (const [timeframe, interval] of Object.entries(expected)) {
      expect(streamPlan("BTCUSDT", timeframe)).toEqual({
        kind: "binance",
        futures: false,
        symbol: "BTCUSDT",
        interval,
      });
    }
  });

  it("keeps venue-qualified crypto on its venue stream", () => {
    expect(streamPlan("BTCUSDT.P", "60")).toEqual({
      kind: "binance",
      futures: true,
      symbol: "BTCUSDT",
      interval: "1h",
    });
    expect(streamPlan("BTCUSDT.BYBIT.P", "60")).toEqual({
      kind: "bybit",
      linear: true,
      symbol: "BTCUSDT",
      interval: "60",
    });
    expect(streamPlan("BTC-USDT.OKX", "60")).toEqual({
      kind: "okx",
      instId: "BTC-USDT",
      bar: "1H",
    });
    expect(streamPlan("BTCUSDT.HYPERLIQUID", "60")).toEqual({
      kind: "hyperliquid",
      coin: "BTC",
      interval: "1h",
    });
  });

  it("polls non-crypto symbols instead of opening a crypto stream", () => {
    expect(streamPlan("EURUSD", "60")).toBeNull();
    expect(streamPlan("NVDA", "60")).toBeNull();
  });
});

describe("KovaMarketProvider FX resolution", () => {
  it("exposes bare FX pairs when the backend lists Yahoo-style tickers", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        ok: true,
        symbols: [
          { ticker: "EURUSD=X", description: "Euro / US Dollar", type: "forex", prefix: "FX", market: "forex" },
          { ticker: "GBPUSD=X", description: "British Pound / US Dollar", type: "forex", prefix: "FX", market: "forex" },
          { ticker: "BTCUSDT", description: "Bitcoin / TetherUS", type: "crypto" },
          { ticker: "NVDA", description: "NVIDIA Corp.", type: "stock", prefix: "NASDAQ" },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new KovaMarketProvider();
    const symbols = await provider.listSymbols();
    const tickers = symbols.map((symbol) => symbol.ticker);

    expect(tickers).toContain("EURUSD");
    expect(tickers).toContain("GBPUSD");
    expect(tickers).not.toContain("EURUSD=X");
    expect(tickers).toContain("BTCUSDT");
    expect(tickers).toContain("NVDA");
  });

  it("deduplicates bare and Yahoo-style FX aliases", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        ok: true,
        symbols: [
          { ticker: "EURUSD", description: "Euro / US Dollar", type: "forex", prefix: "FX" },
          { ticker: "EURUSD=X", description: "Euro / US Dollar", type: "forex", prefix: "FX" },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new KovaMarketProvider();
    const symbols = await provider.listSymbols();

    expect(symbols.filter((symbol) => symbol.ticker === "EURUSD")).toHaveLength(1);
  });

  it("normalizes bare EURUSD to the Yahoo-style feed symbol and requests bars", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        ok: true,
        symbol: "EURUSD=X",
        timeframe: "60",
        bars: [
          { time: 1_700_000_000_000, open: 1.08, high: 1.09, low: 1.07, close: 1.085, volume: 0 },
          { time: 1_700_003_600_000, open: 1.085, high: 1.095, low: 1.08, close: 1.09, volume: 0 },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new KovaMarketProvider();
    const bars = await provider.getBars("EURUSD", "60", { limit: 2 });

    expect(bars).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/markets/feed/bars?");
    expect(url).toContain("symbol=EURUSD%3DX");
    expect(url).toContain("timeframe=60");
    expect(url).toContain("limit=2");
    expect(init.headers).toEqual({});
  });

  it("normalizes EURUSD=X back to bare EURUSD in symbol info", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        ok: true,
        ticker: "EURUSD=X",
        tickerid: "EURUSD=X",
        description: "Euro / US Dollar",
        type: "forex",
        exchange: "FX",
        mintick: 0.00001,
        pricescale: 100000,
        timezone: "Etc/UTC",
        session: "24x7",
        timeframes: { finest: "1", default: "D" },
        venue: "yahoo",
        venueSymbol: "EURUSD=X",
        logoKey: "EURUSD=X",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new KovaMarketProvider();
    const info = await provider.getSymbolInfo("EURUSD");

    expect(info.ticker).toBe("EURUSD");
    expect(info.tickerid).toBe("EURUSD");
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toContain("/api/markets/feed/symbol-info?");
    expect(url).toContain("symbol=EURUSD%3DX");
  });

  it("sends auth headers on feed requests", async () => {
    setApiAuthKey("token-123");
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        ok: true,
        bars: [{ time: 1_700_000_000_000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 0 }],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new KovaMarketProvider();
    await provider.getBars("EURUSD", "60", { limit: 2 });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual({ Authorization: "Bearer token-123" });
  });
});

describe("loadAiChartBars", () => {
  it("loads venue-qualified crypto and every timeframe from the unified feed", async () => {
    setApiAuthKey("token-abc");
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        ok: true,
        bars: [
          { time: 1_700_000_000_000, open: 100, high: 110, low: 90, close: 105, volume: 12 },
          { time: 1_700_000_180_000, open: 105, high: 115, low: 100, close: 112, volume: 8 },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const bars = await loadAiChartBars("BTCUSDT.P", "3", null, 300);

    expect(bars).toHaveLength(2);
    expect(bars[0]).toMatchObject({ time: 1_700_000_000_000, open: 100, close: 105 });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/markets/feed/bars?symbol=BTCUSDT.P&timeframe=3&limit=300");
    expect(init.headers).toEqual({ Authorization: "Bearer token-abc" });
  });

  it("routes stocks, FX and Coinbase crypto through the unified feed", async () => {
    const fetchMock = vi.fn().mockImplementation(async () =>
      jsonResponse({
        ok: true,
        bars: [{ time: 1_700_000_000_000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await loadAiChartBars("BTC-USD.COINBASE", "120", null, 50);
    await loadAiChartBars("EURUSD", "720", null, 50);
    await loadAiChartBars("NVDA", "M", null, 50);

    const urls = fetchMock.mock.calls.map((call) => call[0] as string);
    expect(urls).toEqual([
      "/api/markets/feed/bars?symbol=BTC-USD.COINBASE&timeframe=120&limit=50",
      "/api/markets/feed/bars?symbol=EURUSD&timeframe=720&limit=50",
      "/api/markets/feed/bars?symbol=NVDA&timeframe=M&limit=50",
    ]);
  });

  it("normalizes second-based bar timestamps and surfaces feed errors", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        ok: true,
        bars: [{ time: 1_700_000_000, open: 10, high: 12, low: 9, close: 11, volume: 3 }],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const bars = await loadAiChartBars("AAPL", "D", null, 10);
    expect(bars[0]?.time).toBe(1_700_000_000_000);

    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: false, error: "no bars for EURUSD" }));
    await expect(loadAiChartBars("EURUSD", "60", null, 10)).rejects.toThrow("no bars for EURUSD");
  });

  it("requests the visible range and rejects when no candles fall inside it", async () => {
    setApiAuthKey("token-abc");
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        ok: true,
        bars: [
          { time: 1_700_000_000_000, open: 100, high: 110, low: 90, close: 105, volume: 12 },
          { time: 1_700_000_180_000, open: 105, high: 115, low: 100, close: 112, volume: 8 },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      loadAiChartBars("BTCUSDT.P", "3", { from: 1_800_000_000_000, to: 1_800_003_600_000 }, 300),
    ).rejects.toThrow("No visible candles are available for BTCUSDT.P in the selected range.");
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("from=1799999712000");
    expect(url).toContain("to=1800003672000");
  });

  it("returns only the candles inside the visible range", async () => {
    setApiAuthKey("token-abc");
    const base = 1_700_000_000_000;
    const bars = Array.from({ length: 30 }, (_, index) => ({
      time: base + index * 180_000,
      open: 100,
      high: 110,
      low: 90,
      close: 105,
      volume: 12,
    }));
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true, bars }));
    vi.stubGlobal("fetch", fetchMock);

    const visible = await loadAiChartBars(
      "BTCUSDT.P",
      "3",
      { from: base + 10 * 180_000, to: base + 25 * 180_000 },
      300,
    );
    expect(visible).toHaveLength(17);
    expect(visible[0]?.time).toBe(base + 9 * 180_000);
    expect(visible[visible.length - 1]?.time).toBe(base + 25 * 180_000);
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("from=");
    expect(url).toContain("to=");
  });

  it("labels all twelve chart timeframes", () => {
    expect(formatTimeframeLabel("3")).toBe("3m");
    expect(formatTimeframeLabel("120")).toBe("2h");
    expect(formatTimeframeLabel("720")).toBe("12h");
    expect(formatTimeframeLabel("M")).toBe("1M");
  });
});

describe("symbol icons", () => {
  const missingSeeds = ["SHIB", "NEAR", "APT", "ARB", "OP", "SUI", "INJ", "PEPE", "TIA", "WIF", "TON"];

  it("uses local assets for known crypto pairs", () => {
    expect(cryptoIconUrl("BTCUSDT")).toBe("/symbol-icons/btc.svg");
    expect(cryptoIconUrl("ETHUSDT")).toBe("/symbol-icons/eth.svg");
    expect(cryptoIconUrl("BTCUSDC")).toBe("/symbol-icons/btc.svg");
  });

  it("resolves venue-qualified crypto to the underlying local asset", () => {
    expect(cryptoIconUrl("BTCUSDT.P")).toBe("/symbol-icons/btc.svg");
    expect(cryptoIconUrl("BTC-USDT.OKX")).toBe("/symbol-icons/btc.svg");
    expect(cryptoIconUrl("BTC-USD.COINBASE")).toBe("/symbol-icons/btc.svg");
    expect(cryptoIconUrl("BTC-PERPETUAL.DERIBIT")).toBe("/symbol-icons/btc.svg");
    expect(cryptoIconUrl("XBTUSD.KRAKEN")).toBe("/symbol-icons/btc.svg");
    expect(symbolIconUrl("BTCUSDT.P")).toBe("/symbol-icons/btc.svg");
    expect(symbolIconUrl("BTC-USD.COINBASE")).toBe("/symbol-icons/btc.svg");
  });

  it("returns inline monograms instead of CDN URLs for unknown crypto", () => {
    for (const base of missingSeeds) {
      const url = cryptoIconUrl(`${base}USDT`);
      expect(url.startsWith("data:image/svg+xml")).toBe(true);
      expect(url).not.toContain("cdn.jsdelivr.net");
      expect(url).not.toMatch(/^https?:/);
      expect(decodeURIComponent(url)).toContain(`>${base}<`);
      expect(symbolIconUrl(`${base}USDT`, "crypto")).toBe(url);
    }
    expect(cryptoIconUrl("UNKNOWNUSDT")).toMatch(/^data:image\/svg\+xml/);
    expect(cryptoIconUrl("UNKNOWNUSDT")).not.toContain("cdn.jsdelivr.net");
  });

  it("keeps local FX and stock icons including Yahoo-style FX aliases", () => {
    expect(lseIconUrl("EURUSD")).toBe("/symbol-icons/eurusd.svg");
    expect(lseIconUrl("EURUSD=X")).toBe("/symbol-icons/eurusd.svg");
    expect(symbolIconUrl("EURUSD")).toBe("/symbol-icons/eurusd.svg");
    expect(symbolIconUrl("EURUSD=X")).toBe("/symbol-icons/eurusd.svg");
    expect(symbolIconUrl("NVDA")).toBe("/symbol-icons/nvda.svg");
    expect(symbolIconUrl("XAUUSD")).toBe("/symbol-icons/xauusd.svg");
  });
});

describe("toVelaBars", () => {
  it("normalizes seconds to ms, sorts and dedupes by time", () => {
    const bars = toVelaBars({
      bars: [
        { time: 1_700_003_600, open: "1.09", high: "1.10", low: "1.08", close: "1.095", volume: "12" },
        { time: 1_700_000_000_000, open: 1.08, high: 1.09, low: 1.07, close: 1.085, volume: 10 },
        { time: 1_700_000_000, open: 1.08, high: 1.09, low: 1.07, close: 1.086, volume: 11 },
      ],
    });
    expect(bars).toEqual([
      { time: 1_700_000_000_000, open: 1.08, high: 1.09, low: 1.07, close: 1.086, volume: 11 },
      { time: 1_700_003_600_000, open: 1.09, high: 1.1, low: 1.08, close: 1.095, volume: 12 },
    ]);
  });

  it("drops rows with missing, empty, non-finite or non-positive values", () => {
    const bars = toVelaBars({
      bars: [
        null as unknown as Record<string, unknown>,
        { time: null, open: null, high: null, low: null, close: null },
        { time: "", open: 1, high: 1, low: 1, close: 1 },
        { time: 1_700_000_000_000, open: 0, high: 1, low: 1, close: 1 },
        { time: 1_700_000_000_000, open: 1, high: 1, low: 1, close: -1 },
        { time: 1_700_000_000_000, open: 1, high: "bad", low: 1, close: 1 },
        { time: 1_700_000_000_000, open: 1, high: 2, low: 0.5, close: 1.5, volume: "bad" },
      ],
    });
    expect(bars).toEqual([{ time: 1_700_000_000_000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 0 }]);
  });

  it("returns an empty array for missing or malformed payloads", () => {
    expect(toVelaBars({})).toEqual([]);
    expect(toVelaBars({ bars: "nope" as unknown as Array<Record<string, unknown>> })).toEqual([]);
  });

  it("preserves the backend closed flag and drops forming bars on demand", () => {
    const bars = toVelaBars({
      bars: [
        { time: 1_700_000_000_000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10, closed: true },
        { time: 1_700_003_600_000, open: 1.5, high: 2, low: 1, close: 1.8, volume: 5, closed: false },
      ],
    });
    expect(bars.map((bar) => bar.closed)).toEqual([true, false]);
    expect(isFormingBar(bars[0]!)).toBe(false);
    expect(isFormingBar(bars[1]!)).toBe(true);
    expect(dropFormingBars(bars)).toEqual([bars[0]]);
    expect(dropFormingBars(toVelaBars({ bars: [{ time: 1_700_000_000_000, open: 1, high: 2, low: 0.5, close: 1.5 }] }))).toHaveLength(1);
  });
});

describe("streamPlan edge cases", () => {
  it("trims input and strips provider prefixes from futures symbols", () => {
    expect(streamPlan("  btcusdt  ", "60")).toEqual({ kind: "binance", futures: false, symbol: "BTCUSDT", interval: "1h" });
    expect(streamPlan("BINANCE:BTCUSDT.P", "60")).toEqual({ kind: "binance", futures: true, symbol: "BTCUSDT", interval: "1h" });
    expect(streamPlan("KOVA:BINANCE:BTCUSDT.P", "60")).toEqual({ kind: "binance", futures: true, symbol: "BTCUSDT", interval: "1h" });
    expect(streamPlan("BINANCE:BTCUSDT.BINANCEFUTURES", "60")).toEqual({ kind: "binance", futures: true, symbol: "BTCUSDT", interval: "1h" });
    expect(streamPlan("BINANCE:BTCUSDT", "60")).toEqual({ kind: "binance", futures: false, symbol: "BTCUSDT", interval: "1h" });
  });

  it("normalizes hyphenated Hyperliquid coins", () => {
    expect(streamPlan("BTC-USD.HYPERLIQUID", "60")).toEqual({ kind: "hyperliquid", coin: "BTC", interval: "1h" });
    expect(streamPlan("BTC/USD.HYPERLIQUID", "60")).toEqual({ kind: "hyperliquid", coin: "BTC", interval: "1h" });
    expect(streamPlan("ETHUSDT.HYPERLIQUID", "D")).toEqual({ kind: "hyperliquid", coin: "ETH", interval: "1d" });
  });

  it("maps venue timeframes and rejects unknown venues/timeframes", () => {
    expect(streamPlan("BTCUSDT.BYBIT.P", "D")).toEqual({ kind: "bybit", linear: true, symbol: "BTCUSDT", interval: "D" });
    expect(streamPlan("BTCUSDT.BYBIT", "W")).toEqual({ kind: "bybit", linear: false, symbol: "BTCUSDT", interval: "W" });
    expect(streamPlan("BTC-USDT.OKX.P", "60")).toEqual({ kind: "okx", instId: "BTC-USDT-SWAP", bar: "1H" });
    expect(streamPlan("BTC-USDT-SWAP.OKX.P", "60")).toEqual({ kind: "okx", instId: "BTC-USDT-SWAP", bar: "1H" });
    expect(streamPlan("BTCUSDT", "480")).toEqual({ kind: "binance", futures: false, symbol: "BTCUSDT", interval: "8h" });
    expect(streamPlan("BTCUSDT", "bogus")).toBeNull();
    expect(streamPlan("BTCUSDT.UNKNOWNVENUE", "60")).toBeNull();
    expect(streamPlan("", "60")).toBeNull();
  });
});

describe("KovaMarketProvider error paths and metadata", () => {
  it("returns [] and records an error status when the feed reports ok:false", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ ok: false, error: "no bars for BTCUSDT" })));
    const provider = new KovaMarketProvider();
    await expect(provider.getBars("BTCUSDT", "60", { limit: 10 })).resolves.toEqual([]);
    expect(getKovaStatus()).toMatchObject({ symbol: "BTCUSDT", ok: false, state: "error", message: "no bars for BTCUSDT" });
  });

  it("throws DataUnavailableError for unsupported_timeframe", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ ok: false, code: "unsupported_timeframe", error: "timeframe 1M not served" })),
    );
    const provider = new KovaMarketProvider();
    await expect(provider.getBars("BTCUSDT", "1M", { limit: 10 })).rejects.toBeInstanceOf(DataUnavailableError);
    expect(getKovaStatus()).toMatchObject({ symbol: "BTCUSDT", ok: false, state: "unsupported", message: "timeframe 1M not served" });
  });

  it("returns [] and records an error status for empty bars and network failures", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ ok: true, bars: [] })));
    const provider = new KovaMarketProvider();
    await expect(provider.getBars("BTCUSDT", "60", { limit: 10 })).resolves.toEqual([]);
    expect(getKovaStatus()).toMatchObject({ state: "error", message: "No data bars for BTCUSDT (60)." });

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    await expect(provider.getBars("BTCUSDT", "60", { limit: 10 })).resolves.toEqual([]);
    expect(getKovaStatus()).toMatchObject({ state: "error", message: "Market feed is not reachable." });

    const abortError = Object.assign(new Error("aborted"), { name: "AbortError" });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abortError));
    await expect(provider.getBars("BTCUSDT", "60", { limit: 10 })).resolves.toEqual([]);
    expect(getKovaStatus()).toMatchObject({ state: "error", message: "Market data request timed out." });
  });

  it("clamps limits and omits non-finite range bounds", async () => {
    const fetchMock = vi.fn().mockImplementation(async () =>
      jsonResponse({ ok: true, bars: [{ time: 1_700_000_000_000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 0 }] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const provider = new KovaMarketProvider();
    await provider.getBars("BTCUSDT", "60", { limit: 0 });
    await provider.getBars("BTCUSDT", "60", { limit: 99_999 });
    await provider.getBars("BTCUSDT", "60", { limit: NaN });
    await provider.getBars("BTCUSDT", "60", { limit: 10, from: 1_700_000_000_000, to: 1_700_003_600_000 });
    await provider.getBars("BTCUSDT", "60", { limit: 10, from: NaN, to: NaN });
    const urls = fetchMock.mock.calls.map((call) => call[0] as string);
    expect(urls[0]).toContain("limit=2");
    expect(urls[1]).toContain("limit=5000");
    expect(urls[2]).toContain("limit=500");
    expect(urls[3]).toContain("from=1700000000000");
    expect(urls[3]).toContain("to=1700003600000");
    expect(urls[4]).not.toContain("from=");
    expect(urls[4]).not.toContain("to=");
  });

  it("falls back to local symbol metadata when symbol-info fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const provider = new KovaMarketProvider();
    await expect(provider.getSymbolInfo("EURUSD=X")).resolves.toMatchObject({
      ticker: "EURUSD",
      type: "forex",
      exchange: "FX · OANDA",
      mintick: 0.00001,
      pricescale: 100000,
      volume: false,
      currency: "USD",
    });
    await expect(provider.getSymbolInfo("BTCUSDT")).resolves.toMatchObject({ ticker: "BTCUSDT", type: "crypto", volume: true });
    await expect(provider.getSymbolInfo("NVDA")).resolves.toMatchObject({ ticker: "NVDA", type: "stock", exchange: "NASDAQ", volume: true });
  });

  it("fills symbol-info defaults when the backend omits optional fields", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ ok: true, ticker: "EURUSD=X", description: "Euro / US Dollar", type: "forex" })),
    );
    const provider = new KovaMarketProvider();
    await expect(provider.getSymbolInfo("EURUSD")).resolves.toMatchObject({
      ticker: "EURUSD",
      description: "Euro / US Dollar",
      type: "forex",
      exchange: "Kova",
      mintick: 0.01,
      pricescale: 100,
      timezone: "Etc/UTC",
      session: "24x7",
      timeframes: { finest: "1", default: "D" },
      volume: true,
      ohlc: true,
      currency: "USD",
      delayMinutes: 0,
      contractUnit: 1,
      priceType: "last",
      venue: "kova",
      venueSymbol: "EURUSD=X",
      logoKey: "EURUSD",
    });
  });

  it("does not cache the fallback symbol list after a transient failure", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          symbols: [
            { ticker: "EURUSD=X", description: "Euro / US Dollar", type: "forex" },
            { ticker: "BTCUSDT", description: "Bitcoin / TetherUS", type: "crypto" },
          ],
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const provider = new KovaMarketProvider();
    const fallback = await provider.listSymbols();
    expect(fallback.some((symbol) => symbol.ticker === "BTCUSDT")).toBe(true);
    expect(fallback.some((symbol) => symbol.ticker === "NVDA")).toBe(true);
    const live = await provider.listSymbols();
    expect(live.map((symbol) => symbol.ticker)).toEqual(["EURUSD", "BTCUSDT"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("skips malformed and duplicate symbols from the backend list", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          ok: true,
          symbols: [
            null,
            { ticker: "" },
            { ticker: "EURUSD=X", description: "Euro", type: "forex", prefix: "FX", market: "forex" },
            { ticker: "EURUSD", description: "Euro duplicate", type: "forex" },
            { ticker: "NVDA", description: "NVIDIA", type: "stock", prefix: "NASDAQ" },
          ],
        }),
      ),
    );
    const provider = new KovaMarketProvider();
    const symbols = await provider.listSymbols();
    expect(symbols).toEqual([
      { ticker: "EURUSD", description: "Euro", type: "forex", prefix: "FX", market: "forex" },
      { ticker: "NVDA", description: "NVIDIA", type: "stock", prefix: "NASDAQ" },
    ]);
  });

  it("publishes the latest status and dispatches a window event", () => {
    const listener = vi.fn();
    window.addEventListener(KOVA_STATUS_EVENT, listener as EventListener);
    notifyKovaStatus({ symbol: "BTCUSDT", source: "kova", ok: true, state: "ready", updatedAt: 123 });
    expect(getKovaStatus()).toMatchObject({ symbol: "BTCUSDT", state: "ready", updatedAt: 123 });
    expect(listener).toHaveBeenCalledTimes(1);
    const event = listener.mock.calls[0]![0] as CustomEvent;
    expect(event.detail).toMatchObject({ symbol: "BTCUSDT", state: "ready" });
    window.removeEventListener(KOVA_STATUS_EVENT, listener as EventListener);
  });

  it("resolves symbol icons from descriptors", () => {
    const provider = new KovaMarketProvider();
    expect(provider.resolveSymbolIcon({ ticker: "BTCUSDT", description: "Bitcoin", type: "crypto" })).toBe("/symbol-icons/btc.svg");
    expect(provider.resolveSymbolIcon({ ticker: "EURUSD", description: "Euro", type: "forex" })).toBe("/symbol-icons/eurusd.svg");
    expect(provider.resolveSymbolIcon({ ticker: "NVDA", description: "NVIDIA", type: "stock" })).toBe("/symbol-icons/nvda.svg");
  });
});

describe("KovaMarketProvider live subscription", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetStreamHealth();
    vi.unstubAllGlobals();
  });

  it("falls back to polling when the Binance WebSocket fails and remembers the failure", async () => {
    vi.useFakeTimers();
    const sockets: Array<{ url: string; fail: () => void }> = [];
    class FailingSocket {
      static OPEN = 1;
      readyState = 0;
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      constructor(public url: string) {
        sockets.push(this);
      }
      close() {
        this.readyState = 3;
      }
      send() {}
      fail() {
        this.readyState = 3;
        this.onerror?.();
        this.onclose?.();
      }
    }
    vi.stubGlobal("WebSocket", FailingSocket);
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        ok: true,
        bars: [
          { time: 1_700_000_000, open: 100, high: 101, low: 99, close: 100.5, volume: 5 },
          { time: 1_700_000_060, open: 100.5, high: 102, low: 100, close: 101.5, volume: 6 },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const provider = new KovaMarketProvider();
    const bars: Array<{ time: number; open: number; high: number; low: number; close: number; volume?: number }> = [];
    const unsubscribe = provider.subscribe("BTCUSDT", "60", (bar) => bars.push(bar));
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toBe("wss://stream.binance.com:9443/ws/btcusdt@kline_1h");
    sockets[0]!.fail();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetchMock).toHaveBeenCalled();
    const url = String(fetchMock.mock.calls[0]![0]);
    expect(url).toContain("/api/markets/feed/bars");
    expect(url).toContain("symbol=BTCUSDT");
    expect(url).toContain("timeframe=60");
    expect(url).toContain("limit=2");
    expect(bars.map((bar) => bar.time)).toEqual([1_700_000_000_000, 1_700_000_060_000]);
    expect(bars[1]).toMatchObject({ open: 100.5, high: 102, low: 100, close: 101.5, volume: 6 });
    unsubscribe();

    const second = provider.subscribe("BTCUSDT", "60", () => {});
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    second();
  });

  it("delivers Binance kline frames when the WebSocket opens", () => {
    class OpenSocket {
      static OPEN = 1;
      readyState = 0;
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      constructor(public url: string) {}
      close() {
        this.readyState = 3;
      }
      send() {}
      open() {
        this.readyState = 1;
        this.onopen?.();
      }
      emit(payload: unknown) {
        this.onmessage?.({ data: JSON.stringify(payload) });
      }
    }
    const sockets: OpenSocket[] = [];
    vi.stubGlobal(
      "WebSocket",
      class extends OpenSocket {
        constructor(url: string) {
          super(url);
          sockets.push(this);
        }
      },
    );
    const provider = new KovaMarketProvider();
    const bars: Array<{ time: number; close: number }> = [];
    const unsubscribe = provider.subscribe("BTCUSDT", "60", (bar) => bars.push({ time: bar.time, close: bar.close }));
    sockets[0]!.open();
    sockets[0]!.emit({ k: { t: 1_700_000_000_000, o: "100", h: "101", l: "99", c: "100.5", v: "5" } });
    expect(bars).toEqual([{ time: 1_700_000_000_000, close: 100.5 }]);
    unsubscribe();
  });

  it("carries the forming/closed flag on streamed kline frames", () => {
    class OpenSocket {
      static OPEN = 1;
      readyState = 0;
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      constructor(public url: string) {}
      close() {
        this.readyState = 3;
      }
      send() {}
      open() {
        this.readyState = 1;
        this.onopen?.();
      }
      emit(payload: unknown) {
        this.onmessage?.({ data: JSON.stringify(payload) });
      }
    }
    const sockets: OpenSocket[] = [];
    vi.stubGlobal(
      "WebSocket",
      class extends OpenSocket {
        constructor(url: string) {
          super(url);
          sockets.push(this);
        }
      },
    );
    const provider = new KovaMarketProvider();
    const bars: Array<{ time: number; closed?: boolean }> = [];
    const unsubscribe = provider.subscribe("BTCUSDT", "60", (bar) => bars.push({ time: bar.time, closed: (bar as { closed?: boolean }).closed }));
    sockets[0]!.open();
    sockets[0]!.emit({ k: { t: 1_700_000_000_000, o: "100", h: "101", l: "99", c: "100.5", v: "5", x: false } });
    sockets[0]!.emit({ k: { t: 1_700_000_000_000, o: "100", h: "101", l: "99", c: "100.6", v: "6", x: true } });
    expect(bars).toEqual([
      { time: 1_700_000_000_000, closed: false },
      { time: 1_700_000_000_000, closed: true },
    ]);
    unsubscribe();
  });
});
