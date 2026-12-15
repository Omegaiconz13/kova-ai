import { useCallback, useState } from "react";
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
  RotateCcw,
  Save,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { runPineScript } from "@/lib/velaKova";
import type { VelaRunResult } from "@/components/charts/VelaPineChart";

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
    id: "rsi-momentum",
    name: "RSI Momentum",
    code: `//@version=6
indicator("RSI Momentum", overlay=false)
rsiValue = ta.rsi(close, 14)
plot(rsiValue, color=color.blue, linewidth=2, title="RSI 14")
plot(70, color=color.red, title="Overbought")
plot(30, color=color.green, title="Oversold")`,
  },
];

const SAVED_KEY = "kova_pine_scripts_v1";

const pineLanguage = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match("//")) {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return "string";
    if (stream.match(/^(?:ta|math|str|color|input|request|array|matrix|map|strategy|syminfo|barstate|timeframe)\.[A-Za-z_]\w*/)) {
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

function readSaved(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(SAVED_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, string>;
  } catch {
    /* ignore */
  }
  return {};
}

function writeSaved(map: Record<string, string>): void {
  try {
    window.localStorage.setItem(SAVED_KEY, JSON.stringify(map));
  } catch {
    /* storage blocked */
  }
}

type LogEntry = { id: string; time: string; kind: "run" | "error" | "info"; text: string };

export function PineEditorPanel({
  onRun,
  onClose,
}: {
  onRun: (source: string) => Promise<VelaRunResult | undefined>;
  onClose: () => void;
}) {
  const [saved, setSaved] = useState<Record<string, string>>(readSaved);
  const [activeId, setActiveId] = useState(PRESETS[0].id);
  const activePreset = PRESETS.find((preset) => preset.id === activeId) ?? PRESETS[0];
  const [code, setCode] = useState(() => saved[activePreset.id] ?? activePreset.code);
  const [running, setRunning] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [logsOpen, setLogsOpen] = useState(false);
  const [maximized, setMaximized] = useState(false);

  const addLog = useCallback((kind: LogEntry["kind"], text: string) => {
    setLogs((current) => [
      ...current,
      {
        id: crypto.randomUUID(),
        time: new Date().toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
        kind,
        text,
      },
    ]);
  }, []);

  const selectScript = (id: string) => {
    const preset = PRESETS.find((item) => item.id === id) ?? PRESETS[0];
    setActiveId(preset.id);
    setCode(saved[preset.id] ?? preset.code);
  };

  const run = async () => {
    if (running) return;
    setRunning(true);
    addLog("info", `Running ${activePreset.name} on the active chart…`);
    try {
      const result = await onRun(code);
      if (!result) addLog("error", "The chart is still loading.");
      else if (result.ok) addLog("run", "Script ran on the active chart.");
      else {
        addLog("error", result.error);
        setLogsOpen(true);
      }
    } catch (error) {
      addLog("error", error instanceof Error ? error.message : String(error));
      setLogsOpen(true);
    } finally {
      setRunning(false);
    }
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

  const save = () => {
    const next = { ...saved, [activeId]: code };
    setSaved(next);
    writeSaved(next);
    addLog("info", `Saved “${activePreset.name}”.`);
  };

  const reset = () => {
    setCode(activePreset.code);
    const next = { ...saved };
    delete next[activeId];
    setSaved(next);
    writeSaved(next);
    addLog("info", `Reset “${activePreset.name}” to the default script.`);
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
          className="h-7 min-w-[150px] flex-1 basis-[150px] rounded-md border border-[#232329] bg-[#141418] px-2 text-[11px] font-semibold text-[#F5F5F7] outline-none focus:border-[#38BDF8]"
        >
          {PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.name}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={() => void run()}
          disabled={running}
          title="Run script on the active chart"
          aria-label="Run script"
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-[#E50914] px-2.5 text-[11px] font-semibold text-white transition-colors hover:bg-[#FF2230] disabled:opacity-60"
        >
          {running ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <Play className="h-3 w-3" aria-hidden="true" />}
          Run
        </button>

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
            onClick={save}
            title="Save script"
            aria-label="Save script"
            className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded px-1.5 text-[10.5px] font-medium text-[#8E8E95] transition-colors hover:bg-[#141418] hover:text-[#F5F5F7]"
          >
            <Save className="h-3 w-3" aria-hidden="true" />
            Save
          </button>
          <button
            type="button"
            onClick={reset}
            title="Reset to default script"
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
            className="inline-flex h-7 w-7 items-center justify-center rounded text-[#8E8E95] transition-colors hover:bg-[#E50914]/15 hover:text-[#E50914]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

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
          <span className="rounded border border-[#38BDF8]/35 bg-[#38BDF8]/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#38BDF8]">
            Pine v6
          </span>
        </div>
        {logsOpen && (
          <div className="max-h-[140px] space-y-1 overflow-auto border-t border-[#232329] px-3 py-2" aria-live="polite">
            {logs.length === 0 ? (
              <p className="text-[11px] text-[#8E8E95]">No logs yet. Run a script to see output here.</p>
            ) : (
              logs.map((entry) => (
                <div key={entry.id} className="flex items-start gap-2 font-mono text-[10.5px] leading-relaxed">
                  <span className="shrink-0 text-[#5E5E66]">{entry.time}</span>
                  <span className={cn("whitespace-pre-wrap", entry.kind === "error" ? "text-[#E50914]" : "text-[#B8B8BF]")}>{entry.text}</span>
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
      onRun={(source) => runPineScript(source)}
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
