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

describe("ReplayTradingEngine reference accounting", () => {
  it("matches hand-computed fills, fees, P&L and equity with slippage", () => {
    const engine = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0.001, slippageBps: 10 });
    const bars = [bar(1_000, 100, 101, 99, 100), bar(2_000, 100, 112, 98, 110)];
    engine.syncToBars(bars, 1_000);
    expect(engine.placeOrder({ side: "buy", type: "market", qty: 2 }, bars[0]!)).toEqual({ ok: true, filled: true });
    let snap = engine.getSnapshot();
    expect(snap.position).toMatchObject({ side: "long", qty: 2, entry: 100.1, entryTime: 1_000 });
    expect(snap.balance).toBeCloseTo(10_000 - 0.2002, 8);
    expect(snap.unrealizedPnl).toBeCloseTo(-0.2, 8);
    expect(snap.equity).toBeCloseTo(9_999.5998, 8);

    engine.syncToBars(bars, 2_000);
    snap = engine.getSnapshot();
    expect(snap.unrealizedPnl).toBeCloseTo(19.8, 8);
    expect(snap.equity).toBeCloseTo(10_019.5998, 8);

    expect(engine.placeOrder({ side: "sell", type: "market", qty: 2 }, bars[1]!)).toEqual({ ok: true, filled: true });
    snap = engine.getSnapshot();
    const trade = snap.trades[0]!;
    expect(trade).toMatchObject({ side: "long", qty: 2, entry: 100.1, exit: 109.89, entryTime: 1_000, exitTime: 2_000, reason: "reversed" });
    expect(trade.fees).toBeCloseTo(0.41998, 8);
    expect(trade.pnl).toBeCloseTo(19.16002, 8);
    expect(trade.pnlPct).toBeCloseTo((19.16002 / 200.2) * 100, 8);
    expect(snap.balance).toBeCloseTo(10_018.94024, 8);
    expect(snap.position).toMatchObject({ side: "short", qty: 2, entry: 109.89 });
    expect(snap.unrealizedPnl).toBeCloseTo(-0.22, 8);
    expect(snap.equity).toBeCloseTo(10_018.72024, 8);
  });

  it("weights add-to-position entries and sums entry fees", () => {
    const engine = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0.001, slippageBps: 0 });
    const bars = [bar(1_000, 100, 101, 99, 100), bar(2_000, 130, 131, 129, 130), bar(3_000, 120, 121, 119, 120)];
    engine.syncToBars(bars, 1_000);
    engine.placeOrder({ side: "buy", type: "market", qty: 1 }, bars[0]!);
    engine.syncToBars(bars, 2_000);
    engine.placeOrder({ side: "buy", type: "market", qty: 2 }, bars[1]!);
    let snap = engine.getSnapshot();
    expect(snap.position).toMatchObject({ side: "long", qty: 3, entry: 120, entryTime: 1_000 });
    expect(snap.balance).toBeCloseTo(10_000 - 0.1 - 0.26, 8);
    engine.syncToBars(bars, 3_000);
    expect(engine.closePositionAtMarket(bars[2]!)).toBe(true);
    snap = engine.getSnapshot();
    const trade = snap.trades[0]!;
    expect(trade.entry).toBeCloseTo(120, 8);
    expect(trade.exit).toBeCloseTo(120, 8);
    expect(trade.fees).toBeCloseTo(0.72, 8);
    expect(trade.pnl).toBeCloseTo(-0.72, 8);
    expect(snap.balance).toBeCloseTo(10_000 - 0.72, 8);
  });

  it("fills pending limit and stop orders with gap-aware prices", () => {
    const engine = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0, slippageBps: 0 });
    const bars = [
      bar(1_000, 100, 101, 99, 100),
      bar(2_000, 90, 92, 89, 91),
      bar(3_000, 91, 96, 90, 95),
      bar(4_000, 95, 106, 94, 105),
    ];
    engine.syncToBars(bars, 1_000);
    expect(engine.placeOrder({ side: "buy", type: "limit", qty: 1, price: 95 }, bars[0]!)).toEqual({ ok: true, filled: false });
    engine.syncToBars(bars, 2_000);
    let snap = engine.getSnapshot();
    expect(snap.pendingOrders).toHaveLength(0);
    expect(snap.position).toMatchObject({ side: "long", qty: 1, entry: 90, entryTime: 2_000 });
    engine.closePositionAtMarket(bars[1]!);
    expect(engine.placeOrder({ side: "buy", type: "stop", qty: 2, price: 105 }, bars[1]!)).toEqual({ ok: true, filled: false });
    engine.syncToBars(bars, 3_000);
    expect(engine.getSnapshot().pendingOrders).toHaveLength(1);
    engine.syncToBars(bars, 4_000);
    snap = engine.getSnapshot();
    expect(snap.pendingOrders).toHaveLength(0);
    expect(snap.position).toMatchObject({ side: "long", qty: 2, entry: 105, entryTime: 4_000 });
  });

  it("fills sell limits and stops at the better gap price", () => {
    const engine = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0, slippageBps: 0 });
    const bars = [
      bar(1_000, 100, 101, 99, 100),
      bar(2_000, 110, 112, 108, 111),
      bar(3_000, 111, 112, 100, 101),
      bar(4_000, 90, 92, 88, 89),
    ];
    engine.syncToBars(bars, 1_000);
    engine.placeOrder({ side: "sell", type: "limit", qty: 1, price: 105 }, bars[0]!);
    engine.syncToBars(bars, 2_000);
    let snap = engine.getSnapshot();
    expect(snap.position).toMatchObject({ side: "short", qty: 1, entry: 110 });
    engine.closePositionAtMarket(bars[1]!);
    engine.placeOrder({ side: "sell", type: "stop", qty: 1, price: 95 }, bars[1]!);
    engine.syncToBars(bars, 3_000);
    expect(engine.getSnapshot().pendingOrders).toHaveLength(1);
    engine.syncToBars(bars, 4_000);
    snap = engine.getSnapshot();
    expect(snap.position).toMatchObject({ side: "short", qty: 1, entry: 90 });
  });

  it("handles intrabar stop-loss and take-profit with gap fills and SL priority", () => {
    const engine = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0, slippageBps: 0 });
    const bars = [bar(1_000, 100, 101, 99, 100), bar(2_000, 100, 112, 98, 108)];
    engine.syncToBars(bars, 1_000);
    engine.placeOrder({ side: "buy", type: "market", qty: 1, sl: 90, tp: 110 }, bars[0]!);
    engine.syncToBars(bars, 2_000);
    let snap = engine.getSnapshot();
    expect(snap.trades[0]).toMatchObject({ reason: "take profit", exit: 110 });
    expect(snap.trades[0]!.pnl).toBeCloseTo(10, 8);

    const gap = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0, slippageBps: 0 });
    const gapBars = [bar(1_000, 100, 101, 99, 100), bar(2_000, 100, 101, 99, 100), bar(3_000, 85, 90, 80, 88)];
    gap.syncToBars(gapBars, 1_000);
    gap.placeOrder({ side: "buy", type: "market", qty: 1, sl: 90, tp: 120 }, gapBars[0]!);
    gap.syncToBars(gapBars, 2_000);
    expect(gap.getSnapshot().position).not.toBeNull();
    gap.syncToBars(gapBars, 3_000);
    snap = gap.getSnapshot();
    expect(snap.trades[0]).toMatchObject({ reason: "stop loss", exit: 85 });
    expect(snap.trades[0]!.pnl).toBeCloseTo(-15, 8);

    const both = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0, slippageBps: 0 });
    const bothBars = [bar(1_000, 100, 101, 99, 100), bar(2_000, 100, 120, 80, 100)];
    both.syncToBars(bothBars, 1_000);
    both.placeOrder({ side: "buy", type: "market", qty: 1, sl: 90, tp: 110 }, bothBars[0]!);
    both.syncToBars(bothBars, 2_000);
    expect(both.getSnapshot().trades[0]).toMatchObject({ reason: "stop loss", exit: 90 });

    const short = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0, slippageBps: 0 });
    const shortBars = [bar(1_000, 100, 101, 99, 100), bar(2_000, 100, 112, 98, 105)];
    short.syncToBars(shortBars, 1_000);
    short.placeOrder({ side: "sell", type: "market", qty: 1, sl: 110, tp: 90 }, shortBars[0]!);
    short.syncToBars(shortBars, 2_000);
    expect(short.getSnapshot().trades[0]).toMatchObject({ reason: "stop loss", exit: 110 });
    expect(short.getSnapshot().trades[0]!.pnl).toBeCloseTo(-10, 8);

    const shortTp = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0, slippageBps: 0 });
    const shortTpBars = [bar(1_000, 100, 101, 99, 100), bar(2_000, 100, 102, 88, 95)];
    shortTp.syncToBars(shortTpBars, 1_000);
    shortTp.placeOrder({ side: "sell", type: "market", qty: 1, sl: 110, tp: 90 }, shortTpBars[0]!);
    shortTp.syncToBars(shortTpBars, 2_000);
    expect(shortTp.getSnapshot().trades[0]).toMatchObject({ reason: "take profit", exit: 90 });
    expect(shortTp.getSnapshot().trades[0]!.pnl).toBeCloseTo(10, 8);
  });

  it("reverses positions, closes at market and exposes cloned snapshots", () => {
    const engine = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0, slippageBps: 0 });
    const bars = [bar(1_000, 100, 101, 99, 100), bar(2_000, 110, 111, 109, 110), bar(3_000, 100, 101, 99, 100)];
    engine.syncToBars(bars, 1_000);
    engine.placeOrder({ side: "buy", type: "market", qty: 1 }, bars[0]!);
    engine.syncToBars(bars, 2_000);
    engine.placeOrder({ side: "sell", type: "market", qty: 2 }, bars[1]!);
    let snap = engine.getSnapshot();
    expect(snap.trades[0]).toMatchObject({ side: "long", entry: 100, exit: 110, reason: "reversed", pnl: 10 });
    expect(snap.position).toMatchObject({ side: "short", qty: 2, entry: 110 });
    engine.syncToBars(bars, 3_000);
    expect(engine.closePositionAtMarket(bars[2]!, "manual")).toBe(true);
    expect(engine.closePositionAtMarket(bars[2]!)).toBe(false);
    snap = engine.getSnapshot();
    expect(snap.trades[1]).toMatchObject({ side: "short", entry: 110, exit: 100, reason: "manual", pnl: 20 });
    expect(snap.balance).toBeCloseTo(10_030, 8);
    expect(snap.winRate).toBe(100);
    expect(snap.profitFactor).toBeNull();
    snap.trades[0]!.pnl = 999;
    snap.equityCurve[0]!.equity = 999;
    const fresh = engine.getSnapshot();
    expect(fresh.trades[0]!.pnl).toBe(10);
    expect(fresh.equityCurve[0]!.equity).toBe(10_000);
  });

  it("rejects orders on unrevealed bars and resets when stepping back", () => {
    const engine = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0, slippageBps: 0 });
    const bars = [bar(1_000, 100, 101, 99, 100), bar(2_000, 100, 111, 99, 110), bar(3_000, 110, 121, 109, 120)];
    expect(engine.placeOrder({ side: "buy", type: "market", qty: 1 }, bars[0]!)).toEqual({
      ok: false,
      error: "No replay bar is available yet.",
    });
    engine.syncToBars(bars, 1_000);
    expect(engine.placeOrder({ side: "buy", type: "market", qty: 1 }, bars[1]!)).toEqual({
      ok: false,
      error: "No replay bar is available yet.",
    });
    engine.placeOrder({ side: "buy", type: "market", qty: 1 }, bars[0]!);
    engine.syncToBars(bars, 2_000);
    expect(engine.getSnapshot().unrealizedPnl).toBeCloseTo(10, 8);
    engine.placeOrder({ side: "buy", type: "limit", qty: 1, price: 90 }, bars[1]!);
    expect(engine.getSnapshot().pendingOrders).toHaveLength(1);
    engine.syncToBars(bars, 1_000);
    const rewound = engine.getSnapshot();
    expect(rewound.position).toBeNull();
    expect(rewound.pendingOrders).toHaveLength(0);
    expect(rewound.trades).toHaveLength(0);
    expect(rewound.equity).toBe(10_000);
    engine.syncToBars(bars, 2_000);
    expect(engine.getSnapshot().position).toBeNull();
    expect(engine.getSnapshot().trades).toHaveLength(0);
    expect(engine.getSnapshot().lastPrice).toBe(110);
  });

  it("does not fill pending orders on bars beyond the cursor", () => {
    const engine = new ReplayTradingEngine({ initialBalance: 10_000, feeRate: 0, slippageBps: 0 });
    const bars = [bar(1_000, 100, 101, 99, 100), bar(2_000, 96, 98, 94, 97), bar(3_000, 97, 99, 95, 98)];
    engine.syncToBars(bars, 1_000);
    engine.placeOrder({ side: "buy", type: "limit", qty: 1, price: 95 }, bars[0]!);
    engine.syncToBars(bars, 1_000);
    expect(engine.getSnapshot().position).toBeNull();
    expect(engine.getSnapshot().pendingOrders).toHaveLength(1);
    engine.syncToBars(bars, 2_000);
    expect(engine.getSnapshot().position).toMatchObject({ entry: 95 });
  });
});

describe("runSmaBacktest reference values", () => {
  it("matches a hand-computed SMA crossover trade and equity curve", () => {
    const closes = [10, 10, 10, 20, 20, 10, 10, 10];
    const bars = closes.map((close, index) => bar((index + 1) * 1000, close, close, close, close));
    const result = runSmaBacktest(bars, { fast: 2, slow: 3, feeRate: 0, slippageBps: 0 });
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({
      side: "long",
      qty: 500,
      entry: 20,
      exit: 10,
      entryTime: 5_000,
      exitTime: 7_000,
      reason: "sma cross",
      pnl: -5_000,
    });
    expect(result.equityCurve.map((point) => point.equity)).toEqual([10_000, 10_000, 10_000, 10_000, 10_000, 5_000, 5_000, 5_000]);
    expect(result.stats).toMatchObject({
      initialBalance: 10_000,
      finalEquity: 5_000,
      netPnl: -5_000,
      returnPct: -50,
      totalTrades: 1,
      winRate: 0,
      maxDrawdown: 50,
      profitFactor: 0,
    });
  });

  it("checks stop-loss and take-profit intrabar", () => {
    const bars = [
      bar(1_000, 10, 10, 10, 10),
      bar(2_000, 10, 10, 10, 10),
      bar(3_000, 10, 10, 10, 10),
      bar(4_000, 10, 10, 10, 20),
      bar(5_000, 20, 20, 17, 20),
      bar(6_000, 20, 20, 20, 20),
    ];
    const result = runSmaBacktest(bars, { fast: 2, slow: 3, feeRate: 0, slippageBps: 0, slPct: 10 });
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({ entry: 20, exit: 18, entryTime: 5_000, exitTime: 5_000, reason: "stop loss", pnl: -1_000 });
    expect(result.stats.finalEquity).toBe(9_000);
  });

  it("closes an open position at the last close and keeps the final equity point consistent", () => {
    const bars = [
      bar(1_000, 10, 10, 10, 10),
      bar(2_000, 10, 10, 10, 10),
      bar(3_000, 10, 10, 10, 10),
      bar(4_000, 10, 10, 10, 20),
      bar(5_000, 20, 21, 19, 21),
    ];
    const result = runSmaBacktest(bars, { fast: 2, slow: 3, feeRate: 0.001, slippageBps: 0 });
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({ entry: 20, exit: 21, reason: "end of data" });
    expect(result.equityCurve[result.equityCurve.length - 1]!.equity).toBeCloseTo(result.stats.finalEquity, 8);
    expect(result.stats.finalEquity).toBeCloseTo(10_000 + result.trades[0]!.pnl, 8);
  });

  it("ignores bars with non-finite OHLC values", () => {
    const bars = [
      bar(1_000, 10, 10, 10, 10),
      { time: 2_000, open: NaN, high: 10, low: 10, close: 10, volume: 1 },
      bar(3_000, 10, 10, 10, 10),
      bar(4_000, 10, 10, 10, 10),
      bar(5_000, 10, 10, 10, 20),
      bar(6_000, 20, 21, 19, 21),
    ];
    const result = runSmaBacktest(bars, { fast: 2, slow: 3, feeRate: 0, slippageBps: 0 });
    expect(result.equityCurve.map((point) => point.time)).toEqual([1_000, 3_000, 4_000, 5_000, 6_000]);
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({ entry: 20, exit: 21 });
  });
});
