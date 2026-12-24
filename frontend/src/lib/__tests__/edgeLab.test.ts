import { describe, expect, it } from "vitest";
import {
  DEFAULT_EDGE_PARAMS,
  groupBySession,
  parseBarsCsv,
  parseGatewayBars,
  runEdgeQuery,
  type IntradayBar,
} from "../edgeStats";
import { DEFAULT_RULESET, DEFAULT_TRADER, buildProfile, runLab } from "../propFirmSim";

function sessionBars(sessions: number): IntradayBar[] {
  const bars: IntradayBar[] = [];
  for (let day = 0; day < sessions; day += 1) {
    const date = `2026-01-${String(day + 5).padStart(2, "0")}`;
    const ts = Date.parse(`${date}T14:30:00Z`);
    // Prior close 100, open 101 (1% gap up), first bar trades back to 100.
    bars.push({ ts, open: 101, high: 101.5, low: 100, close: 100, volume: 10, sessionDate: date });
  }
  return bars;
}

describe("CSV bars", () => {
  it("reads a BOM header, quoted numbers and exchange-local session dates", () => {
    const csv =
      "\uFEFFtimestamp,open,high,low,close,volume\n" +
      '2026-01-05T10:00:00+11:00,100,101,99,100.5,"1,234"\n' +
      '2026-01-05T10:05:00+11:00,100.5,101.5,100,101,"2,000"\n' +
      "2026-01-06T10:00:00+11:00,101,102,100,101.5,1500\n";

    const { bars, skipped } = parseBarsCsv(csv);

    expect(skipped).toBe(0);
    expect(bars).toHaveLength(3);
    expect(bars[0].volume).toBe(1234);
    expect(bars[0].sessionDate).toBe("2026-01-05");
    // 10:00 at +11:00 is the previous UTC day; the session must not split.
    expect(groupBySession(bars).size).toBe(2);
  });

  it("accepts epoch seconds and milliseconds", () => {
    const csv =
      "time,open,high,low,close\n" +
      "1767607200,100,101,99,100.5\n" +
      "1767607500000,100.5,101.5,100,101\n";

    const { bars } = parseBarsCsv(csv);

    expect(bars).toHaveLength(2);
    expect(bars[0].ts).toBe(1767607200000);
    expect(bars[1].ts).toBe(1767607500000);
  });
});

describe("data gateway bars", () => {
  const row = {
    trade_date: "2026-11-02T09:30:00-05:00",
    open: 342.67,
    high: 343.78,
    low: 340.34,
    close: 341.32,
    volume: 4628261,
  };

  it("reads a bare row array", () => {
    const { bars } = parseGatewayBars({ data: { "AAPL.US": [row] } }, "AAPL.US");
    expect(bars).toHaveLength(1);
    expect(bars[0].sessionDate).toBe("2026-11-02");
  });

  it("reads the sampled wrapper shape", () => {
    const { bars } = parseGatewayBars(
      { data: { "AAPL.US": { data: [row], truncated: true, returned: 1 } } },
      "AAPL.US",
    );
    expect(bars).toHaveLength(1);
    expect(bars[0].close).toBe(341.32);
  });
});

describe("edge sample guards", () => {
  it("withholds the probability below the refusal floor but keeps N and hits", () => {
    // The first session has no prior close, so six sessions give five gaps.
    const result = runEdgeQuery(sessionBars(6), "gapFill", {
      ...DEFAULT_EDGE_PARAMS,
      gapMinPct: 0.5,
      gapMaxPct: 2,
    });

    expect(result.n).toBe(5);
    expect(result.hits).toBe(5);
    expect(result.guards.refused).toBe(true);
    expect(result.probability).toBeNull();
    expect(result.ci).toBeNull();
    expect(result.stability.firstHalf.estimate).toBeNull();
    expect(result.stability.agree).toBeNull();
    expect(result.perYear.every((row) => row.estimate === null)).toBe(true);
  });
});

describe("prop-firm input validation", () => {
  it("clamps a negative fee, zero risk and a win rate above 100%", () => {
    const profile = buildProfile({ ...DEFAULT_TRADER, winRatePct: 150, riskPct: 0 });
    expect(profile.winRate).toBe(0.95);
    expect(profile.risk).toEqual({ mode: "percent-of-balance", value: 0.05 });

    const result = runLab(
      {
        ...DEFAULT_RULESET,
        accountSize: 0,
        profitTargetPct: 0,
        maxDailyLossPct: 0,
        maxDrawdownPct: 0,
        fee: -100,
      },
      { ...DEFAULT_TRADER, winRatePct: 150, riskPct: 0, tradesPerDay: 0, avgRr: -2 },
      42,
      200,
    );

    expect(result.spec.accountSize).toBe(5_000);
    expect(result.spec.fees.price).toBe(0);
    expect(result.spec.steps[0].profitTargetPct).toBe(0.5);
    expect(Number.isFinite(result.passProbability)).toBe(true);
  });

  it("clamps an invalid path count instead of failing", () => {
    const result = runLab(DEFAULT_RULESET, DEFAULT_TRADER, 42, 0);
    expect(Number.isFinite(result.passProbability)).toBe(true);
  });
});
