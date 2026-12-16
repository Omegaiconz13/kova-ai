/**
 * Shared log channel for Pine Script runs.
 *
 * PineTS `log.info/warning/error` calls write to the worker console. The worker
 * bridge in `kovaPineWorker.ts` forwards those lines over a BroadcastChannel so
 * the Pine editor can show them in its Logs drawer. Compile/runtime errors and
 * Vela warnings use the same channel.
 */

export type PineLogLevel = "info" | "warning" | "error" | "run";

export type PineLogEntry = {
  id: string;
  time: number;
  level: PineLogLevel;
  text: string;
  line?: number;
  column?: number;
};

type PineLogListener = (entry: PineLogEntry) => void;

const listeners = new Set<PineLogListener>();
let channel: BroadcastChannel | null = null;

function makeId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    /* fall through */
  }
  return `pine-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function normalizeLevel(value: unknown): PineLogLevel {
  if (value === "warning" || value === "warn" || value === "error" || value === "run") {
    return value === "warn" ? "warning" : value;
  }
  return "info";
}

/** Pull a `line:column` location out of an error message when the engine includes one. */
export function extractPineLocation(text: string): { line?: number; column?: number } {
  if (!text) return {};
  const patterns = [
    /\bline\s*[:#]?\s*(\d+)(?:\s*[:,]\s*(?:col(?:umn)?\s*)?(\d+))?/i,
    /\b(?:at|near)\s+(\d+):(\d+)\b/i,
    /\((\d+):(\d+)\)/,
    /\[(\d+):(\d+)\]/,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (!match) continue;
    const line = Number(match[1]);
    const column = match[2] != null ? Number(match[2]) : undefined;
    if (Number.isFinite(line) && line > 0) {
      return {
        line,
        column: column != null && Number.isFinite(column) && column > 0 ? column : undefined,
      };
    }
  }
  return {};
}

/**
 * Read an error (Error, string, or plain worker error) into a readable message
 * plus its source location when one is known.
 */
export function parsePineError(error: unknown): {
  message: string;
  line?: number;
  column?: number;
} {
  if (!error) return { message: "The script failed without a message." };
  if (typeof error === "string") {
    return { message: error, ...extractPineLocation(error) };
  }
  const record = error as { message?: unknown; line?: unknown; column?: unknown; stack?: unknown };
  const message =
    typeof record.message === "string" && record.message.trim()
      ? record.message
      : (() => {
          try {
            return JSON.stringify(error);
          } catch {
            return String(error);
          }
        })();
  let line =
    typeof record.line === "number" && Number.isFinite(record.line) && record.line > 0
      ? record.line
      : undefined;
  let column =
    typeof record.column === "number" && Number.isFinite(record.column) && record.column > 0
      ? record.column
      : undefined;
  if (line == null || column == null) {
    const found = extractPineLocation(message);
    if (line == null) line = found.line;
    if (column == null) column = found.column;
  }
  return { message, ...(line != null ? { line } : {}), ...(column != null ? { column } : {}) };
}

function ensureChannel(): void {
  if (channel || typeof BroadcastChannel === "undefined") return;
  try {
    channel = new BroadcastChannel("kova-pine-logs");
    channel.onmessage = (event: MessageEvent) => {
      const data = event.data as
        | { __kovaPineLog?: boolean; level?: unknown; text?: unknown; line?: unknown; column?: unknown }
        | null;
      if (!data || data.__kovaPineLog !== true) return;
      const text = typeof data.text === "string" ? data.text : String(data.text ?? "");
      const found = extractPineLocation(text);
      const line =
        typeof data.line === "number" && Number.isFinite(data.line)
          ? data.line
          : found.line;
      const column =
        typeof data.column === "number" && Number.isFinite(data.column)
          ? data.column
          : found.column;
      emitPineLog(normalizeLevel(data.level), text, { line, column });
    };
  } catch {
    channel = null;
  }
}

/** Publish one log line to every subscribed Pine editor panel. */
export function emitPineLog(
  level: PineLogLevel,
  text: string,
  location: { line?: number; column?: number } = {},
): PineLogEntry {
  const entry: PineLogEntry = {
    id: makeId(),
    time: Date.now(),
    level,
    text,
    ...(location.line != null ? { line: location.line } : {}),
    ...(location.column != null ? { column: location.column } : {}),
  };
  for (const listener of listeners) {
    try {
      listener(entry);
    } catch {
      /* a broken listener must not stop logging */
    }
  }
  return entry;
}

/** Subscribe to Pine logs (worker log.* lines, warnings, run errors). */
export function subscribePineLogs(listener: PineLogListener): () => void {
  ensureChannel();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
