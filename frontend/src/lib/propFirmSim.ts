// Prop-firm challenge simulation, wired to the LuxAlgo engine
// (@luxalgo/prop-firm-sim-core, MIT). The engine is pure, deterministic and
// browser safe: the same seed gives the same numbers on every machine.
//
// This module only builds the challenge spec and trader profile from the form
// values and maps the engine result into the few numbers the Lab shows.

import {
  optimalRisk,
  simulate,
  type ChallengeSpecInput,
  type SimResult,
  type TraderProfileInput,
} from "@luxalgo/prop-firm-sim-core";

export type DrawdownMode = "static-initial" | "trailing-realized-eod" | "trailing-intraday-unrealized";

export interface FirmRuleset {
  accountSize: number;
  profitTargetPct: number;
  maxDailyLossPct: number;
  maxDrawdownPct: number;
  drawdownMode: DrawdownMode;
  fee: number;
  /** One or two evaluation steps. Step two uses half the step-one target. */
  steps: 1 | 2;
}

export interface TraderStats {
  winRatePct: number;
  avgRr: number;
  riskPct: number;
  tradesPerDay: number;
}

export interface LabResult {
  passProbability: number;
  passCi: { low: number; high: number };
  expectedAttempts: number;
  expectedCost: number;
  ev: number;
  evPositive: number;
  fundedProbability: number;
  maxDrawdownP90: number;
  payoutProbability: number;
  blownProbability: number;
  riskBestForPass: { risk: number; pass: number };
  riskBestForEv: { risk: number; ev: number };
  diverges: boolean;
  assumptions: number;
  engineVersion: string;
  spec: ChallengeSpecInput;
}

export const DEFAULT_RULESET: FirmRuleset = {
  accountSize: 100_000,
  profitTargetPct: 10,
  maxDailyLossPct: 4,
  maxDrawdownPct: 10,
  drawdownMode: "static-initial",
  fee: 540,
  steps: 1,
};

export const DEFAULT_TRADER: TraderStats = {
  winRatePct: 42,
  avgRr: 1.5,
  riskPct: 1,
  tradesPerDay: 3,
};

function drawdown(pct: number, mode: DrawdownMode) {
  return { pct, mode, locksAtInitial: false, lockOffsetAmount: 0 };
}

/** Keep a finite number inside a range; a blank or NaN field falls back. */
function clamp(value: number, min: number, max: number, fallback: number): number {
  const finite = Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, finite));
}

/** Build the challenge spec the engine expects from the form values. */
export function buildSpec(rules: FirmRuleset): ChallengeSpecInput {
  // The engine rejects negative fees, zero targets and non-finite numbers with
  // a ZodError. Clamp here so a cleared or pasted field cannot crash the Lab.
  const accountSize = clamp(rules.accountSize, 5_000, 10_000_000, DEFAULT_RULESET.accountSize);
  const profitTargetPct = clamp(rules.profitTargetPct, 0.5, 1_000, DEFAULT_RULESET.profitTargetPct);
  const maxDailyLossPct = clamp(rules.maxDailyLossPct, 0.5, 100, DEFAULT_RULESET.maxDailyLossPct);
  const maxDrawdownPct = clamp(rules.maxDrawdownPct, 1, 100, DEFAULT_RULESET.maxDrawdownPct);
  const fee = clamp(rules.fee, 0, 1_000_000, DEFAULT_RULESET.fee);
  const step = (target: number) => ({
    profitTargetPct: target,
    minTradingDays: 0,
    maxDays: null,
    dailyLoss: {
      pct: maxDailyLossPct,
      basis: "prior-day-balance" as const,
      limitBasis: "initial-balance" as const,
      includesOpenPnl: false,
      evaluation: "intraday" as const,
    },
    maxLoss: drawdown(maxDrawdownPct, rules.drawdownMode),
  });

  return {
    challengeId: "kova-edge-lab",
    name: `Kova Edge Lab ${Math.round(accountSize / 1000)}K`,
    accountSize,
    currency: "USD",
    steps:
      rules.steps === 2
        ? [step(profitTargetPct), step(profitTargetPct / 2)]
        : [step(profitTargetPct)],
    dailyLoss: null,
    maxLoss: drawdown(maxDrawdownPct, rules.drawdownMode),
    fees: { price: fee, billing: "one-time", resetFee: null, activationFee: 0, refundableOnPass: false },
    funded: {
      profitSplitPct: 80,
      payoutFrequency: "monthly",
      firstPayoutMinDays: 0,
    },
  };
}

export function buildProfile(trader: TraderStats, riskPct = trader.riskPct): TraderProfileInput {
  return {
    kind: "parametric",
    risk: { mode: "percent-of-balance", value: clamp(riskPct, 0.05, 100, DEFAULT_TRADER.riskPct) },
    tradesPerDay: clamp(trader.tradesPerDay, 1, 100, DEFAULT_TRADER.tradesPerDay),
    tradesPerDayModel: "fixed",
    winRate: clamp(trader.winRatePct, 0, 95, DEFAULT_TRADER.winRatePct) / 100,
    avgWinR: clamp(trader.avgRr, 0.2, 100, DEFAULT_TRADER.avgRr),
    avgLossR: 1,
  };
}

export const LAB_PATHS = 4_000;

/** Run the Monte Carlo and the risk sweep. Blocking but fast (well under a second). */
export function runLab(
  rules: FirmRuleset,
  trader: TraderStats,
  seed = 42,
  paths = LAB_PATHS,
): LabResult {
  const pathCount = clamp(paths, 100, 100_000, LAB_PATHS);
  const seedValue = Number.isFinite(seed) ? Math.trunc(seed) : 42;
  const riskPct = clamp(trader.riskPct, 0.05, 100, DEFAULT_TRADER.riskPct);
  const spec = buildSpec(rules);
  const profile = buildProfile(trader, riskPct);
  const result: SimResult = simulate(spec, profile, { paths: pathCount, seed: seedValue, simulateFunded: true });

  const sweep = optimalRisk(
    spec,
    profile,
    { paths: Math.max(1_000, Math.round(pathCount / 4)), seed: seedValue },
    { min: 0.1, max: Math.max(2, Math.min(5, riskPct * 4)), step: 0.5 },
  );

  return {
    passProbability: result.perAttempt.passProbability,
    passCi: result.perAttempt.passProbabilityCi,
    expectedAttempts: result.journey.attempts.mean,
    expectedCost: result.journey.cost.mean,
    ev: result.ev.evTotal,
    evPositive: result.ev.pPositive,
    fundedProbability: result.journey.fundedProbability,
    maxDrawdownP90: result.drawdown.maxDrawdownPct.p90,
    payoutProbability: result.funded ? result.funded.payoutProbability : 0,
    blownProbability: result.funded ? result.funded.blownProbability : 0,
    riskBestForPass: {
      risk: sweep.bestByPassProbability.risk,
      pass: sweep.bestByPassProbability.perAttemptPassProbability,
    },
    riskBestForEv: { risk: sweep.bestByEv.risk, ev: sweep.bestByEv.evTotal },
    diverges: sweep.diverges,
    assumptions: result.assumptions.flags.length,
    engineVersion: result.engineVersion,
    spec,
  };
}

export const SIM_DISCLAIMER =
  "Monte Carlo simulation, not a prediction. Fees, rules and payouts are modelled; the firm's own page is always authoritative.";
