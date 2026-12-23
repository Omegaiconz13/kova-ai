/**
 * Bridge between the Vela sidebar entries and the React page.
 *
 * Every right-rail panel — including the Pine Script editor — shares ONE
 * `activeRightPanel` state. The Vela side-panel dock is the single owner of
 * the open drawer (it renders the drawer to the left of the far-right icon
 * strip and closes any other panel when a new one opens), and this module
 * mirrors that state for React and sidebar actions.
 * No Vela import here: this module stays in the main chunk.
 */

/** The one right-rail drawer that is open, if any. */
export type ActiveRightPanel =
  | "ai"
  | "watchlist"
  | "alerts"
  | "order"
  | "orderbook"
  | "orderflow"
  | "screener"
  | "news"
  | "journal"
  | "calendar"
  | "pine"
  | "tables"
  | "trading"
  | "layers"
  | "data"
  | "settings"
  | null;

/** Maps the unified state to Vela's side-panel ids. */
export const RIGHT_PANEL_TO_VELA: Record<Exclude<ActiveRightPanel, null | "settings">, string> = {
  ai: "kova.ai",
  watchlist: "kova.watchlist",
  alerts: "kova.alerts",
  order: "kova.order",
  orderbook: "kova.orderbook",
  orderflow: "kova.orderflow",
  screener: "kova.screener",
  news: "kova.news",
  journal: "kova.journal",
  calendar: "kova.calendar",
  pine: "kova.pine",
  tables: "kova.tables",
  trading: "kova.trading",
  layers: "objects",
  data: "dataWindow",
};

/** Reverse lookup: Vela dock open id -> unified right-panel state. */
export const VELA_TO_RIGHT_PANEL: Record<string, ActiveRightPanel> = Object.fromEntries(
  Object.entries(RIGHT_PANEL_TO_VELA).map(([panel, id]) => [id, panel as ActiveRightPanel]),
);

let activeRightPanel: ActiveRightPanel = null;
const rightPanelListeners = new Set<(panel: ActiveRightPanel) => void>();

/** Redraw hook of the shell's sidebar, set by the sidebar plugin. */
let refreshSidebar: (() => void) | null = null;

/** Controller bound by the mounted Vela workspace. */
export type RightPanelController = {
  closePanel: () => void;
  setPanelOpen: (panel: Exclude<ActiveRightPanel, null | "settings">, open: boolean) => void;
  openSettings: () => void;
};

let rightPanelController: RightPanelController | null = null;

/** Price prefilled by the chart context menu's "Add alert" action. */
let pendingAlertPrice: number | null = null;

export function setPendingAlertPrice(price: number | null): void {
  pendingAlertPrice = price;
}

export function takePendingAlertPrice(): number | null {
  const price = pendingAlertPrice;
  pendingAlertPrice = null;
  return price;
}

export function getActiveRightPanel(): ActiveRightPanel {
  return activeRightPanel;
}

/** Subscribe to right-panel changes. Returns the unsubscribe. */
export function subscribeActiveRightPanel(listener: (panel: ActiveRightPanel) => void): () => void {
  rightPanelListeners.add(listener);
  return () => {
    rightPanelListeners.delete(listener);
  };
}

/** Update the store when Vela's own dock opens, closes or switches a panel. */
export function syncActiveRightPanelFromVela(panel: ActiveRightPanel): void {
  if (activeRightPanel === panel) return;
  activeRightPanel = panel;
  for (const listener of rightPanelListeners) listener(panel);
  refreshSidebar?.();
}

/** Switch the right rail to one panel (or close the current one). */
export function setActiveRightPanel(panel: ActiveRightPanel): void {
  if (rightPanelController) {
    if (panel === "settings") {
      const next = activeRightPanel === "settings" ? null : "settings";
      rightPanelController.closePanel();
      syncActiveRightPanelFromVela(next);
      if (next === "settings") rightPanelController.openSettings();
      return;
    }
    if (panel === null) {
      rightPanelController.closePanel();
      return;
    }
    const open = activeRightPanel !== panel;
    rightPanelController.setPanelOpen(panel, open);
    return;
  }
  syncActiveRightPanelFromVela(panel);
}

/** Open one right-rail panel even when it is already the active one. */
export function openActiveRightPanel(panel: Exclude<ActiveRightPanel, null>): void {
  if (rightPanelController && panel !== "settings") {
    rightPanelController.setPanelOpen(panel, true);
    return;
  }
  setActiveRightPanel(panel);
}

/** Toggle one right-rail panel; opening another closes the current one. */
export function toggleActiveRightPanel(panel: Exclude<ActiveRightPanel, null>): void {
  setActiveRightPanel(panel);
}

/** Clear the store without refreshing a sidebar that may already be destroyed. */
export function resetActiveRightPanel(): void {
  if (activeRightPanel === null) return;
  activeRightPanel = null;
  for (const listener of rightPanelListeners) listener(null);
}

export function bindRightPanelController(controller: RightPanelController): void {
  rightPanelController = controller;
}

export function unbindRightPanelController(controller: RightPanelController): void {
  if (rightPanelController === controller) rightPanelController = null;
}

/** Called by the sidebar plugin so the action's pressed look follows the state. */
export function bindSidebarRefresh(refresh: () => void): void {
  refreshSidebar = refresh;
}

/** The one Markets overlay that is open, if any. */
export type MarketsPanel =
  | "replay"
  | "workspaces"
  | "templates"
  | "trade"
  | "ticket"
  | "indicators"
  | null;

let marketsPanel: MarketsPanel = null;
const panelListeners = new Set<(panel: MarketsPanel) => void>();

export function getMarketsPanel(): MarketsPanel {
  return marketsPanel;
}

/** Subscribe to Markets overlay changes. Returns the unsubscribe. */
export function subscribeMarketsPanel(listener: (panel: MarketsPanel) => void): () => void {
  panelListeners.add(listener);
  return () => {
    panelListeners.delete(listener);
  };
}

export function setMarketsPanel(panel: MarketsPanel): void {
  if (marketsPanel === panel) return;
  marketsPanel = panel;
  for (const listener of panelListeners) listener(panel);
  refreshSidebar?.();
}

/** Toggle one Markets overlay; opening another closes the current one. */
export function toggleMarketsPanel(panel: Exclude<MarketsPanel, null>): void {
  setMarketsPanel(marketsPanel === panel ? null : panel);
}

/** Clear the store without refreshing a sidebar that may already be destroyed. */
export function resetMarketsPanel(): void {
  if (marketsPanel === null) return;
  marketsPanel = null;
  for (const listener of panelListeners) listener(null);
}

/** The chart runner used by the Pine Script drawer (set by MarketsPage). */
import type {
  VelaRunOptions,
  VelaRunResult,
} from "@/components/charts/VelaPineChart";

export type PineRunResult = VelaRunResult;
type PineRunner = (source: string, options?: VelaRunOptions) => Promise<PineRunResult>;

let pineRunner: PineRunner | null = null;

export function setPineRunner(runner: PineRunner | null): void {
  pineRunner = runner;
}

export async function runPineScript(
  source: string,
  options?: VelaRunOptions,
): Promise<PineRunResult> {
  if (!pineRunner) return { ok: false, error: "The chart is still loading." };
  return pineRunner(source, options);
}
