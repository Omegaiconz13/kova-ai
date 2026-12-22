import { describe, expect, it } from "vitest";
import { ReplayTradingEngine, runSmaBacktest, type ReplayBar } from "@/lib/kovaReplayTrading";

function bar(time: number, open: number, high: number, low: number, close: number, volume = 100): ReplayBar {
  return { time, open, high, low, close, volume };
}

describe("ReplayTradingEngine", () => {
  it("fills a market order at the revealed bar and marks equity", () => {
    const engine = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0, slippageBps: 0 });
    const first = bar(1_000, 100, 101, 99, 100);
    engine.syncToBars([first], 1_000);
    expect(engine.getSnapshot().equity).toBe(10_000);

    const result = engine.placeOrder({ side: "buy", type: "market", qty: 2 }, first);
    expect(result).toEqual({ ok: true, filled: true });
    const snapshot = engine.getSnapshot();
    expect(snapshot.position).toMatchObject({ side: "long", qty: 2, entry: 100 });
    expect(snapshot.equity).toBe(10_000);
  });

  it("does not trade bars before the replay baseline", () => {
    const engine = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0, slippageBps: 0 });
    const bars = [bar(1_000, 100, 110, 90, 100), bar(2_000, 100, 120, 95, 110), bar(3_000, 110, 130, 100, 120)];
    engine.syncToBars(bars, 2_000);
    const snapshot = engine.getSnapshot();
    expect(snapshot.trades).toHaveLength(0);
    expect(snapshot.lastPrice).toBe(110);
    expect(snapshot.equityCurve).toHaveLength(1);
  });

  it("closes a long at take profit and records the trade", () => {
    const engine = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0, slippageBps: 0 });
    const first = bar(1_000, 100, 101, 99, 100);
    engine.syncToBars([first], 1_000);
    engine.placeOrder({ side: "buy", type: "market", qty: 1, tp: 110, sl: 90 }, first);
    const next = bar(2_000, 100, 112, 98, 108);
    engine.syncToBars([first, next], 2_000);
    const snapshot = engine.getSnapshot();
    expect(snapshot.position).toBeNull();
    expect(snapshot.trades).toHaveLength(1);
    expect(snapshot.trades[0]).toMatchObject({ side: "long", entry: 100, exit: 110, reason: "take profit" });
    expect(snapshot.trades[0]!.pnl).toBeCloseTo(10);
    expect(snapshot.equity).toBeCloseTo(10_010);
  });

  it("fills a pending limit order when price trades through it", () => {
    const engine = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0, slippageBps: 0 });
    const first = bar(1_000, 100, 101, 99, 100);
    engine.syncToBars([first], 1_000);
    const placed = engine.placeOrder({ side: "buy", type: "limit", qty: 1, price: 95 }, first);
    expect(placed).toEqual({ ok: true, filled: false });
    expect(engine.getSnapshot().pendingOrders).toHaveLength(1);
    const next = bar(2_000, 96, 98, 94, 97);
    engine.syncToBars([first, next], 2_000);
    const snapshot = engine.getSnapshot();
    expect(snapshot.pendingOrders).toHaveLength(0);
    expect(snapshot.position).toMatchObject({ side: "long", qty: 1, entry: 95 });
  });

  it("resets the account when the replay cursor rewinds", () => {
    const engine = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0, slippageBps: 0 });
    const bars = [bar(1_000, 100, 101, 99, 100), bar(2_000, 100, 111, 99, 110), bar(3_000, 110, 121, 109, 120)];
    engine.syncToBars(bars, 1_000);
    engine.placeOrder({ side: "buy", type: "market", qty: 1 }, bars[0]!);
    engine.syncToBars(bars, 2_000);
    expect(engine.getSnapshot().unrealizedPnl).toBeCloseTo(10);
    engine.syncToBars(bars, 1_000);
    const snapshot = engine.getSnapshot();
    expect(snapshot.position).toBeNull();
    expect(snapshot.trades).toHaveLength(0);
    expect(snapshot.equity).toBe(10_000);
  });
});

describe("runSmaBacktest", () => {
  it("enters on a fast cross above the slow average and exits on a cross below", () => {
    const bars: ReplayBar[] = [];
    const closes = [10, 9, 8, 7, 8, 9, 10, 11, 12, 13, 12, 11, 10, 9, 8, 7, 6, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 14, 13];
    closes.forEach((close, index) => {
      bars.push(bar((index + 1) * 60_000, close, close + 0.5, close - 0.5, close));
    });
    const result = runSmaBacktest(bars, { fast: 3, slow: 5, feeRate: 0, slippageBps: 0 });
    expect(result.ok).toBe(true);
    expect(result.trades.length).toBeGreaterThan(0);
    expect(result.equityCurve.length).toBe(bars.length);
    expect(result.stats.totalTrades).toBe(result.trades.length);
    expect(Number.isFinite(result.stats.finalEquity)).toBe(true);
  });

  it("returns empty stats when there is not enough history", () => {
    const result = runSmaBacktest([bar(1_000, 100, 101, 99, 100)], { fast: 9, slow: 21 });
    expect(result.trades).toHaveLength(0);
    expect(result.stats.finalEquity).toBe(10_000);
    expect(result.stats.returnPct).toBe(0);
  });
});
