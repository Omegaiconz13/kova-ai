/**
 * Bridge between the active Vela chart and the AI Copilot side panel.
 *
 * VelaWorkspace owns the live chart instance and swaps the active cell. The
 * bridge always reads the workspace's current active cell, so the AI panel
 * follows symbol, timeframe and chart tabs without remounting.
 */

import type {
  ChartAiPlan,
  ChartDrawingsDocument,
  ChartIndicatorSpec,
} from "@/lib/chartAi";

export type ChartAiApplyResult = {
  ok: boolean;
  error?: string;
  addedDrawings: number;
  addedIndicators: number;
};

export type ChartAiController = {
  getMarket: () => { symbol: string; timeframe: string };
  getVisibleRange: () => { from: number; to: number } | null;
  getDrawings: () => ChartDrawingsDocument;
  restoreDrawings: (document: ChartDrawingsDocument) => boolean;
  applyPlan: (plan: ChartAiPlan) => ChartAiApplyResult;
  getIndicatorSpecs: () => ChartIndicatorSpec[];
  restoreIndicators: (specs: ChartIndicatorSpec[]) => boolean;
  captureScreenshot: () => string | null;
};

let controller: ChartAiController | null = null;

export function setChartAiController(next: ChartAiController | null): void {
  controller = next;
}

export function getChartAiController(): ChartAiController | null {
  return controller;
}
