import { afterEach, describe, expect, it, vi } from "vitest";
import { setApiAuthKey } from "@/lib/apiAuth";
import { formatTimeframeLabel, loadAiChartBars } from "@/lib/chartAi";
import { cryptoIconUrl, lseIconUrl, symbolIconUrl } from "@/lib/velaKovaIcons";
import { KovaMarketProvider, streamPlan } from "@/lib/velaKovaProvider";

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
