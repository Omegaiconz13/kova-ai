// Runs the prop-firm Monte Carlo off the main thread. A 10,000-path run plus
// the optimal-risk sweep takes about a second; on the main thread that freezes
// scrolling, typing and the spinner, so the page sends the work here instead.

import { runLab, type FirmRuleset, type LabResult, type TraderStats } from "./propFirmSim";

export interface SimulationRequest {
  rules: FirmRuleset;
  trader: TraderStats;
  paths: number;
  seed?: number;
}

export type SimulationResponse =
  | { ok: true; result: LabResult }
  | { ok: false; error: string };

const worker = self as unknown as {
  onmessage: ((event: MessageEvent<SimulationRequest>) => void) | null;
  postMessage: (message: SimulationResponse) => void;
};

worker.onmessage = (event) => {
  try {
    const { rules, trader, paths, seed } = event.data;
    worker.postMessage({ ok: true, result: runLab(rules, trader, seed, paths) });
  } catch (error) {
    worker.postMessage({
      ok: false,
      error: error instanceof Error ? error.message : "The simulation failed.",
    });
  }
};
