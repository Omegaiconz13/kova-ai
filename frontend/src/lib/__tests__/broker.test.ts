import { buildRoundTrips, type BrokerAccount, type BrokerSnapshot } from "../broker";
import { mergeTrades } from "../journal";

function snapshot(trades: BrokerAccount["trades"]): BrokerSnapshot {
  return {
    broker: "alpaca",
    displayName: "Alpaca",
    fetchedAt: "2026-01-01T00:00:00.000Z",
    accounts: [
      {
        id: "acct-1",
        name: "Paper",
        currency: "USD",
        equity: 10_000,
        positions: [],
        trades,
      },
    ],
  };
}

function externalIds(snap: BrokerSnapshot): string[] {
  return buildRoundTrips(snap, snap.accounts[0]).trades.map((trade) => trade.externalId ?? "");
}

const closedRoundTrip: BrokerAccount["trades"] = [
  { symbol: "AAPL", side: "buy", quantity: 10, price: 100, executedAt: "2026-01-02T10:00:00.000Z" },
  { symbol: "AAPL", side: "sell", quantity: 10, price: 110, executedAt: "2026-01-02T11:00:00.000Z" },
];

describe("buildRoundTrips", () => {
  it("turns a closed round trip into one LONG trade", () => {
    const snap = snapshot(closedRoundTrip);
    const result = buildRoundTrips(snap, snap.accounts[0]);

    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({
      symbol: "AAPL",
      side: "LONG",
      entryPrice: 100,
      exitPrice: 110,
      size: 10,
      pnl: 100,
    });
  });

  it("keeps the same externalId when the same history is synced twice", () => {
    expect(externalIds(snapshot(closedRoundTrip))).toEqual(externalIds(snapshot(closedRoundTrip)));
  });

  it("keeps the same externalId when the broker returns the fills in another order", () => {
    const first = externalIds(snapshot(closedRoundTrip));
    const second = externalIds(snapshot([...closedRoundTrip].reverse()));

    expect(new Set(second)).toEqual(new Set(first));
  });

  it("keeps the same externalId for undated fills across syncs", () => {
    const undated: BrokerAccount["trades"] = [
      { symbol: "MSFT", side: "buy", quantity: 5, price: 200 },
      { symbol: "MSFT", side: "sell", quantity: 5, price: 210 },
    ];

    expect(externalIds(snapshot(undated))).toEqual(externalIds(snapshot(undated)));
  });

  it("pairs undated fills in broker order", () => {
    const snap = snapshot([
      { symbol: "MSFT", side: "buy", quantity: 5, price: 200 },
      { symbol: "MSFT", side: "sell", quantity: 5, price: 210 },
    ]);
    const result = buildRoundTrips(snap, snap.accounts[0]);

    expect(result.trades).toHaveLength(1);
    expect(result.trades[0].side).toBe("LONG");
    expect(result.undatedFills).toBe(2);
  });

  it("counts fills with an unusable symbol or price instead of dropping them silently", () => {
    const snap = snapshot([
      { symbol: "", side: "buy", quantity: 1, price: 10, executedAt: "2026-01-02T10:00:00.000Z" },
      { symbol: "BAD", side: "buy", quantity: 1, price: 0, executedAt: "2026-01-02T10:00:00.000Z" },
      { symbol: "AAPL", side: "buy", quantity: 1, price: 10, executedAt: "2026-01-02T10:00:00.000Z" },
    ]);
    const result = buildRoundTrips(snap, snap.accounts[0]);

    expect(result.invalidFills).toBe(2);
    expect(result.invalidSymbols).toEqual(["BAD"]);
    expect(result.openFills).toBe(1);
  });

  it("keeps hedge-mode long and short positions separate", () => {
    const snap = snapshot([
      { symbol: "BTCUSDT", side: "buy", quantity: 1, price: 100, executedAt: "2026-01-02T10:00:00.000Z", positionSide: "long", positionEffect: "open" },
      { symbol: "BTCUSDT", side: "sell", quantity: 1, price: 110, executedAt: "2026-01-02T11:00:00.000Z", positionSide: "short", positionEffect: "open" },
      { symbol: "BTCUSDT", side: "sell", quantity: 1, price: 105, executedAt: "2026-01-02T12:00:00.000Z", positionSide: "long", positionEffect: "close" },
    ]);
    const result = buildRoundTrips(snap, snap.accounts[0]);

    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({ side: "LONG", entryPrice: 100, exitPrice: 105, size: 1 });
    expect(result.openFills).toBe(1);
    expect(result.unmatchedCloses).toBe(0);
  });

  it("counts unmatched close fills instead of inventing round trips", () => {
    const snap = snapshot([
      { symbol: "AAPL", side: "sell", quantity: 2, price: 110, executedAt: "2026-01-02T11:00:00.000Z", positionEffect: "close" },
    ]);
    const result = buildRoundTrips(snap, snap.accounts[0]);

    expect(result.trades).toHaveLength(0);
    expect(result.unmatchedCloses).toBe(1);
    expect(result.openFills).toBe(0);
  });

  it("keeps fractional crypto sizes instead of rounding them to zero", () => {
    const snap = snapshot([
      { symbol: "BTCUSDT", side: "buy", quantity: 0.001, price: 50_000, executedAt: "2026-01-02T10:00:00.000Z" },
      { symbol: "BTCUSDT", side: "sell", quantity: 0.001, price: 51_000, executedAt: "2026-01-02T11:00:00.000Z" },
    ]);
    const result = buildRoundTrips(snap, snap.accounts[0]);

    expect(result.trades).toHaveLength(1);
    expect(result.trades[0].size).toBe(0.001);
  });

  it("accepts uppercase sides from a broker", () => {
    const snap = snapshot([
      { symbol: "AAPL", side: "BUY" as unknown as "buy", quantity: 1, price: 10, executedAt: "2026-01-02T10:00:00.000Z" },
      { symbol: "AAPL", side: "SELL" as unknown as "sell", quantity: 1, price: 11, executedAt: "2026-01-02T11:00:00.000Z" },
    ]);
    const result = buildRoundTrips(snap, snap.accounts[0]);

    expect(result.trades).toHaveLength(1);
    expect(result.trades[0].side).toBe("LONG");
  });
});

describe("mergeTrades", () => {
  it("does not add the same broker trade twice", () => {
    const snap = snapshot(closedRoundTrip);
    const first = buildRoundTrips(snap, snap.accounts[0]).trades;
    const second = buildRoundTrips(snap, snap.accounts[0]).trades;

    const once = mergeTrades([], first);
    const twice = mergeTrades(once.trades, second);

    expect(once.added).toHaveLength(1);
    expect(twice.added).toHaveLength(0);
    expect(twice.skipped).toBe(1);
    expect(twice.trades).toHaveLength(1);
  });
});
