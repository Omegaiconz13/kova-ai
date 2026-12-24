/**
 * Shared access to the user's saved Pine scripts ("My Scripts").
 *
 * The Pine editor writes these scripts to localStorage. The chart workspace
 * reads them to populate the topbar Indicators picker, so both sides share the
 * storage key and the change event.
 */

export type SavedPineScript = {
  id: string;
  name: string;
  code: string;
  updatedAt: number;
};

const SAVED_KEY = "kova_pine_scripts_v2";
const LEGACY_KEY = "kova_pine_scripts_v1";

export const PINE_SCRIPTS_CHANGED_EVENT = "kova:pine-scripts-changed";

export const PINE_SCRIPTS_CATEGORY = "My Scripts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function declarationTitle(code: string): string {
  const match = code.match(/(?:indicator|strategy)\s*\(\s*(?:title\s*=\s*)?\"([^\"]+)\"/);
  return match?.[1]?.trim() ?? "";
}

/** Read the scripts saved under My Scripts, including legacy saved edits. */
export function loadSavedPineScripts(): SavedPineScript[] {
  try {
    const raw = window.localStorage.getItem(SAVED_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) return [];
      const out: SavedPineScript[] = [];
      const ids = new Set<string>();
      if (Array.isArray(parsed.scripts)) {
        for (const item of parsed.scripts) {
          if (!isRecord(item)) continue;
          if (typeof item.id !== "string" || typeof item.code !== "string") continue;
          if (!item.code.trim()) continue;
          const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : "My Script";
          out.push({
            id: item.id,
            name,
            code: item.code,
            updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : 0,
          });
          ids.add(item.id);
        }
      }
      // Older builds stored edited built-ins as overrides. Show them until the
      // editor migrates them into the scripts list.
      if (isRecord(parsed.overrides)) {
        for (const [key, value] of Object.entries(parsed.overrides)) {
          if (typeof value !== "string" || !value.trim()) continue;
          const id = `saved-${key}`;
          if (ids.has(id)) continue;
          out.push({
            id,
            name: declarationTitle(value) || key,
            code: value,
            updatedAt: 0,
          });
        }
      }
      return out;
    }
    const legacy = window.localStorage.getItem(LEGACY_KEY);
    if (!legacy) return [];
    const parsed: unknown = JSON.parse(legacy);
    if (!isRecord(parsed)) return [];
    const out: SavedPineScript[] = [];
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value !== "string" || !value.trim()) continue;
      out.push({
        id: key,
        name: declarationTitle(value) || key,
        code: value,
        updatedAt: 0,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/** Tell the chart workspace that My Scripts changed. */
export function notifyPineScriptsChanged(): void {
  try {
    window.dispatchEvent(new Event(PINE_SCRIPTS_CHANGED_EVENT));
  } catch {
    /* event dispatch is optional */
  }
}
