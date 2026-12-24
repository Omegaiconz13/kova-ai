/**
 * Replay paper-trading and SMA backtest engine.
 *
 * The replay account is intentionally independent from the live paper account:
 * it starts from a fresh balance, fills only on bars revealed by the chart's
 * replay cursor, and never reads a future bar. The backtest helper runs the
 * same fee/slippage model over a loaded history with next-bar-open fills.
 */

export type ReplayBar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type ReplaySide = "long" | "short";
export type ReplayOrderSide = "buy" | "sell";
export type ReplayOrderType = "market" | "limit" | "stop";

export type ReplayTrade = {
  id: string;
  side: ReplaySide;
  qty: number;
  entry: number;
  exit: number;
  entryTime: number;
  exitTime: number;
  pnl: number;
  pnlPct: number;
  fees: number;
  reason: string;
};

export type ReplayPosition = {
  side: ReplaySide;
  qty: number;
  entry: number;
  entryTime: number;
  sl?: number;
  tp?: number;
};

export type ReplayPendingOrder = {
  id: string;
  side: ReplayOrderSide;
  type: "limit" | "stop";
  qty: number;
  price: number;
  sl?: number;
  tp?: number;
  createdTime: number;
};

export type ReplayEquityPoint = { time: number; equity: number };

export type ReplayAccountSnapshot = {
  balance: number;
  equity: number;
  realizedPnl: number;
  unrealizedPnl: number;
  position: ReplayPosition | null;
  pendingOrders: ReplayPendingOrder[];
  trades: ReplayTrade[];
  equityCurve: ReplayEquityPoint[];
  winRate: number;
  maxDrawdown: number;
  profitFactor: number | null;
  totalTrades: number;
  lastPrice: number | null;
  lastTime: number | null;
};

export type ReplayOrderRequest = {
  side: ReplayOrderSide;
  type: ReplayOrderType;
  qty: number;
  price?: number;
  sl?: number;
  tp?: number;
};

export type ReplayEngineOptions = {
  initialBalance?: number;
  feeRate?: number;
  slippageBps?: number;
};

export type BacktestOptions = ReplayEngineOptions & {
  fast?: number;
  slow?: number;
  slPct?: number;
  tpPct?: number;
};

export type BacktestResult = {
  ok: true;
  strategy: "SMA crossover";
  params: { fast: number; slow: number; slPct: number; tpPct: number; feeRate: number; slippageBps: number };
  trades: ReplayTrade[];
  equityCurve: ReplayEquityPoint[];
  stats: {
    initialBalance: number;
    finalEquity: number;
    netPnl: number;
    returnPct: number;
    totalTrades: number;
    winRate: number;
    maxDrawdown: number;
    profitFactor: number | null;
  };
};

let tradeSeq = 0;
let orderSeq = 0;

function nextTradeId(): string {
  tradeSeq += 1;
  return `replay-trade-${tradeSeq}`;
}

function nextOrderId(): string {
  orderSeq += 1;
  return `replay-order-${orderSeq}`;
}

function finite(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function clampQty(qty: number): number {
  return Math.max(0, Math.min(1_000_000, finite(qty, 0)));
}

function computeStats(trades: ReplayTrade[], equityCurve: ReplayEquityPoint[], initialBalance: number) {
  const wins = trades.filter((trade) => trade.pnl > 0);
  const losses = trades.filter((trade) => trade.pnl < 0);
  const grossProfit = wins.reduce((sum, trade) => sum + trade.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((sum, trade) => sum + trade.pnl, 0));
  let peak = initialBalance;
  let maxDrawdown = 0;
  for (const point of equityCurve) {
    if (point.equity > peak) peak = point.equity;
    const drawdown = peak > 0 ? ((peak - point.equity) / peak) * 100 : 0;
    if (drawdown > maxDrawdown) maxDrawdown = drawdown;
  }
  return {
    winRate: trades.length ? (wins.length / trades.length) * 100 : 0,
    maxDrawdown,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? null : 0,
  };
}

export class ReplayTradingEngine {
  readonly initialBalance: number;
  readonly feeRate: number;
  readonly slippageBps: number;

  private balance: number;
  private position: ReplayPosition | null = null;
  private pendingOrders: ReplayPendingOrder[] = [];
  private trades: ReplayTrade[] = [];
  private equityCurve: ReplayEquityPoint[] = [];
  private lastPrice: number | null = null;
  private lastTime: number | null = null;
  private lastProcessedTime: number | null = null;
  private started = false;

  constructor(options: ReplayEngineOptions = {}) {
    this.initialBalance = Math.max(1, finite(options.initialBalance, 10_000));
    this.feeRate = Math.max(0, finite(options.feeRate, 0.0005));
    this.slippageBps = Math.max(0, finite(options.slippageBps, 1));
    this.balance = this.initialBalance;
  }

  reset(): void {
    this.balance = this.initialBalance;
    this.position = null;
    this.pendingOrders = [];
    this.trades = [];
    this.equityCurve = [];
    this.lastPrice = null;
    this.lastTime = null;
    this.lastProcessedTime = null;
    this.started = false;
  }

  private slip(price: number, side: ReplayOrderSide): number {
    const factor = this.slippageBps / 10_000;
    return side === "buy" ? price * (1 + factor) : price * (1 - factor);
  }

  private fee(price: number, qty: number): number {
    return Math.abs(price * qty) * this.feeRate;
  }

  private markEquity(time: number): void {
    const unrealized = this.unrealizedPnl();
    this.equityCurve.push({ time, equity: this.balance + unrealized });
    if (this.equityCurve.length > 5000) this.equityCurve.splice(0, this.equityCurve.length - 5000);
  }

  private unrealizedPnl(): number {
    if (!this.position || this.lastPrice == null) return 0;
    const direction = this.position.side === "long" ? 1 : -1;
    return (this.lastPrice - this.position.entry) * this.position.qty * direction;
  }

  private closePosition(price: number, time: number, reason: string): void {
    const position = this.position;
    if (!position) return;
    const exitPrice = this.slip(price, position.side === "long" ? "sell" : "buy");
    const direction = position.side === "long" ? 1 : -1;
    const gross = (exitPrice - position.entry) * position.qty * direction;
    const exitFee = this.fee(exitPrice, position.qty);
    const entryFee = this.fee(position.entry, position.qty);
    const pnl = gross - exitFee - entryFee;
    this.balance += gross - exitFee;
    const cost = position.entry * position.qty;
    this.trades.push({
      id: nextTradeId(),
      side: position.side,
      qty: position.qty,
      entry: position.entry,
      exit: exitPrice,
      entryTime: position.entryTime,
      exitTime: time,
      pnl,
      pnlPct: cost > 0 ? (pnl / cost) * 100 : 0,
      fees: entryFee + exitFee,
      reason,
    });
    this.position = null;
  }

  private openOrAdd(side: ReplaySide, qty: number, price: number, time: number, sl?: number, tp?: number): void {
    const fill = this.slip(price, side === "long" ? "buy" : "sell");
    const entryFee = this.fee(fill, qty);
    this.balance -= entryFee;
    if (this.position && this.position.side === side) {
      const totalQty = this.position.qty + qty;
      const weighted = (this.position.entry * this.position.qty + fill * qty) / totalQty;
      this.position = {
        ...this.position,
        qty: totalQty,
        entry: weighted,
        sl: sl ?? this.position.sl,
        tp: tp ?? this.position.tp,
      };
      return;
    }
    this.position = { side, qty, entry: fill, entryTime: time, sl, tp };
  }

  placeOrder(request: ReplayOrderRequest, bar: ReplayBar): { ok: boolean; error?: string; filled?: boolean } {
    const qty = clampQty(request.qty);
    if (qty <= 0) return { ok: false, error: "Quantity must be greater than zero." };
    if (!bar || !Number.isFinite(bar.close) || bar.close <= 0) return { ok: false, error: "No replay bar is available yet." };
    if (this.lastProcessedTime == null || bar.time !== this.lastProcessedTime) {
      return { ok: false, error: "No replay bar is available yet." };
    }
    const sl = request.sl != null && request.sl > 0 ? request.sl : undefined;
    const tp = request.tp != null && request.tp > 0 ? request.tp : undefined;
    if (request.type === "market") {
      this.fillMarket(request.side, qty, bar, sl, tp);
      this.markEquity(bar.time);
      return { ok: true, filled: true };
    }
    const price = finite(request.price, NaN);
    if (!Number.isFinite(price) || price <= 0) return { ok: false, error: "Limit/stop orders need a positive price." };
    this.pendingOrders.push({
      id: nextOrderId(),
      side: request.side,
      type: request.type,
      qty,
      price,
      sl,
      tp,
      createdTime: bar.time,
    });
    return { ok: true, filled: false };
  }

  private fillMarket(side: ReplayOrderSide, qty: number, bar: ReplayBar, sl?: number, tp?: number): void {
    const target: ReplaySide = side === "buy" ? "long" : "short";
    if (this.position && this.position.side !== target) {
      this.closePosition(bar.close, bar.time, "reversed");
    }
    this.openOrAdd(target, qty, bar.close, bar.time, sl, tp);
    this.lastPrice = bar.close;
    this.lastTime = bar.time;
  }

  closePositionAtMarket(bar: ReplayBar, reason = "manual"): boolean {
    if (!this.position) return false;
    if (this.lastProcessedTime == null || bar.time !== this.lastProcessedTime) return false;
    this.closePosition(bar.close, bar.time, reason);
    this.lastPrice = bar.close;
    this.lastTime = bar.time;
    this.markEquity(bar.time);
    return true;
  }

  cancelPending(id: string): boolean {
    const before = this.pendingOrders.length;
    this.pendingOrders = this.pendingOrders.filter((order) => order.id !== id);
    return this.pendingOrders.length !== before;
  }

  cancelAllPending(): void {
    this.pendingOrders = [];
  }

  private processPending(bar: ReplayBar): void {
    const remaining: ReplayPendingOrder[] = [];
    for (const order of this.pendingOrders) {
      let fillPrice: number | null = null;
      if (order.side === "buy") {
        if (order.type === "limit" && bar.low <= order.price) fillPrice = Math.min(order.price, bar.open);
        if (order.type === "stop" && bar.high >= order.price) fillPrice = Math.max(order.price, bar.open);
      } else {
        if (order.type === "limit" && bar.high >= order.price) fillPrice = Math.max(order.price, bar.open);
        if (order.type === "stop" && bar.low <= order.price) fillPrice = Math.min(order.price, bar.open);
      }
      if (fillPrice == null) {
        remaining.push(order);
        continue;
      }
      const target: ReplaySide = order.side === "buy" ? "long" : "short";
      if (this.position && this.position.side !== target) {
        this.closePosition(fillPrice, bar.time, "reversed");
      }
      this.openOrAdd(target, order.qty, fillPrice, bar.time, order.sl, order.tp);
    }
    this.pendingOrders = remaining;
  }

  private checkStops(bar: ReplayBar): void {
    const position = this.position;
    if (!position) return;
    if (position.side === "long") {
      if (position.sl != null && bar.low <= position.sl) {
        this.closePosition(Math.min(position.sl, bar.open), bar.time, "stop loss");
        return;
      }
      if (position.tp != null && bar.high >= position.tp) {
        this.closePosition(Math.max(position.tp, bar.open), bar.time, "take profit");
      }
      return;
    }
    if (position.sl != null && bar.high >= position.sl) {
      this.closePosition(Math.max(position.sl, bar.open), bar.time, "stop loss");
      return;
    }
    if (position.tp != null && bar.low <= position.tp) {
      this.closePosition(Math.min(position.tp, bar.open), bar.time, "take profit");
    }
  }

  private onBar(bar: ReplayBar): void {
    this.processPending(bar);
    this.checkStops(bar);
    this.lastPrice = bar.close;
    this.lastTime = bar.time;
    this.markEquity(bar.time);
  }

  /**
   * Advance the account to the replay cursor. The first call establishes the
   * baseline at the cursor without trading earlier history; later calls process
   * every newly revealed bar in order.
   */
  syncToBars(bars: readonly ReplayBar[], cursorTime: number | null): void {
    if (!bars.length || cursorTime == null) return;
    const revealed = bars.filter((bar) => bar.time <= cursorTime).sort((a, b) => a.time - b.time);
    if (!revealed.length) return;
    if (!this.started) {
      this.started = true;
      const last = revealed[revealed.length - 1]!;
      this.lastProcessedTime = last.time;
      this.lastPrice = last.close;
      this.lastTime = last.time;
      this.equityCurve = [{ time: last.time, equity: this.balance }];
      return;
    }
    if (this.lastProcessedTime != null && cursorTime < this.lastProcessedTime) {
      // Rewinding the cursor invalidates fills that happened after it. Reset the
      // replay account to a clean baseline at the new cursor.
      this.reset();
      this.syncToBars(bars, cursorTime);
      return;
    }
    for (const bar of revealed) {
      if (this.lastProcessedTime != null && bar.time <= this.lastProcessedTime) continue;
      this.onBar(bar);
      this.lastProcessedTime = bar.time;
    }
  }

  getSnapshot(options: { includeEquityCurve?: boolean } = {}): ReplayAccountSnapshot {
    const includeEquityCurve = options.includeEquityCurve ?? true;
    const unrealized = this.unrealizedPnl();
    const stats = computeStats(this.trades, this.equityCurve, this.initialBalance);
    return {
      balance: this.balance,
      equity: this.balance + unrealized,
      realizedPnl: this.balance - this.initialBalance,
      unrealizedPnl: unrealized,
      position: this.position ? { ...this.position } : null,
      pendingOrders: this.pendingOrders.map((order) => ({ ...order })),
      trades: this.trades.map((trade) => ({ ...trade })),
      equityCurve: includeEquityCurve ? this.equityCurve.map((point) => ({ ...point })) : [],
      winRate: stats.winRate,
      maxDrawdown: stats.maxDrawdown,
      profitFactor: stats.profitFactor,
      totalTrades: this.trades.length,
      lastPrice: this.lastPrice,
      lastTime: this.lastTime,
    };
  }

  getCardSnapshot(): ReplayAccountSnapshot {
    return this.getSnapshot({ includeEquityCurve: false });
  }
}

function smaAt(values: readonly number[], index: number, period: number): number | null {
  if (index < period - 1) return null;
  let sum = 0;
  for (let i = index - period + 1; i <= index; i += 1) sum += values[i]!;
  return sum / period;
}

/**
 * Long-only SMA crossover backtest with next-bar-open fills. A fast cross above
 * the slow average enters long at the next open; a cross below exits at the next
 * open. Optional stop-loss / take-profit percentages are checked intrabar.
 */
export function runSmaBacktest(bars: readonly ReplayBar[], options: BacktestOptions = {}): BacktestResult {
  const fast = Math.max(2, Math.round(finite(options.fast, 9)));
  const slow = Math.max(fast + 1, Math.round(finite(options.slow, 21)));
  const initialBalance = Math.max(1, finite(options.initialBalance, 10_000));
  const feeRate = Math.max(0, finite(options.feeRate, 0.0005));
  const slippageBps = Math.max(0, finite(options.slippageBps, 1));
  const slPct = Math.max(0, finite(options.slPct, 0));
  const tpPct = Math.max(0, finite(options.tpPct, 0));
  const sorted = [...bars]
    .filter(
      (bar) =>
        bar &&
        [bar.time, bar.open, bar.high, bar.low, bar.close].every((value) => Number.isFinite(value)) &&
        bar.open > 0 &&
        bar.high > 0 &&
        bar.low > 0 &&
        bar.close > 0,
    )
    .sort((a, b) => a.time - b.time);
  const closes = sorted.map((bar) => bar.close);
  const trades: ReplayTrade[] = [];
  const equityCurve: ReplayEquityPoint[] = [];
  let balance = initialBalance;
  let position: { qty: number; entry: number; entryTime: number; sl?: number; tp?: number } | null = null;
  const slip = (price: number, side: "buy" | "sell") => (side === "buy" ? price * (1 + slippageBps / 10_000) : price * (1 - slippageBps / 10_000));
  const fee = (price: number, qty: number) => Math.abs(price * qty) * feeRate;

  const close = (price: number, time: number, reason: string) => {
    if (!position) return;
    const exitPrice = slip(price, "sell");
    const gross = (exitPrice - position.entry) * position.qty;
    const exitFee = fee(exitPrice, position.qty);
    const entryFee = fee(position.entry, position.qty);
    const pnl = gross - exitFee - entryFee;
    balance += gross - exitFee;
    const cost = position.entry * position.qty;
    trades.push({
      id: nextTradeId(),
      side: "long",
      qty: position.qty,
      entry: position.entry,
      exit: exitPrice,
      entryTime: position.entryTime,
      exitTime: time,
      pnl,
      pnlPct: cost > 0 ? (pnl / cost) * 100 : 0,
      fees: entryFee + exitFee,
      reason,
    });
    position = null;
  };

  for (let i = 0; i < sorted.length; i += 1) {
    const bar = sorted[i]!;
    if (position) {
      if (position.sl != null && bar.low <= position.sl) {
        close(Math.min(position.sl, bar.open), bar.time, "stop loss");
      } else if (position.tp != null && bar.high >= position.tp) {
        close(Math.max(position.tp, bar.open), bar.time, "take profit");
      }
    }
    const unrealized = position ? (bar.close - position.entry) * position.qty : 0;
    equityCurve.push({ time: bar.time, equity: balance + unrealized });
    const fastNow = smaAt(closes, i, fast);
    const slowNow = smaAt(closes, i, slow);
    const fastPrev = smaAt(closes, i - 1, fast);
    const slowPrev = smaAt(closes, i - 1, slow);
    const next = sorted[i + 1];
    if (next && fastNow != null && slowNow != null && fastPrev != null && slowPrev != null) {
      const crossedUp = fastPrev <= slowPrev && fastNow > slowNow;
      const crossedDown = fastPrev >= slowPrev && fastNow < slowNow;
      if (!position && crossedUp) {
        const entryPrice = slip(next.open, "buy");
        const qty = Math.max(0.0001, balance / Math.max(entryPrice, 1e-9));
        const entryFee = fee(entryPrice, qty);
        balance -= entryFee;
        position = {
          qty,
          entry: entryPrice,
          entryTime: next.time,
          ...(slPct > 0 ? { sl: entryPrice * (1 - slPct / 100) } : {}),
          ...(tpPct > 0 ? { tp: entryPrice * (1 + tpPct / 100) } : {}),
        };
      } else if (position && crossedDown) {
        close(next.open, next.time, "sma cross");
      }
    }
  }
  if (position) {
    const last = sorted[sorted.length - 1]!;
    close(last.close, last.time, "end of data");
    if (equityCurve.length) equityCurve[equityCurve.length - 1] = { time: last.time, equity: balance };
  }
  const finalEquity = balance;
  const stats = computeStats(trades, equityCurve, initialBalance);
  return {
    ok: true,
    strategy: "SMA crossover",
    params: { fast, slow, slPct, tpPct, feeRate, slippageBps },
    trades,
    equityCurve,
    stats: {
      initialBalance,
      finalEquity,
      netPnl: finalEquity - initialBalance,
      returnPct: ((finalEquity - initialBalance) / initialBalance) * 100,
      totalTrades: trades.length,
      winRate: stats.winRate,
      maxDrawdown: stats.maxDrawdown,
      profitFactor: stats.profitFactor,
    },
  };
}
