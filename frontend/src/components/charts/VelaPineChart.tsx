import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { VelaWorkspace } from "@luxalgo/vela/workspace";
import type { InputValue } from "@luxalgo/vela/plugin";
import {
  RIGHT_PANEL_TO_VELA,
  VELA_TO_RIGHT_PANEL,
  bindRightPanelController,
  getActiveRightPanel,
  resetActiveRightPanel,
  syncActiveRightPanelFromVela,
  unbindRightPanelController,
  type RightPanelController,
} from "@/lib/velaKova";
import { KOVA_TIMEFRAMES, KovaMarketProvider } from "@/lib/velaKovaProvider";
import { KOVA_MARKET_EVENT } from "@/lib/velaKovaMarket";
import { registerKovaExtensions } from "@/lib/velaKovaExtensions";
import type {
  ChartAiPlan,
  ChartDrawingSpec,
  ChartDrawingsDocument,
  ChartIndicatorSpec,
} from "@/lib/chartAi";
import {
  setChartAiController,
  type ChartAiApplyResult,
  type ChartAiController,
} from "@/lib/chartAiBridge";
import { extractPineLocation, parsePineError } from "@/lib/kovaPineLogs";
import type { ChartBar } from "@/lib/chartAccessibility";
import {
  createKovaPineEngineFactory,
  type TrackedPineEngineFactory,
} from "@/lib/kovaPineWorker";
import {
  loadCellPineIndicators,
  saveCellPineIndicators,
  snapshotCellPineIndicators,
} from "@/lib/kovaPineIndicators";
import {
  loadSavedPineScripts,
  PINE_SCRIPTS_CATEGORY,
  PINE_SCRIPTS_CHANGED_EVENT,
} from "@/lib/kovaPineScripts";
import "./velaKova.css";

/**
 * VelaWorkspace for Kova AI's markets page.
 *
 * `@luxalgo/vela` is Apache-2.0; `@luxalgo/vela-pinets` and `pinets` are
 * AGPL-3.0. The Vela attribution watermark stays visible (license requirement).
 *
 * The workspace owns its own chrome: topbar (symbol search, timeframes, chart
 * style, layout, indicators), the left drawing toolbar, status line, object
 * tree, bottom bar and the `?` shortcut sheet. One unified Kova provider routes
 * every asset class through the backend feed, and the PineTS engine runs in a
 * Web Worker per cell.
 *
 * The workspace is created once per mount and torn down with `destroy()`, which
 * also flushes the persisted state. The async import is guarded by a `cancelled`
 * flag so React StrictMode's double mount never leaves a second workspace or a
 * second WebSocket behind.
 */

/** Kova AI palette. */
const BLACK = "#000000";
const CARD = "#0B0B0D";
const INPUT = "#141418";
const BORDER = "#232329";
const TEXT = "#F5F5F7";
const MUTED = "#8E8E95";
const RED = "#E50914";
const LOSS_TEXT = "#F87171";
const GREEN = "#22C55E";
const ICE = "#38BDF8";
const GRID = "rgba(255, 255, 255, 0.055)";

/** Persisted workspace key: the grid, drawings and indicators survive a reload. */
const PERSIST_KEY = "kova-markets";
const PINE_PANEL_ID = RIGHT_PANEL_TO_VELA.pine;

type PineManifestEntry = {
  name: string;
  script: string;
  language: string;
  enabled: boolean;
  category: string;
};

/** My Scripts entries shown in the workspace Indicators picker. */
function buildPineManifest(scripts = loadSavedPineScripts()): PineManifestEntry[] {
  return scripts.map((script) => ({
    name: script.name,
    script: script.code,
    language: "pine",
    enabled: false,
    category: PINE_SCRIPTS_CATEGORY,
  }));
}

/** Drop a restored open Pine editor from saved state before the workspace boots. */
function stripRestoredPinePanel(): void {
  try {
    const raw = window.localStorage.getItem(PERSIST_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as { panels?: { open?: string; widths?: unknown; pinned?: unknown } } | null;
    if (!saved || typeof saved !== "object" || saved.panels?.open !== PINE_PANEL_ID) return;
    delete saved.panels.open;
    if (Object.keys(saved.panels).length === 0) delete saved.panels;
    window.localStorage.setItem(PERSIST_KEY, JSON.stringify(saved));
  } catch {
    /* storage blocked or unknown saved shape; the post-boot close still applies */
  }
}

export type VelaRunDiagnostic = {
  severity: "error" | "warning";
  message: string;
  line?: number;
  column?: number;
};

export type VelaRunSummary = {
  title: string;
  kind: "indicator" | "strategy";
  overlay: boolean;
  plots: number;
  trades: number;
  warnings: number;
  variables: number;
};

export type VelaRunOptions = {
  /** Cancel a run from caller code (for example the editor's Cancel button). */
  signal?: AbortSignal;
  /** Hard stop for a script that does not finish, in milliseconds. */
  timeoutMs?: number;
};

export type VelaRunResult =
  | { ok: true; summary?: VelaRunSummary; warnings?: VelaRunDiagnostic[] }
  | {
      ok: false;
      error: string;
      diagnostics?: VelaRunDiagnostic[];
      timedOut?: boolean;
      cancelled?: boolean;
    };

export type VelaReplayUiState = {
  active: boolean;
  playing: boolean;
  cursorTime: number | null;
  nextTime: number | null;
  remaining: number;
  intervalMs: number;
};

function readReplayState(workspace: VelaWorkspace | null): VelaReplayUiState | null {
  if (!workspace) return null;
  const state = workspace.replay.state;
  return {
    active: state.active,
    playing: state.playing,
    cursorTime: state.cursorTime,
    nextTime: state.nextTime,
    remaining: state.remaining,
    intervalMs: state.intervalMs,
  };
}

function replayIntervalMs(timeframe: string): number {
  const text = String(timeframe || "").trim().toUpperCase();
  if (/^\d+$/.test(text)) return Number(text) * 60_000;
  const match = /^(\d*)([SMHDW])$/.exec(text);
  if (!match) return 60_000;
  const count = Number(match[1] || "1");
  const unit = match[2];
  if (unit === "S") return count * 1000;
  if (unit === "H") return count * 3_600_000;
  if (unit === "D") return count * 86_400_000;
  if (unit === "W") return count * 7 * 86_400_000;
  return count * 30 * 86_400_000;
}

export type VelaTemplateIndicator = {
  title: string;
  source?: string;
  language?: string;
  nativeType?: string;
  inputs?: Record<string, InputValue>;
  props?: Record<string, InputValue>;
  hidden?: boolean;
};

export type VelaTemplateApplyResult = { ok: true } | { ok: false; error: string };

export type VelaPineChartHandle = {
  /** Run Pine Script on the active cell. Never throws. */
  runIndicator: (source: string, options?: VelaRunOptions) => Promise<VelaRunResult>;
  /** Switch symbol and/or timeframe on the active cell. */
  setMarket: (next: { symbol?: string; timeframe?: string }) => Promise<void>;
  /** Active cell symbol, with any provider prefix. Empty before boot. */
  getSymbol: () => string;
  /** Active cell requested timeframe code (e.g. `60`, `240`, `D`). */
  getTimeframe: () => string;
  /** Enter replay at `from` (epoch ms), or about 70% into loaded history when omitted. */
  startReplay: (from?: number) => Promise<boolean>;
  /** Current replay state of the active workspace, or null before boot. */
  getReplayState: () => VelaReplayUiState | null;
  /** Subscribe to replay state changes (start/step/play/pause/end). Returns the unsubscribe. */
  subscribeReplay: (listener: (state: VelaReplayUiState | null) => void) => () => void;
  /** Replayable history bounds of the active cell, or null before bars load. */
  getReplayBounds: () => { first: number; last: number } | null;
  /** Seek replay to a bar open time (pauses playback). */
  seekReplay: (from: number) => Promise<boolean>;
  /** Play or pause bar replay; resumes at `intervalMs` ms per bar (default 800). */
  toggleReplayPlay: (intervalMs?: number) => void;
  /** Play replay at a chosen pace in milliseconds per bar. */
  playReplay: (intervalMs: number) => void;
  /** Reveal one bar while replay is paused. */
  stepReplay: () => void;
  /** Rewind one bar while replay is paused. */
  stepReplayBack: () => Promise<boolean>;
  /** Leave replay and restore live history. */
  stopReplay: () => void;
  /** The workspace document for a saved workspace preset. */
  getWorkspaceState: () => unknown;
  /** Restore a workspace document from a saved preset. */
  applyWorkspaceState: (state: unknown) => void;
  /** Switch the grid layout (`1`, `2h`, `4`, …). */
  setLayout: (layout: string) => void;
  /** Read the active chart's indicators for an indicator template. */
  getIndicators: () => VelaTemplateIndicator[];
  /** Replace the active chart's indicators with a saved template. */
  applyIndicatorTemplate: (indicators: VelaTemplateIndicator[]) => Promise<VelaTemplateApplyResult>;
  /** Add one built-in native indicator (volume, rsi, moving-average, …). */
  addNativeIndicator: (
    type: string,
    options?: { inputs?: Record<string, InputValue> },
  ) => boolean;
  /** Draw Entry / SL / TP horizontal lines on the active chart. */
  drawTradeLevels: (levels: {
    side: "buy" | "sell";
    entry: number;
    sl?: number;
    tp?: number;
  }) => boolean;
  /** Draw replay/backtest trade markers on the active chart. */
  drawReplayMarkers: (
    markers: Array<{ time: number; price: number; side: "buy" | "sell"; label?: string }>,
  ) => boolean;
  /** Remove replay/backtest trade markers from the active chart. */
  clearReplayMarkers: () => void;
  /** Visible time range of the active chart, if known. */
  getVisibleRange: () => { from: number; to: number } | null;
  /** Current drawing document of the active chart. */
  getDrawings: () => ChartDrawingsDocument;
  /** Apply an AI/template drawing plan to the active chart. */
  applyDrawingPlan: (plan: ChartAiPlan) => ChartAiApplyResult;
  /** Restore a saved drawing document on the active chart. */
  restoreDrawings: (document: ChartDrawingsDocument) => boolean;
  /** The active chart's loaded bars, oldest first. */
  getBars: () => ChartBar[];
  /** Set the visible time range explicitly (epoch-ms). */
  setVisibleRange: (range: { from: number; to: number }) => boolean;
  /** Switch the active chart's price style (e.g. `hollow`). */
  setPriceStyle: (style: string) => boolean;
  /** Subscribe to bar/history/market changes. Returns the unsubscribe. */
  subscribeBars: (listener: () => void) => () => void;
  /** Subscribe to viewport (pan/zoom) changes. Returns the unsubscribe. */
  subscribeViewport: (listener: (range: { from: number; to: number }) => void) => () => void;
};

type VelaPineChartProps = {
  /** Boot symbol for the first cell, e.g. `BTCUSDT`. */
  symbol?: string;
  /** Boot Vela timeframe: `15`, `60`, `240`, `D`. */
  timeframe?: string;
  /** Bars of history to load. */
  bars?: number;
  className?: string;
  /** Called once the workspace is painted and interactive. */
  onReady?: () => void;
  /** Called with the active chart symbol whenever the market changes. */
  onSymbolChange?: (symbol: string) => void;
  /** Called with the active chart symbol and timeframe whenever the market changes. */
  onMarketChange?: (symbol: string, timeframe: string) => void;
  /** Called with a readable message when the workspace fails to start. */
  onError?: (message: string) => void;
};

/** Turn a Vela/PineTS error into one readable line. */
function formatError(error: unknown): string {
  if (!error) return "The script failed without a message.";
  if (typeof error === "string") return error;
  const record = error as { message?: string; line?: number; column?: number; stack?: string };
  const where =
    typeof record.line === "number"
      ? ` (line ${record.line}${typeof record.column === "number" ? `:${record.column}` : ""})`
      : "";
  if (record.message) return `${record.message}${where}`;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

const TEXT_ONLY_DRAWING_TYPES = new Set(["text", "note", "callout", "pricelabel"]);

function cloneDrawingsDocument(document: ChartDrawingsDocument): ChartDrawingsDocument {
  try {
    const cloned = JSON.parse(JSON.stringify(document)) as ChartDrawingsDocument;
    if (cloned && typeof cloned === "object" && cloned.version === undefined) cloned.version = 1;
    return cloned;
  } catch {
    return { version: 1, drawings: [] };
  }
}

function isValidDrawingsDocument(document: ChartDrawingsDocument): boolean {
  return Boolean(
    document &&
      typeof document === "object" &&
      (document.version === undefined || document.version === 1) &&
      Array.isArray(document.drawings),
  );
}

function buildVelaDrawingInit(spec: ChartDrawingSpec): Record<string, unknown> | null {
  if (!spec || typeof spec.type !== "string") return null;
  const anchors = (spec.anchors ?? [])
    .filter((anchor) => anchor && Number.isFinite(anchor.time) && Number.isFinite(anchor.price))
    .map((anchor) => ({ time: Math.round(anchor.time), price: anchor.price }));
  if (!anchors.length) return null;
  const label = (spec.label ?? spec.text ?? "").trim();
  if (TEXT_ONLY_DRAWING_TYPES.has(spec.type) && !label) return null;
  const color = spec.color || ICE;
  const lineStyle =
    spec.lineStyle === "dashed" || spec.lineStyle === "dashdot"
      ? "dashed"
      : spec.lineStyle === "dotted"
        ? "dotted"
        : "solid";
  const style: Record<string, unknown> = {
    lineColor: color,
    lineWidth: Math.max(1, Math.min(4, spec.lineWidth ?? 1)),
    lineStyle,
  };
  if (spec.fillColor) style.fillColor = spec.fillColor;
  const init: Record<string, unknown> = { anchors, style };
  if (label) {
    const text: Record<string, unknown> = {
      value: label,
      color: TEXT_ONLY_DRAWING_TYPES.has(spec.type) ? color : TEXT,
      size: "small",
      hAlign: "left",
      vAlign: "bottom",
      bold: true,
    };
    // Line tools read place/side; the placement pass picks them to avoid label collisions.
    if (!TEXT_ONLY_DRAWING_TYPES.has(spec.type)) {
      if (spec.labelPlace) text.place = spec.labelPlace;
      if (spec.labelSide) text.side = spec.labelSide;
    }
    init.text = text;
  }
  return init;
}

function readVisibleRange(workspace: VelaWorkspace | null): { from: number; to: number } | null {
  if (!workspace) return null;
  try {
    const range = workspace.chart.getVisibleRange();
    if (range && Number.isFinite(range.from) && Number.isFinite(range.to)) {
      return { from: range.from, to: range.to };
    }
  } catch {
    /* chart still loading */
  }
  return null;
}

function readDrawings(workspace: VelaWorkspace | null): ChartDrawingsDocument {
  if (!workspace) return { drawings: [] };
  try {
    return cloneDrawingsDocument(workspace.chart.drawings.toJSON() as unknown as ChartDrawingsDocument);
  } catch {
    return { drawings: [] };
  }
}

function readIndicatorSpecs(workspace: VelaWorkspace | null): ChartIndicatorSpec[] {
  if (!workspace) return [];
  const specs: ChartIndicatorSpec[] = [];
  try {
    for (const handle of workspace.chart.indicators()) {
      if (!handle.nativeType) continue;
      const inputs: Record<string, string | number | boolean> = {};
      try {
        const values = handle.inputValues();
        for (const [key, value] of Object.entries(values)) {
          if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
            inputs[key] = value;
          }
        }
      } catch {
        /* input read is optional */
      }
      specs.push({ type: handle.nativeType, ...(Object.keys(inputs).length ? { inputs } : {}) });
    }
  } catch {
    /* indicator list unavailable */
  }
  return specs;
}

function restoreIndicatorSpecs(workspace: VelaWorkspace | null, specs: ChartIndicatorSpec[]): boolean {
  if (!workspace) return false;
  const chart = workspace.chart;
  try {
    for (const handle of [...chart.indicators()]) {
      if (!handle.nativeType) continue;
      try {
        handle.remove();
      } catch {
        /* already removed */
      }
    }
    for (const spec of specs) {
      if (!spec?.type) continue;
      const options = spec.inputs
        ? { inputs: spec.inputs as Record<string, InputValue> }
        : undefined;
      try {
        workspace.context().addNativeIndicator(spec.type, options);
      } catch {
        try {
          chart.addNativeIndicator(spec.type, options);
        } catch {
          /* unsupported native type */
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

function restoreDrawingsDocument(workspace: VelaWorkspace | null, document: ChartDrawingsDocument): boolean {
  if (!workspace || !isValidDrawingsDocument(document)) return false;
  try {
    workspace.chart.drawings.fromJSON(cloneDrawingsDocument(document));
    return true;
  } catch {
    return false;
  }
}

function applyPlanToWorkspace(workspace: VelaWorkspace | null, plan: ChartAiPlan): ChartAiApplyResult {
  if (!workspace) {
    return { ok: false, error: "The chart is still loading.", addedDrawings: 0, addedIndicators: 0 };
  }
  const chart = workspace.chart;
  try {
    const drawings = chart.drawings;
    const hasDrawingOps = Boolean(plan.clear || plan.remove?.length || plan.drawings?.length);
    if (hasDrawingOps && !drawings.supported) {
      return {
        ok: false,
        error: "This chart renderer does not support drawings.",
        addedDrawings: 0,
        addedIndicators: 0,
      };
    }
    if (plan.clear) {
      try {
        drawings.clear();
      } catch {
        /* renderer without drawing support */
      }
    }
    for (const id of plan.remove ?? []) {
      if (typeof id !== "string" || !id) continue;
      try {
        drawings.remove(id);
      } catch {
        /* already removed */
      }
    }
    let addedDrawings = 0;
    for (const spec of plan.drawings ?? []) {
      const init = buildVelaDrawingInit(spec);
      if (!init) continue;
      try {
        const created = drawings.add(
          spec.type as Parameters<typeof drawings.add>[0],
          init as unknown as Parameters<typeof drawings.add>[1],
        );
        if (created) addedDrawings += 1;
      } catch {
        /* skip unsupported drawing type */
      }
    }
    let addedIndicators = 0;
    for (const spec of plan.indicators ?? []) {
      if (!spec?.type) continue;
      const options = spec.inputs
        ? { inputs: spec.inputs as Record<string, InputValue> }
        : undefined;
      let added = false;
      try {
        const before = chart.indicators().length;
        workspace.context().addNativeIndicator(spec.type, options);
        if (chart.indicators().length > before) added = true;
      } catch {
        /* fall through to raw add */
      }
      if (!added) {
        try {
          const handle = chart.addNativeIndicator(spec.type, options);
          if (handle) added = true;
        } catch {
          /* unsupported native indicator */
        }
      }
      if (added) addedIndicators += 1;
    }
    return { ok: true, addedDrawings, addedIndicators };
  } catch (error) {
    return { ok: false, error: formatError(error), addedDrawings: 0, addedIndicators: 0 };
  }
}

export const VelaPineChart = forwardRef<VelaPineChartHandle, VelaPineChartProps>(
  function VelaPineChart({ symbol = "BTCUSDT", timeframe = "60", bars = 500, className, onReady, onSymbolChange, onMarketChange, onError }, ref) {
    const containerRef = useRef<HTMLDivElement>(null);
    const workspaceRef = useRef<VelaWorkspace | null>(null);
    const replayMarkerIdsRef = useRef<string[]>([]);
    const pineFactoryRef = useRef<TrackedPineEngineFactory | null>(null);
    const [ready, setReady] = useState(false);
    // Read the first props inside the mount effect without re-creating the workspace.
    const initialRef = useRef({ symbol, timeframe, bars });
    const callbacksRef = useRef({ onSymbolChange, onMarketChange, onReady, onError });
    callbacksRef.current = { onSymbolChange, onMarketChange, onReady, onError };

    useEffect(() => {
      const element = containerRef.current;
      if (!element) return;
      let cancelled = false;
      let workspace: VelaWorkspace | null = null;
      let observer: ResizeObserver | null = null;
      let frame = 0;
      let pineFrame = 0;
      let rightPanelController: RightPanelController | null = null;
      let offPanels: (() => void) | null = null;
      let offCellCreated: (() => void) | null = null;
      let offCellDestroyed: (() => void) | null = null;
      let offMarket: (() => void) | null = null;
      let activeMarketChart: unknown = null;
      let detachCellPersistence: (() => void) | null = null;
      let aiBound = false;
      let pineFactory: TrackedPineEngineFactory | null = null;

      void (async () => {
        try {
          const [{ VelaWorkspace: WorkspaceCtor }, { createTheme }, { PineWorkerEngine }, { registerKovaSidebar }] =
            await Promise.all([
              import("@luxalgo/vela/workspace"),
              import("@luxalgo/vela"),
              import("@luxalgo/vela-pinets"),
              import("@/lib/velaKovaSidebar"),
            ]);
          if (cancelled) return;

          // Sidebar entries (Pine editor action, watchlist panel) must exist
          // before the shell reads its composition.
          registerKovaSidebar();
          // Register Kova chart types, native indicators, and heatmaps before
          // the workspace builds its style/indicator pickers.
          registerKovaExtensions();

          // The whole shell — charts, topbar, menus, panels — takes its colors
          // from this one theme object, so every surface stays on the palette.
          const theme = createTheme({
            base: "dark",
            font: "Inter, system-ui, sans-serif",
            colors: {
              background: BLACK,
              text: TEXT,
              grid: GRID,
              border: BORDER,
              up: GREEN,
              down: RED,
              accent: ICE,
            },
            tokens: {
              bg: BLACK,
              surface: CARD,
              "surface-elev": CARD,
              "surface-overlay": CARD,
              "surface-sunken": INPUT,
              border: BORDER,
              "border-strong": "#2F2F38",
              "border-soft": "#1A1A20",
              "border-faint": INPUT,
              accent: ICE,
              "accent-bright": "#5CC8FF",
              hover: "rgba(255, 255, 255, 0.045)",
              "hover-strong": "rgba(255, 255, 255, 0.08)",
              active: "rgba(56, 189, 248, 0.14)",
              "selected-bg": "rgba(56, 189, 248, 0.16)",
              "selected-fg": TEXT,
              focus: ICE,
              up: GREEN,
              down: RED,
            },
          });

          // Pine must be hidden on every visit, even if the last session left it open.
          stripRestoredPinePanel();
          // Official Vela PineTS Web Worker engine factory. Strategy props are
          // published for the Properties tab; worker console logs are bridged
          // to the editor Logs drawer; runaway workers can be terminated.
          pineFactory = createKovaPineEngineFactory(PineWorkerEngine);
          pineFactoryRef.current = pineFactory;
          const activePineFactory = pineFactory;
          const initial = initialRef.current;
          workspace = new WorkspaceCtor(element, {
            // One chart at boot; the topbar layout dropdown grows the grid.
            layout: "1",
            symbol: initial.symbol,
            timeframe: initial.timeframe,
            bars: initial.bars,
            live: true,
            theme,
            upColor: GREEN,
            downColor: RED,
            // Up candles are hollow and down candles are filled, so direction
            // never depends on colour alone.
            priceStyle: "hollow",
            currentPriceLine: true,
            volume: true,
            // One unified provider routes crypto venues, equities, indices,
            // futures, and FX through the backend feed.
            providers: {
              kova: () => new KovaMarketProvider(),
            },
            engines: { pine: () => activePineFactory.make() },
            // My Scripts appear in the topbar Indicators picker. They stay off
            // by default until the user selects one.
            indicators: buildPineManifest(),
            timeframes: [...KOVA_TIMEFRAMES],
            timezone: "exchange",
            // Keep the built-in chart controls and pin Kova's toolbar entries.
            // Vela 0.11.2 has replay and panel APIs, but no native replay,
            // template, or workspace topbar buttons; those are contributed
            // actions that open the React overlays on the Markets page.
            topbar: {
              left: [
                "symbol",
                "compare",
                "timeframes",
                "style",
                "layout",
                "indicators",
                "kova.favorites",
                "kova.templates",
                "kova.replay",
                "undo-redo",
              ],
              // AI Copilot, Workspaces, camera screenshot, Fullscreen and Trade sit on the right.
              right: ["kova.ai", "kova.workspaces", "screenshot", "fullscreen", "kova.trade"],
            },
            // The far-right rail is grouped with separators: market tracking,
            // trading & flow, research & news, then the Pine editor; inspection
            // and tools sit at the bottom. AI Copilot lives in the topbar only.
            sidebar: {
              top: [
                "kova.watchlist",
                "kova.alerts",
                "|",
                "kova.order",
                "kova.orderbook",
                "kova.orderflow",
                "kova.screener",
                "|",
                "kova.news",
                "kova.journal",
                "kova.calendar",
                "|",
                "kova.pine",
              ],
              bottom: ["objects", "dataWindow", "|", "kova.tables", "kova.trading", "|", "kova.settings"],
            },
            // Persist the grid, drawings, indicators and layout across reloads.
            persist: PERSIST_KEY,
            // No link is on at boot; the layout dropdown toggles them.
            sync: {},
            alertCap: 50,
          });
          if (cancelled) {
            workspace.destroy();
            return;
          }

          workspaceRef.current = workspace;
          try {
            workspace.chart.renderer.set("priceStyle", "hollow");
          } catch {
            /* older renderer without the hollow style */
          }
          const ws = workspace;
          // Persist script indicators added through the Pine editor. Vela's
          // workspace state keeps native/manifest indicators only, so keep the
          // active cell's Pine scripts in their own localStorage map and
          // restore them when a cell comes alive.
          type CellLike = {
            id: string;
            chart: {
              indicators(): Iterable<unknown>;
              on(event: string, handler: () => void): () => void;
              runIndicator(
                source: string,
                options?: Record<string, unknown>,
              ): Promise<{
                ok: boolean;
                handle: { id?: string; setVisible(visible: boolean): void } | null;
              }>;
            };
            instances?: ReadonlyArray<{
              handle?: { id?: string; updateCode?(source: string): Promise<unknown> } | null;
              entry?: { name?: string; script?: string };
            }>;
            setManifest?(list: readonly PineManifestEntry[], seedEnabled: boolean): void;
          };
          try {
            let pineScripts = loadSavedPineScripts();
            let pineManifest = buildPineManifest(pineScripts);
            const cellBindings = new Map<
              string,
              { cell: CellLike; unsubs: Array<() => void> }
            >();
            // Weak sets follow cell identity, not cell id: a layout switch can
            // destroy and recreate a cell with the same id and a new chart.
            const restoredCells = new WeakSet<CellLike>();
            const restoringCells = new WeakSet<CellLike>();
            const isLiveCell = (cell: CellLike) => {
              try {
                return ws.cells().some(
                  (item) => item.id === cell.id && item.chart === cell.chart,
                );
              } catch {
                return false;
              }
            };
            const applyManifestToCell = (cell: CellLike) => {
              try {
                cell.setManifest?.(pineManifest, false);
              } catch {
                /* cell not ready */
              }
            };
            const syncPineManifest = () => {
              const previous = new Map(pineScripts.map((script) => [script.id, script]));
              pineScripts = loadSavedPineScripts();
              pineManifest = buildPineManifest(pineScripts);
              const updated = new Map<string, (typeof pineScripts)[number]>();
              for (const script of pineScripts) {
                const old = previous.get(script.id);
                if (old && (old.name !== script.name || old.code !== script.code)) {
                  updated.set(old.name, script);
                }
                updated.set(script.name, script);
              }
              // Keep the workspace copy current for cells created or restored later.
              try {
                (ws as unknown as { manifest?: unknown }).manifest = pineManifest;
              } catch {
                /* workspace manifest is best-effort */
              }
              for (const cell of ws.cells()) {
                const liveCell = cell as unknown as CellLike;
                if (updated.size > 0) {
                  // A picker instance is tracked by script name. Follow renames and
                  // push edited code into every live instance of that script.
                  for (const instance of liveCell.instances ?? []) {
                    const entry = instance.entry;
                    if (!entry || typeof entry.name !== "string") continue;
                    const script = updated.get(entry.name);
                    if (!script) continue;
                    entry.name = script.name;
                    entry.script = script.code;
                    try {
                      void instance.handle?.updateCode?.(script.code);
                    } catch {
                      /* live update is best-effort */
                    }
                  }
                }
                applyManifestToCell(liveCell);
              }
            };
            const snapshotCell = (cell: CellLike) => {
              if (restoringCells.has(cell) || !isLiveCell(cell)) return;
              try {
                // Scripts added from the Indicators picker are persisted by Vela's
                // own workspace ledger. Exclude them here so they do not restore twice.
                const managedIds = new Set<string>();
                for (const instance of cell.instances ?? []) {
                  const id = instance.handle?.id;
                  if (typeof id === "string") managedIds.add(id);
                }
                saveCellPineIndicators(
                  cell.id,
                  snapshotCellPineIndicators(
                    cell.chart as Parameters<typeof snapshotCellPineIndicators>[0],
                    managedIds,
                  ),
                );
              } catch {
                /* cell already destroyed */
              }
            };
            const detachCell = (id: string) => {
              const binding = cellBindings.get(id);
              if (!binding) return;
              cellBindings.delete(id);
              for (const off of binding.unsubs) {
                try {
                  off();
                } catch {
                  /* already gone */
                }
              }
            };
            const attachCell = (cell: CellLike) => {
              const existing = cellBindings.get(cell.id);
              if (existing) {
                if (existing.cell === cell) return;
                detachCell(cell.id);
              }
              const unsubs: Array<() => void> = [];
              const snap = () => snapshotCell(cell);
              try {
                unsubs.push(
                  cell.chart.on("indicator:added", snap),
                  cell.chart.on("indicator:removed", snap),
                  cell.chart.on("indicator:inputs", snap),
                  cell.chart.on("indicator:visibility", snap),
                );
              } catch {
                /* chart not ready */
              }
              cellBindings.set(cell.id, { cell, unsubs });
            };
            const restoreCell = async (cell: CellLike) => {
              if (restoredCells.has(cell)) return;
              restoredCells.add(cell);
              const saved = loadCellPineIndicators(cell.id);
              if (saved.length === 0) return;
              restoringCells.add(cell);
              try {
                for (const item of saved) {
                  if (!isLiveCell(cell)) break;
                  try {
                    const result = await cell.chart.runIndicator(item.source, {
                      language: item.language ?? "pine",
                      ...(item.inputs ? { inputs: item.inputs } : {}),
                      ...(item.props ? { props: item.props } : {}),
                    });
                    if (result.ok && item.hidden && isLiveCell(cell)) {
                      try {
                        result.handle?.setVisible(false);
                      } catch {
                        /* hide is optional */
                      }
                    }
                  } catch {
                    /* skip one bad saved script and keep the rest */
                  }
                }
              } finally {
                restoringCells.delete(cell);
                snapshotCell(cell);
              }
            };
            const wireCell = (cell: CellLike) => {
              try {
                pineFactoryRef.current?.trackChart(cell.chart);
              } catch {
                /* per-cell engine tracking is best-effort */
              }
              applyManifestToCell(cell);
              attachCell(cell);
              void restoreCell(cell);
            };
            for (const cell of ws.cells()) {
              try {
                wireCell(cell as unknown as CellLike);
              } catch {
                /* cell still booting */
              }
            }
            const onScriptsChanged = () => {
              try {
                syncPineManifest();
              } catch {
                /* manifest sync is best-effort */
              }
            };
            window.addEventListener(PINE_SCRIPTS_CHANGED_EVENT, onScriptsChanged);
            offCellCreated = ws.on("cell:created", ({ id }) => {
              const cell = ws.cells().find((item) => item.id === id);
              if (cell) wireCell(cell as unknown as CellLike);
            });
            offCellDestroyed = ws.on("cell:destroyed", ({ id }) => {
              detachCell(id);
            });
            detachCellPersistence = () => {
              window.removeEventListener(PINE_SCRIPTS_CHANGED_EVENT, onScriptsChanged);
              for (const id of [...cellBindings.keys()]) detachCell(id);
              cellBindings.clear();
            };
          } catch {
            /* persistence is best-effort */
          }
          // Bind the AI Copilot panel to this workspace's active cell.
          try {
            const controller: ChartAiController = {
              getMarket: () => {
                try {
                  return { symbol: ws.active.symbol ?? "", timeframe: ws.active.timeframe ?? "" };
                } catch {
                  return { symbol: "", timeframe: "" };
                }
              },
              getVisibleRange: () => readVisibleRange(ws),
              getDrawings: () => readDrawings(ws),
              restoreDrawings: (document) => restoreDrawingsDocument(ws, document),
              applyPlan: (plan) => applyPlanToWorkspace(ws, plan),
              getIndicatorSpecs: () => readIndicatorSpecs(ws),
              restoreIndicators: (specs) => restoreIndicatorSpecs(ws, specs),
              captureScreenshot: () => {
                try {
                  return ws.screenshot();
                } catch {
                  return null;
                }
              },
            };
            setChartAiController(controller);
            aiBound = true;
          } catch {
            /* chart bridge is optional */
          }
          // Show the quick timeframe pills (1m 5m 15m 30m 1h 4h 1D) directly in the topbar.
          try {
            const favorites = ["1", "5", "15", "30", "60", "240", "D"];
            const state = workspace.getState();
            if (!state.timeframeFavorites || state.timeframeFavorites.length < favorites.length) {
              workspace.applyState({ ...state, timeframeFavorites: favorites });
            }
          } catch {
            /* favorites fall back to the dropdown */
          }
          // Mirror Vela's exclusive side-panel dock into the unified right-panel store.
          try {
            const ctx = workspace.context();
            // The persisted workspace can restore the Pine editor as open. The
            // Pine code panel is closed by default on every visit; the rail
            // button opens it on demand.
            if (ctx.panels.openId() === PINE_PANEL_ID) {
              ctx.togglePanel(PINE_PANEL_ID, false);
            }
            pineFrame = requestAnimationFrame(() => {
              try {
                const panelCtx = workspaceRef.current?.context() ?? ctx;
                if (panelCtx.panels.openId() === PINE_PANEL_ID) {
                  panelCtx.togglePanel(PINE_PANEL_ID, false);
                }
              } catch {
                /* workspace torn down */
              }
            });
            const controller: RightPanelController = {
              closePanel: () => {
                const open = ctx.panels.openId();
                if (open) ctx.togglePanel(open, false);
              },
              setPanelOpen: (panel, open) => {
                ctx.togglePanel(RIGHT_PANEL_TO_VELA[panel], open);
              },
              openSettings: () => ctx.chart.renderer.openSettings(),
            };
            rightPanelController = controller;
            bindRightPanelController(controller);
            offPanels = ctx.panels.onDidChange(() => {
              const openId = ctx.panels.openId();
              if (openId === null && getActiveRightPanel() === "settings") return;
              syncActiveRightPanelFromVela(openId ? VELA_TO_RIGHT_PANEL[openId] ?? null : null);
            });
            const initialPanelId = ctx.panels.openId();
            syncActiveRightPanelFromVela(
              initialPanelId ? VELA_TO_RIGHT_PANEL[initialPanelId] ?? null : null,
            );
          } catch {
            /* panel dock is optional */
          }
          // Keep the React quick-trade bar and chart tabs in step with the active cell.
          try {
            const syncMarket = () => {
              try {
                const active = workspace?.active;
                const nextSymbol = active?.symbol ?? "";
                const nextTimeframe = active?.timeframe ?? "";
                callbacksRef.current.onSymbolChange?.(nextSymbol);
                callbacksRef.current.onMarketChange?.(nextSymbol, nextTimeframe);
                window.dispatchEvent(
                  new CustomEvent(KOVA_MARKET_EVENT, {
                    detail: { symbol: nextSymbol, timeframe: nextTimeframe },
                  }),
                );
              } catch {
                /* active cell not ready */
              }
            };
            const bindMarket = () => {
              try {
                const chart = workspace?.active?.chart;
                if (!chart || chart === activeMarketChart) return;
                offMarket?.();
                activeMarketChart = chart;
                offMarket = chart.on("market:changed", syncMarket);
              } catch {
                /* active cell not ready */
              }
            };
            syncMarket();
            bindMarket();
            workspace.on("cell:active", () => {
              syncMarket();
              bindMarket();
            });
            workspace.on("state:changed", syncMarket);
          } catch {
            /* symbol callback is optional */
          }
          setReady(true);
          callbacksRef.current.onReady?.();

          const sized = workspace;
          observer = new ResizeObserver(() => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => {
              try {
                sized.resize();
              } catch {
                /* destroyed meanwhile */
              }
            });
          });
          observer.observe(element);
        } catch (error) {
          if (cancelled) return;
          onError?.(formatError(error));
        }
      })();

      return () => {
        cancelled = true;
        cancelAnimationFrame(frame);
        cancelAnimationFrame(pineFrame);
        observer?.disconnect();
        observer = null;
        offPanels?.();
        offPanels = null;
        offCellCreated?.();
        offCellCreated = null;
        offCellDestroyed?.();
        offCellDestroyed = null;
        offMarket?.();
        offMarket = null;
        activeMarketChart = null;
        try {
          detachCellPersistence?.();
        } catch {
          /* already gone */
        }
        detachCellPersistence = null;
        if (pineFactoryRef.current === pineFactory) pineFactoryRef.current = null;
        if (rightPanelController) unbindRightPanelController(rightPanelController);
        rightPanelController = null;
        if (aiBound) {
          setChartAiController(null);
          aiBound = false;
        }
        resetActiveRightPanel();
        setReady(false);
        workspaceRef.current = null;
        workspace?.destroy();
        workspace = null;
      };
      // Mount-only: symbol and timeframe are switched inside the workspace chrome.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        async runIndicator(source: string, options?: VelaRunOptions): Promise<VelaRunResult> {
          const workspace = workspaceRef.current;
          if (!workspace) return { ok: false, error: "The chart is still loading." };
          if (options?.signal?.aborted) {
            const message = "Script cancelled.";
            return {
              ok: false,
              error: message,
              cancelled: true,
              diagnostics: [{ severity: "error", message }],
            };
          }
          const timeoutMs = Math.max(1000, options?.timeoutMs ?? 25_000);
          let resolvedHandle: { remove(): void } | null = null;
          let timer: ReturnType<typeof setTimeout> | null = null;
          let onAbort: (() => void) | null = null;
          const guard = new Promise<"timeout" | "abort">((resolve) => {
            timer = setTimeout(() => resolve("timeout"), timeoutMs);
            if (options?.signal) {
              onAbort = () => resolve("abort");
              options.signal.addEventListener("abort", onAbort, { once: true });
            }
          });
          const runTask: Promise<VelaRunResult> = (async () => {
            try {
              // `ws.chart` is the ACTIVE cell; a failed script is removed again,
              // so the legend never keeps a dead row.
              // Vela logs every failed indicator to console.error. The editor
              // already shows the structured error in Logs, so keep that one
              // expected line out of the console while the run is in flight.
              const nativeConsoleError = console.error;
              console.error = (...args: unknown[]) => {
                const first = typeof args[0] === "string" ? args[0] : "";
                if (first.startsWith("[vela] indicator ") && first.includes("failed:")) return;
                nativeConsoleError.apply(console, args);
              };
              let result;
              try {
                result = await workspace.chart.runIndicator(source);
              } finally {
                console.error = nativeConsoleError;
              }
              if (!result.ok) {
                const parsed = parsePineError(result.error);
                const diagnostics: VelaRunDiagnostic[] = [
                  {
                    severity: "error",
                    message: parsed.message,
                    ...(parsed.line != null ? { line: parsed.line } : {}),
                    ...(parsed.column != null ? { column: parsed.column } : {}),
                  },
                ];
                for (const warning of result.context?.warnings ?? []) {
                  const text = String(warning?.message ?? warning ?? "");
                  if (!text) continue;
                  diagnostics.push({
                    severity: "warning",
                    message: text,
                    ...extractPineLocation(text),
                  });
                }
                return {
                  ok: false,
                  error: formatError(result.error),
                  diagnostics,
                };
              }
              const handle = result.handle;
              resolvedHandle = handle;
              if (handle) {
                // Raw runIndicator bypasses the workspace history; record a step
                // so the topbar Undo/Redo buttons work for Pine editor runs too.
                let current: { remove(): void } | null = handle;
                try {
                  workspace.active.history.push({
                    undo: () => {
                      try {
                        current?.remove();
                      } catch {
                        /* already gone */
                      }
                      current = null;
                    },
                    redo: () => {
                      void workspace.chart.runIndicator(source).then((next) => {
                        if (next.ok) current = next.handle ?? null;
                      });
                    },
                  });
                } catch {
                  /* history is optional */
                }
              }
              // Read the running script state through the official handle
              // context snapshot (worker-safe copy).
              let summary: VelaRunSummary | undefined;
              const warnings: VelaRunDiagnostic[] = [];
              try {
                const snapshot = handle ? await handle.context() : null;
                if (snapshot) {
                  const declaredStrategy = /^\s*strategy\s*\(/m.test(source);
                  summary = {
                    title: snapshot.meta?.title || "Script",
                    kind:
                      declaredStrategy || snapshot.strategy != null || (snapshot.trades?.length ?? 0) > 0
                        ? "strategy"
                        : "indicator",
                    overlay: Boolean(snapshot.meta?.overlay),
                    plots: Object.keys(snapshot.plots ?? {}).length,
                    trades: snapshot.trades?.length ?? 0,
                    warnings: snapshot.warnings?.length ?? 0,
                    variables: Object.keys(snapshot.variables ?? {}).length,
                  };
                  for (const warning of snapshot.warnings ?? []) {
                    const text = String(warning?.message ?? warning ?? "");
                    if (!text) continue;
                    warnings.push({
                      severity: "warning",
                      message: text,
                      ...extractPineLocation(text),
                    });
                  }
                }
              } catch {
                /* context snapshot is optional */
              }
              // `handle` stays referenced below when a timed-out run lands late.
              if (handle) resolvedHandle = handle;
              return {
                ok: true,
                ...(summary ? { summary } : {}),
                ...(warnings.length ? { warnings } : {}),
              };
            } catch (error) {
              const parsed = parsePineError(error);
              return {
                ok: false,
                error: formatError(error),
                diagnostics: [
                  {
                    severity: "error",
                    message: parsed.message,
                    ...(parsed.line != null ? { line: parsed.line } : {}),
                    ...(parsed.column != null ? { column: parsed.column } : {}),
                  },
                ],
              };
            }
          })();
          const outcome = await Promise.race([runTask, guard]);
          if (timer) clearTimeout(timer);
          if (onAbort && options?.signal) {
            options.signal.removeEventListener("abort", onAbort);
          }
          if (outcome === "timeout" || outcome === "abort") {
            const didTimeout = outcome === "timeout";
            const message = didTimeout
              ? `Script stopped after ${Math.round(timeoutMs / 1000)}s without finishing. Check for an endless loop.`
              : "Script cancelled.";
            // Stop the runaway worker and swap in a fresh engine for the active chart.
            pineFactoryRef.current?.cancelActive(workspace.chart);
            // If the old run still lands later, remove its handle again.
            void runTask.then(() => {
              try {
                resolvedHandle?.remove();
              } catch {
                /* already removed */
              }
            });
            return {
              ok: false,
              error: message,
              timedOut: didTimeout,
              cancelled: !didTimeout,
              diagnostics: [{ severity: "error", message }],
            };
          }
          return outcome;
        },
        async setMarket(next) {
          const workspace = workspaceRef.current;
          if (!workspace) return;
          await workspace.chart.setMarket(next);
        },
        getSymbol(): string {
          const workspace = workspaceRef.current;
          if (!workspace) return "";
          try {
            return workspace.active.symbol ?? "";
          } catch {
            return "";
          }
        },
        getTimeframe(): string {
          const workspace = workspaceRef.current;
          if (!workspace) return "";
          try {
            return workspace.active.timeframe ?? "";
          } catch {
            return "";
          }
        },
        async startReplay(from?: number): Promise<boolean> {
          const workspace = workspaceRef.current;
          if (!workspace) return false;
          const bounds = workspace.replay.bounds;
          if (!bounds) return false;
          // Default to roughly 70% of the loaded history so the replay opens
          // with a useful run of bars left to reveal; callers can pass an
          // explicit bar open time (the scrubber does).
          const startAt = from != null && Number.isFinite(from) ? from : bounds.first + (bounds.last - bounds.first) * 0.7;
          await workspace.replay.start({ from: startAt });
          return workspace.replay.state.active;
        },
        getReplayState(): VelaReplayUiState | null {
          return readReplayState(workspaceRef.current);
        },
        subscribeReplay(listener: (state: VelaReplayUiState | null) => void): () => void {
          const workspace = workspaceRef.current;
          if (!workspace) return () => {};
          const emit = () => listener(readReplayState(workspace));
          const offs = [
            workspace.replay.on("replay:start", emit),
            workspace.replay.on("replay:step", emit),
            workspace.replay.on("replay:tick", emit),
            workspace.replay.on("replay:play", emit),
            workspace.replay.on("replay:pause", emit),
            workspace.replay.on("replay:end", emit),
          ];
          return () => {
            for (const off of offs) {
              try {
                off();
              } catch {
                /* workspace already torn down */
              }
            }
          };
        },
        getReplayBounds(): { first: number; last: number } | null {
          const bounds = workspaceRef.current?.replay.bounds;
          return bounds ? { first: bounds.first, last: bounds.last } : null;
        },
        async seekReplay(from: number): Promise<boolean> {
          const workspace = workspaceRef.current;
          if (!workspace) return false;
          await workspace.replay.start({ from });
          return workspace.replay.state.active;
        },
        toggleReplayPlay(intervalMs = 800): void {
          const replay = workspaceRef.current?.replay;
          if (!replay) return;
          if (replay.state.playing) replay.pause();
          else replay.play(Math.max(50, Math.min(10_000, Math.round(intervalMs))));
        },
        playReplay(intervalMs: number): void {
          const replay = workspaceRef.current?.replay;
          if (!replay || !replay.state.active) return;
          replay.play(Math.max(50, Math.min(10_000, Math.round(intervalMs))));
        },
        stepReplay(): void {
          workspaceRef.current?.replay.step();
        },
        async stepReplayBack(): Promise<boolean> {
          const workspace = workspaceRef.current;
          if (!workspace) return false;
          const state = workspace.replay.state;
          const bounds = workspace.replay.bounds;
          if (!state.active || state.cursorTime == null || !bounds) return false;
          const prevCursorTime = state.cursorTime;
          const step = replayIntervalMs(workspace.active.timeframe ?? "60");
          const from = Math.max(bounds.first, prevCursorTime - step);
          await workspace.replay.start({ from });
          return workspace.replay.state.active && workspace.replay.state.cursorTime !== prevCursorTime;
        },
        stopReplay(): void {
          workspaceRef.current?.replay.stop();
        },
        getWorkspaceState(): unknown {
          return workspaceRef.current?.getState() ?? null;
        },
        applyWorkspaceState(state: unknown): void {
          workspaceRef.current?.applyState(state);
        },
        setLayout(layout: string): void {
          workspaceRef.current?.setLayout(layout);
        },
        getIndicators(): VelaTemplateIndicator[] {
          const workspace = workspaceRef.current;
          if (!workspace) return [];
          return workspace.chart.indicators().map((handle) => ({
            title: handle.title,
            source: handle.source,
            language: handle.language,
            nativeType: handle.nativeType,
            inputs: handle.inputValues(),
            props: handle.propValues(),
            hidden: !handle.visible,
          }));
        },
        addNativeIndicator(type: string, options?: { inputs?: Record<string, InputValue> }): boolean {
          const workspace = workspaceRef.current;
          if (!workspace) return false;
          try {
            // Use the shell context so the add is recorded in workspace history
            // and Undo/Redo light up after a favorite indicator is inserted.
            workspace.context().addNativeIndicator(type, options);
            // Vela returns a fail-soft handle for unregistered types, so confirm
            // the indicator actually landed on the chart before reporting success.
            return workspace.chart.presentNativeIndicators().includes(type);
          } catch {
            return false;
          }
        },
        drawTradeLevels(levels: { side: "buy" | "sell"; entry: number; sl?: number; tp?: number }): boolean {
          const workspace = workspaceRef.current;
          if (!workspace) return false;
          try {
            const drawings = workspace.chart.drawings;
            const addLine = (price: number, label: string, color: string, dashed: boolean) => {
              drawings.add("hline", {
                anchors: [{ time: Date.now(), price }],
                style: { lineColor: color, lineWidth: 1, lineStyle: dashed ? "dashed" : "solid" },
                text: { value: label, color, size: "small", hAlign: "left", vAlign: "bottom", bold: true },
              } as unknown as Parameters<typeof drawings.add>[1]);
            };
            addLine(levels.entry, `Entry ${levels.side === "buy" ? "Long" : "Short"}`, ICE, false);
            if (levels.sl && levels.sl > 0) addLine(levels.sl, "SL", RED, true);
            if (levels.tp && levels.tp > 0) addLine(levels.tp, "TP", GREEN, true);
            return true;
          } catch {
            return false;
          }
        },
        drawReplayMarkers(markers): boolean {
          const workspace = workspaceRef.current;
          if (!workspace) return false;
          try {
            const drawings = workspace.chart.drawings;
            if (replayMarkerIdsRef.current.length) {
              drawings.removeMany(replayMarkerIdsRef.current);
              replayMarkerIdsRef.current = [];
            }
            const ids: string[] = [];
            for (const marker of markers) {
              if (!Number.isFinite(marker.time) || !Number.isFinite(marker.price)) continue;
              const color = marker.side === "buy" ? GREEN : RED;
              const drawing = drawings.add("text", {
                anchors: [{ time: marker.time, price: marker.price }],
                style: { lineColor: color, textColor: color },
                text: {
                  value: marker.label ?? (marker.side === "buy" ? "BUY" : "SELL"),
                  color,
                  size: "small",
                  hAlign: marker.side === "buy" ? "left" : "right",
                  vAlign: marker.side === "buy" ? "bottom" : "top",
                  bold: true,
                },
              } as unknown as Parameters<typeof drawings.add>[1]);
              if (drawing?.id) ids.push(drawing.id);
            }
            replayMarkerIdsRef.current = ids;
            return true;
          } catch {
            return false;
          }
        },
        clearReplayMarkers(): void {
          const workspace = workspaceRef.current;
          if (!workspace) return;
          try {
            if (replayMarkerIdsRef.current.length) {
              workspace.chart.drawings.removeMany(replayMarkerIdsRef.current);
            }
          } catch {
            /* drawings may already be gone after a market switch */
          }
          replayMarkerIdsRef.current = [];
        },
        getVisibleRange(): { from: number; to: number } | null {
          return readVisibleRange(workspaceRef.current);
        },
        getDrawings(): ChartDrawingsDocument {
          return readDrawings(workspaceRef.current);
        },
        applyDrawingPlan(plan: ChartAiPlan): ChartAiApplyResult {
          return applyPlanToWorkspace(workspaceRef.current, plan);
        },
        restoreDrawings(document: ChartDrawingsDocument): boolean {
          return restoreDrawingsDocument(workspaceRef.current, document);
        },
        getBars(): ChartBar[] {
          const workspace = workspaceRef.current;
          if (!workspace) return [];
          try {
            type RawBar = {
              time?: unknown;
              open?: unknown;
              high?: unknown;
              low?: unknown;
              close?: unknown;
              volume?: unknown;
            };
            const chart = workspace.chart as unknown as {
              bars?: readonly RawBar[];
              rawBars?: readonly RawBar[];
              orchestrator?: { bars?: readonly RawBar[]; rawBars?: readonly RawBar[] };
            };
            const raw = chart.orchestrator?.bars ?? chart.orchestrator?.rawBars ?? chart.bars ?? chart.rawBars;
            if (!Array.isArray(raw)) return [];
            const bars: ChartBar[] = [];
            for (const bar of raw) {
              const time = Number(bar?.time);
              const open = Number(bar?.open);
              const high = Number(bar?.high);
              const low = Number(bar?.low);
              const close = Number(bar?.close);
              if (![time, open, high, low, close].every(Number.isFinite)) continue;
              const volume = Number(bar?.volume);
              bars.push({ time, open, high, low, close, volume: Number.isFinite(volume) ? volume : 0 });
            }
            return bars;
          } catch {
            return [];
          }
        },
        setVisibleRange(range: { from: number; to: number }): boolean {
          const workspace = workspaceRef.current;
          if (!workspace) return false;
          try {
            workspace.chart.setVisibleRange({ from: range.from, to: range.to });
            return true;
          } catch {
            return false;
          }
        },
        setPriceStyle(style: string): boolean {
          const workspace = workspaceRef.current;
          if (!workspace) return false;
          try {
            workspace.chart.renderer.set("priceStyle", style);
            return true;
          } catch {
            return false;
          }
        },
        subscribeBars(listener: () => void): () => void {
          const workspace = workspaceRef.current;
          if (!workspace) return () => {};
          const offs = [
            workspace.chart.on("bar", listener),
            workspace.chart.on("load:end", listener),
            workspace.chart.on("history:progress", listener),
            workspace.chart.on("history:complete", listener),
            workspace.chart.on("market:changed", listener),
          ];
          return () => {
            for (const off of offs) {
              try {
                off();
              } catch {
                /* workspace already torn down */
              }
            }
          };
        },
        subscribeViewport(listener: (range: { from: number; to: number }) => void): () => void {
          const workspace = workspaceRef.current;
          if (!workspace) return () => {};
          const off = workspace.chart.on("viewport:changed", (payload) => {
            if (payload && Number.isFinite(payload.from) && Number.isFinite(payload.to)) {
              listener({ from: payload.from, to: payload.to });
            }
          });
          return () => {
            try {
              off();
            } catch {
              /* workspace already torn down */
            }
          };
        },
        async applyIndicatorTemplate(indicators: VelaTemplateIndicator[]): Promise<VelaTemplateApplyResult> {
          const workspace = workspaceRef.current;
          if (!workspace) return { ok: false, error: "The chart is still loading." };
          const chart = workspace.chart;
          try {
            for (const handle of [...chart.indicators()]) handle.remove();
            for (const item of indicators) {
              if (item.source) {
                const result = await chart.runIndicator(item.source, {
                  language: item.language,
                  inputs: item.inputs,
                  props: item.props,
                  title: item.title,
                });
                if (!result.ok) {
                  return { ok: false, error: `${item.title}: ${formatError(result.error)}` };
                }
                if (item.hidden) result.handle?.setVisible(false);
              } else if (item.nativeType) {
                const handle = chart.addNativeIndicator(item.nativeType, { inputs: item.inputs });
                if (item.hidden) handle.setVisible(false);
              }
            }
            return { ok: true };
          } catch (error) {
            return { ok: false, error: formatError(error) };
          }
        },
      }),
      [],
    );

    return (
      <div className={`kova-vela relative ${className ?? ""}`} style={{ background: BLACK }}>
        {/* The layout picker draws its 4×4 squares with no fill and no border in
            0.11.x, so the grid is invisible on a dark host. Restore it here. */}
        <style>{`
          .kova-vela .vela-lp-sq {
            border-radius: 3px;
            background: ${INPUT};
            box-shadow: inset 0 0 0 1px #2f2f38;
          }
          .kova-vela .vela-lp-sq:hover {
            box-shadow: inset 0 0 0 1px ${ICE};
          }
          .kova-vela .vela-lp-sq[data-on="1"] {
            background: rgba(56, 189, 248, 0.22);
            box-shadow: inset 0 0 0 1px ${ICE};
          }
          /* Watchlist panel rows (contributed side panel). */
          .kova-vela .kova-watchlist {
            display: flex;
            flex-direction: column;
            gap: 2px;
            padding: 6px;
          }
          .kova-vela .kova-watchlist-row {
            display: flex;
            align-items: center;
            width: 100%;
            padding: 6px 8px;
            border: 0;
            border-radius: 6px;
            background: transparent;
            color: ${MUTED};
            font: 500 12px/1.2 Inter, system-ui, sans-serif;
            text-align: start;
            cursor: pointer;
          }
          .kova-vela .kova-watchlist-row:hover {
            background: rgba(255, 255, 255, 0.045);
            color: ${TEXT};
          }
          .kova-vela .kova-watchlist-row[aria-pressed="true"] {
            background: rgba(56, 189, 248, 0.16);
            color: ${TEXT};
            box-shadow: inset 0 0 0 1px rgba(56, 189, 248, 0.45);
          }
          .kova-vela .kova-watchlist-add {
            margin-top: 4px;
            padding: 6px 8px;
            border: 1px dashed rgba(56, 189, 248, 0.35);
            border-radius: 6px;
            background: transparent;
            color: ${ICE};
            font: 500 11px/1.2 Inter, system-ui, sans-serif;
            text-align: start;
            cursor: pointer;
          }
          .kova-vela .kova-watchlist-add:hover { background: rgba(56, 189, 248, 0.1); }
          /* Kova topbar actions: replay reads like a trading control, Trade is
             the one red pill in the top-right cluster. */
          .kova-vela .vela-widget-action-left[data-action-id="kova.replay"] {
            color: ${TEXT};
            font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
            font-weight: 600;
            letter-spacing: -0.02em;
          }
          .kova-vela .vela-widget-action-left[data-action-id="kova.templates"] {
            padding-inline: 7px;
          }
          .kova-vela .vela-widget-action[data-action-id="kova.workspaces"],
          .kova-vela .vela-widget-action-left[data-action-id="kova.workspaces"] {
            color: ${MUTED};
            font-weight: 500;
          }
          .kova-vela .vela-widget-action[data-action-id="kova.workspaces"]:hover,
          .kova-vela .vela-widget-action-left[data-action-id="kova.workspaces"]:hover {
            color: ${TEXT};
          }
          /* Overridden Indicators button keeps the left-chrome look with its chevron. */
          .kova-vela .vela-widget-action-left[data-action-id="indicators"] {
            color: ${TEXT};
            font-weight: 500;
          }
          .kova-vela .vela-widget-action-left[data-action-id="indicators"]:hover {
            color: ${TEXT};
          }
          .kova-vela .vela-widget-action[data-action-id="kova.trade"] {
            height: 26px;
            padding: 0 11px;
            border: 1px solid #38BDF8;
            border-radius: 6px;
            background: #38BDF8;
            color: #000000;
            font-weight: 600;
            letter-spacing: 0;
          }
          .kova-vela .vela-widget-action[data-action-id="kova.trade"]:hover {
            border-color: #7DD3FC;
            background: #7DD3FC;
            color: #000000;
          }
          /* Quick Journal side panel. */
          .kova-vela .kova-journal {
            display: flex;
            flex-direction: column;
            gap: 8px;
            padding: 10px 12px;
            color: ${TEXT};
            font: 400 12px/1.4 Inter, system-ui, sans-serif;
          }
          .kova-vela .kova-journal-summary {
            display: flex;
            align-items: baseline;
            justify-content: space-between;
            gap: 8px;
            padding-bottom: 8px;
            border-bottom: 1px solid ${BORDER};
          }
          .kova-vela .kova-journal-count { color: ${MUTED}; font-size: 11px; }
          .kova-vela .kova-journal-pnl,
          .kova-vela .kova-journal-value {
            font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
            font-variant-numeric: tabular-nums;
          }
          .kova-vela .kova-journal-pnl { font-size: 12px; font-weight: 600; }
          .kova-vela .kova-journal-value { font-size: 11px; font-weight: 600; }
          .kova-vela .is-up { color: ${GREEN}; }
          .kova-vela .is-down { color: ${LOSS_TEXT}; }
          .kova-vela .kova-journal-list { display: flex; flex-direction: column; gap: 6px; }
          .kova-vela .kova-journal-row {
            padding: 7px 8px;
            border: 1px solid ${BORDER};
            border-radius: 7px;
            background: ${CARD};
          }
          .kova-vela .kova-journal-row-top {
            display: flex;
            align-items: baseline;
            justify-content: space-between;
            gap: 8px;
          }
          .kova-vela .kova-journal-symbol { font-weight: 600; letter-spacing: 0; }
          .kova-vela .kova-journal-meta {
            margin-top: 3px;
            color: ${MUTED};
            font-size: 11px;
          }
          .kova-vela .kova-journal-empty {
            margin: 0;
            color: ${MUTED};
            font-size: 11px;
            line-height: 1.45;
          }
          .kova-vela .kova-journal-actions { display: flex; flex-wrap: wrap; gap: 8px; }
          .kova-vela .kova-journal-link {
            color: ${ICE};
            font-size: 11px;
            font-weight: 600;
            text-decoration: none;
          }
          .kova-vela .kova-journal-link:hover { color: #5CC8FF; text-decoration: underline; }
          /* Vela owns the symbol/timeframe markup, so these chips settle on one
             quiet colour transition and never shift layout on hover. */
          .kova-vela .vela-widget-symbol,
          .kova-vela .vela-bb-range,
          .kova-vela .kova-watchlist-row {
            transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
          }
          /* Right-edge rail: separate it from the price axis. */
          .kova-vela .vela-sidebar {
            background: ${CARD};
            border-inline-start: 1px solid ${BORDER};
          }
          /* AI Copilot and Pine editor sit in the top rail and get a crisp rounded border when on. */
          .kova-vela .vela-sidebar-btn[data-panel-id="kova.pine"][data-active="1"],
          .kova-vela .vela-sidebar-btn[data-panel-id="kova.ai"][data-active="1"] {
            border: 1px solid rgba(56, 189, 248, 0.3);
            border-radius: 6px;
            background: rgba(56, 189, 248, 0.12);
            color: ${ICE};
            box-shadow: none;
          }
          .kova-vela .vela-widget-action[data-action-id="kova.ai"] {
            color: ${ICE};
            font-weight: 600;
          }
          .kova-vela .vela-widget-action[data-action-id="kova.ai"]:hover {
            background: rgba(56, 189, 248, 0.12);
            color: ${ICE};
          }

          /* Shared panel chrome for Kova rail panels. */
          .kova-vela .kova-panel,
          .kova-vela .kova-calendar {
            display: flex;
            flex-direction: column;
            gap: 10px;
            padding: 10px;
            color: ${TEXT};
            font: 500 12px/1.35 Inter, system-ui, sans-serif;
          }
          .kova-vela .kova-panel-summary {
            display: flex;
            align-items: baseline;
            justify-content: space-between;
            gap: 8px;
            padding-bottom: 8px;
            border-bottom: 1px solid ${BORDER};
          }
          .kova-vela .kova-panel-symbol {
            font-weight: 700;
            letter-spacing: 0.03em;
          }
          .kova-vela .kova-panel-price {
            color: ${MUTED};
            font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
            font-size: 11px;
            font-variant-numeric: tabular-nums;
          }
          .kova-vela .kova-panel-list {
            display: flex;
            flex-direction: column;
            gap: 6px;
          }
          .kova-vela .kova-panel-note,
          .kova-vela .kova-panel-empty {
            margin: 0;
            color: ${MUTED};
            font-size: 11px;
            line-height: 1.45;
          }
          .kova-vela .kova-panel-section-title {
            margin: 2px 0 0;
            color: ${MUTED};
            font-size: 10px;
            font-weight: 700;
            letter-spacing: 0.12em;
            text-transform: uppercase;
          }
          .kova-vela .kova-input {
            min-width: 0;
            height: 28px;
            padding: 0 7px;
            border: 1px solid ${BORDER};
            border-radius: 6px;
            background: ${INPUT};
            color: ${TEXT};
            font: 500 11.5px/1 Inter, system-ui, sans-serif;
            outline: none;
          }
          .kova-vela .kova-input:focus { border-color: ${ICE}; }
          .kova-vela .kova-btn {
            height: 28px;
            padding: 0 10px;
            border: 1px solid ${BORDER};
            border-radius: 6px;
            background: ${INPUT};
            color: ${TEXT};
            font: 600 11.5px/1 Inter, system-ui, sans-serif;
            cursor: pointer;
          }
          .kova-vela .kova-btn-accent {
            border-color: #38BDF8;
            background: #38BDF8;
            color: #000000;
          }
          .kova-vela .kova-btn-accent:hover { background: #7DD3FC; }
          .kova-vela .kova-icon-btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 22px;
            height: 22px;
            border: 0;
            border-radius: 5px;
            background: transparent;
            color: ${MUTED};
            font-size: 15px;
            line-height: 1;
            cursor: pointer;
          }
          .kova-vela .kova-icon-btn:hover { background: rgba(229, 9, 20, 0.16); color: ${LOSS_TEXT}; }

          /* Price Alerts. */
          .kova-vela .kova-alert-form {
            display: grid;
            grid-template-columns: 72px 1fr auto;
            gap: 6px;
          }
          .kova-vela .kova-alert-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 7px 8px;
            border: 1px solid ${BORDER};
            border-radius: 7px;
            background: ${CARD};
          }
          .kova-vela .kova-alert-row.is-triggered { border-color: rgba(34, 197, 94, 0.5); }
          .kova-vela .kova-alert-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
          .kova-vela .kova-alert-title {
            font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
            font-size: 11px;
            font-variant-numeric: tabular-nums;
          }
          .kova-vela .kova-alert-status { color: ${MUTED}; font-size: 10px; }
          .kova-vela .kova-alert-row.is-triggered .kova-alert-status { color: ${GREEN}; font-weight: 600; }

          /* Order Book / Live Trades. */
          .kova-vela .kova-ob {
            display: flex;
            flex-direction: column;
            gap: 3px;
            font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
            font-size: 10.5px;
            font-variant-numeric: tabular-nums;
          }
          .kova-vela .kova-ob-head,
          .kova-vela .kova-ob-row {
            display: grid;
            grid-template-columns: 1fr 0.8fr 0.9fr;
            gap: 6px;
            padding: 2px 4px;
            text-align: right;
          }
          .kova-vela .kova-ob-head { color: ${MUTED}; font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.08em; }
          .kova-vela .kova-ob-row { position: relative; overflow: hidden; border-radius: 3px; }
          .kova-vela .kova-ob-bar {
            position: absolute;
            inset-block: 0;
            inset-inline-end: 0;
            opacity: 0.14;
            pointer-events: none;
          }
          .kova-vela .kova-ob-row.is-up .kova-ob-bar { background: ${GREEN}; }
          .kova-vela .kova-ob-row.is-down .kova-ob-bar { background: ${RED}; }
          .kova-vela .kova-ob-price,
          .kova-vela .kova-ob-qty,
          .kova-vela .kova-ob-total { position: relative; }
          .kova-vela .kova-ob-asks .kova-ob-price { color: ${LOSS_TEXT}; }
          .kova-vela .kova-ob-bids .kova-ob-price { color: ${GREEN}; }
          .kova-vela .kova-ob-qty,
          .kova-vela .kova-ob-total { color: ${TEXT}; }
          .kova-vela .kova-ob-spread {
            margin: 2px 0;
            padding: 4px 4px;
            border-block: 1px solid ${BORDER};
            color: ${MUTED};
            font-size: 10.5px;
            text-align: center;
          }
          .kova-vela .kova-trades {
            display: flex;
            flex-direction: column;
            gap: 2px;
            max-height: 230px;
            overflow: auto;
            font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
            font-size: 10.5px;
            font-variant-numeric: tabular-nums;
          }
          .kova-vela .kova-trade-row {
            display: grid;
            grid-template-columns: 1fr 0.8fr 0.9fr;
            gap: 6px;
            padding: 2px 4px;
            text-align: right;
          }
          .kova-vela .kova-trade-row.is-up .kova-trade-price { color: ${GREEN}; }
          .kova-vela .kova-trade-row.is-down .kova-trade-price { color: ${LOSS_TEXT}; }
          .kova-vela .kova-trade-qty { color: ${TEXT}; }
          .kova-vela .kova-trade-time { color: ${MUTED}; }

          /* Tabs and rows used by Screener / alerts. */
          .kova-vela .kova-tabs { display: flex; flex-wrap: wrap; gap: 4px; }
          .kova-vela .kova-tab {
            padding: 4px 8px;
            border: 1px solid ${BORDER};
            border-radius: 5px;
            background: transparent;
            color: ${MUTED};
            font: 600 10.5px/1.2 Inter, system-ui, sans-serif;
            cursor: pointer;
          }
          .kova-vela .kova-tab:hover { color: ${TEXT}; }
          .kova-vela .kova-tab[aria-pressed="true"] {
            border-color: ${ICE};
            background: rgba(56, 189, 248, 0.16);
            color: ${TEXT};
          }
          .kova-vela .kova-screen-row {
            display: grid;
            grid-template-columns: minmax(0, 1fr) auto auto;
            align-items: center;
            gap: 8px;
            width: 100%;
            padding: 6px 7px;
            border: 1px solid transparent;
            border-radius: 7px;
            background: transparent;
            color: ${TEXT};
            font: 500 11px/1.2 Inter, system-ui, sans-serif;
            text-align: start;
            cursor: pointer;
          }
          .kova-vela .kova-screen-row:hover { background: rgba(255, 255, 255, 0.045); }
          .kova-vela .kova-screen-row.is-active {
            border-color: rgba(56, 189, 248, 0.45);
            background: rgba(56, 189, 248, 0.12);
          }
          .kova-vela .kova-screen-name { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
          .kova-vela .kova-screen-symbol { font-weight: 700; }
          .kova-vela .kova-screen-meta { color: ${MUTED}; font-size: 10px; }
          .kova-vela .kova-screen-price,
          .kova-vela .kova-screen-pct {
            font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
            font-size: 10.5px;
            font-variant-numeric: tabular-nums;
            text-align: right;
          }
          .kova-vela .kova-screen-pct.is-up { color: ${GREEN}; }
          .kova-vela .kova-screen-pct.is-down { color: ${LOSS_TEXT}; }

          /* Calendar panel. */
          .kova-vela .kova-calendar-row {
            display: grid;
            grid-template-columns: 76px 1fr;
            gap: 8px;
            padding: 7px 8px;
            border: 1px solid ${BORDER};
            border-radius: 7px;
            background: ${CARD};
          }
          .kova-vela .kova-calendar-date { color: ${ICE}; font-size: 10.5px; font-weight: 600; }
          .kova-vela .kova-calendar-body { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
          .kova-vela .kova-calendar-label { font-size: 11.5px; font-weight: 600; }
          .kova-vela .kova-calendar-detail { color: ${MUTED}; font-size: 10px; }
          .kova-vela .kova-calendar-links { display: flex; flex-direction: column; gap: 5px; }
          .kova-vela .kova-calendar-link {
            color: ${ICE};
            font-size: 11px;
            font-weight: 600;
            text-decoration: none;
          }
          .kova-vela .kova-calendar-link:hover { color: #5CC8FF; text-decoration: underline; }

          /* Right-edge rail button active state for panels stays crisp. */
          .kova-vela .vela-sidebar-btn[data-active="1"] { border-radius: 7px; }
        `}</style>
        <div
          ref={containerRef}
          className="h-full w-full"
          style={{ background: BLACK, color: TEXT, minHeight: 480 }}
          aria-label="Vela workspace"
          data-vela-ready={ready ? "true" : "false"}
        />
      </div>
    );
  },
);

export default VelaPineChart;
