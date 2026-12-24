import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import CodeMirror from "@uiw/react-codemirror";
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import {
  Copy,
  Loader2,
  Maximize2,
  Minimize2,
  Play,
  Plus,
  RotateCcw,
  Save,
  Square,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { runPineScript } from "@/lib/velaKova";
import { subscribePineLogs, type PineLogEntry } from "@/lib/kovaPineLogs";
import { notifyPineScriptsChanged } from "@/lib/kovaPineScripts";
import type {
  VelaRunOptions,
  VelaRunResult,
} from "@/components/charts/VelaPineChart";

type PinePreset = { id: string; name: string; code: string };

const PRESETS: PinePreset[] = [
  {
    id: "ema-cross",
    name: "EMA 9/21 Cross",
    code: `//@version=6
indicator("EMA 9/21 Cross", overlay=true)
fast = ta.ema(close, 9)
slow = ta.ema(close, 21)
plot(fast, color=color.blue, linewidth=2, title="EMA 9")
plot(slow, color=color.red, linewidth=2, title="EMA 21")`,
  },
  {
    id: "rsi-obos",
    name: "RSI 14 + Divergence / OB-OS",
    code: `//@version=6
indicator("RSI 14 + OB/OS", overlay=false)
rsi = ta.rsi(close, 14)
plot(rsi, "RSI 14", color=color.blue, linewidth=2)
ob = hline(70, "Overbought", color=color.red, linestyle=hline.style_dashed)
os = hline(30, "Oversold", color=color.green, linestyle=hline.style_dashed)
fill(ob, os, color=color.new(color.blue, 92), title="OB/OS Zone")
plotshape(ta.crossover(rsi, 70), title="Overbought", style=shape.triangledown, location=location.top, color=color.red, size=size.tiny)
plotshape(ta.crossunder(rsi, 30), title="Oversold", style=shape.triangleup, location=location.bottom, color=color.green, size=size.tiny)
plot(50, "Midline", color=color.gray, linewidth=1)`,
  },
  {
    id: "ema-strategy",
    name: "EMA Crossover Strategy",
    code: `//@version=6
strategy("EMA Crossover Strategy", overlay=true, initial_capital=10000, default_qty_type=strategy.percent_of_equity, default_qty_value=10, commission_type=strategy.commission.percent, commission_value=0.05)
fast = ta.ema(close, 9)
slow = ta.ema(close, 21)
plot(fast, "EMA 9", color=color.blue, linewidth=2)
plot(slow, "EMA 21", color=color.orange, linewidth=2)
if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("Long", comment="Exit")`,
  },
  {
    id: "mtf-trend",
    name: "Multi-Timeframe Trend",
    code: `//@version=6
indicator("Multi-Timeframe Trend", overlay=true)
htfClose = request.security(syminfo.tickerid, "240", close)
htfEma = request.security(syminfo.tickerid, "240", ta.ema(close, 50))
plot(htfEma, "HTF EMA 50 (4H)", color=color.orange, linewidth=2)
trendUp = htfClose > htfEma
bgcolor(trendUp ? color.new(color.green, 92) : color.new(color.red, 92))`,
  },
];

const NEW_SCRIPT_CODE = `//@version=6
indicator("My Script", overlay=true)
plot(ta.ema(close, 20), "EMA 20", color=color.blue, linewidth=2)`;

type CustomScript = { id: string; name: string; code: string; updatedAt: number };

type SavedState = {
  /** User-created scripts listed under "My Scripts". */
  scripts: CustomScript[];
};

const SAVED_KEY = "kova_pine_scripts_v2";
const LEGACY_KEY = "kova_pine_scripts_v1";
const PRESET_IDS = new Set(PRESETS.map((preset) => preset.id));

const pineLanguage = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match("//")) {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return "string";
    if (stream.match(/^(?:ta|math|str|color|input|request|array|matrix|map|strategy|syminfo|barstate|timeframe|log)\.?[A-Za-z_]\w*/)) {
      return "builtin";
    }
    if (
      stream.match(
        /^(?:indicator|strategy|library|plot|plotshape|plotchar|plotcandle|plotbar|hline|fill|bgcolor|barcolor|alertcondition|alert|label|line|box|table)\b/,
      )
    ) {
      return "builtin";
    }
    if (
      stream.match(
        /^(?:if|else|for|while|switch|var|varip|and|or|not|true|false|na|import|export|series|simple|const|int|float|bool|string)\b/,
      )
    ) {
      return "keyword";
    }
    if (
      stream.match(
        /^(?:open|high|low|close|volume|time|timenow|bar_index|hl2|hlc3|ohlc4|hlcc4)\b/,
      )
    ) {
      return "atom";
    }
    if (stream.match(/^(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)/)) return "number";
    stream.next();
    return "variable";
  },
});

const pineHighlight = HighlightStyle.define([
  { tag: t.comment, color: "#6B7280", fontStyle: "italic" },
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword], color: "#E50914", fontWeight: "600" },
  { tag: t.string, color: "#22C55E" },
  { tag: [t.number, t.integer, t.float], color: "#F59E0B" },
  { tag: [t.standard(t.variableName), t.special(t.variableName), t.definition(t.variableName)], color: "#38BDF8" },
  { tag: [t.atom, t.bool, t.null], color: "#C084FC" },
  { tag: t.variableName, color: "#F5F5F7" },
  { tag: [t.operator, t.punctuation, t.separator], color: "#8E8E95" },
]);

const editorTheme = EditorView.theme(
  {
    "&": {
      backgroundColor: "#0D0D10",
      color: "#F5F5F7",
      fontSize: "12px",
      height: "100%",
    },
    ".cm-content": {
      fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
      caretColor: "#38BDF8",
      padding: "8px 0",
    },
    ".cm-scroller": {
      overflow: "auto",
      fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
    },
    ".cm-gutters": {
      backgroundColor: "#0B0B0D",
      color: "#5E5E66",
      borderRight: "1px solid #232329",
    },
    ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px 0 10px" },
    ".cm-activeLine": { backgroundColor: "rgba(255, 255, 255, 0.035)" },
    ".cm-activeLineGutter": { backgroundColor: "rgba(56, 189, 248, 0.08)", color: "#8E8E95" },
    ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
      backgroundColor: "rgba(56, 189, 248, 0.22)",
    },
    ".cm-cursor": { borderLeftColor: "#38BDF8" },
    "&.cm-focused": { outline: "none" },
  },
  { dark: true },
);

function presetName(id: string): string {
  return PRESETS.find((preset) => preset.id === id)?.name ?? id;
}

function declarationTitle(code: string): string {
  const match = code.match(/(?:indicator|strategy)\s*\(\s*(?:title\s*=\s*)?"([^"]+)"/);
  return match?.[1]?.trim() ?? "";
}

/** Apply the saved script name as the Pine declaration title so the chart legend matches. */
function withDeclarationTitle(source: string, name: string): string {
  const safe = name.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return source.replace(
    /^(\s*(?:indicator|strategy)\s*\(\s*(?:title\s*=\s*)?")[^"]*(")/m,
    (_match, head: string, tail: string) => `${head}${safe}${tail}`,
  );
}

function readSaved(): SavedState {
  try {
    const raw = window.localStorage.getItem(SAVED_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as { overrides?: unknown; scripts?: unknown };
        const scripts: CustomScript[] = [];
        if (Array.isArray(record.scripts)) {
          for (const item of record.scripts) {
            if (!item || typeof item !== "object") continue;
            const row = item as Record<string, unknown>;
            if (typeof row.id !== "string" || typeof row.code !== "string") continue;
            scripts.push({
              id: row.id,
              name: typeof row.name === "string" && row.name.trim() ? row.name : "My Script",
              code: row.code,
              updatedAt: typeof row.updatedAt === "number" ? row.updatedAt : Date.now(),
            });
          }
        }
        // Older builds saved edited built-ins as overrides. Move them into
        // My Scripts so nothing saved is hidden behind a built-in preset.
        let hadOverrides = false;
        if (record.overrides && typeof record.overrides === "object" && !Array.isArray(record.overrides)) {
          for (const [key, value] of Object.entries(record.overrides as Record<string, unknown>)) {
            if (typeof value !== "string") continue;
            hadOverrides = true;
            const id = `saved-${key}`;
            if (scripts.some((script) => script.id === id)) continue;
            scripts.push({
              id,
              name: declarationTitle(value) || `${presetName(key)} (saved)`,
              code: value,
              updatedAt: Date.now(),
            });
          }
        }
        const state: SavedState = { scripts };
        if (hadOverrides) writeSaved(state);
        return state;
      }
    }
    // Migrate the v1 map: every saved entry becomes a My Scripts entry.
    const legacy = window.localStorage.getItem(LEGACY_KEY);
    if (legacy) {
      const parsed: unknown = JSON.parse(legacy);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const state: SavedState = { scripts: [] };
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof value !== "string") continue;
          state.scripts.push({
            id: PRESET_IDS.has(key) ? `saved-${key}` : key,
            name: declarationTitle(value) || (PRESET_IDS.has(key) ? `${presetName(key)} (saved)` : key),
            code: value,
            updatedAt: Date.now(),
          });
        }
        writeSaved(state);
        return state;
      }
    }
  } catch {
    /* ignore corrupt storage */
  }
  return { scripts: [] };
}

function writeSaved(state: SavedState): void {
  try {
    window.localStorage.setItem(SAVED_KEY, JSON.stringify(state));
    notifyPineScriptsChanged();
  } catch {
    /* storage blocked */
  }
}

type LogEntry = {
  id: string;
  time: string;
  kind: "run" | "error" | "info" | "warning";
  text: string;
  line?: number;
  column?: number;
};

function makeLogId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    /* fall through */
  }
  return `log-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function toLogEntry(entry: PineLogEntry): LogEntry {
  return {
    id: entry.id,
    time: formatClock(entry.time),
    kind: entry.level,
    text: entry.text,
    line: entry.line,
    column: entry.column,
  };
}

export function PineEditorPanel({
  onRun,
  onClose,
}: {
  onRun: (source: string, options?: VelaRunOptions) => Promise<VelaRunResult | undefined>;
  onClose: () => void;
}) {
  const [saved, setSaved] = useState<SavedState>(readSaved);
  const [activeId, setActiveId] = useState(PRESETS[0].id);
  const builtin = PRESETS.find((preset) => preset.id === activeId);
  const custom = saved.scripts.find((script) => script.id === activeId);
  const activeName = builtin?.name ?? custom?.name ?? PRESETS[0].name;
  const [code, setCode] = useState(PRESETS[0].code);
  const [running, setRunning] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [logsOpen, setLogsOpen] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const addLog = useCallback(
    (
      kind: LogEntry["kind"],
      text: string,
      location: { line?: number; column?: number } = {},
    ) => {
      setLogs((current) => [
        ...current,
        {
          id: makeLogId(),
          time: formatClock(Date.now()),
          kind,
          text,
          ...(location.line != null ? { line: location.line } : {}),
          ...(location.column != null ? { column: location.column } : {}),
        },
      ].slice(-300));
    },
    [],
  );

  // Worker `log.info/warning/error` lines arrive over the shared log channel.
  useEffect(
    () =>
      subscribePineLogs((entry) => {
        setLogs((current) => [...current, toLogEntry(entry)].slice(-300));
        if (entry.level === "error") setLogsOpen(true);
      }),
    [],
  );

  useEffect(
    () => () => {
      abortRef.current?.abort();
      abortRef.current = null;
    },
    [],
  );

  const selectScript = (id: string) => {
    setSaveOpen(false);
    const preset = PRESETS.find((item) => item.id === id);
    if (preset) {
      setActiveId(preset.id);
      setCode(preset.code);
      return;
    }
    const mine = saved.scripts.find((item) => item.id === id);
    if (mine) {
      setActiveId(mine.id);
      setCode(mine.code);
    }
  };

  const newScript = () => {
    setSaveOpen(false);
    const used = new Set(saved.scripts.map((script) => script.name));
    let name = "Untitled script";
    if (used.has(name)) {
      let index = 2;
      while (used.has(`Untitled script ${index}`)) index += 1;
      name = `Untitled script ${index}`;
    }
    const script: CustomScript = {
      id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      code: NEW_SCRIPT_CODE,
      updatedAt: Date.now(),
    };
    const next: SavedState = { scripts: [...saved.scripts, script] };
    setSaved(next);
    writeSaved(next);
    setActiveId(script.id);
    setCode(script.code);
    addLog("info", "Created a new script. Use Save to name it in My Scripts.");
  };

  const run = async () => {
    if (running) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    addLog("info", `Running ${activeName} on the active chart…`);
    try {
      const sourceToRun = custom ? withDeclarationTitle(code, activeName) : code;
      const result = await onRun(sourceToRun, { signal: controller.signal });
      if (!result) {
        addLog("error", "The chart is still loading.");
        setLogsOpen(true);
      } else if (result.ok) {
        addLog("run", "Script ran on the active chart.");
        if (result.summary) {
          const summary = result.summary;
          const parts = [
            `${summary.kind === "strategy" ? "Strategy" : "Indicator"} “${summary.title}”`,
            `${summary.plots} plot${summary.plots === 1 ? "" : "s"}`,
            summary.trades > 0 ? `${summary.trades} trade${summary.trades === 1 ? "" : "s"}` : "",
            summary.overlay ? "price pane" : "sub-pane",
            `${summary.variables} vars`,
          ].filter(Boolean);
          addLog("run", parts.join(" · "));
        }
        for (const warning of result.warnings ?? []) {
          addLog("warning", warning.message, {
            line: warning.line,
            column: warning.column,
          });
        }
      } else {
        const diagnostics =
          result.diagnostics && result.diagnostics.length > 0
            ? result.diagnostics
            : [{ severity: "error" as const, message: result.error }];
        for (const diagnostic of diagnostics) {
          addLog(
            diagnostic.severity === "warning" ? "warning" : "error",
            diagnostic.message,
            { line: diagnostic.line, column: diagnostic.column },
          );
        }
        setLogsOpen(true);
      }
    } catch (error) {
      addLog("error", error instanceof Error ? error.message : String(error));
      setLogsOpen(true);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setRunning(false);
    }
  };

  const cancel = () => {
    abortRef.current?.abort();
  };

  const copy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      } else {
        const area = document.createElement("textarea");
        area.value = code;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        area.remove();
      }
      addLog("info", "Copied script to clipboard.");
    } catch {
      addLog("error", "Could not copy the script.");
    }
  };

  const openSaveDialog = () => {
    let suggested = custom?.name ?? `${builtin?.name ?? "Script"} copy`;
    if (!custom || custom.name.toLowerCase().startsWith("untitled")) {
      const declared = declarationTitle(code);
      if (declared) suggested = declared;
    }
    setSaveName(suggested);
    setSaveOpen(true);
  };

  const confirmSave = () => {
    const name = saveName.trim();
    if (!name) return;
    const savedCode = withDeclarationTitle(code, name);
    if (custom) {
      const next: SavedState = {
        scripts: saved.scripts.map((script) =>
          script.id === custom.id
            ? { ...script, name, code: savedCode, updatedAt: Date.now() }
            : script,
        ),
      };
      setSaved(next);
      setCode(savedCode);
      writeSaved(next);
      addLog("info", `Saved “${name}” to My Scripts.`);
    } else {
      const script: CustomScript = {
        id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        name,
        code: savedCode,
        updatedAt: Date.now(),
      };
      const next: SavedState = { scripts: [...saved.scripts, script] };
      setSaved(next);
      setCode(savedCode);
      writeSaved(next);
      setActiveId(script.id);
      addLog("info", `Saved “${name}” to My Scripts.`);
    }
    setSaveOpen(false);
  };

  const reset = () => {
    if (builtin) {
      setCode(builtin.code);
      addLog("info", `Reset “${builtin.name}” to the default script.`);
      return;
    }
    if (custom) {
      setCode(custom.code);
      addLog("info", `Reset “${custom.name}” to its saved version.`);
    }
  };

  return (
    <aside
      aria-label="Pine Script editor"
      className={cn(
        "kova-pine-root relative flex h-full min-h-0 w-full min-w-0 flex-col bg-[#0B0B0D] text-[#F5F5F7]",
        maximized && "fixed inset-0 z-50 h-screen w-screen",
      )}
    >
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 border-b border-[#232329] bg-[#0B0B0D] px-2 py-1.5">
        <select
          value={activeId}
          onChange={(event) => selectScript(event.target.value)}
          aria-label="Pine script"
          className="h-7 min-w-[150px] flex-1 basis-[150px] rounded-md border border-[#232329] bg-[#141418] px-2 text-[11px] font-semibold text-[#F5F5F7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-[#38BDF8]"
        >
          <optgroup label="Built-in presets">
            {PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.name}
              </option>
            ))}
          </optgroup>
          {saved.scripts.length > 0 && (
            <optgroup label="My Scripts">
              {saved.scripts.map((script) => (
                <option key={script.id} value={script.id}>
                  {script.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>

        <button
          type="button"
          onClick={newScript}
          title="New custom script"
          aria-label="New script"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[#232329] bg-[#141418] text-[#8E8E95] transition-colors hover:border-[#38BDF8] hover:text-[#38BDF8]"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={() => void run()}
          disabled={running}
          title="Run script on the active chart"
          aria-label="Run script"
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-[#38BDF8] px-2.5 text-[11px] font-semibold text-black transition-colors hover:bg-[#7DD3FC] disabled:opacity-60"
        >
          {running ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <Play className="h-3 w-3" aria-hidden="true" />}
          Run
        </button>

        {running && (
          <button
            type="button"
            onClick={cancel}
            title="Cancel the running script"
            aria-label="Cancel script"
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-[#232329] bg-[#141418] px-2 text-[11px] font-semibold text-[#F5F5F7] transition-colors hover:border-[#F87171] hover:text-[#F87171]"
          >
            <Square className="h-3 w-3" aria-hidden="true" />
            Cancel
          </button>
        )}

        <div className="ms-auto flex shrink-0 flex-wrap items-center gap-0.5">
          <button
            type="button"
            onClick={() => void copy()}
            title="Copy script"
            aria-label="Copy script"
            className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded px-1.5 text-[10.5px] font-medium text-[#8E8E95] transition-colors hover:bg-[#141418] hover:text-[#F5F5F7]"
          >
            <Copy className="h-3 w-3" aria-hidden="true" />
            Copy
          </button>
          <button
            type="button"
            onClick={openSaveDialog}
            title="Save script to My Scripts"
            aria-label="Save script"
            className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded px-1.5 text-[10.5px] font-medium text-[#8E8E95] transition-colors hover:bg-[#141418] hover:text-[#F5F5F7]"
          >
            <Save className="h-3 w-3" aria-hidden="true" />
            Save
          </button>
          <button
            type="button"
            onClick={reset}
            title={builtin ? "Reset to default script" : "Reset to saved version"}
            aria-label="Reset script"
            className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded px-1.5 text-[10.5px] font-medium text-[#8E8E95] transition-colors hover:bg-[#141418] hover:text-[#F5F5F7]"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            Reset
          </button>
          <button
            type="button"
            onClick={() => setMaximized((value) => !value)}
            title={maximized ? "Restore Pine editor" : "Maximize Pine editor"}
            aria-label={maximized ? "Restore Pine editor" : "Maximize Pine editor"}
            aria-pressed={maximized}
            className="inline-flex h-7 w-7 items-center justify-center rounded text-[#8E8E95] transition-colors hover:bg-[#141418] hover:text-[#F5F5F7]"
          >
            {maximized ? <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" /> : <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Close Pine editor"
            aria-label="Close the Pine Script editor"
            className="inline-flex h-7 w-7 items-center justify-center rounded text-[#8E8E95] transition-colors hover:bg-[#F87171]/15 hover:text-[#F87171]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {saveOpen && (
        <div
          role="dialog"
          aria-label="Save script"
          className="flex flex-wrap items-center gap-1.5 border-b border-[#232329] bg-[#0B0B0D] px-2 py-2"
        >
          <label htmlFor="kova-pine-save-name" className="text-[10.5px] font-semibold text-[#8E8E95]">
            Script name
          </label>
          <input
            id="kova-pine-save-name"
            autoFocus
            value={saveName}
            onChange={(event) => setSaveName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                confirmSave();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setSaveOpen(false);
              }
            }}
            placeholder="My indicator"
            aria-label="Script name"
            className="h-7 min-w-0 flex-1 basis-[160px] rounded-md border border-[#232329] bg-[#141418] px-2 text-[11px] font-medium text-[#F5F5F7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-[#38BDF8]"
          />
          <button
            type="button"
            onClick={confirmSave}
            disabled={!saveName.trim()}
            aria-label="Confirm save"
            className="inline-flex h-7 items-center rounded-md bg-[#38BDF8] px-2.5 text-[11px] font-semibold text-black transition-colors hover:bg-[#7DD3FC] disabled:cursor-not-allowed disabled:opacity-50"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => setSaveOpen(false)}
            aria-label="Cancel save"
            className="inline-flex h-7 items-center rounded-md border border-[#232329] bg-[#141418] px-2 text-[11px] font-medium text-[#8E8E95] transition-colors hover:text-[#F5F5F7]"
          >
            Cancel
          </button>
          <p className="w-full text-[10px] leading-snug text-[#5E5E66]">
            Saved scripts appear under My Scripts in the script list.
          </p>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-hidden bg-[#0D0D10]">
        <CodeMirror
          value={code}
          onChange={(value) => setCode(value)}
          height="100%"
          theme="dark"
          extensions={[pineLanguage, syntaxHighlighting(pineHighlight), editorTheme]}
          basicSetup={{
            lineNumbers: true,
            foldGutter: false,
            highlightActiveLine: true,
            highlightActiveLineGutter: true,
            bracketMatching: true,
            autocompletion: false,
          }}
          aria-label="Pine Script source"
          style={{ height: "100%" }}
        />
      </div>

      <div className="border-t border-[#232329] bg-[#0B0B0D]">
        <div className="flex items-center justify-between gap-2 px-2 py-1.5">
          <button
            type="button"
            onClick={() => setLogsOpen((value) => !value)}
            aria-expanded={logsOpen}
            aria-label="Toggle Pine logs"
            className="inline-flex items-center gap-1.5 rounded px-1.5 py-1 text-[11px] font-semibold text-[#8E8E95] transition-colors hover:bg-[#141418] hover:text-[#F5F5F7]"
          >
            <span className="font-mono text-[10px]">{logsOpen ? "▾" : "▸"}</span>
            Logs ({logs.length})
          </button>
          <div className="flex items-center gap-1.5">
            {logs.length > 0 && (
              <button
                type="button"
                onClick={() => setLogs([])}
                aria-label="Clear Pine logs"
                className="rounded px-1.5 py-0.5 text-[10px] font-medium text-[#5E5E66] transition-colors hover:bg-[#141418] hover:text-[#F5F5F7]"
              >
                Clear
              </button>
            )}
            <span className="rounded border border-[#38BDF8]/35 bg-[#38BDF8]/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#38BDF8]">
              Pine v6
            </span>
          </div>
        </div>
        {logsOpen && (
          <div className="max-h-[140px] space-y-1 overflow-auto border-t border-[#232329] px-3 py-2" aria-live="polite">
            {logs.length === 0 ? (
              <p className="text-[11px] text-[#8E8E95]">No logs yet. Run a script to see output here.</p>
            ) : (
              logs.map((entry) => (
                <div key={entry.id} className="flex items-start gap-2 font-mono text-[10.5px] leading-relaxed">
                  <span className="shrink-0 text-[#5E5E66]">{entry.time}</span>
                  <span
                    className={cn(
                      "shrink-0 uppercase",
                      entry.kind === "error"
                        ? "text-[#F87171]"
                        : entry.kind === "warning"
                          ? "text-[#F59E0B]"
                          : entry.kind === "run"
                            ? "text-[#38BDF8]"
                            : "text-[#5E5E66]",
                    )}
                  >
                    {entry.kind}
                  </span>
                  <span className="min-w-0 flex-1 whitespace-pre-wrap">
                    {(entry.line != null || entry.column != null) && (
                      <span className="mr-1 text-[#38BDF8]">
                        {entry.line != null ? `line ${entry.line}` : ""}
                        {entry.column != null ? `:${entry.column}` : ""}
                      </span>
                    )}
                    <span className={cn(entry.kind === "error" ? "text-[#F87171]" : entry.kind === "warning" ? "text-[#F59E0B]" : "text-[#B8B8BF]")}>
                      {entry.text}
                    </span>
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </aside>
  );
}

/**
 * Mount the React Pine editor inside Vela's shared side-panel dock.
 * The dock owns placement, width and mutual exclusion; React owns the editor.
 */
export function mountPineEditor(
  body: HTMLElement,
  header: { close: () => void },
): { destroy: () => void } {
  const host = document.createElement("div");
  host.className = "kova-pine-host";
  body.replaceChildren(host);
  const root = createRoot(host);
  root.render(
    <PineEditorPanel
      onRun={(source, options) => runPineScript(source, options)}
      onClose={() => header.close()}
    />,
  );
  return {
    destroy: () => {
      queueMicrotask(() => root.unmount());
    },
  };
}

export default PineEditorPanel;
