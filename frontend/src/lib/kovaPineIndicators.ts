/**
 * Persistence for Pine Script indicators on the Vela chart.
 *
 * Vela's workspace state persists native indicators and manifest entries, but
 * script indicators added through `chart.runIndicator()` (the Pine editor) are
 * not part of that document. This store keeps each cell's script indicators in
 * localStorage so they come back after a reload, remove, input change or layout
 * switch.
 */

const STORE_KEY = "kova-pine-chart-indicators-v1";

export type SavedPineIndicator = {
  source: string;
  language?: string;
  inputs?: Record<string, unknown>;
  props?: Record<string, unknown>;
  hidden?: boolean;
};

type StoredMap = Record<string, SavedPineIndicator[]>;

type ScriptHandleLike = {
  id?: string;
  source?: string;
  nativeType?: string;
  language?: string;
  visible: boolean;
  inputValues(): Record<string, unknown>;
  propValues(): Record<string, unknown>;
};

type ChartLike = {
  indicators(): Iterable<ScriptHandleLike>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readStore(): StoredMap {
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const clean: StoredMap = {};
    for (const [cellId, value] of Object.entries(parsed)) {
      if (!Array.isArray(value)) continue;
      const rows: SavedPineIndicator[] = [];
      for (const item of value) {
        if (!isRecord(item)) continue;
        if (typeof item.source !== "string" || !item.source.trim()) continue;
        const row: SavedPineIndicator = { source: item.source };
        if (typeof item.language === "string" && item.language) row.language = item.language;
        if (isRecord(item.inputs)) row.inputs = item.inputs;
        if (isRecord(item.props)) row.props = item.props;
        if (item.hidden === true) row.hidden = true;
        rows.push(row);
      }
      if (rows.length > 0) clean[cellId] = rows;
    }
    return clean;
  } catch {
    return {};
  }
}

function writeStore(store: StoredMap): void {
  try {
    if (Object.keys(store).length === 0) {
      window.localStorage.removeItem(STORE_KEY);
      return;
    }
    window.localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {
    /* storage blocked */
  }
}

/** Read the backed-up script indicators for one chart cell. */
export function loadCellPineIndicators(cellId: string): SavedPineIndicator[] {
  return readStore()[cellId] ?? [];
}

/** Save the script indicators currently on one chart cell (empty removes the entry). */
export function saveCellPineIndicators(cellId: string, indicators: SavedPineIndicator[]): void {
  const store = readStore();
  if (indicators.length === 0) delete store[cellId];
  else store[cellId] = indicators;
  writeStore(store);
}

/** Snapshot every script indicator on a chart (native indicators are ignored). */
export function snapshotCellPineIndicators(
  chart: ChartLike,
  ignoreIds?: ReadonlySet<string>,
): SavedPineIndicator[] {
  const out: SavedPineIndicator[] = [];
  try {
    for (const handle of chart.indicators()) {
      if (handle.id && ignoreIds?.has(handle.id)) continue;
      if (!handle.source || handle.nativeType) continue;
      if (handle.language && handle.language !== "pine") continue;
      let inputs: Record<string, unknown> | undefined;
      let props: Record<string, unknown> | undefined;
      try {
        const values = handle.inputValues();
        if (Object.keys(values).length > 0) inputs = values;
      } catch {
        /* input read is optional */
      }
      try {
        const values = handle.propValues();
        if (Object.keys(values).length > 0) props = values;
      } catch {
        /* prop read is optional */
      }
      out.push({
        source: handle.source,
        language: handle.language ?? "pine",
        ...(inputs ? { inputs } : {}),
        ...(props ? { props } : {}),
        ...(handle.visible ? {} : { hidden: true }),
      });
    }
  } catch {
    /* chart destroyed */
  }
  return out;
}
