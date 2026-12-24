import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useSearchParams } from "react-router";
import { AnimatePresence, motion } from "motion/react";
import {
  Bookmark,
  GripVertical,
  LineChart,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  SlidersHorizontal,
  StepBack,
  StepForward,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { symbolIconUrl } from "@/lib/velaKovaIcons";
import { LUX_INDICATOR_CATALOG, LUX_INDICATOR_FAMILIES } from "@/lib/kovaLuxIndicators";
import { KovaMarketTicker } from "@/components/ultrafinance/KovaMarketTicker";
import {
  KOVA_STATUS_EVENT,
  KovaMarketProvider,
  dropFormingBars,
  getKovaLastPrice,
} from "@/lib/velaKovaProvider";
import { ChartAccessibilityLayer } from "@/components/charts/ChartAccessibilityLayer";
import {
  MAX_VISIBLE_CANDLES,
  clampVisibleRange,
  resetRange,
  zoomRange,
  type ChartBar,
  type TimeRange,
} from "@/lib/chartAccessibility";
import {
  ReplayTradingEngine,
  runSmaBacktest,
  type BacktestResult,
  type ReplayAccountSnapshot,
  type ReplayBar,
} from "@/lib/kovaReplayTrading";
import {
  VelaPineChart,
  type VelaPineChartHandle,
  type VelaReplayUiState,
  type VelaTemplateIndicator,
} from "@/components/charts/VelaPineChart";
import {
  getActiveRightPanel,
  getMarketsPanel,
  openActiveRightPanel,
  resetMarketsPanel,
  setMarketsPanel,
  setPendingAlertPrice,
  setPineRunner,
  subscribeActiveRightPanel,
  subscribeMarketsPanel,
  type ActiveRightPanel,
  type MarketsPanel,
} from "@/lib/velaKova";
import {
  KOVA_MARKET_EVENT,
  PAPER_EVENT,
  bareSymbol,
  formatPrice,
  getCachedQuote,
  loadPaperAccount,
  loadQuote,
  placePaperOrder,
  seedQuoteCache,
} from "@/lib/velaKovaMarket";

/* Palette: #000000 page · #0B0B0D surfaces · #141418 editor · #232329 borders
   #F5F5F7 text · #8E8E95 muted · #38BDF8 primary · #E50914 destructive · #F87171 loss text. */

type SavedWorkspace = { id: string; name: string; savedAt: string; state: unknown };
type ChartTab = { id: string; symbol: string; timeframe: string; state?: unknown };
type IndicatorTemplate = {
  id: string;
  name: string;
  savedAt: string;
  indicators: VelaTemplateIndicator[];
};

type FavoriteIndicator = { id: string; name: string; type: string; inputs?: Record<string, string | number | boolean> };

export const FAVORITE_INDICATORS: FavoriteIndicator[] = [
  { id: "volume", name: "Volume", type: "volume" },
  { id: "ema-9", name: "EMA 9", type: "moving-average", inputs: { maType: "EMA", length: 9 } },
  { id: "ema-21", name: "EMA 21", type: "moving-average", inputs: { maType: "EMA", length: 21 } },
  { id: "rsi-14", name: "RSI 14", type: "rsi", inputs: { length: 14 } },
  { id: "macd", name: "MACD", type: "macd" },
  { id: "bollinger", name: "Bollinger Bands", type: "bollinger-bands" },
  { id: "vwap", name: "VWAP", type: "vwap" },
  { id: "kdj", name: "KDJ Stochastic", type: "kdj" },
  { id: "amo", name: "AMO Amount", type: "amo" },
  { id: "smc", name: "Smart Money Concepts", type: "smc" },
  { id: "patterns", name: "Candlestick Patterns", type: "candlestick-patterns" },
  { id: "rsi-div", name: "RSI Divergence", type: "rsi-divergence" },
  { id: "regression", name: "Regression Channel", type: "linear-regression-channel" },
  { id: "cvd", name: "CVD", type: "cvd" },
  { id: "volz", name: "Volume Z-Score", type: "volz" },
  { id: "svwap", name: "Session VWAP", type: "svwap" },
  { id: "big-trades", name: "Big Trades", type: "bigtrades" },
  { id: "obi", name: "Order Book Imbalance", type: "obi" },
  { id: "micro", name: "Microstructure", type: "micro" },
  { id: "spcvd", name: "SPCVD", type: "spcvd" },
  { id: "liq-heat", name: "Liquidation Levels", type: "kova.liquidations" },
  { id: "depth-heat", name: "Order Book Depth", type: "kova.depth" },
  { id: "footprint", name: "Footprint", type: "kova.footprint" },
  { id: "gex", name: "Gamma Exposure (GEX)", type: "kova.gex" },
];

export const LUX_PICKER_GROUPS = LUX_INDICATOR_FAMILIES.map((family) => ({
  family,
  items: LUX_INDICATOR_CATALOG.filter((item) => item.family === family),
})).filter((group) => group.items.length > 0);

const replayProvider = new KovaMarketProvider();
const WORKSPACE_KEY = "kova_vela_workspaces";
const TEMPLATE_KEY = "kova_vela_indicator_templates";
const CHART_TABS_KEY = "kova_vela_chart_tabs_v1";

export const DEFAULT_CHART_TABS: ChartTab[] = [
  { id: "tab-btc", symbol: "BTCUSDT", timeframe: "60" },
  { id: "tab-eurusd", symbol: "EURUSD", timeframe: "60" },
];

function loadChartTabsState(): { activeTabId: string; tabs: ChartTab[] } {
  try {
    const raw = window.localStorage.getItem(CHART_TABS_KEY);
    if (!raw) return { activeTabId: DEFAULT_CHART_TABS[0].id, tabs: DEFAULT_CHART_TABS };
    const parsed = JSON.parse(raw) as { activeTabId?: unknown; tabs?: unknown } | null;
    if (!parsed || !Array.isArray(parsed.tabs)) {
      return { activeTabId: DEFAULT_CHART_TABS[0].id, tabs: DEFAULT_CHART_TABS };
    }
    const valid = parsed.tabs.filter(
      (entry): entry is ChartTab =>
        Boolean(entry) &&
        typeof (entry as ChartTab).id === "string" &&
        typeof (entry as ChartTab).symbol === "string" &&
        typeof (entry as ChartTab).timeframe === "string",
    );
    if (valid.length === 0) {
      return { activeTabId: DEFAULT_CHART_TABS[0].id, tabs: DEFAULT_CHART_TABS };
    }
    const active =
      typeof parsed.activeTabId === "string" && valid.some((t) => t.id === parsed.activeTabId)
        ? parsed.activeTabId
        : valid[0].id;
    return { activeTabId: active, tabs: valid };
  } catch {
    return { activeTabId: DEFAULT_CHART_TABS[0].id, tabs: DEFAULT_CHART_TABS };
  }
}

const fieldClass =
  "w-full rounded-md border border-[#232329] bg-[#141418] px-2.5 py-1.5 text-[13px] text-[#F5F5F7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 transition-colors placeholder:text-[#8E8E95] focus:border-[#38BDF8]";

function readStoredList<T>(key: string): T[] {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function writeStoredList(key: string, rows: unknown[]): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(rows));
  } catch {
    /* storage full or blocked: keep the in-memory list for this session */
  }
}

function loadWorkspaces(): SavedWorkspace[] {
  return readStoredList<SavedWorkspace>(WORKSPACE_KEY).filter(
    (entry) =>
      entry &&
      typeof entry.id === "string" &&
      typeof entry.name === "string" &&
      typeof entry.savedAt === "string" &&
      entry.state != null,
  );
}

function loadTemplates(): IndicatorTemplate[] {
  return readStoredList<IndicatorTemplate>(TEMPLATE_KEY).filter(
    (entry) =>
      entry &&
      typeof entry.id === "string" &&
      typeof entry.name === "string" &&
      typeof entry.savedAt === "string" &&
      Array.isArray(entry.indicators),
  );
}

function formatSavedAt(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatTimeframe(timeframe: string): string {
  const map: Record<string, string> = {
    "1": "1m",
    "3": "3m",
    "5": "5m",
    "15": "15m",
    "30": "30m",
    "60": "1h",
    "120": "2h",
    "240": "4h",
    "720": "12h",
    D: "1D",
    "1D": "1D",
    W: "1W",
    "1W": "1W",
    M: "1M",
    "1M": "1M",
  };
  if (map[timeframe]) return map[timeframe];
  if (/^\d+$/.test(timeframe)) return `${timeframe}m`;
  const match = /^(\d+)([SMHDW])$/i.exec(timeframe);
  if (match) return `${match[1]}${match[2].toUpperCase()}`;
  return timeframe;
}

function formatReplayTime(value: number | null): string {
  if (value == null) return "—";
  return new Date(value).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sameReplayState(a: VelaReplayUiState | null, b: VelaReplayUiState | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.active === b.active &&
    a.playing === b.playing &&
    a.cursorTime === b.cursorTime &&
    a.nextTime === b.nextTime &&
    a.remaining === b.remaining &&
    a.intervalMs === b.intervalMs
  );
}

function sameReplayAccount(a: ReplayAccountSnapshot | null, b: ReplayAccountSnapshot): boolean {
  if (!a) return false;
  if (
    a.balance !== b.balance ||
    a.equity !== b.equity ||
    a.realizedPnl !== b.realizedPnl ||
    a.unrealizedPnl !== b.unrealizedPnl ||
    a.winRate !== b.winRate ||
    a.maxDrawdown !== b.maxDrawdown ||
    a.profitFactor !== b.profitFactor ||
    a.totalTrades !== b.totalTrades ||
    a.lastPrice !== b.lastPrice ||
    a.trades.length !== b.trades.length ||
    a.pendingOrders.length !== b.pendingOrders.length
  ) {
    return false;
  }
  for (let i = 0; i < a.pendingOrders.length; i += 1) {
    const ao = a.pendingOrders[i]!;
    const bo = b.pendingOrders[i]!;
    if (ao.id !== bo.id || ao.side !== bo.side || ao.type !== bo.type || ao.qty !== bo.qty || ao.price !== bo.price) {
      return false;
    }
  }
  const ap = a.position;
  const bp = b.position;
  if (ap === bp) return true;
  if (!ap || !bp) return false;
  return (
    ap.side === bp.side &&
    ap.qty === bp.qty &&
    ap.entry === bp.entry &&
    ap.entryTime === bp.entryTime &&
    ap.sl === bp.sl &&
    ap.tp === bp.tp
  );
}

function replayMarkerKey(snapshot: ReplayAccountSnapshot): string {
  return `${snapshot.trades.length}:${snapshot.position?.entryTime ?? 0}:${snapshot.position?.side ?? ""}:${snapshot.position?.entry ?? 0}:${snapshot.position?.qty ?? 0}`;
}

export function MarketsPage() {
  const chartRef = useRef<VelaPineChartHandle>(null);
  // ONE right-rail state shared with Vela's exclusive side-panel dock. The
  // dock opens a drawer to the left of the far-right icon strip and closes any
  // other drawer, so two panels can never be open together.
  const [activeRightPanel, setActiveRightPanelState] = useState<ActiveRightPanel>(() => getActiveRightPanel());
  useEffect(() => subscribeActiveRightPanel(setActiveRightPanelState), []);
  // The Pine drawer runs scripts through the active workspace handle.
  useEffect(() => {
    setPineRunner((source, options) =>
      chartRef.current?.runIndicator(source, options) ??
      Promise.resolve({ ok: false, error: "The chart is still loading." }),
    );
    return () => setPineRunner(null);
  }, []);

  // Toolbar overlays share one store with the Vela topbar actions.
  const [panel, setPanel] = useState<MarketsPanel>(() => getMarketsPanel());
  useEffect(() => subscribeMarketsPanel(setPanel), []);

  const initialTabStateRef = useRef<{ activeTabId: string; tabs: ChartTab[] } | null>(null);
  if (initialTabStateRef.current === null) {
    initialTabStateRef.current = loadChartTabsState();
  }
  const initialActiveTab =
    initialTabStateRef.current.tabs.find((t) => t.id === initialTabStateRef.current?.activeTabId) ??
    initialTabStateRef.current.tabs[0];
  const [searchParams, setSearchParams] = useSearchParams();
  const [chartReady, setChartReady] = useState(false);
  const [symbol, setSymbol] = useState(initialActiveTab.symbol);
  const [activeTimeframe, setActiveTimeframe] = useState(initialActiveTab.timeframe);
  const [tabs, setTabs] = useState<ChartTab[]>(() => initialTabStateRef.current!.tabs);
  const [activeTabId, setActiveTabId] = useState(() => initialTabStateRef.current!.activeTabId);
  const tabsRef = useRef(tabs);
  const activeTabIdRef = useRef(activeTabId);
  const switchingTabRef = useRef(false);
  const switchSeqRef = useRef(0);
  const bootSyncedRef = useRef(false);
  tabsRef.current = tabs;
  activeTabIdRef.current = activeTabId;

  useEffect(() => {
    try {
      window.localStorage.setItem(CHART_TABS_KEY, JSON.stringify({ activeTabId, tabs }));
    } catch {
      /* storage full or blocked */
    }
  }, [activeTabId, tabs]);
  const [chartError, setChartError] = useState<string | null>(null);
  const [chartBars, setChartBars] = useState<ChartBar[]>([]);
  const [visibleRange, setVisibleRange] = useState<TimeRange | null>(null);
  const [chartSource, setChartSource] = useState<string | null>(null);
  const [chartAsOf, setChartAsOf] = useState<number | null>(null);
  const [quickBar, setQuickBar] = useState(() => loadPaperAccount().quickBar);
  const [quickBarBusy, setQuickBarBusy] = useState(false);
  const [quickBarStatus, setQuickBarStatus] = useState<string | null>(null);
  const [quickBarRight, setQuickBarRight] = useState(12);
  const quickStatusTimer = useRef<number | null>(null);

  const [replay, setReplay] = useState<VelaReplayUiState | null>(null);
  const [replayStarting, setReplayStarting] = useState(false);
  const [replayError, setReplayError] = useState<string | null>(null);
  const [replayPaperOpen, setReplayPaperOpen] = useState(false);
  const [replayScrubOpen, setReplayScrubOpen] = useState(false);
  const [replayScrubIndex, setReplayScrubIndex] = useState(0);
  const [favoritesPos, setFavoritesPos] = useState<{ x: number; y: number }>(() => {
    try {
      const raw = window.localStorage.getItem("kova_favorites_panel_pos");
      if (raw) {
        const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
        if (typeof parsed?.x === "number" && typeof parsed?.y === "number") {
          return { x: Math.max(0, parsed.x), y: Math.max(0, parsed.y) };
        }
      }
    } catch {
      /* storage blocked */
    }
    return { x: 16, y: 56 };
  });

  const replayEngineRef = useRef<ReplayTradingEngine | null>(null);
  const replayBarsRef = useRef<ReplayBar[]>([]);
  const replayBarsKeyRef = useRef("");
  const replayMarkerKeyRef = useRef("");
  const [replayAccount, setReplayAccount] = useState<ReplayAccountSnapshot | null>(null);
  const [replayQty, setReplayQty] = useState("0.1");
  const [replayOrderType, setReplayOrderType] = useState<"market" | "limit" | "stop">("market");
  const [replayOrderPrice, setReplayOrderPrice] = useState("");
  const [replaySl, setReplaySl] = useState("");
  const [replayTp, setReplayTp] = useState("");
  const [replaySpeed, setReplaySpeed] = useState(800);
  const [replayStatus, setReplayStatus] = useState<string | null>(null);
  const [backtest, setBacktest] = useState<BacktestResult | null>(null);
  const [backtestBusy, setBacktestBusy] = useState(false);

  const [workspaces, setWorkspaces] = useState<SavedWorkspace[]>(loadWorkspaces);
  const [workspaceName, setWorkspaceName] = useState("");
  const [workspaceStatus, setWorkspaceStatus] = useState<string | null>(null);

  const [templates, setTemplates] = useState<IndicatorTemplate[]>(loadTemplates);
  const [templateName, setTemplateName] = useState("");
  const [templateStatus, setTemplateStatus] = useState<string | null>(null);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [indicatorStatus, setIndicatorStatus] = useState<string | null>(null);
  const [luxQuery, setLuxQuery] = useState("");

  const refreshReplay = () => {
    const next = chartRef.current?.getReplayState() ?? null;
    setReplay((prev) => (sameReplayState(prev, next) ? prev : next));
  };

  // Entering replay rewinds the loaded history once, loads the same history for
  // the replay paper account, then polls the workspace replay state while the
  // compact control bar is open. Leaving stops replay so the chart returns to
  // live data.
  useEffect(() => {
    if (panel !== "replay") return;
    const chart = chartRef.current;
    if (!chart) return;
    let cancelled = false;
    let loadSeq = 0;
    let startSeq = 0;
    let retryTimer: number | null = null;

    setReplayError(null);
    setReplayStatus(null);
    setReplayPaperOpen(false);
    setReplayScrubOpen(false);
    const loadBars = async () => {
      const activeSymbol = bareSymbol(chart.getSymbol()) || "BTCUSDT";
      const activeTf = chart.getTimeframe() || "60";
      const key = `${activeSymbol}:${activeTf}`;
      if (replayBarsKeyRef.current === key && replayBarsRef.current.length) return;
      const seq = ++loadSeq;
      try {
        const bars = dropFormingBars(await replayProvider.getBars(activeSymbol, activeTf, { limit: 500 }));
        if (cancelled || seq !== loadSeq) return;
        replayBarsRef.current = bars.map((bar) => ({
          time: bar.time,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume ?? 0,
        }));
        replayBarsKeyRef.current = key;
        if (!replayEngineRef.current) replayEngineRef.current = new ReplayTradingEngine();
        replayEngineRef.current.reset();
        replayMarkerKeyRef.current = "";
        setReplayAccount(replayEngineRef.current.getCardSnapshot());
        chart.clearReplayMarkers();
      } catch (err) {
        if (!cancelled && seq === loadSeq) setReplayStatus(`Replay history unavailable: ${errorText(err)}`);
      }
    };
    const startReplayWhenReady = async (attempt = 0): Promise<void> => {
      if (cancelled) return;
      if (retryTimer != null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      const seq = ++startSeq;
      try {
        const started = await chart.startReplay();
        if (cancelled || seq !== startSeq) return;
        if (started) {
          setReplayError(null);
          await loadBars();
          if (cancelled || seq !== startSeq) return;
          const next = chart.getReplayState();
          setReplay((prev) => (sameReplayState(prev, next) ? prev : next));
          setReplayStarting(false);
          return;
        }
      } catch (err) {
        if (!cancelled && seq === startSeq) {
          setReplayError(errorText(err));
          setReplayStarting(false);
        }
        return;
      }
      if (attempt >= 60) {
        setReplayError("No loaded history to replay yet.");
        setReplayStarting(false);
        return;
      }
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        void startReplayWhenReady(attempt + 1);
      }, 500);
    };
    const resetReplayAccount = () => {
      if (!replayEngineRef.current) replayEngineRef.current = new ReplayTradingEngine();
      replayEngineRef.current.reset();
      replayBarsRef.current = [];
      replayBarsKeyRef.current = "";
      replayMarkerKeyRef.current = "";
      setReplayAccount(replayEngineRef.current.getCardSnapshot());
      chart.clearReplayMarkers();
    };
    const current = chart.getReplayState();
    if (!current?.active) {
      // Entering replay always starts from a clean paper account and fresh
      // history for the active market, even when the previous session cached
      // the same symbol and timeframe.
      resetReplayAccount();
      setReplayStarting(true);
      void startReplayWhenReady();
    } else {
      void loadBars();
    }

    const onMarketChange = (event: Event) => {
      if (cancelled) return;
      const detail = (event as CustomEvent<{ symbol?: string; timeframe?: string }>).detail;
      const nextKey = `${bareSymbol(detail?.symbol) || ""}:${detail?.timeframe || ""}`;
      if (replayBarsKeyRef.current === nextKey) return;
      setBacktest(null);
      setReplayStatus(null);
      resetReplayAccount();
      void loadBars();
    };
    window.addEventListener(KOVA_MARKET_EVENT, onMarketChange);

    const sync = () => {
      if (cancelled) return;
      const state = chart.getReplayState();
      setReplay((prev) => (sameReplayState(prev, state) ? prev : state));
      const engine = replayEngineRef.current;
      const bars = replayBarsRef.current;
      if (state?.active && engine && bars.length) {
        engine.syncToBars(bars, state.cursorTime);
        const snapshot = engine.getCardSnapshot();
        setReplayAccount((prev) => (sameReplayAccount(prev, snapshot) ? prev : snapshot));
        const markerKey = replayMarkerKey(snapshot);
        if (markerKey !== replayMarkerKeyRef.current) {
          replayMarkerKeyRef.current = markerKey;
          const markers: Array<{ time: number; price: number; side: "buy" | "sell"; label?: string }> = [];
          for (const trade of snapshot.trades) {
            markers.push({
              time: trade.entryTime,
              price: trade.entry,
              side: trade.side === "long" ? "buy" : "sell",
              label: `${trade.side === "long" ? "LONG" : "SHORT"} ${trade.qty.toFixed(4)}`,
            });
            markers.push({
              time: trade.exitTime,
              price: trade.exit,
              side: trade.side === "long" ? "sell" : "buy",
              label: `${trade.pnl >= 0 ? "+" : ""}${trade.pnl.toFixed(2)}`,
            });
          }
          if (snapshot.position) {
            markers.push({
              time: snapshot.position.entryTime,
              price: snapshot.position.entry,
              side: snapshot.position.side === "long" ? "buy" : "sell",
              label: "OPEN",
            });
          }
          chart.drawReplayMarkers(markers);
        }
      }
    };
    sync();
    const offReplay = chart.subscribeReplay(sync);
    const timer = window.setInterval(sync, 250);

    return () => {
      cancelled = true;
      startSeq += 1;
      if (retryTimer != null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      offReplay();
      window.clearInterval(timer);
      window.removeEventListener(KOVA_MARKET_EVENT, onMarketChange);
      chart.stopReplay();
      chart.clearReplayMarkers();
      replayMarkerKeyRef.current = "";
    };
  }, [panel, chartReady]);

  // Menus close on outside click or Escape. The topbar button itself is exempt
  // so its own click can toggle the menu shut.
  useEffect(() => {
    if (panel !== "workspaces" && panel !== "templates") {
      return;
    }
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest("[data-kova-menu]") ||
        target?.closest('[data-action-id="kova.workspaces"]') ||
        target?.closest('[data-action-id="kova.templates"]') ||
        target?.closest('[data-action-id="kova.favorites"]') ||
        target?.closest('[data-action-id="kova.trade"]')
      ) {
        return;
      }
      setMarketsPanel(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMarketsPanel(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [panel]);

  // Leaving the page clears toolbar overlays and restores live history.
  useEffect(
    () => () => {
      chartRef.current?.stopReplay();
      resetMarketsPanel();
      if (quickStatusTimer.current != null) window.clearTimeout(quickStatusTimer.current);
    },
    [],
  );

  // The floating chart quick-trade bar follows the Order Panel's toggle.
  useEffect(() => {
    const sync = () => setQuickBar(loadPaperAccount().quickBar);
    window.addEventListener(PAPER_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(PAPER_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  // Keep the quick-trade bar in the chart's top-right corner, clear of the
  // docked rail panel and the right-edge icon rail.
  useEffect(() => {
    const update = () => {
      const root = document.querySelector(".kova-vela");
      if (!root) {
        setQuickBarRight(12);
        return;
      }
      const sidebar = root.querySelector(".vela-sidebar");
      let offset = (sidebar?.getBoundingClientRect().width ?? 0) + 10;
      const panels = Array.from(root.querySelectorAll(".vela-panel")) as HTMLElement[];
      for (const panel of panels) {
        if (panel.hidden || window.getComputedStyle(panel).display === "none") continue;
        offset += panel.getBoundingClientRect().width;
      }
      setQuickBarRight(Math.round(offset));
    };
    update();
    const root = document.querySelector(".kova-vela");
    const observer = new MutationObserver(update);
    if (root) {
      observer.observe(root, { subtree: true, attributes: true, attributeFilter: ["hidden", "style", "class"], childList: true });
    }
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [chartReady]);

  const handleMarketChange = (nextSymbol: string, nextTimeframe: string) => {
    if (switchingTabRef.current) return;
    setChartError(null);
    const nextBare = bareSymbol(nextSymbol) || nextSymbol;
    if (nextBare) setSymbol(nextBare);
    if (nextTimeframe) setActiveTimeframe(nextTimeframe);
    const id = activeTabIdRef.current;
    const prev = tabsRef.current;
    const current = prev.find((tab) => tab.id === id);
    if (!bootSyncedRef.current) {
      bootSyncedRef.current = true;
      if (current && current.symbol !== nextBare) {
        const matching = prev.find((tab) => tab.symbol === nextBare && tab.id !== id);
        if (matching) {
          activeTabIdRef.current = matching.id;
          setActiveTabId(matching.id);
          return;
        }
      }
    }
    if (current && (current.symbol !== nextBare || current.timeframe !== nextTimeframe)) {
      const next = prev.map((tab) =>
        tab.id === id ? { ...tab, symbol: nextBare, timeframe: nextTimeframe } : tab,
      );
      tabsRef.current = next;
      setTabs(next);
    }
  };

  const switchChartTab = (targetId: string) => {
    if (targetId === activeTabIdRef.current) return;
    const chart = chartRef.current;
    const currentState = chart?.getWorkspaceState();
    const previousId = activeTabIdRef.current;
    const withSaved = tabsRef.current.map((tab) =>
      tab.id === previousId && currentState != null ? { ...tab, state: currentState } : tab,
    );
    const target = withSaved.find((tab) => tab.id === targetId);
    if (!target) return;
    const seq = ++switchSeqRef.current;
    switchingTabRef.current = true;
    tabsRef.current = withSaved;
    setTabs(withSaved);
    activeTabIdRef.current = targetId;
    setActiveTabId(targetId);
    setSymbol(bareSymbol(target.symbol) || target.symbol);
    setActiveTimeframe(target.timeframe);
    setChartError(null);
    if (!chart) {
      switchingTabRef.current = false;
      return;
    }
    if (target.state != null) {
      try {
        chart.applyWorkspaceState(target.state);
      } catch (err) {
        if (switchSeqRef.current === seq) switchingTabRef.current = false;
        setChartError(errorText(err));
        return;
      }
      queueMicrotask(() => {
        if (switchSeqRef.current === seq) switchingTabRef.current = false;
      });
      return;
    }
    const qualified = target.symbol;
    chart.setLayout("1");
    void chart
      .setMarket({ symbol: qualified, timeframe: target.timeframe })
      .catch(() => {
        /* fallback keeps selected tab metadata */
      })
      .finally(() => {
        if (switchSeqRef.current === seq) switchingTabRef.current = false;
      });
  };

  // Deep link from the landing ticker: `/charts?symbol=NVDA` opens a matching tab
  // (or adds one) once the chart workspace is ready.
  useEffect(() => {
    if (!chartReady) return;
    const raw = searchParams.get("symbol");
    if (!raw) return;
    const target = bareSymbol(raw);
    if (!target) return;
    const strip = (params: URLSearchParams) => {
      const next = new URLSearchParams(params);
      next.delete("symbol");
      setSearchParams(next, { replace: true });
    };
    const existing = tabsRef.current.find((tab) => bareSymbol(tab.symbol) === target);
    if (existing) {
      if (existing.id !== activeTabIdRef.current) switchChartTab(existing.id);
      strip(searchParams);
      return;
    }
    const id = `tab-${crypto.randomUUID()}`;
    const timeframe = activeTimeframe || "60";
    tabsRef.current = [...tabsRef.current, { id, symbol: target, timeframe }];
    setTabs(tabsRef.current);
    switchChartTab(id);
    strip(searchParams);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartReady, searchParams, setSearchParams, activeTimeframe]);

  const addChartTab = () => {
    const chart = chartRef.current;
    const currentState = chart?.getWorkspaceState();
    const previousId = activeTabIdRef.current;
    const current = tabsRef.current.find((tab) => tab.id === previousId);
    const id = `tab-${crypto.randomUUID()}`;
    let snapshot: unknown;
    if (currentState != null) {
      try {
        snapshot = JSON.parse(JSON.stringify(currentState)) as unknown;
      } catch {
        snapshot = undefined;
      }
    }
    const next = [
      ...tabsRef.current.map((tab) =>
        tab.id === previousId && currentState != null ? { ...tab, state: currentState } : tab,
      ),
      {
        id,
        symbol: current?.symbol ?? symbol,
        timeframe: current?.timeframe ?? activeTimeframe,
        ...(snapshot !== undefined ? { state: snapshot } : {}),
      },
    ];
    tabsRef.current = next;
    setTabs(next);
    activeTabIdRef.current = id;
    setActiveTabId(id);
  };

  const tradeQuick = async (side: "buy" | "sell") => {
    if (quickBarBusy) return;
    setQuickBarBusy(true);
    setQuickBarStatus(null);
    const sym = bareSymbol(symbol) || "BTCUSDT";
    try {
      const quote = await loadQuote(sym);
      if (!quote.live || quote.source === "simulated") {
        setQuickBarStatus("Live quote unavailable — paper orders are blocked until a real price loads.");
        return;
      }
      seedQuoteCache([quote]);
      const result = await placePaperOrder({
        symbol: sym,
        side,
        qty: 0.1,
        orderType: "market",
        price: quote.price,
      });
      if (!result.ok) {
        setQuickBarStatus(result.error);
      } else {
        chartRef.current?.drawTradeLevels({ side, entry: result.fill.price });
        setQuickBarStatus(
          `${side === "buy" ? "Buy" : "Sell"} 0.1 ${sym} filled @ ${formatPrice(result.fill.price)}`,
        );
        if (quickStatusTimer.current != null) window.clearTimeout(quickStatusTimer.current);
        quickStatusTimer.current = window.setTimeout(() => setQuickBarStatus(null), 3500);
      }
    } catch (err) {
      setQuickBarStatus(errorText(err));
    } finally {
      setQuickBarBusy(false);
    }
  };

  const replayPlayPause = () => {
    chartRef.current?.toggleReplayPlay(replaySpeed);
    refreshReplay();
  };

  const replayStep = () => {
    chartRef.current?.stepReplay();
    refreshReplay();
  };

  const replayStop = () => {
    chartRef.current?.stopReplay();
    setReplayPaperOpen(false);
    setReplayScrubOpen(false);
    setMarketsPanel(null);
    refreshReplay();
  };

  const replayRestart = async () => {
    const chart = chartRef.current;
    if (!chart) return;
    setReplayStarting(true);
    setReplayError(null);
    try {
      const started = await chart.startReplay();
      if (!started) setReplayError("No loaded history to replay yet.");
      else {
        replayEngineRef.current?.reset();
        replayMarkerKeyRef.current = "";
        chart.clearReplayMarkers();
        const state = chart.getReplayState();
        if (replayEngineRef.current && replayBarsRef.current.length) {
          replayEngineRef.current.syncToBars(replayBarsRef.current, state?.cursorTime ?? null);
          setReplayAccount(replayEngineRef.current.getCardSnapshot());
        }
      }
    } catch (err) {
      setReplayError(errorText(err));
    } finally {
      setReplayStarting(false);
      refreshReplay();
    }
  };

  const replayCurrentBar = (): ReplayBar | null => {
    const state = chartRef.current?.getReplayState();
    if (!state?.active || state.cursorTime == null) return null;
    const bars = replayBarsRef.current;
    let current: ReplayBar | null = null;
    for (const bar of bars) {
      if (bar.time <= state.cursorTime) current = bar;
      else break;
    }
    return current;
  };

  const replayTrade = (side: "buy" | "sell") => {
    const engine = replayEngineRef.current;
    const bar = replayCurrentBar();
    if (!engine || !bar) {
      setReplayStatus("Start replay and wait for a bar before placing an order.");
      return;
    }
    const qty = Number(replayQty);
    const sl = replaySl.trim() ? Number(replaySl) : undefined;
    const tp = replayTp.trim() ? Number(replayTp) : undefined;
    const price = replayOrderType === "market" ? undefined : Number(replayOrderPrice);
    const result = engine.placeOrder({ side, type: replayOrderType, qty, price, sl, tp }, bar);
    if (!result.ok) {
      setReplayStatus(result.error ?? "Order rejected.");
      return;
    }
    setReplayAccount(engine.getCardSnapshot());
    replayMarkerKeyRef.current = "";
    setReplayStatus(
      result.filled
        ? `${side === "buy" ? "Buy" : "Sell"} ${qty} filled @ ${formatPrice(bar.close)}`
        : `${replayOrderType === "limit" ? "Limit" : "Stop"} ${side} ${qty} @ ${formatPrice(Number(replayOrderPrice))} placed`,
    );
  };

  const replayClose = () => {
    const engine = replayEngineRef.current;
    const bar = replayCurrentBar();
    if (!engine || !bar) return;
    if (!engine.closePositionAtMarket(bar)) {
      setReplayStatus("No open replay position to close.");
      return;
    }
    setReplayAccount(engine.getCardSnapshot());
    replayMarkerKeyRef.current = "";
    setReplayStatus(`Closed replay position @ ${formatPrice(bar.close)}`);
  };

  const replayReset = () => {
    const engine = replayEngineRef.current;
    const chart = chartRef.current;
    if (!engine || !chart) return;
    engine.reset();
    const state = chart.getReplayState();
    engine.syncToBars(replayBarsRef.current, state?.cursorTime ?? null);
    setReplayAccount(engine.getCardSnapshot());
    replayMarkerKeyRef.current = "";
    chart.clearReplayMarkers();
    setReplayStatus("Replay paper account reset.");
  };

  const replayBack = async () => {
    const chart = chartRef.current;
    if (!chart) return;
    const moved = await chart.stepReplayBack();
    if (!moved) {
      setReplayStatus("Already at the start of the replay history.");
      return;
    }
    refreshReplay();
    setReplayStatus("Rewound one bar; replay account reset to the cursor.");
  };

  const replayChangeSpeed = (ms: number) => {
    setReplaySpeed(ms);
    if (replay?.playing) chartRef.current?.playReplay(ms);
  };

  const replayScrubBars = replayBarsRef.current;
  const replayScrubMax = Math.max(0, replayScrubBars.length - 1);
  const replayScrubBar = replayScrubBars[Math.min(replayScrubIndex, replayScrubMax)] ?? null;
  const replayScrubRemaining = replayScrubBar
    ? replayScrubBars.filter((bar) => bar.time > replayScrubBar.time).length
    : 0;

  const openReplayScrubber = () => {
    if (!replayScrubOpen && replayScrubBars.length) {
      const cursor = replay?.cursorTime ?? null;
      let index = replayScrubBars.length - 1;
      if (cursor != null) {
        const found = replayScrubBars.findIndex((bar) => bar.time >= cursor);
        if (found >= 0) index = found;
      }
      setReplayScrubIndex(Math.max(0, Math.min(replayScrubBars.length - 1, index)));
    }
    setReplayScrubOpen((open) => !open);
  };

  const replayScrubJump = async () => {
    const chart = chartRef.current;
    const bar = replayScrubBars[Math.min(replayScrubIndex, replayScrubMax)];
    if (!chart || !bar) return;
    const moved = await chart.seekReplay(bar.time);
    if (!moved) {
      setReplayStatus("Could not start replay at that bar.");
      return;
    }
    setReplayScrubOpen(false);
    refreshReplay();
  };

  const openAlertAtPrice = () => {
    const bare = bareSymbol(symbol);
    const quote = getCachedQuote(bare);
    const quotePrice =
      quote && quote.live && quote.source !== "simulated" && Number.isFinite(quote.price) && quote.price > 0
        ? quote.price
        : null;
    const price = quotePrice ?? getKovaLastPrice(bare) ?? null;
    setPendingAlertPrice(price != null && Number.isFinite(price) && price > 0 ? price : null);
    openActiveRightPanel("alerts");
  };

  const startFavoritesDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const handle = event.currentTarget;
    const shell = handle.closest(".kova-chart-shell") as HTMLElement | null;
    const bounds = shell?.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = favoritesPos.x;
    const originY = favoritesPos.y;
    let next = favoritesPos;
    handle.setPointerCapture?.(event.pointerId);
    const onMove = (moveEvent: PointerEvent) => {
      const maxX = bounds ? Math.max(0, bounds.width - 280) : 1200;
      const maxY = bounds ? Math.max(0, bounds.height - 120) : 720;
      next = {
        x: Math.max(0, Math.min(maxX, originX + moveEvent.clientX - startX)),
        y: Math.max(0, Math.min(maxY, originY + moveEvent.clientY - startY)),
      };
      setFavoritesPos(next);
    };
    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      try {
        window.localStorage.setItem("kova_favorites_panel_pos", JSON.stringify(next));
      } catch {
        /* storage blocked */
      }
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };

  const cancelReplayOrder = (id: string) => {
    const engine = replayEngineRef.current;
    if (!engine) return;
    engine.cancelPending(id);
    setReplayAccount(engine.getCardSnapshot());
  };

  const runReplayBacktest = async () => {
    if (backtestBusy) return;
    setBacktestBusy(true);
    setReplayStatus(null);
    try {
      let bars = replayBarsRef.current;
      if (!bars.length) {
        const chart = chartRef.current;
        const activeSymbol = bareSymbol(chart?.getSymbol() ?? "") || bareSymbol(symbol) || "BTCUSDT";
        const activeTf = chart?.getTimeframe() || activeTimeframe || "60";
        const fetched = dropFormingBars(await replayProvider.getBars(activeSymbol, activeTf, { limit: 500 }));
        bars = fetched.map((bar) => ({
          time: bar.time,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume ?? 0,
        }));
        replayBarsRef.current = bars;
        replayBarsKeyRef.current = `${activeSymbol}:${activeTf}`;
      }
      if (bars.length < 30) {
        setReplayStatus("Not enough loaded bars for a backtest.");
        return;
      }
      const result = runSmaBacktest(bars, { fast: 9, slow: 21, slPct: 2, tpPct: 5 });
      setBacktest(result);
      const markers: Array<{ time: number; price: number; side: "buy" | "sell"; label?: string }> = [];
      for (const trade of result.trades) {
        markers.push({ time: trade.entryTime, price: trade.entry, side: "buy", label: `LONG ${trade.qty.toFixed(4)}` });
        markers.push({
          time: trade.exitTime,
          price: trade.exit,
          side: "sell",
          label: `${trade.pnl >= 0 ? "+" : ""}${trade.pnl.toFixed(2)}`,
        });
      }
      chartRef.current?.drawReplayMarkers(markers);
      // Sync the engine and match the sync loop's key so the 250 ms replay poll
      // does not redraw (and wipe) the backtest markers on its next tick.
      const engine = replayEngineRef.current;
      if (engine) {
        const state = chartRef.current?.getReplayState();
        if (state?.active) engine.syncToBars(bars, state.cursorTime);
        replayMarkerKeyRef.current = replayMarkerKey(engine.getCardSnapshot());
      } else {
        replayMarkerKeyRef.current = "";
      }
      setReplayStatus(`Backtest complete: ${result.trades.length} trade${result.trades.length === 1 ? "" : "s"}.`);
    } catch (err) {
      setReplayStatus(`Backtest failed: ${errorText(err)}`);
    } finally {
      setBacktestBusy(false);
    }
  };

  const saveWorkspace = () => {
    const state = chartRef.current?.getWorkspaceState();
    if (state == null) {
      setWorkspaceStatus("The chart is still loading.");
      return;
    }
    const name = workspaceName.trim() || `Workspace ${workspaces.length + 1}`;
    const entry: SavedWorkspace = {
      id: crypto.randomUUID(),
      name,
      savedAt: new Date().toISOString(),
      state,
    };
    const next = [entry, ...workspaces.filter((item) => item.name.toLowerCase() !== name.toLowerCase())];
    setWorkspaces(next);
    writeStoredList(WORKSPACE_KEY, next);
    setWorkspaceName("");
    setWorkspaceStatus(`Saved “${name}”.`);
  };

  const loadWorkspace = (entry: SavedWorkspace) => {
    const chart = chartRef.current;
    if (!chart) return;
    try {
      chart.applyWorkspaceState(entry.state);
      setWorkspaceStatus(`Loaded “${entry.name}”.`);
    } catch (err) {
      setWorkspaceStatus(`Could not load: ${errorText(err)}`);
    }
  };

  const deleteWorkspace = (entry: SavedWorkspace) => {
    const next = workspaces.filter((item) => item.id !== entry.id);
    setWorkspaces(next);
    writeStoredList(WORKSPACE_KEY, next);
    setWorkspaceStatus(`Deleted “${entry.name}”.`);
  };

  const applyLayout = (layout: string, label: string) => {
    chartRef.current?.setLayout(layout);
    setWorkspaceStatus(`Layout: ${label}.`);
  };

  const saveTemplate = () => {
    const indicators = chartRef.current?.getIndicators() ?? [];
    if (!indicators.length) {
      setTemplateError("Add an indicator to the chart first.");
      setTemplateStatus(null);
      return;
    }
    const name = templateName.trim() || `Template ${templates.length + 1}`;
    const entry: IndicatorTemplate = {
      id: crypto.randomUUID(),
      name,
      savedAt: new Date().toISOString(),
      indicators,
    };
    const next = [entry, ...templates.filter((item) => item.name.toLowerCase() !== name.toLowerCase())];
    setTemplates(next);
    writeStoredList(TEMPLATE_KEY, next);
    setTemplateName("");
    setTemplateError(null);
    setTemplateStatus(
      `Saved “${name}” with ${indicators.length} indicator${indicators.length === 1 ? "" : "s"}.`,
    );
  };

  const applyTemplate = async (entry: IndicatorTemplate) => {
    const chart = chartRef.current;
    if (!chart) return;
    setTemplateError(null);
    setTemplateStatus(null);
    const result = await chart.applyIndicatorTemplate(entry.indicators);
    if (result.ok) setTemplateStatus(`Applied “${entry.name}”.`);
    else setTemplateError(result.error);
  };

  const deleteTemplate = (entry: IndicatorTemplate) => {
    const next = templates.filter((item) => item.id !== entry.id);
    setTemplates(next);
    writeStoredList(TEMPLATE_KEY, next);
    setTemplateError(null);
    setTemplateStatus(`Deleted “${entry.name}”.`);
  };

  useEffect(() => {
    if (!chartReady) return;
    const chart = chartRef.current;
    if (!chart) return;
    chart.setPriceStyle?.("hollow");
    const refresh = () => {
      const next = chart.getBars?.() ?? [];
      setChartBars(next);
      const range = chart.getVisibleRange?.() ?? null;
      const clamped = clampVisibleRange(next, range, MAX_VISIBLE_CANDLES);
      if (clamped && range && (clamped.from !== range.from || clamped.to !== range.to)) {
        chart.setVisibleRange?.(clamped);
      }
      setVisibleRange(clamped ?? range);
    };
    refresh();
    const offBars = chart.subscribeBars?.(refresh) ?? (() => {});
    const offViewport = chart.subscribeViewport?.((range) => {
      const bars = chart.getBars?.() ?? [];
      const clamped = clampVisibleRange(bars, range, MAX_VISIBLE_CANDLES);
      if (clamped && (clamped.from !== range.from || clamped.to !== range.to)) {
        chart.setVisibleRange?.(clamped);
      }
      setVisibleRange(clamped ?? range);
    }) ?? (() => {});
    return () => {
      offBars();
      offViewport();
    };
  }, [chartReady]);

  useEffect(() => {
    const onStatus = (event: Event) => {
      const detail = (event as CustomEvent<{ source?: string; sourceLabel?: string; updatedAt?: number }>).detail;
      if (!detail) return;
      const label = detail.sourceLabel || detail.source;
      if (label) setChartSource(label);
      if (typeof detail.updatedAt === "number" && Number.isFinite(detail.updatedAt)) {
        setChartAsOf(detail.updatedAt);
      }
    };
    window.addEventListener(KOVA_STATUS_EVENT, onStatus);
    return () => window.removeEventListener(KOVA_STATUS_EVENT, onStatus);
  }, []);

  const zoomChart = (factor: number) => {
    const chart = chartRef.current;
    if (!chart) return;
    const bars = chart.getBars?.() ?? [];
    const current = chart.getVisibleRange?.() ?? null;
    const next = zoomRange(bars, current, factor, MAX_VISIBLE_CANDLES);
    if (next && chart.setVisibleRange?.(next)) setVisibleRange(next);
  };

  const resetChartView = () => {
    const chart = chartRef.current;
    if (!chart) return;
    const bars = chart.getBars?.() ?? [];
    const next = resetRange(bars, MAX_VISIBLE_CANDLES);
    if (next && chart.setVisibleRange?.(next)) setVisibleRange(next);
  };

  const addFavoriteIndicator = (item: FavoriteIndicator) => {
    const chart = chartRef.current;
    if (!chart) {
      setIndicatorStatus("The chart is still loading.");
      return;
    }
    const added = chart.addNativeIndicator(item.type, item.inputs ? { inputs: item.inputs } : undefined);
    setIndicatorStatus(added ? `Added ${item.name} to the chart.` : `Could not add ${item.name} to the chart.`);
  };

  const luxSearch = luxQuery.trim().toLowerCase();
  const luxGroups = LUX_PICKER_GROUPS.map((group) => ({
    family: group.family,
    items: luxSearch
      ? group.items.filter((item) => `${item.name} ${item.family}`.toLowerCase().includes(luxSearch))
      : group.items,
  })).filter((group) => group.items.length > 0);

  return (
    <div
      className="flex min-h-[560px] flex-1 flex-col bg-black"
      data-active-right-panel={activeRightPanel ?? "none"}
    >
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="flex min-h-[420px] min-w-0 flex-1 flex-col bg-black">
          <KovaMarketTicker />
          <div
            role="tablist"
            aria-label="Chart tabs"
            className="flex h-11 shrink-0 items-center gap-1 overflow-x-auto border-b border-[#232329] bg-[#0B0B0D] px-2 sm:h-8"
          >
            {tabs.map((tab) => {
              const selected = tab.id === activeTabId;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => switchChartTab(tab.id)}
                  className={cn(
                    "inline-flex h-11 shrink-0 items-center gap-1.5 rounded-md border px-2 font-mono text-[11px] font-medium transition-colors sm:h-7",
                    selected
                      ? "border-[#38BDF8]/35 bg-[#38BDF8]/10 text-[#F5F5F7]"
                      : "border-transparent bg-transparent text-[#8E8E95] hover:border-[#232329] hover:bg-[#141418] hover:text-[#F5F5F7]",
                  )}
                >
                  <img
                    src={symbolIconUrl(tab.symbol)}
                    alt=""
                    aria-hidden="true"
                    draggable={false}
                    className="h-3.5 w-3.5 shrink-0 rounded-full object-cover"
                  />
                  <span>{tab.symbol}</span>
                  <span className="text-[10px] font-medium text-[#8E8E95]">
                    {formatTimeframe(tab.timeframe)}
                  </span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={addChartTab}
              aria-label="New chart tab"
              title="New chart tab"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-transparent text-[14px] leading-none text-[#8E8E95] transition-colors hover:border-[#232329] hover:bg-[#141418] hover:text-[#F5F5F7] sm:h-6 sm:w-6"
            >
              +
            </button>
          </div>
          <div className="kova-chart-shell relative flex min-h-0 flex-1 flex-col bg-black">
            <ChartAccessibilityLayer
              symbol={symbol}
              timeframe={activeTimeframe}
              bars={chartBars}
              visibleRange={visibleRange}
              source={chartSource ?? "Kova market feed"}
              asOf={chartAsOf ?? (chartBars.length ? chartBars[chartBars.length - 1].time : null)}
              onZoomIn={() => zoomChart(0.8)}
              onZoomOut={() => zoomChart(1.25)}
              onReset={resetChartView}
            >
              <VelaPineChart
                ref={chartRef}
                symbol={initialActiveTab.symbol}
                timeframe={initialActiveTab.timeframe}
                bars={500}
                className="h-full w-full"
                onReady={() => { setChartReady(true); setChartError(null); }}
                onError={(message) => setChartError(message)}
                onMarketChange={handleMarketChange}
              />

              <div className="pointer-events-none absolute inset-0 z-30 overflow-hidden">
            <button
              type="button"
              aria-label="Add alert at current price"
              title="Add alert"
              onClick={openAlertAtPrice}
              className="kova-scale-add pointer-events-auto absolute right-12 top-1/2 z-20 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md border border-[#232329] bg-[#0B0B0D]/95 text-[#8E8E95] shadow-lg transition-colors hover:border-[#38BDF8]/60 hover:text-[#38BDF8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            {chartError && (
              <p
                role="alert"
                className="pointer-events-auto absolute left-3 top-14 z-40 max-w-[360px] rounded-md border border-[#F87171]/50 bg-[#0B0B0D] px-3 py-2 text-[11px] text-[#F5F5F7]"
              >
                {chartError}
              </p>
            )}
            {quickBar && (
              <div
                className="pointer-events-auto absolute top-14 z-20 flex items-center gap-2"
                style={{ right: quickBarRight }}
              >
                <div className="kova-quick-bar" role="group" aria-label="Quick paper trade">
                  <button
                    type="button"
                    className="kova-quick-sell"
                    disabled={quickBarBusy}
                    onClick={() => void tradeQuick("sell")}
                  >
                    Sell Market
                  </button>
                  <span className="kova-quick-qty">0.1 lots</span>
                  <button
                    type="button"
                    className="kova-quick-buy"
                    disabled={quickBarBusy}
                    onClick={() => void tradeQuick("buy")}
                  >
                    Buy Market
                  </button>
                  {quickBarStatus && <span className="kova-quick-status">{quickBarStatus}</span>}
                </div>
              </div>
            )}
            <AnimatePresence>
              {panel === "replay" && (
                <motion.div
                  key="replay-bar"
                  role="group"
                  aria-label="Bar replay controls"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 8 }}
                  transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}
                  className="pointer-events-auto absolute bottom-10 left-1/2 z-30 flex -translate-x-1/2 flex-col items-center gap-2"
                >
                  {replayScrubOpen && replay?.active && (
                    <motion.div
                      key="replay-scrubber"
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 6 }}
                      transition={{ duration: 0.14, ease: [0.2, 0, 0, 1] }}
                      className="w-[340px] max-w-[calc(100vw-2rem)] rounded-xl border border-[#232329] bg-[#0B0B0D]/95 p-3 shadow-2xl backdrop-blur"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-[#F5F5F7]">Replay start bar</span>
                        <span className="font-mono text-[10.5px] tabular-nums text-[#8E8E95]">
                          {replayScrubBar ? formatReplayTime(replayScrubBar.time) : "—"}
                        </span>
                      </div>
                      <input
                        type="range"
                        aria-label="Replay start bar"
                        min={0}
                        max={replayScrubMax}
                        value={Math.min(replayScrubIndex, replayScrubMax)}
                        onChange={(event) => setReplayScrubIndex(Number(event.target.value))}
                        onPointerUp={() => void replayScrubJump()}
                        className="kova-replay-range mt-2 w-full"
                      />
                      <div className="mt-1.5 flex items-center justify-between gap-2">
                        <span className="font-mono text-[10px] tabular-nums text-[#8E8E95]">
                          {replayScrubRemaining} bars left
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setReplayScrubOpen(false)}
                            className="rounded-md border border-[#232329] bg-[#141418] px-2 py-1 text-[10.5px] font-medium text-[#8E8E95] transition-colors hover:text-[#F5F5F7]"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => void replayScrubJump()}
                            className="rounded-md bg-[#38BDF8] px-2 py-1 text-[10.5px] font-semibold text-black transition-colors hover:bg-[#7DD3FC]"
                          >
                            Jump here
                          </button>
                        </div>
                      </div>
                    </motion.div>
                  )}

                  <div className="kova-replay-strip flex items-center gap-1 rounded-full border border-[#232329] bg-[#0B0B0D]/95 px-2 py-1.5 shadow-2xl backdrop-blur">
                    {replayStarting ? (
                      <span className="flex items-center gap-2 px-2 text-[11px] text-[#8E8E95]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        Rewinding history…
                      </span>
                    ) : replay?.active ? (
                      <>
                        <div className="flex items-center gap-2 ps-1.5 pe-1">
                          <span className="kova-replay-live-dot" aria-hidden="true" />
                          <span className="font-mono text-[11px] font-semibold tabular-nums text-[#F5F5F7]">
                            {formatReplayTime(replay.cursorTime)}
                          </span>
                          <span
                            className="font-mono text-[10.5px] font-semibold tabular-nums text-[#38BDF8]"
                            title="Bars left to reveal"
                          >
                            {replay.remaining} left
                          </span>
                        </div>
                        <span className="kova-replay-divider" aria-hidden="true" />
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            aria-label="Step one bar back"
                            title="Step back one bar"
                            onClick={() => void replayBack()}
                            className="kova-replay-btn"
                          >
                            <StepBack className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            aria-label={replay.playing ? "Pause replay" : "Play replay"}
                            title={replay.playing ? "Pause" : "Play"}
                            onClick={replayPlayPause}
                            className="kova-replay-btn is-primary"
                          >
                            {replay.playing ? (
                              <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <Play className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </button>
                          <button
                            type="button"
                            aria-label="Step one bar forward"
                            title="Step forward one bar"
                            onClick={replayStep}
                            className="kova-replay-btn"
                          >
                            <StepForward className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                        <span className="kova-replay-divider" aria-hidden="true" />
                        <select
                          aria-label="Replay speed"
                          title="Playback speed"
                          value={replaySpeed}
                          onChange={(event) => replayChangeSpeed(Number(event.target.value))}
                          className="kova-replay-select"
                        >
                          <option value={1600}>0.5×</option>
                          <option value={800}>1×</option>
                          <option value={400}>2×</option>
                          <option value={200}>4×</option>
                          <option value={100}>8×</option>
                        </select>
                        <button
                          type="button"
                          aria-label="Choose replay start bar"
                          title="Choose start bar"
                          aria-pressed={replayScrubOpen}
                          onClick={openReplayScrubber}
                          className={cn("kova-replay-btn", replayScrubOpen && "is-active")}
                        >
                          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label="Exit replay"
                          title="Exit replay"
                          onClick={replayStop}
                          className="kova-replay-btn"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </>
                    ) : (
                      <>
                        <span className="ps-1.5 text-[11px] text-[#8E8E95]">{replayError ?? "Replay ended."}</span>
                        <button
                          type="button"
                          aria-label="Restart replay"
                          title="Restart replay"
                          onClick={() => void replayRestart()}
                          className="kova-replay-btn"
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label="Exit replay"
                          title="Exit replay"
                          onClick={replayStop}
                          className="kova-replay-btn"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </>
                    )}
                  </div>
                </motion.div>
              )}

              {panel === "replay" && replay?.active && (
                <motion.button
                  key="replay-paper-toggle"
                  type="button"
                  aria-label="Replay paper account"
                  aria-expanded={replayPaperOpen}
                  title={replayPaperOpen ? "Hide paper account" : "Show paper account"}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 4 }}
                  transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
                  onClick={() => setReplayPaperOpen((open) => !open)}
                  className={cn(
                    "pointer-events-auto absolute bottom-10 right-3 z-20 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[10.5px] font-semibold shadow-lg backdrop-blur transition-colors",
                    replayPaperOpen
                      ? "border-[#38BDF8]/50 bg-[#38BDF8]/15 text-[#38BDF8]"
                      : "border-[#232329] bg-[#0B0B0D]/95 text-[#8E8E95] hover:border-[#3A3A44] hover:text-[#F5F5F7]",
                  )}
                >
                  <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                  Paper
                  {replayAccount?.position && (
                    <span
                      className={cn(
                        "font-mono tabular-nums",
                        replayAccount.unrealizedPnl >= 0 ? "text-[#22C55E]" : "text-[#F87171]",
                      )}
                    >
                      {replayAccount.unrealizedPnl >= 0 ? "+" : ""}
                      {replayAccount.unrealizedPnl.toFixed(2)}
                    </span>
                  )}
                </motion.button>
              )}

              {panel === "replay" && replay?.active && replayPaperOpen && (
                <motion.div
                  key="replay-trading-card"
                  role="region"
                  aria-label="Replay paper trading"
                  initial={{ opacity: 0, x: 8 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 8 }}
                  transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
                  className="pointer-events-auto absolute right-3 top-14 z-20 max-h-[calc(100%-9rem)] w-[310px] max-w-[calc(100%-1.5rem)] overflow-auto rounded-xl border border-[#232329] bg-[#0B0B0D]/95 p-3 shadow-2xl backdrop-blur"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-[#F5F5F7]">
                      <Wallet className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
                      Paper account
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={replayReset}
                        className="inline-flex items-center gap-1 rounded border border-[#232329] bg-[#141418] px-1.5 py-0.5 text-[10px] font-medium text-[#8E8E95] transition-colors hover:border-[#38BDF8]/60 hover:text-[#F5F5F7]"
                      >
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                        Reset
                      </button>
                      <button
                        type="button"
                        aria-label="Close replay paper account"
                        title="Close"
                        onClick={() => setReplayPaperOpen(false)}
                        className="rounded p-1 text-[#8E8E95] transition-colors hover:bg-[#141418] hover:text-[#F5F5F7]"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <div className="mt-2 grid grid-cols-3 gap-1.5 text-[10px]">
                    <div className="rounded border border-[#232329] bg-[#141418] px-2 py-1.5">
                      <span className="block text-[#8E8E95]">Equity</span>
                      <span className="block font-mono text-[11px] font-semibold tabular-nums text-[#F5F5F7]">
                        {replayAccount ? formatPrice(replayAccount.equity) : "—"}
                      </span>
                    </div>
                    <div className="rounded border border-[#232329] bg-[#141418] px-2 py-1.5">
                      <span className="block text-[#8E8E95]">P&amp;L</span>
                      <span
                        className={cn(
                          "block font-mono text-[11px] font-semibold tabular-nums",
                          (replayAccount?.realizedPnl ?? 0) >= 0 ? "text-[#22C55E]" : "text-[#F87171]",
                        )}
                      >
                        {replayAccount ? `${replayAccount.realizedPnl >= 0 ? "+" : ""}${replayAccount.realizedPnl.toFixed(2)}` : "—"}
                      </span>
                    </div>
                    <div className="rounded border border-[#232329] bg-[#141418] px-2 py-1.5">
                      <span className="block text-[#8E8E95]">Win rate</span>
                      <span className="block font-mono text-[11px] font-semibold tabular-nums text-[#F5F5F7]">
                        {replayAccount ? `${replayAccount.winRate.toFixed(0)}%` : "—"}
                      </span>
                    </div>
                  </div>

                  {replayAccount?.position && (
                    <div className="mt-2 flex items-center justify-between gap-2 rounded border border-[#38BDF8]/35 bg-[#38BDF8]/10 px-2 py-1.5 text-[10.5px]">
                      <span className="text-[#F5F5F7]">
                        <span className={cn("font-semibold", replayAccount.position.side === "long" ? "text-[#22C55E]" : "text-[#F87171]")}>
                          {replayAccount.position.side === "long" ? "Long" : "Short"}
                        </span>{" "}
                        {replayAccount.position.qty} @ {formatPrice(replayAccount.position.entry)}
                        <span className={cn("ms-1.5 font-mono tabular-nums", replayAccount.unrealizedPnl >= 0 ? "text-[#22C55E]" : "text-[#F87171]")}>
                          {replayAccount.unrealizedPnl >= 0 ? "+" : ""}
                          {replayAccount.unrealizedPnl.toFixed(2)}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={replayClose}
                        className="rounded border border-[#232329] bg-[#141418] px-1.5 py-0.5 text-[10px] font-semibold text-[#F5F5F7] transition-colors hover:border-[#E50914]/60"
                      >
                        Close
                      </button>
                    </div>
                  )}

                  <div className="mt-2 grid grid-cols-2 gap-1.5">
                    <label className="flex flex-col gap-0.5 text-[10px] text-[#8E8E95]">
                      Order type
                      <select
                        aria-label="Replay order type"
                        value={replayOrderType}
                        onChange={(event) => setReplayOrderType(event.target.value as "market" | "limit" | "stop")}
                        className="rounded border border-[#232329] bg-[#141418] px-1.5 py-1 text-[11px] text-[#F5F5F7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-[#38BDF8]"
                      >
                        <option value="market">Market</option>
                        <option value="limit">Limit</option>
                        <option value="stop">Stop</option>
                      </select>
                    </label>
                    <label className="flex flex-col gap-0.5 text-[10px] text-[#8E8E95]">
                      Quantity
                      <input
                        aria-label="Replay order quantity"
                        type="number"
                        min="0"
                        step="any"
                        value={replayQty}
                        onChange={(event) => setReplayQty(event.target.value)}
                        className="rounded border border-[#232329] bg-[#141418] px-1.5 py-1 text-[11px] text-[#F5F5F7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-[#38BDF8]"
                      />
                    </label>
                    {replayOrderType !== "market" && (
                      <label className="col-span-2 flex flex-col gap-0.5 text-[10px] text-[#8E8E95]">
                        {replayOrderType === "limit" ? "Limit price" : "Stop price"}
                        <input
                          aria-label="Replay order price"
                          type="number"
                          min="0"
                          step="any"
                          value={replayOrderPrice}
                          onChange={(event) => setReplayOrderPrice(event.target.value)}
                          placeholder={replayAccount?.lastPrice ? formatPrice(replayAccount.lastPrice) : "Price"}
                          className="rounded border border-[#232329] bg-[#141418] px-1.5 py-1 text-[11px] text-[#F5F5F7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-[#38BDF8]"
                        />
                      </label>
                    )}
                    <label className="flex flex-col gap-0.5 text-[10px] text-[#8E8E95]">
                      Stop loss
                      <input
                        aria-label="Replay stop loss"
                        type="number"
                        min="0"
                        step="any"
                        value={replaySl}
                        onChange={(event) => setReplaySl(event.target.value)}
                        placeholder="Optional"
                        className="rounded border border-[#232329] bg-[#141418] px-1.5 py-1 text-[11px] text-[#F5F5F7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-[#38BDF8]"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-[10px] text-[#8E8E95]">
                      Take profit
                      <input
                        aria-label="Replay take profit"
                        type="number"
                        min="0"
                        step="any"
                        value={replayTp}
                        onChange={(event) => setReplayTp(event.target.value)}
                        placeholder="Optional"
                        className="rounded border border-[#232329] bg-[#141418] px-1.5 py-1 text-[11px] text-[#F5F5F7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-[#38BDF8]"
                      />
                    </label>
                  </div>

                  <div className="mt-2 grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => replayTrade("buy")}
                      className="rounded-md bg-[#22C55E] px-2 py-1.5 text-[11px] font-semibold text-black transition-colors hover:bg-[#3BD66F]"
                    >
                      Buy / Long
                    </button>
                    <button
                      type="button"
                      onClick={() => replayTrade("sell")}
                      className="rounded-md bg-[#E50914] px-2 py-1.5 text-[11px] font-semibold text-white transition-colors hover:bg-[#C90812]"
                    >
                      Sell / Short
                    </button>
                  </div>

                  {replayAccount && replayAccount.pendingOrders.length > 0 && (
                    <div className="mt-2 space-y-1">
                      <p className="text-[10px] font-medium text-[#8E8E95]">Pending orders</p>
                      {replayAccount.pendingOrders.map((order) => (
                        <div key={order.id} className="flex items-center justify-between gap-1 rounded border border-[#232329] bg-[#141418] px-2 py-1 text-[10px]">
                          <span className="text-[#F5F5F7]">
                            {order.type} {order.side} {order.qty} @ {formatPrice(order.price)}
                          </span>
                          <button
                            type="button"
                            onClick={() => cancelReplayOrder(order.id)}
                            className="text-[#8E8E95] hover:text-[#F87171]"
                          >
                            Cancel
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="mt-3 border-t border-[#232329] pt-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[#8E8E95]">
                        <LineChart className="h-3 w-3" aria-hidden="true" />
                        SMA crossover backtest
                      </span>
                      <button
                        type="button"
                        disabled={backtestBusy}
                        onClick={() => void runReplayBacktest()}
                        className="rounded border border-[#232329] bg-[#141418] px-2 py-0.5 text-[10px] font-semibold text-[#38BDF8] transition-colors hover:border-[#38BDF8]/60 disabled:opacity-50"
                      >
                        {backtestBusy ? "Running…" : "Run backtest"}
                      </button>
                    </div>
                    {backtest && (
                      <div className="mt-1.5 grid grid-cols-2 gap-1 text-[10px] text-[#8E8E95]">
                        <span>Trades: <strong className="text-[#F5F5F7]">{backtest.stats.totalTrades}</strong></span>
                        <span>Win rate: <strong className="text-[#F5F5F7]">{backtest.stats.winRate.toFixed(0)}%</strong></span>
                        <span>
                          Net P&amp;L:{" "}
                          <strong className={backtest.stats.netPnl >= 0 ? "text-[#22C55E]" : "text-[#F87171]"}>
                            {backtest.stats.netPnl >= 0 ? "+" : ""}
                            {backtest.stats.netPnl.toFixed(2)}
                          </strong>
                        </span>
                        <span>Max DD: <strong className="text-[#F5F5F7]">{backtest.stats.maxDrawdown.toFixed(1)}%</strong></span>
                        <span>Return: <strong className="text-[#F5F5F7]">{backtest.stats.returnPct.toFixed(2)}%</strong></span>
                        <span>
                          PF:{" "}
                          <strong className="text-[#F5F5F7]">
                            {backtest.stats.profitFactor == null ? "∞" : backtest.stats.profitFactor.toFixed(2)}
                          </strong>
                        </span>
                      </div>
                    )}
                  </div>

                  {replayStatus && (
                    <p role="status" className="mt-2 text-[10.5px] leading-relaxed text-[#38BDF8]">
                      {replayStatus}
                    </p>
                  )}
                </motion.div>
              )}

              {panel === "workspaces" && (
                <motion.div
                  key="workspaces-menu"
                  data-kova-menu
                  role="menu"
                  aria-label="Workspaces"
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 4 }}
                  transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
                  className="pointer-events-auto absolute right-3 top-14 w-[320px] max-w-[calc(100%-1.5rem)] overflow-hidden rounded-xl border border-[#232329] bg-[#0B0B0D]/95 shadow-2xl backdrop-blur"
                >
                  <div className="flex items-center justify-between border-b border-[#232329] px-3 py-2">
                    <div className="min-w-0">
                      <span className="block text-xs font-semibold text-[#F5F5F7]">Workspaces</span>
                      <span className="block text-[10px] text-[#8E8E95]">
                        Save and restore layouts, symbols, indicators and drawings
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMarketsPanel(null)}
                      aria-label="Close workspaces"
                      className="rounded p-1 text-[#8E8E95] transition-colors hover:bg-[#141418] hover:text-[#F5F5F7]"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="space-y-3 p-3">
                    <div className="flex gap-1.5">
                      <input
                        value={workspaceName}
                        onChange={(event) => setWorkspaceName(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") saveWorkspace();
                        }}
                        placeholder={`Workspace ${workspaces.length + 1}`}
                        aria-label="Workspace name"
                        className={fieldClass}
                      />
                      <button
                        type="button"
                        onClick={saveWorkspace}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-[#38BDF8] px-2.5 py-1.5 text-xs font-semibold text-black transition-colors hover:bg-[#7DD3FC]"
                      >
                        <Save className="h-3.5 w-3.5" aria-hidden="true" />
                        Save current
                      </button>
                    </div>

                    <div>
                      <p className="text-[11px] font-medium text-[#8E8E95]">Layout presets</p>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {[
                          ["1", "1 chart"],
                          ["2h", "2 side by side"],
                          ["4", "4 grid"],
                        ].map(([layout, label]) => (
                          <button
                            key={layout}
                            type="button"
                            onClick={() => applyLayout(layout, label)}
                            className="rounded-md border border-[#232329] bg-[#141418] px-2 py-1 text-[11px] font-medium text-[#8E8E95] transition-colors hover:border-[#38BDF8]/60 hover:text-[#F5F5F7]"
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <p className="text-[11px] font-medium text-[#8E8E95]">
                        Saved workspaces {workspaces.length > 0 ? `· ${workspaces.length}` : ""}
                      </p>
                      {workspaces.length ? (
                        <div className="mt-1.5 max-h-52 space-y-1.5 overflow-auto pe-0.5">
                          {workspaces.map((entry) => (
                            <div
                              key={entry.id}
                              className="flex items-center gap-1.5 rounded-lg border border-[#232329] bg-[#141418] p-1.5"
                            >
                              <button
                                type="button"
                                onClick={() => loadWorkspace(entry)}
                                className="min-w-0 flex-1 rounded px-1.5 py-1 text-start transition-colors hover:bg-white/5"
                              >
                                <span className="block truncate text-xs font-medium text-[#F5F5F7]">
                                  {entry.name}
                                </span>
                                <span className="block text-[10px] text-[#8E8E95]">
                                  Saved {formatSavedAt(entry.savedAt)}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => loadWorkspace(entry)}
                                aria-label={`Load ${entry.name}`}
                                title={`Load ${entry.name}`}
                                className="rounded border border-[#232329] bg-[#0B0B0D] px-1.5 py-0.5 text-[10px] font-semibold text-[#38BDF8] transition-colors hover:border-[#38BDF8]/60"
                              >
                                Load
                              </button>
                              <button
                                type="button"
                                aria-label={`Delete ${entry.name}`}
                                title={`Delete ${entry.name}`}
                                onClick={() => deleteWorkspace(entry)}
                                className="rounded p-1 text-[#8E8E95] transition-colors hover:bg-[#F87171]/15 hover:text-[#F87171]"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="mt-1.5 rounded-lg border border-dashed border-[#232329] p-2.5 text-[11px] leading-relaxed text-[#8E8E95]">
                          No saved workspaces yet. Click <strong className="font-semibold text-[#F5F5F7]">Save current</strong> to
                          keep this chart layout, its symbols, indicators and drawings for later.
                        </p>
                      )}
                    </div>

                    {workspaceStatus && (
                      <p role="status" className="text-[11px] leading-relaxed text-[#38BDF8]">
                        {workspaceStatus}
                      </p>
                    )}
                  </div>
                </motion.div>
              )}

              {panel === "templates" && (
                <motion.div
                  key="templates-menu"
                  data-kova-menu
                  role="menu"
                  aria-label="Indicator templates"
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 4 }}
                  transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
                  className="pointer-events-auto absolute right-3 top-14 w-[300px] max-w-[calc(100%-1.5rem)] overflow-hidden rounded-lg border border-[#232329] bg-[#0B0B0D] shadow-lg"
                >
                  <div className="flex items-center justify-between border-b border-[#232329] px-3 py-2">
                    <span className="text-xs font-semibold text-[#F5F5F7]">
                      Indicator templates
                    </span>
                    <button
                      type="button"
                      onClick={() => setMarketsPanel(null)}
                      aria-label="Close indicator templates"
                      className="rounded p-1 text-[#8E8E95] transition-colors hover:bg-[#141418] hover:text-[#F5F5F7]"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="space-y-3 p-3">
                    <div className="flex gap-1.5">
                      <input
                        value={templateName}
                        onChange={(event) => setTemplateName(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") saveTemplate();
                        }}
                        placeholder="Template name"
                        aria-label="Template name"
                        className={fieldClass}
                      />
                      <button
                        type="button"
                        onClick={saveTemplate}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[#232329] bg-[#141418] px-2.5 py-1.5 text-xs font-semibold text-[#F5F5F7] transition-colors hover:border-[#38BDF8]/60"
                      >
                        <Save className="h-3.5 w-3.5" aria-hidden="true" />
                        Save
                      </button>
                    </div>
                    <p className="text-[10.5px] leading-relaxed text-[#8E8E95]">
                      Saves the active chart&apos;s indicators and inputs. Applying a template
                      replaces its current indicators.
                    </p>

                    {templates.length ? (
                      <div className="max-h-52 space-y-1.5 overflow-auto pe-0.5">
                        {templates.map((entry) => (
                          <div
                            key={entry.id}
                            className="flex items-center gap-1.5 rounded-lg border border-[#232329] bg-[#141418] p-1.5"
                          >
                            <button
                              type="button"
                              onClick={() => void applyTemplate(entry)}
                              className="min-w-0 flex-1 rounded px-1.5 py-1 text-start transition-colors hover:bg-white/5"
                            >
                              <span className="block truncate text-xs font-medium text-[#F5F5F7]">
                                {entry.name}
                              </span>
                              <span className="block text-[10px] text-[#8E8E95]">
                                {entry.indicators.length} indicator
                                {entry.indicators.length === 1 ? "" : "s"} ·{" "}
                                {formatSavedAt(entry.savedAt)}
                              </span>
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete ${entry.name}`}
                              title={`Delete ${entry.name}`}
                              onClick={() => deleteTemplate(entry)}
                              className="rounded p-1 text-[#8E8E95] transition-colors hover:bg-[#F87171]/15 hover:text-[#F87171]"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="flex items-start gap-2 rounded-lg border border-dashed border-[#232329] p-2.5 text-[11px] leading-relaxed text-[#8E8E95]">
                        <Bookmark className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        No templates yet. Add indicators to the chart, then save them here.
                      </div>
                    )}

                    {templateError && (
                      <p role="alert" className="text-[11px] leading-relaxed text-[#F87171]">
                        {templateError}
                      </p>
                    )}
                    {templateStatus && (
                      <p role="status" className="text-[11px] leading-relaxed text-[#38BDF8]">
                        {templateStatus}
                      </p>
                    )}
                  </div>
                </motion.div>
              )}

              {panel === "indicators" && (
                <motion.div
                  key="indicators-menu"
                  data-kova-menu
                  role="dialog"
                  aria-label="Favorite tools"
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
                  style={{ left: favoritesPos.x, top: favoritesPos.y }}
                  className="pointer-events-auto absolute z-40 w-[300px] max-w-[calc(100%-1.5rem)] overflow-hidden rounded-xl border border-[#232329] bg-[#0B0B0D]/95 shadow-2xl backdrop-blur"
                >
                  <div
                    onPointerDown={startFavoritesDrag}
                    className="flex cursor-grab touch-none select-none items-center justify-between gap-2 border-b border-[#232329] px-2.5 py-2 active:cursor-grabbing"
                  >
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-[#F5F5F7]">
                      <GripVertical className="h-3.5 w-3.5 text-[#5E5E66]" aria-hidden="true" />
                      Favorite tools
                      <span className="text-[9.5px] font-medium text-[#5E5E66]">drag to move</span>
                    </span>
                    <button
                      type="button"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={() => setMarketsPanel(null)}
                      aria-label="Close favorite tools"
                      className="rounded p-1 text-[#8E8E95] transition-colors hover:bg-[#141418] hover:text-[#F5F5F7]"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                  <div className="space-y-3 p-3">
                    <div>
                      <p className="text-[11px] font-medium text-[#8E8E95]">
                        Quick favorites
                      </p>
                      <div className="mt-1.5 grid max-h-44 grid-cols-2 gap-1.5 overflow-auto pe-0.5">
                        {FAVORITE_INDICATORS.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => addFavoriteIndicator(item)}
                            className="rounded-md border border-[#232329] bg-[#141418] px-2 py-1.5 text-start text-[11px] font-medium text-[#F5F5F7] transition-colors hover:border-[#38BDF8]/60 hover:bg-[#38BDF8]/10"
                          >
                            + {item.name}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[11px] font-medium text-[#8E8E95]">LuxAlgo Library</p>
                        <span className="text-[10px] text-[#5E5E66]">
                          {LUX_INDICATOR_CATALOG.length} indicators
                        </span>
                      </div>
                      <input
                        type="search"
                        value={luxQuery}
                        onChange={(event) => setLuxQuery(event.target.value)}
                        placeholder="Search LuxAlgo indicators…"
                        aria-label="Search LuxAlgo indicators"
                        className="mt-1.5 w-full rounded-md border border-[#232329] bg-[#141418] px-2 py-1.5 text-[11px] text-[#F5F5F7] placeholder:text-[#5E5E66] focus:border-[#38BDF8] focus-visible:outline-none"
                      />
                      <div className="mt-1.5 max-h-56 space-y-2 overflow-auto pe-0.5">
                        {luxGroups.map((group) => (
                          <div key={group.family}>
                            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[#5E5E66]">
                              {group.family}
                            </p>
                            <div className="grid grid-cols-2 gap-1">
                              {group.items.map((item) => (
                                <button
                                  key={item.id}
                                  type="button"
                                  title={item.name}
                                  onClick={() =>
                                    addFavoriteIndicator({ id: item.id, name: item.name, type: item.type })
                                  }
                                  className="truncate rounded border border-[#232329] bg-[#141418] px-1.5 py-1 text-start text-[10.5px] font-medium text-[#F5F5F7] transition-colors hover:border-[#38BDF8]/60 hover:bg-[#38BDF8]/10"
                                >
                                  + {item.name}
                                </button>
                              ))}
                            </div>
                          </div>
                        ))}
                        {luxGroups.length === 0 && (
                          <p className="rounded border border-dashed border-[#232329] p-2 text-[10.5px] text-[#8E8E95]">
                            No LuxAlgo indicators match “{luxQuery}”.
                          </p>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setIndicatorStatus(null);
                        setMarketsPanel("templates");
                      }}
                      className="w-full rounded-md border border-[#232329] bg-[#141418] px-2 py-1.5 text-start text-[11px] font-semibold text-[#38BDF8] transition-colors hover:border-[#38BDF8]/60"
                    >
                      Manage indicator templates →
                    </button>
                    {indicatorStatus && (
                      <p role="status" className="text-[11px] leading-relaxed text-[#38BDF8]">
                        {indicatorStatus}
                      </p>
                    )}
                  </div>
                </motion.div>
              )}

            </AnimatePresence>
              </div>
            </ChartAccessibilityLayer>
          </div>
        </div>
      </div>
    </div>
  );
}

export default MarketsPage;
