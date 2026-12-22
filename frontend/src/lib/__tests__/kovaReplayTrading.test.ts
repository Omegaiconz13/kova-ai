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

  it("reset clears positions, trades, realized P&L, and equity curve for a clean re-entry", () => {
    const engine = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0.001, slippageBps: 0 });
    const bars = [bar(1_000, 100, 101, 99, 100), bar(2_000, 100, 111, 99, 110), bar(3_000, 110, 121, 109, 120)];
    engine.syncToBars(bars, 1_000);
    engine.placeOrder({ side: "buy", type: "market", qty: 1 }, bars[0]!);
    engine.syncToBars(bars, 2_000);
    engine.closePositionAtMarket(bars[1]!);
    engine.placeOrder({ side: "buy", type: "market", qty: 2 }, bars[1]!);
    engine.syncToBars(bars, 3_000);
    const before = engine.getSnapshot();
    expect(before.trades).toHaveLength(1);
    expect(before.position).not.toBeNull();
    expect(before.realizedPnl).not.toBe(0);
    expect(before.equityCurve.length).toBeGreaterThan(1);

    engine.reset();
    const cleared = engine.getSnapshot();
    expect(cleared.position).toBeNull();
    expect(cleared.pendingOrders).toHaveLength(0);
    expect(cleared.trades).toHaveLength(0);
    expect(cleared.realizedPnl).toBe(0);
    expect(cleared.unrealizedPnl).toBe(0);
    expect(cleared.equity).toBe(10_000);
    expect(cleared.equityCurve).toHaveLength(0);
    expect(cleared.lastPrice).toBeNull();
    expect(cleared.lastTime).toBeNull();

    engine.syncToBars(bars, 1_000);
    const reentered = engine.getSnapshot();
    expect(reentered.position).toBeNull();
    expect(reentered.trades).toHaveLength(0);
    expect(reentered.realizedPnl).toBe(0);
    expect(reentered.equityCurve).toEqual([{ time: 1_000, equity: 10_000 }]);
  });

  it("reconciles sum(trade.pnl) with realizedPnl and balance delta after entry and exit fees", () => {
    const engine = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0.001, slippageBps: 5 });
    const bars = [
      bar(1_000, 100, 101, 99, 100),
      bar(2_000, 100, 112, 98, 110),
      bar(3_000, 110, 113, 105, 106),
      bar(4_000, 106, 108, 95, 96),
    ];
    engine.syncToBars(bars, 1_000);
    engine.placeOrder({ side: "buy", type: "market", qty: 2 }, bars[0]!);
    engine.syncToBars(bars, 2_000);
    engine.placeOrder({ side: "sell", type: "market", qty: 1 }, bars[1]!);
    engine.syncToBars(bars, 3_000);
    engine.closePositionAtMarket(bars[2]!);
    engine.placeOrder({ side: "buy", type: "market", qty: 3 }, bars[2]!);
    engine.syncToBars(bars, 4_000);
    engine.closePositionAtMarket(bars[3]!);
    const snapshot = engine.getSnapshot();
    expect(snapshot.trades).toHaveLength(3);
    const sumPnl = snapshot.trades.reduce((sum, trade) => sum + trade.pnl, 0);
    expect(sumPnl).toBeCloseTo(snapshot.realizedPnl, 6);
    expect(snapshot.balance - 10_000).toBeCloseTo(sumPnl, 6);
    for (const trade of snapshot.trades) {
      const gross = (trade.exit - trade.entry) * trade.qty * (trade.side === "long" ? 1 : -1);
      expect(trade.pnl).toBeCloseTo(gross - trade.fees, 6);
    }
  });

  it("returns a card snapshot without cloning the equity curve", () => {
    const engine = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0, slippageBps: 0 });
    const bars = [bar(1_000, 100, 101, 99, 100), bar(2_000, 100, 111, 99, 110)];
    engine.syncToBars(bars, 1_000);
    engine.placeOrder({ side: "buy", type: "market", qty: 1 }, bars[0]!);
    engine.syncToBars(bars, 2_000);
    const full = engine.getSnapshot();
    expect(full.equityCurve.length).toBeGreaterThan(0);
    const card = engine.getCardSnapshot();
    expect(card.equityCurve).toEqual([]);
    expect(card.balance).toBe(full.balance);
    expect(card.equity).toBe(full.equity);
    expect(card.realizedPnl).toBe(full.realizedPnl);
    expect(card.unrealizedPnl).toBe(full.unrealizedPnl);
    expect(card.position).toEqual(full.position);
    expect(card.trades).toEqual(full.trades);
    expect(card.winRate).toBe(full.winRate);
    expect(card.maxDrawdown).toBe(full.maxDrawdown);
    expect(card.profitFactor).toBe(full.profitFactor);
    expect(card.totalTrades).toBe(full.totalTrades);
    expect(engine.getSnapshot({ includeEquityCurve: false }).equityCurve).toEqual([]);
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

  it("includes entry and exit fees in trade pnl and reconciles with netPnl", () => {
    const bars: ReplayBar[] = [];
    const closes = [10, 9, 8, 7, 8, 9, 10, 11, 12, 13, 12, 11, 10, 9, 8, 7, 6, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 14, 13];
    closes.forEach((close, index) => {
      bars.push(bar((index + 1) * 60_000, close, close + 0.5, close - 0.5, close));
    });
    const result = runSmaBacktest(bars, { fast: 3, slow: 5, feeRate: 0.001, slippageBps: 5 });
    expect(result.trades.length).toBeGreaterThan(0);
    const sumPnl = result.trades.reduce((sum, trade) => sum + trade.pnl, 0);
    expect(sumPnl).toBeCloseTo(result.stats.netPnl, 6);
    expect(result.stats.finalEquity - result.stats.initialBalance).toBeCloseTo(sumPnl, 6);
    for (const trade of result.trades) {
      const gross = (trade.exit - trade.entry) * trade.qty;
      expect(trade.fees).toBeGreaterThan(0);
      expect(trade.pnl).toBeCloseTo(gross - trade.fees, 6);
    }
  });

  it("marks equity at bar i using only the position held through bar i", () => {
    const bars: ReplayBar[] = [
      bar(1_000, 10, 10.5, 9.5, 10),
      bar(2_000, 10, 10.5, 9.5, 10),
      bar(3_000, 10, 10.5, 9.5, 10),
      bar(4_000, 10, 20.5, 9.5, 20),
      bar(5_000, 100, 111, 99, 110),
      bar(6_000, 10, 10.5, 9.5, 10),
      bar(7_000, 10, 10.5, 9.5, 10),
      bar(8_000, 50, 51, 49, 50),
    ];
    const result = runSmaBacktest(bars, { fast: 2, slow: 3, feeRate: 0, slippageBps: 0 });
    expect(result.equityCurve.map((point) => point.time)).toEqual(bars.map((item) => item.time));
    expect(result.equityCurve[3]!.equity).toBeCloseTo(10_000, 6);
    expect(result.equityCurve[4]!.equity).toBeCloseTo(11_000, 6);
    expect(result.equityCurve[6]!.equity).toBeCloseTo(1_000, 6);
    expect(result.equityCurve[7]!.equity).toBeCloseTo(5_000, 6);
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({
      entry: 100,
      exit: 50,
      entryTime: 5_000,
      exitTime: 8_000,
      reason: "sma cross",
    });
  });
});
