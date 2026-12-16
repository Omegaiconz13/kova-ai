import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { OptionLeg } from "@/lib/options";
import { fetchLseQuote } from "@/lib/velaKovaMarket";

export const PAPER_RUNS_KEY = "kova_strategy_paper_runs_v1";
const PAPER_RUNS_EVENT = "kova-strategy-paper-runs-changed";

export interface PaperRunMark {
  spot: number;
  /** Value of the same option structure at this spot, for the run size. */
  value: number;
  pnl: number;
  at: string;
}

export interface StrategyPaperRun {
  id: string;
  strategyId: string;
  strategyName: string;
  symbol: string;
  contracts: number;
  multiplier: number;
  legs: OptionLeg[];
  entrySpot: number;
  entryCost: number;
  expiryDays: number;
  expiryAt: string;
  volatilityPct: number;
  riskFreeRatePct: number;
  commissionRatePct: number;
  openedAt: string;
  status: "open" | "closed";
  closedAt?: string;
  closeSpot?: number;
  mark?: PaperRunMark;
  realizedPnl?: number;
}

export function loadPaperRuns(): StrategyPaperRun[] {
  try {
    const raw = window.localStorage.getItem(PAPER_RUNS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is StrategyPaperRun =>
        Boolean(entry) &&
        typeof entry === "object" &&
        typeof (entry as StrategyPaperRun).id === "string" &&
        typeof (entry as StrategyPaperRun).strategyId === "string" &&
        typeof (entry as StrategyPaperRun).symbol === "string" &&
        Array.isArray((entry as StrategyPaperRun).legs) &&
        ((entry as StrategyPaperRun).status === "open" ||
          (entry as StrategyPaperRun).status === "closed"),
    );
  } catch {
    return [];
  }
}

export function savePaperRuns(runs: StrategyPaperRun[]): void {
  try {
    window.localStorage.setItem(PAPER_RUNS_KEY, JSON.stringify(runs));
  } catch {
    /* storage full or blocked: keep the current view usable */
  }
  window.dispatchEvent(new Event(PAPER_RUNS_EVENT));
}

export function upsertPaperRun(run: StrategyPaperRun): void {
  const runs = loadPaperRuns();
  const index = runs.findIndex((item) => item.id === run.id);
  if (index >= 0) runs[index] = run;
  else runs.unshift(run);
  savePaperRuns(runs);
}

export function patchPaperRun(id: string, patch: Partial<StrategyPaperRun>): void {
  const runs = loadPaperRuns().map((run) => (run.id === id ? { ...run, ...patch } : run));
  savePaperRuns(runs);
}

export function removePaperRun(id: string): void {
  savePaperRuns(loadPaperRuns().filter((run) => run.id !== id));
}

export function usePaperRuns(): StrategyPaperRun[] {
  const [runs, setRuns] = useState<StrategyPaperRun[]>(() => loadPaperRuns());
  useEffect(() => {
    const sync = () => setRuns(loadPaperRuns());
    window.addEventListener(PAPER_RUNS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(PAPER_RUNS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return runs;
}

function remainingDays(run: StrategyPaperRun): number {
  const expiry = Date.parse(run.expiryAt);
  if (!Number.isFinite(expiry)) return 0;
  return Math.max(0, (expiry - Date.now()) / 86_400_000);
}

/**
 * Mark an option structure with the existing payoff model. `summary.entry_cost`
 * is the signed cost to open the same legs at the current spot. The change in
 * that cost is the mark-to-market P&L for the position.
 */
export async function markPaperRun(
  run: StrategyPaperRun,
  spot: number,
): Promise<{ value: number; pnl: number }> {
  const result = await api.analyzeOptionsPayoff({
    legs: run.legs,
    entry_spot: spot,
    expiry_days: remainingDays(run),
    risk_free_rate: run.riskFreeRatePct / 100,
    volatility: Math.max(run.volatilityPct, 0.01) / 100,
    multiplier: run.multiplier,
    commission_rate: run.commissionRatePct / 100,
  });
  const value = result.summary.entry_cost * run.contracts;
  const pnl = (result.summary.entry_cost - run.entryCost) * run.contracts;
  return { value, pnl };
}

/** Latest market price for an underlying from the app's market quote route. */
export async function fetchSpotPrice(symbol: string): Promise<number | null> {
  const clean = symbol.trim().toUpperCase();
  if (!clean) return null;
  const response = await fetchLseQuote(clean);
  if (!response.ok || !response.quote) return null;
  const price = Number(response.quote.price);
  return Number.isFinite(price) && price > 0 ? price : null;
}
