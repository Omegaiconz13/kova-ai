import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Bookmark,
  Camera,
  Check,
  ChevronDown,
  Image as ImageIcon,
  Loader2,
  Redo2,
  RotateCcw,
  Save,
  Send,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import type { SidePanelHeader } from "@luxalgo/vela/plugin";
import type {
  DragEvent as ReactDragEvent,
  ClipboardEvent as ReactClipboardEvent,
  KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { bareSymbol } from "@/lib/velaKovaMarket";
import { getChartAiController, type ChartAiController } from "@/lib/chartAiBridge";
import {
  CHART_AI_CHAT_KEY,
  DRAWING_TEMPLATES,
  buildTemplatePlan,
  formatTimeframeLabel,
  loadAiChartBars,
  loadDrawingTemplates,
  optimizeDrawingLabels,
  planHasChanges,
  saveDrawingTemplates,
  type ChartAiPlan,
  type ChartDrawingsDocument,
  type ChartIndicatorSpec,
  type DrawingTemplateInfo,
  type SavedDrawingTemplate,
} from "@/lib/chartAi";

function assertMarketUnchanged(
  controller: ChartAiController,
  expected: { symbol: string; timeframe: string },
): void {
  const current = controller.getMarket();
  if (current.symbol !== expected.symbol || current.timeframe !== expected.timeframe) {
    throw new Error("The active market changed while the AI request was running — the plan was not applied.");
  }
}

type StepStatus = "pending" | "active" | "done" | "error" | "cancelled";

type ChatStep = { label: string; status: StepStatus };

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  steps?: ChatStep[];
  imageName?: string;
  error?: boolean;
  cancelled?: boolean;
  symbol?: string;
  timeframe?: string;
};

type HistoryEntry = {
  drawings: ChartDrawingsDocument;
  indicators: ChartIndicatorSpec[];
};

type AttachedImage = { name: string; dataUrl: string };

type AiSendOptions = {
  image?: AttachedImage | null;
  displayText?: string;
  modeOverride?: "draw" | "edit" | "rebuild";
  trackPrompt?: string | null;
};

type RetryTarget =
  | { kind: "prompt"; prompt: string; options: AiSendOptions }
  | { kind: "template"; templateId: string; userText: string; trackSource?: string };

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const EDIT_PROMPT_RE =
  /\b(edit|change|remove|delete|clear|keep|only|update|replace|move|hide|adjust|redraw|extend|shorten|fix|just|don't|dont|drop)\b/i;

const SUGGESTIONS = [
  "Mark BOS and CHoCH and show unfilled fair value gaps.",
  "Draw support and resistance at the last swing highs and lows.",
  "Add EMA 9 and 21 and RSI 14.",
  "Only keep the fair value gaps that haven't been filled.",
];

function makeId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }
}

function normalizeSymbol(symbol: string): string {
  return (bareSymbol(symbol) || symbol || "").trim().toUpperCase();
}

function loadMessages(): ChatMessage[] {
  try {
    const raw = window.localStorage.getItem(CHART_AI_CHAT_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is ChatMessage =>
          Boolean(item) &&
          typeof (item as ChatMessage).id === "string" &&
          ((item as ChatMessage).role === "user" || (item as ChatMessage).role === "assistant") &&
          typeof (item as ChatMessage).text === "string",
      )
      .slice(-30);
  } catch {
    return [];
  }
}

function persistMessages(messages: ChatMessage[]): void {
  try {
    window.localStorage.setItem(
      CHART_AI_CHAT_KEY,
      JSON.stringify(
        messages.slice(-30).map((message) => ({
          id: message.id,
          role: message.role,
          text: message.text.slice(0, 4000),
          steps: message.steps,
          imageName: message.imageName,
          error: message.error,
          cancelled: message.cancelled,
          symbol: message.symbol,
          timeframe: message.timeframe,
        })),
      ),
    );
  } catch {
    /* storage blocked: chat stays in memory */
  }
}

function cloneDocument(document: ChartDrawingsDocument): ChartDrawingsDocument {
  try {
    const cloned = JSON.parse(JSON.stringify(document)) as ChartDrawingsDocument;
    if (cloned && typeof cloned === "object" && cloned.version === undefined) cloned.version = 1;
    return cloned;
  } catch {
    return { version: 1, drawings: [] };
  }
}

function historyEntryKey(entry: HistoryEntry): string {
  try {
    const drawings = [...(entry.drawings.drawings ?? [])].sort((a, b) =>
      String((a as { id?: unknown }).id ?? "").localeCompare(String((b as { id?: unknown }).id ?? "")),
    );
    return JSON.stringify({ drawings, indicators: entry.indicators });
  } catch {
    return "";
  }
}

function statusText(status: StepStatus): string {
  if (status === "active") return "Working";
  if (status === "done") return "Done";
  if (status === "error") return "Failed";
  if (status === "cancelled") return "Cancelled";
  return "Waiting";
}

function isAbortError(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  return (error as { name?: string } | null)?.name === "AbortError";
}

function friendlyError(error: unknown): string {
  if (error instanceof ApiError && error.status >= 500) {
    return "The AI service did not answer. Try again in a moment.";
  }
  const text = error instanceof Error ? error.message : String(error);
  return text.trim() || "The request did not finish. Try again.";
}

function StepRow({ step, index }: { step: ChatStep; index: number }) {
  return (
    <li className="flex items-center gap-2 text-[12px] leading-4">
      <span
        className={cn(
          "flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[10px] font-bold",
          step.status === "done" && "border-[#38BDF8]/35 bg-[#38BDF8]/10 text-[#7DD3FC]",
          step.status === "active" && "border-[#38BDF8]/60 bg-[#38BDF8]/20 text-[#38BDF8]",
          step.status === "error" && "border-[#E50914]/60 bg-[#E50914]/15 text-[#F87171]",
          step.status === "cancelled" && "border-[#2E2E36] bg-[#141418] text-[#9A9AA3]",
          step.status === "pending" && "border-[#2E2E36] bg-[#141418] text-[#8E8E95]",
        )}
        aria-hidden="true"
      >
        {step.status === "active" ? (
          <Loader2 className="h-2.5 w-2.5 animate-spin" />
        ) : step.status === "done" ? (
          <Check className="h-2.5 w-2.5" />
        ) : step.status === "error" ? (
          "!"
        ) : step.status === "cancelled" ? (
          <X className="h-2.5 w-2.5" />
        ) : (
          index + 1
        )}
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          step.status === "pending" || step.status === "cancelled" ? "text-[#9A9AA3]" : "text-[#D7D7DE]",
          step.status === "error" && "text-[#FCA5A5]",
        )}
      >
        {step.label}
      </span>
      <span className="sr-only">{statusText(step.status)}</span>
    </li>
  );
}

function ChartAiPanel() {
  const [messages, setMessages] = useState<ChatMessage[]>(loadMessages);
  const [draft, setDraft] = useState("");
  const [attachedImage, setAttachedImage] = useState<AttachedImage | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [savedTemplates, setSavedTemplates] = useState<SavedDrawingTemplate[]>(loadDrawingTemplates);
  const [lastSource, setLastSource] = useState<{ sourceTemplateId?: string; prompt?: string } | null>(null);
  const [history, setHistory] = useState<{ past: HistoryEntry[]; future: HistoryEntry[] }>({
    past: [],
    future: [],
  });
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [market, setMarket] = useState({ symbol: "", timeframe: "" });
  const [drawingCount, setDrawingCount] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const templatesPanelRef = useRef<HTMLDivElement>(null);
  const templatesButtonRef = useRef<HTMLButtonElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const retryRef = useRef<RetryTarget | null>(null);
  const [failedRequest, setFailedRequest] = useState<string | null>(null);
  const lastKnownRef = useRef<{ key: string; entry: HistoryEntry } | null>(null);
  // Chart restores settle asynchronously; keep them out of the observed history.
  const suppressHistoryUntilRef = useRef(0);

  const refresh = useCallback(() => {
    const controller = getChartAiController();
    if (!controller) return;
    const nextMarket = controller.getMarket();
    setMarket((current) =>
      current.symbol === nextMarket.symbol && current.timeframe === nextMarket.timeframe
        ? current
        : nextMarket,
    );
    const drawings = controller.getDrawings();
    const count = drawings.drawings?.length ?? 0;
    setDrawingCount((current) => (current === count ? current : count));

    // One history for every drawing/indicator change on the active market,
    // including manual edits and the chart toolbar's own undo/redo.
    const nextEntry: HistoryEntry = {
      drawings: cloneDocument(drawings),
      indicators: controller.getIndicatorSpecs(),
    };
    const nextKey = `${normalizeSymbol(nextMarket.symbol)}|${nextMarket.timeframe}`;
    const previous = lastKnownRef.current;
    if (previous && previous.key !== nextKey) {
      setHistory({ past: [], future: [] });
    }
    if (suppressHistoryUntilRef.current > 0) {
      if (Date.now() >= suppressHistoryUntilRef.current) suppressHistoryUntilRef.current = 0;
      lastKnownRef.current = { key: nextKey, entry: nextEntry };
      return;
    }
    if (previous && previous.key === nextKey && historyEntryKey(previous.entry) !== historyEntryKey(nextEntry)) {
      setHistory((current) => ({
        past: [...current.past.slice(-29), previous.entry],
        future: [],
      }));
    }
    lastKnownRef.current = { key: nextKey, entry: nextEntry };
  }, []);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 450);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    persistMessages(messages);
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messages]);

  const displaySymbol = useMemo(
    () => normalizeSymbol(market.symbol) || "the chart",
    [market.symbol],
  );
  const marketLabel = market.symbol
    ? `${normalizeSymbol(market.symbol)} · ${formatTimeframeLabel(market.timeframe)}`
    : "Loading chart";

  const currentMarketKey = `${normalizeSymbol(market.symbol)}|${market.timeframe}`;

  const updateAssistant = useCallback(
    (id: string, updater: (message: ChatMessage) => ChatMessage) => {
      setMessages((current) => current.map((message) => (message.id === id ? updater(message) : message)));
    },
    [],
  );

  const setStep = useCallback(
    (id: string, index: number, status: StepStatus) => {
      updateAssistant(id, (message) => ({
        ...message,
        steps: message.steps?.map((step, stepIndex) =>
          stepIndex === index ? { ...step, status } : step,
        ),
      }));
    },
    [updateAssistant],
  );

  const failAssistant = useCallback(
    (id: string, error: unknown) => {
      const text = error instanceof Error ? error.message : String(error);
      updateAssistant(id, (message) => ({
        ...message,
        error: true,
        text,
        steps: message.steps?.map((step) =>
          step.status === "active" ? { ...step, status: "error" } : step,
        ),
      }));
    },
    [updateAssistant],
  );

  const pushMessage = useCallback(
    (message: ChatMessage) => {
      const controller = getChartAiController();
      const currentMarket = controller?.getMarket();
      const symbol = normalizeSymbol(currentMarket?.symbol || market.symbol);
      const tagged: ChatMessage =
        !message.symbol && symbol
          ? { ...message, symbol, timeframe: currentMarket?.timeframe || market.timeframe }
          : message;
      setMessages((current) => [...current, tagged].slice(-40));
    },
    [market.symbol, market.timeframe],
  );

  const undo = useCallback(() => {
    if (busy || history.past.length === 0) return;
    const controller = getChartAiController();
    if (!controller) return;
    const previous = history.past[history.past.length - 1];
    const current: HistoryEntry = {
      drawings: cloneDocument(controller.getDrawings()),
      indicators: controller.getIndicatorSpecs(),
    };
    suppressHistoryUntilRef.current = Date.now() + 900;
    if (!controller.restoreDrawings(previous.drawings)) {
      suppressHistoryUntilRef.current = 0;
      return;
    }
    controller.restoreIndicators(previous.indicators);
    setHistory({
      past: history.past.slice(0, -1),
      future: [current, ...history.future].slice(0, 30),
    });
    refresh();
  }, [busy, history.future, history.past, refresh]);

  const redo = useCallback(() => {
    if (busy || history.future.length === 0) return;
    const controller = getChartAiController();
    if (!controller) return;
    const next = history.future[0];
    const current: HistoryEntry = {
      drawings: cloneDocument(controller.getDrawings()),
      indicators: controller.getIndicatorSpecs(),
    };
    suppressHistoryUntilRef.current = Date.now() + 900;
    if (!controller.restoreDrawings(next.drawings)) {
      suppressHistoryUntilRef.current = 0;
      return;
    }
    controller.restoreIndicators(next.indicators);
    setHistory({
      past: [...history.past.slice(-29), current],
      future: history.future.slice(1),
    });
    refresh();
  }, [busy, history.future, history.past, refresh]);

  const readImageFile = useCallback((file: File) => {
    if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)) {
      setImageError("Use a PNG, JPEG, WebP or GIF chart screenshot.");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setImageError("Screenshot is too large (max 5 MB).");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        setImageError("Could not read that screenshot.");
        return;
      }
      setImageError(null);
      setAttachedImage({
        name: file.name || "chart-screenshot.png",
        dataUrl: reader.result,
      });
    };
    reader.onerror = () => setImageError("Could not read that screenshot.");
    reader.readAsDataURL(file);
  }, []);

  const captureChart = useCallback(() => {
    const controller = getChartAiController();
    if (!controller) {
      setImageError("The chart is still loading.");
      return;
    }
    const dataUrl = controller.captureScreenshot();
    if (!dataUrl) {
      setImageError("The chart screenshot is not ready yet.");
      return;
    }
    setImageError(null);
    setAttachedImage({ name: "Current chart.png", dataUrl });
  }, []);

  const runAiPrompt = useCallback(
    async (prompt: string, options: AiSendOptions = {}) => {
      if (busyRef.current) return;
      const controller = getChartAiController();
      const image = options.image ?? null;
      const mode =
        options.modeOverride ??
        (image
          ? "rebuild"
          : (() => {
              const existingCount = controller?.getDrawings().drawings?.length ?? 0;
              return existingCount > 0 && EDIT_PROMPT_RE.test(prompt) ? "edit" : "draw";
            })());
      const drawLabel =
        mode === "edit" ? "Edit drawings" : mode === "rebuild" ? "Rebuild drawings" : "Create drawings";
      const steps: ChatStep[] = [
        { label: "Read chart context", status: "pending" },
        { label: "Read chart candles", status: "pending" },
        { label: drawLabel, status: "pending" },
        { label: "Chart updated", status: "pending" },
      ];
      const assistantId = makeId();
      const abortController = new AbortController();
      abortRef.current = abortController;
      retryRef.current = { kind: "prompt", prompt, options };
      setFailedRequest(null);

      busyRef.current = true;
      setBusy(true);
      setTemplatesOpen(false);
      setSaveOpen(false);
      setConfirmDeleteId(null);
      pushMessage({
        id: makeId(),
        role: "user",
        text: options.displayText ?? prompt,
        imageName: image?.name,
      });
      pushMessage({ id: assistantId, role: "assistant", text: "", steps });

      if (!controller) {
        updateAssistant(assistantId, (message) => ({
          ...message,
          error: true,
          text: "The chart is still loading. Wait for the candles to appear, then try again.",
          steps: message.steps?.map((step, index) => ({
            ...step,
            status: index === 0 ? "error" : "pending",
          })),
        }));
        setFailedRequest(assistantId);
        if (abortRef.current === abortController) abortRef.current = null;
        busyRef.current = false;
        setBusy(false);
        return;
      }

      try {
        setStep(assistantId, 0, "active");
        const chartMarket = controller.getMarket();
        if (!chartMarket.symbol) throw new Error("The chart has no active market yet.");
        const visibleRange = controller.getVisibleRange();
        const existingDrawings = controller.getDrawings();
        const existingRows = (existingDrawings.drawings ?? []) as Array<Record<string, unknown>>;
        setStep(assistantId, 0, "done");

        setStep(assistantId, 1, "active");
        const bars = await loadAiChartBars(
          chartMarket.symbol,
          chartMarket.timeframe,
          visibleRange,
          300,
          abortController.signal,
        );
        setStep(assistantId, 1, "done");

        setStep(assistantId, 2, "active");
        const plan = await api.chartAiDraw(
          {
            symbol: normalizeSymbol(chartMarket.symbol) || chartMarket.symbol,
            timeframe: chartMarket.timeframe,
            prompt,
            bars,
            existing_drawings: existingRows,
            screenshot: image?.dataUrl ?? null,
            mode,
          },
          abortController.signal,
        );
        if (!plan.ok) throw new Error(plan.reply || "AI chart drawing failed.");
        const planToApply: ChartAiPlan = plan.drawings?.length
          ? { ...plan, drawings: optimizeDrawingLabels(plan.drawings, bars) }
          : plan;
        assertMarketUnchanged(controller, chartMarket);
        const applied = controller.applyPlan(planToApply);
        if (!applied.ok) throw new Error(applied.error || "Could not apply the drawing plan.");
        const changed =
          Boolean(planHasChanges(planToApply)) &&
          (applied.addedDrawings > 0 ||
            applied.addedIndicators > 0 ||
            Boolean(planToApply.clear) ||
            Boolean(planToApply.remove?.length));
        setStep(assistantId, 2, "done");

        const finalLabel = changed ? "Chart updated" : "No chart changes";
        updateAssistant(assistantId, (message) => ({
          ...message,
          text: planToApply.reply || (changed ? "Chart updated." : "No clear structure to draw in this range."),
          steps: message.steps?.map((step, index) =>
            index === 3 ? { ...step, label: finalLabel, status: "done" } : step,
          ),
        }));

        if (mode === "rebuild") {
          setLastSource(null);
        } else if (changed) {
          setLastSource({ prompt: options.trackPrompt === undefined ? prompt : (options.trackPrompt ?? undefined) });
        }
        setFailedRequest(null);
        setDraft((current) => (current.trim() === prompt ? "" : current));
        setAttachedImage((current) => (image && current?.dataUrl === image.dataUrl ? null : current));
        refresh();
      } catch (error) {
        if (isAbortError(error, abortController.signal)) {
          updateAssistant(assistantId, (message) => ({
            ...message,
            cancelled: true,
            text: "Request cancelled. The chart was not changed.",
            steps: message.steps?.map((step) =>
              step.status === "active" ? { ...step, status: "cancelled" } : step,
            ),
          }));
        } else {
          failAssistant(assistantId, friendlyError(error));
          setFailedRequest(assistantId);
        }
      } finally {
        if (abortRef.current === abortController) abortRef.current = null;
        busyRef.current = false;
        setBusy(false);
      }
    },
    [failAssistant, pushMessage, refresh, setStep, updateAssistant],
  );

  const sendMessage = useCallback(() => {
    const prompt = draft.trim();
    if (!prompt || busyRef.current) return;
    setImageError(null);
    void runAiPrompt(prompt, {
      image: attachedImage,
      displayText: prompt,
      trackPrompt: attachedImage ? null : prompt,
    });
  }, [attachedImage, draft, runAiPrompt]);

  const runRuleTemplate = useCallback(
    async (templateId: string, userText: string, trackSource = templateId) => {
      if (busyRef.current) return;
      const controller = getChartAiController();
      const assistantId = makeId();
      const abortController = new AbortController();
      abortRef.current = abortController;
      retryRef.current = { kind: "template", templateId, userText, trackSource };
      setFailedRequest(null);
      const info = DRAWING_TEMPLATES.find((template) => template.id === templateId);
      const buildLabel = info?.indicatorsOnly ? "Add indicators" : "Create drawings";
      const steps: ChatStep[] = [
        { label: "Read chart context", status: "pending" },
        { label: "Read chart candles", status: "pending" },
        { label: buildLabel, status: "pending" },
        { label: "Chart updated", status: "pending" },
      ];
      busyRef.current = true;
      setBusy(true);
      setTemplatesOpen(false);
      setSaveOpen(false);
      setConfirmDeleteId(null);
      pushMessage({ id: makeId(), role: "user", text: userText });
      pushMessage({ id: assistantId, role: "assistant", text: "", steps });

      if (!controller) {
        updateAssistant(assistantId, (message) => ({
          ...message,
          error: true,
          text: "The chart is still loading. Wait for the candles to appear, then try again.",
        }));
        setFailedRequest(assistantId);
        if (abortRef.current === abortController) abortRef.current = null;
        busyRef.current = false;
        setBusy(false);
        return;
      }

      try {
        setStep(assistantId, 0, "active");
        const chartMarket = controller.getMarket();
        if (!chartMarket.symbol) throw new Error("The chart has no active market yet.");
        const visibleRange = controller.getVisibleRange();
        setStep(assistantId, 0, "done");

        setStep(assistantId, 1, "active");
        const bars = await loadAiChartBars(
          chartMarket.symbol,
          chartMarket.timeframe,
          visibleRange,
          300,
          abortController.signal,
        );
        setStep(assistantId, 1, "done");

        setStep(assistantId, 2, "active");
        const plan: ChartAiPlan = buildTemplatePlan(templateId, bars);
        assertMarketUnchanged(controller, chartMarket);
        const applied = controller.applyPlan(plan);
        if (!applied.ok) throw new Error(applied.error || "Could not apply the template.");
        const changed = planHasChanges(plan);
        setStep(assistantId, 2, "done");

        const finalLabel =
          (plan.drawings?.length ?? 0) > 0 || (plan.indicators?.length ?? 0) > 0
            ? "Chart updated"
            : "No chart changes";
        updateAssistant(assistantId, (message) => ({
          ...message,
          text: plan.reply || "Chart updated.",
          steps: message.steps?.map((step, index) =>
            index === 3 ? { ...step, label: finalLabel, status: "done" } : step,
          ),
        }));
        if (changed) setLastSource({ sourceTemplateId: trackSource });
        setFailedRequest(null);
        refresh();
      } catch (error) {
        if (isAbortError(error, abortController.signal)) {
          updateAssistant(assistantId, (message) => ({
            ...message,
            cancelled: true,
            text: "Request cancelled. The chart was not changed.",
            steps: message.steps?.map((step) =>
              step.status === "active" ? { ...step, status: "cancelled" } : step,
            ),
          }));
        } else {
          failAssistant(assistantId, friendlyError(error));
          setFailedRequest(assistantId);
        }
      } finally {
        if (abortRef.current === abortController) abortRef.current = null;
        busyRef.current = false;
        setBusy(false);
      }
    },
    [failAssistant, pushMessage, refresh, setStep, updateAssistant],
  );

  const stopRequest = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const retryLastRequest = useCallback(() => {
    const target = retryRef.current;
    if (!target || busyRef.current) return;
    if (target.kind === "prompt") void runAiPrompt(target.prompt, target.options);
    else void runRuleTemplate(target.templateId, target.userText, target.trackSource);
  }, [runAiPrompt, runRuleTemplate]);

  const applyBuiltInTemplate = useCallback(
    (template: DrawingTemplateInfo) => {
      void runRuleTemplate(template.id, `Apply the ${template.name} template.`, template.id);
    },
    [runRuleTemplate],
  );

  const applySavedTemplate = useCallback(
    (template: SavedDrawingTemplate) => {
      if (busyRef.current) return;
      const controller = getChartAiController();
      if (!controller) return;
      const sameMarket =
        `${normalizeSymbol(template.symbol)}|${template.timeframe}` === currentMarketKey;
      setTemplatesOpen(false);
      setConfirmDeleteId(null);
      if (sameMarket) {
        if (!controller.restoreDrawings(template.drawings)) {
          pushMessage({
            id: makeId(),
            role: "assistant",
            text: `Could not restore "${template.name}" on this chart.`,
            error: true,
          });
          return;
        }
        controller.restoreIndicators(template.indicators ?? []);
        setLastSource({
          sourceTemplateId: template.sourceTemplateId,
          prompt: template.prompt,
        });
        pushMessage({
          id: makeId(),
          role: "assistant",
          text: `Restored "${template.name}" on ${marketLabel}. The drawings and indicators match the saved setup.`,
        });
        refresh();
        return;
      }
      if (template.sourceTemplateId) {
        void runRuleTemplate(
          template.sourceTemplateId,
          `Apply the saved "${template.name}" rules to ${marketLabel}.`,
          template.sourceTemplateId,
        );
        return;
      }
      if (template.prompt) {
        void runAiPrompt(`Apply these saved drawing rules to the live candles: ${template.prompt}`, {
          displayText: `Apply the saved "${template.name}" rules to ${marketLabel}.`,
          modeOverride: "draw",
          trackPrompt: template.prompt,
        });
        return;
      }
      pushMessage({
        id: makeId(),
        role: "assistant",
        text: `"${template.name}" is a hand-drawn snapshot for ${normalizeSymbol(template.symbol)} · ${formatTimeframeLabel(template.timeframe)}. It restores exactly on that market only; hand-drawn lines are not copied to other markets.`,
      });
    },
    [currentMarketKey, marketLabel, pushMessage, refresh, runAiPrompt, runRuleTemplate],
  );

  const deleteSavedTemplate = useCallback((id: string) => {
    setSavedTemplates((current) => {
      const next = current.filter((template) => template.id !== id);
      saveDrawingTemplates(next);
      return next;
    });
  }, []);

  const saveCurrentTemplate = useCallback(() => {
    const controller = getChartAiController();
    if (!controller) return;
    const name =
      saveName.trim() ||
      `${normalizeSymbol(market.symbol) || "Chart"} ${formatTimeframeLabel(market.timeframe)} setup`;
    const saved: SavedDrawingTemplate = {
      id: makeId(),
      name: name.slice(0, 60),
      savedAt: new Date().toISOString(),
      symbol: market.symbol,
      timeframe: market.timeframe,
      drawings: cloneDocument(controller.getDrawings()),
      indicators: controller.getIndicatorSpecs(),
      ...(lastSource?.sourceTemplateId ? { sourceTemplateId: lastSource.sourceTemplateId } : {}),
      ...(lastSource?.prompt ? { prompt: lastSource.prompt } : {}),
    };
    setSavedTemplates((current) => {
      const next = [saved, ...current].slice(0, 30);
      saveDrawingTemplates(next);
      return next;
    });
    setSaveOpen(false);
    setSaveName("");
    pushMessage({
      id: makeId(),
      role: "assistant",
      text: `Saved template "${saved.name}" for ${marketLabel}. Restore it on this market for an exact setup, or apply its rules on another market.`,
    });
  }, [lastSource, market.symbol, market.timeframe, marketLabel, pushMessage, saveName]);

  const clearChat = useCallback(() => {
    if (busyRef.current) return;
    setMessages([]);
  }, []);

  const handleDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    const file = event.dataTransfer.files?.[0];
    if (file) readImageFile(file);
  };

  const handlePaste = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const file = Array.from(event.clipboardData.files ?? []).find((item) =>
      item.type.startsWith("image/"),
    );
    if (file) {
      event.preventDefault();
      readImageFile(file);
    }
  };

  const canUndo = !busy && history.past.length > 0;
  const canRedo = !busy && history.future.length > 0;

  const liveStatus = useMemo(() => {
    if (busy) {
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        const active = messages[index].steps?.find((step) => step.status === "active");
        if (active) return `Working on the chart: ${active.label}`;
      }
      return "Working on the chart";
    }
    const last = messages[messages.length - 1];
    if (!last) return "";
    if (last.cancelled) return "Request cancelled. The chart was not changed.";
    if (last.error) return `Request failed: ${last.text.slice(0, 180)}`;
    return last.role === "assistant" ? last.text.slice(0, 240) : "";
  }, [busy, messages]);

  const handlePanelKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, [contenteditable='true']")) return;
    const key = event.key.toLowerCase();
    if (key === "z") {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    } else if (key === "y") {
      event.preventDefault();
      redo();
    }
  };

  useEffect(() => {
    if (!templatesOpen) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setTemplatesOpen(false);
        setConfirmDeleteId(null);
        templatesButtonRef.current?.focus();
      }
    };
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (templatesPanelRef.current?.contains(target)) return;
      if (templatesButtonRef.current?.contains(target)) return;
      setTemplatesOpen(false);
      setConfirmDeleteId(null);
    };
    templatesPanelRef.current?.focus({ preventScroll: true });
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [templatesOpen]);

  useEffect(() => {
    if (templatesOpen) return;
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [templatesOpen]);

  return (
    <aside
      className="relative flex h-full min-h-0 flex-col bg-[#0B0B0D] text-[#F5F5F7]"
      aria-label="AI Copilot"
      onKeyDown={handlePanelKeyDown}
      onDragOver={(event) => {
        event.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDragOver(false);
      }}
      onDrop={handleDrop}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#232329] px-3 py-2">
        <div className="flex items-center gap-1.5">
          <span className="flex h-6 w-6 items-center justify-center rounded-md border border-[#38BDF8]/35 bg-[#38BDF8]/10 text-[#38BDF8]">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <span className="text-[12px] font-semibold text-[#E5E5EA]">Chat Mode</span>
        </div>
        <div className="flex items-center gap-2 text-[11px] text-[#A1A1AA]">
          <span className="max-w-[140px] truncate rounded border border-[#232329] bg-[#141418] px-1.5 py-0.5 font-mono text-[11px] text-[#D7D7DE]">
            {marketLabel}
          </span>
          <span className="whitespace-nowrap" title="Current drawings on the active chart">
            {drawingCount} drawing{drawingCount === 1 ? "" : "s"}
          </span>
        </div>
      </div>

      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveStatus}
      </p>

      {dragOver && (
        <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-lg border border-dashed border-[#38BDF8] bg-[#0B0B0D]/90 text-[12px] font-semibold text-[#38BDF8]">
          Drop a chart screenshot to rebuild it on live candles
        </div>
      )}

      {!templatesOpen && (
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3"
      >
        {messages.length === 0 && (
          <div className="space-y-3">
            <div className="rounded-lg border border-[#232329] bg-[#111114] p-3">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[#F5F5F7]">
                <Sparkles className="h-4 w-4 text-[#38BDF8]" aria-hidden="true" />
                Draw on the live chart
              </div>
              <p className="mt-1.5 text-[13px] leading-[1.55] text-[#A1A1AA]">
                Ask in plain language. Kova AI marks structure, zones, levels and indicators on the
                visible candles — and never places an order.
              </p>
            </div>
            <div className="space-y-2">
              <p className="px-0.5 text-[12px] font-semibold text-[#A1A1AA]">Try asking</p>
              {SUGGESTIONS.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (busyRef.current) return;
                    void runAiPrompt(suggestion, { displayText: suggestion, trackPrompt: suggestion });
                  }}
                  className="block w-full rounded-md border border-[#232329] bg-[#0B0B0D] px-3 py-2.5 text-left text-[13px] leading-[1.45] text-[#D7D7DE] transition-colors hover:border-[#38BDF8]/45 hover:bg-[#38BDF8]/5 hover:text-[#F5F5F7] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((message) => (
          <div
            key={message.id}
            className={cn(
              "flex flex-col gap-1.5",
              message.role === "user" ? "items-end" : "items-start",
            )}
          >
            {message.symbol && (
              <span className="px-0.5 font-mono text-[11px] leading-4 text-[#9A9AA3]">
                {normalizeSymbol(message.symbol)}
                {message.timeframe ? ` · ${formatTimeframeLabel(message.timeframe)}` : ""}
              </span>
            )}
            <div
              className={cn(
                "max-w-[94%] rounded-lg border px-3 py-2 text-[13px] leading-[1.55]",
                message.role === "user"
                  ? "border-[#E50914]/35 bg-[#E50914]/10 text-[#F5F5F7]"
                  : message.error
                    ? "border-[#E50914]/45 bg-[#1A0E10] text-[#FCA5A5]"
                    : "border-[#232329] bg-[#111114] text-[#D7D7DE]",
              )}
            >
              {message.imageName && (
                <div className="mb-1.5 flex items-center gap-1.5 rounded border border-[#232329] bg-[#0B0B0D] px-2 py-1 text-[12px] text-[#A1A1AA]">
                  <ImageIcon className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
                  <span className="max-w-[200px] truncate">{message.imageName}</span>
                </div>
              )}
              {message.steps && message.steps.length > 0 && (
                <ol className="mb-2 space-y-1.5 rounded-md border border-[#232329]/80 bg-[#0B0B0D]/70 p-2">
                  {message.steps.map((step, index) => (
                    <StepRow key={`${message.id}-${step.label}-${index}`} step={step} index={index} />
                  ))}
                </ol>
              )}
              {message.text ? (
                <div className="whitespace-pre-wrap break-words">{message.text}</div>
              ) : message.role === "assistant" && message.steps?.some((step) => step.status === "active") ? (
                <div className="flex items-center gap-1.5 text-[12px] text-[#A1A1AA]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  Working on the chart…
                </div>
              ) : null}
              {message.role === "assistant" &&
                message.error &&
                failedRequest === message.id &&
                !busy &&
                retryRef.current && (
                  <button
                    type="button"
                    onClick={retryLastRequest}
                    className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-md border border-[#E50914]/45 bg-[#141418] px-3 text-[12px] font-semibold text-[#F5F5F7] transition-colors hover:bg-[#1A1A20]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Retry
                  </button>
                )}
            </div>
          </div>
        ))}
      </div>
      )}

      {templatesOpen && (
        <div
          id="kova-ai-templates"
          ref={templatesPanelRef}
          tabIndex={-1}
          role="region"
          aria-label="Drawing templates"
          className="min-h-0 flex-1 overflow-y-auto bg-[#0D0D10] p-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <div className="mb-2 flex items-center justify-between gap-2 px-1">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="text-[12px] font-semibold text-[#C9C9D1]">Drawing templates</span>
              <span className="truncate text-[11px] text-[#9A9AA3]">
                {DRAWING_TEMPLATES.length} built-in
                {savedTemplates.length > 0 ? ` · ${savedTemplates.length} saved` : ""}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setTemplatesOpen(false);
                setConfirmDeleteId(null);
              }}
              className="inline-flex h-8 w-8 items-center justify-center rounded text-[#A1A1AA] hover:bg-[#1A1A20] hover:text-[#F5F5F7]"
              aria-label="Close drawing templates"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <div className="space-y-1">
            {DRAWING_TEMPLATES.map((template) => (
              <button
                key={template.id}
                type="button"
                disabled={busy}
                onClick={() => applyBuiltInTemplate(template)}
                className="block w-full rounded-md border border-transparent px-2 py-2 text-left transition-colors hover:border-[#232329] hover:bg-[#141418] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="block text-[13px] font-semibold text-[#E5E5EA]">
                  {template.name}
                </span>
                <span className="mt-0.5 block text-[12px] leading-[1.45] text-[#9A9AA3]">
                  {template.description}
                </span>
              </button>
            ))}
          </div>
          {savedTemplates.length > 0 && (
            <div className="mt-2 border-t border-[#232329] pt-2">
              <p className="mb-1 px-1 text-[12px] font-semibold text-[#C9C9D1]">Saved setups</p>
              <div className="space-y-1">
                {savedTemplates.map((template) => {
                  const sameMarket =
                    `${normalizeSymbol(template.symbol)}|${template.timeframe}` === currentMarketKey;
                  const confirming = confirmDeleteId === template.id;
                  return (
                    <div
                      key={template.id}
                      className={cn(
                        "flex items-center gap-1 rounded-md border bg-[#111114] px-1.5 py-1.5",
                        confirming ? "border-[#E50914]/45" : "border-[#232329]",
                      )}
                    >
                      {confirming ? (
                        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-1.5 px-0.5">
                          <span className="text-[12px] font-medium text-[#F5F5F7]">
                            Delete this saved setup?
                          </span>
                          <span className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                deleteSavedTemplate(template.id);
                                setConfirmDeleteId(null);
                              }}
                              className="inline-flex h-7 items-center rounded-md border border-[#E50914]/60 bg-[#E50914]/15 px-2.5 text-[12px] font-semibold text-[#FCA5A5] hover:bg-[#E50914]/25"
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="inline-flex h-7 items-center rounded-md border border-[#232329] bg-[#141418] px-2.5 text-[12px] text-[#D7D7DE] hover:text-[#F5F5F7]"
                            >
                              Keep
                            </button>
                          </span>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => applySavedTemplate(template)}
                            className="min-w-0 flex-1 text-left disabled:cursor-not-allowed disabled:opacity-50"
                            title={
                              sameMarket
                                ? "Restore this exact setup on this market"
                                : template.sourceTemplateId || template.prompt
                                  ? "Apply these drawing rules to the current market"
                                  : "Hand-drawn snapshot: same market only"
                            }
                          >
                            <span className="block truncate text-[12.5px] font-semibold text-[#E5E5EA]">
                              {template.name}
                            </span>
                            <span className="mt-0.5 block truncate text-[12px] text-[#9A9AA3]">
                              {normalizeSymbol(template.symbol)} · {formatTimeframeLabel(template.timeframe)} ·{" "}
                              {sameMarket
                                ? "Restore"
                                : template.sourceTemplateId || template.prompt
                                  ? "Apply rules"
                                  : "Same market only"}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(template.id)}
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded text-[#9A9AA3] hover:bg-[#E50914]/15 hover:text-[#FCA5A5]"
                            aria-label={`Delete saved template ${template.name}`}
                            title="Delete saved template"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {saveOpen && (
        <div className="flex shrink-0 items-center gap-1.5 border-t border-[#232329] bg-[#0D0D10] px-2 py-2">
          <input
            autoFocus
            value={saveName}
            onChange={(event) => setSaveName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                saveCurrentTemplate();
              } else if (event.key === "Escape") {
                setSaveOpen(false);
              }
            }}
            maxLength={60}
            placeholder={`${normalizeSymbol(market.symbol) || "Chart"} ${formatTimeframeLabel(market.timeframe)} setup`}
            aria-label="Saved template name"
            className="min-w-0 flex-1 rounded-md border border-[#232329] bg-[#141418] px-2 py-2 text-[12.5px] text-[#F5F5F7] placeholder:text-[#8E8E95] focus:border-[#38BDF8]"
          />
          <button
            type="button"
            onClick={saveCurrentTemplate}
            className="inline-flex h-8 items-center rounded-md border border-[#38BDF8]/45 bg-[#38BDF8]/15 px-3 text-[12px] font-semibold text-[#7DD3FC] hover:bg-[#38BDF8]/25"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => setSaveOpen(false)}
            className="inline-flex h-8 items-center rounded-md border border-[#232329] bg-[#141418] px-2.5 text-[12px] text-[#D7D7DE] hover:text-[#F5F5F7]"
          >
            Cancel
          </button>
        </div>
      )}

      <div className="flex shrink-0 items-center gap-1 border-t border-[#232329] bg-[#0B0B0D] px-2 py-2">
        <button
          ref={templatesButtonRef}
          type="button"
          disabled={busy}
          onClick={() => {
            setSaveOpen(false);
            setConfirmDeleteId(null);
            setTemplatesOpen((value) => !value);
          }}
          aria-expanded={templatesOpen}
          aria-controls="kova-ai-templates"
          className={cn(
            "inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-[12px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50",
            templatesOpen
              ? "border-[#38BDF8]/50 bg-[#38BDF8]/12 text-[#7DD3FC]"
              : "border-[#232329] bg-[#141418] text-[#D7D7DE] hover:border-[#38BDF8]/35 hover:text-[#F5F5F7]",
          )}
          title="Drawing templates"
        >
          <Bookmark className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Drawing templates</span>
          <ChevronDown
            className={cn("h-3.5 w-3.5 transition-transform", templatesOpen && "rotate-180")}
            aria-hidden="true"
          />
        </button>
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            disabled={!canUndo}
            onClick={undo}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#C9C9D1] transition-colors hover:bg-[#141418] hover:text-[#F5F5F7] disabled:cursor-not-allowed disabled:text-[#4A4A52] disabled:hover:bg-transparent"
            aria-label="Undo chart drawing change"
            aria-keyshortcuts="Control+Z Meta+Z"
            title="Undo drawing or indicator change (Ctrl/Cmd+Z)"
          >
            <Undo2 className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={!canRedo}
            onClick={redo}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#C9C9D1] transition-colors hover:bg-[#141418] hover:text-[#F5F5F7] disabled:cursor-not-allowed disabled:text-[#4A4A52] disabled:hover:bg-transparent"
            aria-label="Redo chart drawing change"
            aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y"
            title="Redo drawing or indicator change (Ctrl/Cmd+Shift+Z)"
          >
            <Redo2 className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setTemplatesOpen(false);
              setConfirmDeleteId(null);
              setSaveName("");
              setSaveOpen((value) => !value);
            }}
            className={cn(
              "inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors hover:bg-[#141418] hover:text-[#F5F5F7] disabled:cursor-not-allowed disabled:opacity-50",
              saveOpen ? "text-[#38BDF8]" : "text-[#C9C9D1]",
            )}
            aria-label="Save current drawing setup as template"
            aria-expanded={saveOpen}
            title="Save current drawing setup"
          >
            <Save className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="shrink-0 border-t border-[#232329] bg-[#0D0D10] p-2">
        {(attachedImage || imageError) && (
          <div className="mb-1.5 space-y-1">
            {attachedImage && (
              <div className="flex items-center gap-2 rounded-md border border-[#38BDF8]/35 bg-[#38BDF8]/10 px-2 py-1.5">
                <img
                  src={attachedImage.dataUrl}
                  alt="Attached chart screenshot preview"
                  className="h-9 w-12 shrink-0 rounded border border-[#232329] object-cover"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12px] font-semibold text-[#E5E5EA]">
                    {attachedImage.name}
                  </p>
                  <p className="text-[12px] leading-4 text-[#C9C9D1]">
                    Screenshot attached — AI will redraw it on live candles
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setAttachedImage(null)}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-[#C9C9D1] hover:bg-[#E50914]/15 hover:text-[#FCA5A5]"
                  aria-label="Remove attached screenshot"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}
            {imageError && <p className="text-[12px] leading-4 text-[#FCA5A5]">{imageError}</p>}
          </div>
        )}

        <div className="rounded-lg border border-[#232329] bg-[#141418] p-1.5 focus-within:border-[#38BDF8]/55">
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onPaste={handlePaste}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                sendMessage();
              }
            }}
            rows={2}
            maxLength={2500}
            placeholder={`Ask about ${displaySymbol}…`}
            aria-label={`Ask about ${displaySymbol}`}
            className="block max-h-32 min-h-[46px] w-full resize-none bg-transparent px-1.5 py-1 text-[13px] leading-[1.5] text-[#F5F5F7] placeholder:text-[#8E8E95]"
          />
          <div className="mt-1 flex items-center gap-0.5">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) readImageFile(file);
                event.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#A1A1AA] transition-colors hover:bg-[#1A1A20] hover:text-[#F5F5F7]"
              aria-label="Attach chart screenshot"
              title="Attach screenshot (or drop/paste one)"
            >
              <ImageIcon className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={captureChart}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#A1A1AA] transition-colors hover:bg-[#1A1A20] hover:text-[#F5F5F7]"
              aria-label="Capture current chart screenshot"
              title="Capture current chart screenshot"
            >
              <Camera className="h-4 w-4" aria-hidden="true" />
            </button>
            {messages.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={clearChat}
                className="inline-flex h-8 items-center rounded-md px-2 text-[12px] font-medium text-[#A1A1AA] transition-colors hover:bg-[#1A1A20] hover:text-[#F5F5F7] disabled:cursor-not-allowed disabled:opacity-50"
                title="Clear chat messages (chart drawings stay and can still be undone)"
              >
                Clear chat
              </button>
            )}
            {busy ? (
              <button
                type="button"
                onClick={stopRequest}
                className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-md border border-[#E50914]/60 bg-[#E50914]/15 px-3 text-[12px] font-semibold text-[#FCA5A5] transition-colors hover:bg-[#E50914]/25"
                aria-label="Stop request"
                title="Stop the running request"
              >
                <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                Stop
              </button>
            ) : (
              <button
                type="button"
                disabled={!draft.trim()}
                onClick={sendMessage}
                className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-md border border-[#38BDF8] bg-[#38BDF8] px-3 text-[12px] font-semibold text-black transition-colors hover:bg-[#7DD3FC] disabled:cursor-not-allowed disabled:border-[#232329] disabled:bg-[#141418] disabled:text-[#5E5E66]"
                aria-label="Send message"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                Send
              </button>
            )}
          </div>
        </div>
                <div className="mt-2 flex flex-col gap-0.5 px-0.5">
          <p className="text-[12px] leading-[1.45] text-[#C9C9D1]">
            Drawings only. AI never places orders.
          </p>
          <p className="text-[12px] leading-[1.45] text-[#9A9AA3]">
            Verify levels before trading.
          </p>
        </div>
      </div>
    </aside>
  );
}

/**
 * Mount the React AI Copilot inside Vela's shared side-panel dock.
 */
export function mountChartAiPanel(
  body: HTMLElement,
  header: SidePanelHeader,
): { destroy: () => void } {
  const host = document.createElement("div");
  host.className = "kova-ai-host h-full min-h-0";
  body.replaceChildren(host);
  const root = createRoot(host);
  void header;
  root.render(<ChartAiPanel />);
  return {
    destroy: () => {
      queueMicrotask(() => root.unmount());
    },
  };
}

export default ChartAiPanel;
