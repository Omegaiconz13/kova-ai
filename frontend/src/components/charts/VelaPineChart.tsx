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
import { cryptoIconUrl, lseIconUrl } from "@/lib/velaKovaIcons";
import "./velaKova.css";

/**
 * VelaWorkspace for Kova AI's markets page.
 *
 * `@luxalgo/vela` is Apache-2.0; `@luxalgo/vela-pinets` and `pinets` are
 * AGPL-3.0. The Vela attribution watermark stays visible (license requirement).
 *
 * The workspace owns its own chrome: topbar (symbol search, timeframes, chart
 * style, layout, indicators), the left drawing toolbar, status line, object
 * tree, bottom bar and the `?` shortcut sheet. Three market-data providers are
 * registered once on the shared feed, and the PineTS engine runs in a Web Worker
 * per cell.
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
const GREEN = "#22C55E";
const ICE = "#38BDF8";
const GRID = "rgba(255, 255, 255, 0.055)";

/** Persisted workspace key: the grid, drawings and indicators survive a reload. */
const PERSIST_KEY = "kova-markets";

export type VelaRunResult = { ok: true } | { ok: false; error: string };

export type VelaReplayUiState = {
  active: boolean;
  playing: boolean;
  cursorTime: number | null;
  remaining: number;
  intervalMs: number;
};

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
  runIndicator: (source: string) => Promise<VelaRunResult>;
  /** Switch symbol and/or timeframe on the active cell. */
  setMarket: (next: { symbol?: string; timeframe?: string }) => Promise<void>;
  /** Active cell symbol, with any provider prefix. Empty before boot. */
  getSymbol: () => string;
  /** Active cell requested timeframe code (e.g. `60`, `240`, `D`). */
  getTimeframe: () => string;
  /** Rewind the active workspace to about 30% of its loaded history. */
  startReplay: () => Promise<boolean>;
 /** Current replay state of the active workspace, or null before boot. */
  getReplayState: () => VelaReplayUiState | null;
  /** Play or pause bar replay at a brisk 800 ms per bar. */
  toggleReplayPlay: () => void;
  /** Reveal one bar while replay is paused. */
  stepReplay: () => void;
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

export const VelaPineChart = forwardRef<VelaPineChartHandle, VelaPineChartProps>(
  function VelaPineChart({ symbol = "BTCUSDT", timeframe = "60", bars = 600, className, onReady, onSymbolChange, onMarketChange, onError }, ref) {
    const containerRef = useRef<HTMLDivElement>(null);
    const workspaceRef = useRef<VelaWorkspace | null>(null);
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
      let rightPanelController: RightPanelController | null = null;
      let offPanels: (() => void) | null = null;

      void (async () => {
        try {
          const [{ VelaWorkspace: WorkspaceCtor }, { createTheme }, { BinanceProvider }, { CoinbaseProvider }, { HyperliquidProvider }, { PineWorkerEngine }, { registerKovaSidebar }, { LseDataProvider, BINANCE_SPOT_FALLBACK }] =
            await Promise.all([
              import("@luxalgo/vela/workspace"),
              import("@luxalgo/vela"),
              import("@luxalgo/vela/providers/binance"),
              import("@luxalgo/vela/providers/coinbase"),
              import("@luxalgo/vela/providers/hyperliquid"),
              import("@luxalgo/vela-pinets"),
              import("@/lib/velaKovaSidebar"),
              import("@/lib/velaKovaLse"),
            ]);
          if (cancelled) return;

          // Providers ship a Ledger CDN icon resolver that 404s for most
          // symbols. Replace it with Kova's own resolver so every shell badge
          // (topbar, symbol search, status line, object tree) shows the real
          // instrument icon from local assets instead of a random initial.
          type IconDescriptor = { ticker?: string; description?: string };
          const withSymbolIcons = <T extends object>(
            provider: T,
            resolve: (descriptor: IconDescriptor) => string,
          ): T => {
            Object.defineProperty(provider, "resolveSymbolIcon", {
              value: (symbol: IconDescriptor | null | undefined) =>
                resolve(symbol ?? {}),
              configurable: true,
            });
            return provider;
          };
          const cryptoIconFor = (descriptor: IconDescriptor) =>
            cryptoIconUrl(descriptor.ticker ?? descriptor.description ?? "");
          const makeBinance = () => {
            const provider = new BinanceProvider();
            Object.defineProperty(provider, "spotBaseUrl", {
              value: "https://api.binance.com/api/v3",
              writable: true,
              configurable: true,
            });
            // Spot-only symbol index: the default listSymbols() also fetches
            // futures exchangeInfo from fapi.binance.com, which fails on some
            // networks and adds `.P` rows the spot chart does not need.
            Object.defineProperty(provider, "listSymbols", {
              value: async () => {
                let rows: Array<{ ticker: string; description?: string; type?: string }> = [];
                try {
                  const listSpot = (provider as unknown as { listSpot?: () => Promise<typeof rows> }).listSpot;
                  const fetched = listSpot ? await listSpot.call(provider) : [];
                  if (Array.isArray(fetched)) rows = fetched;
                } catch {
                  rows = [];
                }
                const byTicker = new Map<string, { ticker: string; description?: string; type?: string }>();
                for (const row of [...BINANCE_SPOT_FALLBACK, ...rows]) {
                  const ticker = String(row.ticker ?? "").toUpperCase();
                  if (ticker) byTicker.set(ticker, row);
                }
                return [...byTicker.values()];
              },
              configurable: true,
            });
            return withSymbolIcons(provider, cryptoIconFor);
          };
          const makeCoinbase = () => withSymbolIcons(new CoinbaseProvider(), cryptoIconFor);
          const makeHyperliquid = () => withSymbolIcons(new HyperliquidProvider(), cryptoIconFor);
          // Stocks and FX route to the backend lse-data route; crypto stays on
          // Binance. A bare symbol resolves to the first provider that indexes it.
          const makeLse = () =>
            withSymbolIcons(new LseDataProvider(), (descriptor) =>
              lseIconUrl(descriptor.ticker ?? descriptor.description ?? ""),
            );

          // Sidebar entries (Pine editor action, watchlist panel) must exist
          // before the shell reads its composition.
          registerKovaSidebar();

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
            currentPriceLine: true,
            volume: true,
            // Built-in market data, one shared feed for every cell. A bare
            // symbol resolves to the first provider; `hyperliquid:BTC` pins one.
            providers: {
              binance: makeBinance,
              lse: makeLse,
              coinbase: makeCoinbase,
              hyperliquid: makeHyperliquid,
            },
            engines: { pine: () => new PineWorkerEngine() },
            timeframes: ["1", "5", "15", "30", "60", "240", "D"],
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
              // Workspaces, camera screenshot, Fullscreen and Trade sit on the right.
              right: ["kova.workspaces", "screenshot", "fullscreen", "kova.trade"],
            },
            // The far-right rail: market panels on top (watchlist, alerts, order,
            // order book, journal, calendar, Pine editor), inspection and tools at
            // the bottom (objects, data window, settings).
            sidebar: {
              top: [
                "kova.watchlist",
                "kova.alerts",
                "kova.order",
                "kova.orderbook",
                "kova.journal",
                "kova.calendar",
                "kova.pine",
              ],
              bottom: ["objects", "dataWindow", "kova.tables", "kova.trading", "kova.settings"],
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
              } catch {
                /* active cell not ready */
              }
            };
            syncMarket();
            workspace.chart.on("market:changed", syncMarket);
            workspace.on("cell:active", syncMarket);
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
        observer?.disconnect();
        observer = null;
        offPanels?.();
        offPanels = null;
        if (rightPanelController) unbindRightPanelController(rightPanelController);
        rightPanelController = null;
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
        async runIndicator(source: string): Promise<VelaRunResult> {
          const workspace = workspaceRef.current;
          if (!workspace) return { ok: false, error: "The chart is still loading." };
          try {
            // `ws.chart` is the ACTIVE cell; a failed script is removed again, so
            // the legend never keeps a dead row.
            const result = await workspace.chart.runIndicator(source);
            if (result.ok) {
              // Raw runIndicator bypasses the workspace history; record a step
              // so the topbar Undo/Redo buttons work for Pine editor runs too.
              const handle = result.handle;
              if (handle) {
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
              return { ok: true };
            }
            return { ok: false, error: formatError(result.error) };
          } catch (error) {
            return { ok: false, error: formatError(error) };
          }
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
        async startReplay(): Promise<boolean> {
          const workspace = workspaceRef.current;
          if (!workspace) return false;
          const bounds = workspace.replay.bounds;
          if (!bounds) return false;
          // Rewind to roughly 70% of the loaded history so the replay has a
          // useful run of bars left to reveal.
          const from = bounds.first + (bounds.last - bounds.first) * 0.7;
          await workspace.replay.start({ from });
          return workspace.replay.state.active;
        },
        getReplayState(): VelaReplayUiState | null {
          const workspace = workspaceRef.current;
          if (!workspace) return null;
          const state = workspace.replay.state;
          return {
            active: state.active,
            playing: state.playing,
            cursorTime: state.cursorTime,
            remaining: state.remaining,
            intervalMs: state.intervalMs,
          };
        },
        toggleReplayPlay(): void {
          const replay = workspaceRef.current?.replay;
          if (!replay) return;
          if (replay.state.playing) replay.pause();
          else replay.play(800);
        },
        stepReplay(): void {
          workspaceRef.current?.replay.step();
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
            return true;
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
            height: 28px;
            padding: 0 12px;
            border: 1px solid ${RED};
            border-radius: 7px;
            background: ${RED};
            color: #FFFFFF;
            font-weight: 700;
            letter-spacing: 0.01em;
          }
          .kova-vela .vela-widget-action[data-action-id="kova.trade"]:hover {
            border-color: #FF2230;
            background: #FF2230;
            color: #FFFFFF;
          }
          /* Quick Journal side panel. */
          .kova-vela .kova-journal {
            display: flex;
            flex-direction: column;
            gap: 10px;
            padding: 10px;
            color: ${TEXT};
            font: 500 12px/1.35 Inter, system-ui, sans-serif;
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
          .kova-vela .is-down { color: ${RED}; }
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
          .kova-vela .kova-journal-symbol { font-weight: 700; letter-spacing: 0.02em; }
          .kova-vela .kova-journal-meta {
            margin-top: 3px;
            color: ${MUTED};
            font-size: 10.5px;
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
          /* Vela owns the symbol/timeframe markup, so these chips get the
             same tactile press with CSS rather than a motion component. */
          .kova-vela .vela-widget-symbol,
          .kova-vela .vela-bb-range,
          .kova-vela .kova-watchlist-row {
            transition: transform 120ms ease, background-color 120ms ease, color 120ms ease;
          }
          .kova-vela .vela-widget-symbol:hover,
          .kova-vela .vela-bb-range:hover {
            transform: translateY(-1px);
          }
          .kova-vela .vela-widget-symbol:active,
          .kova-vela .vela-bb-range:active,
          .kova-vela .kova-watchlist-row:active {
            transform: scale(0.97);
          }
          @media (prefers-reduced-motion: reduce) {
            .kova-vela .vela-widget-symbol,
            .kova-vela .vela-bb-range,
            .kova-vela .kova-watchlist-row {
              transition: none;
            }
            .kova-vela .vela-widget-symbol:hover,
            .kova-vela .vela-bb-range:hover,
            .kova-vela .vela-widget-symbol:active,
            .kova-vela .vela-bb-range:active,
            .kova-vela .kova-watchlist-row:active {
              transform: none;
            }
          }
          /* Right-edge rail: separate it from the price axis. */
          .kova-vela .vela-sidebar {
            background: ${CARD};
            border-inline-start: 1px solid ${BORDER};
          }
          /* Pine editor sits in the top rail and gets a crisp rounded border when on. */
          .kova-vela .vela-sidebar-btn[data-panel-id="kova.pine"][data-active="1"] {
            border: 1px solid ${ICE};
            border-radius: 7px;
            background: rgba(56, 189, 248, 0.14);
            color: ${TEXT};
            box-shadow: 0 0 0 1px rgba(56, 189, 248, 0.15);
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
            border-color: ${RED};
            background: ${RED};
            color: #FFFFFF;
          }
          .kova-vela .kova-btn-accent:hover { background: #FF2230; }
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
          .kova-vela .kova-icon-btn:hover { background: rgba(229, 9, 20, 0.16); color: ${RED}; }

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
          .kova-vela .kova-ob-asks .kova-ob-price { color: ${RED}; }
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
          .kova-vela .kova-trade-row.is-down .kova-trade-price { color: ${RED}; }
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
          .kova-vela .kova-screen-pct.is-down { color: ${RED}; }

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
