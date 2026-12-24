import { useCallback, useEffect, useSyncExternalStore } from "react";
import { safeGet, safeSet } from "@/lib/storage";
import { publishThemeChange } from "@/lib/theme-store";

const STORAGE_KEY = "qa-theme";

// Dark is the locked default theme (pitch-dark 60-30-10 palette). Light is used
// only when the user saved it explicitly with the theme toggle; the OS
// preference no longer decides, matching public/theme-boot.js.
function getPreferredTheme(): boolean {
  return safeGet(STORAGE_KEY) !== "light";
}

// Shared across every useDarkMode instance in the tab so the sidebar toggle and
// the Settings appearance control stay in sync.
let currentDark = getPreferredTheme();
let unpersisted = false;
const listeners = new Set<() => void>();
let storageBound = false;

function applyTheme(dark: boolean, notify: boolean) {
  currentDark = dark;
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
  }
  publishThemeChange();
  if (notify) listeners.forEach((listener) => listener());
}

function syncFromStorage() {
  unpersisted = false;
  const next = getPreferredTheme();
  if (next !== currentDark) applyTheme(next, true);
  else publishThemeChange();
}

function bindStorage() {
  if (storageBound || typeof window === "undefined") return;
  storageBound = true;
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    syncFromStorage();
  });
}

function subscribe(listener: () => void) {
  bindStorage();
  listeners.add(listener);
  if (!unpersisted) {
    const stored = getPreferredTheme();
    if (stored !== currentDark) applyTheme(stored, false);
  }
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return currentDark;
}

export function useDarkMode() {
  const dark = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    applyTheme(currentDark, false);
  }, [dark]);

  const toggle = useCallback(() => {
    const next = !currentDark;
    const stored = next ? "dark" : "light";
    safeSet(STORAGE_KEY, stored);
    unpersisted = safeGet(STORAGE_KEY) !== stored;
    applyTheme(next, true);
  }, []);

  return { dark, toggle };
}
