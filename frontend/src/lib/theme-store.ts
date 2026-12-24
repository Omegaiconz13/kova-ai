import { useSyncExternalStore } from "react";
import { safeGet, safeSet } from "@/lib/storage";

// Single source of truth for the applied theme. The `.dark` class on <html> is
// set before first paint by the inline script in index.html and toggled at
// runtime here; every consumer that must react to theme changes (echarts
// instances, code highlighting, canvas surfaces) subscribes here instead of
// instantiating its own state.

const STORAGE_KEY = "qa-theme";

// Dark is the locked default theme (pitch-dark 60-30-10 palette). Light is used
// only when the user saved it explicitly with the theme toggle; the OS
// preference no longer decides, matching public/theme-boot.js.
function getPreferredTheme(): boolean {
  return safeGet(STORAGE_KEY) !== "light";
}

function applyThemeClass(dark: boolean): void {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
}

let currentDark = getPreferredTheme();
let storageBound = false;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

export function isDarkTheme(): boolean {
  return currentDark;
}

export function setTheme(dark: boolean): void {
  currentDark = dark;
  applyThemeClass(dark);
  emit();
}

export function toggleTheme(): void {
  const next = !currentDark;
  safeSet(STORAGE_KEY, next ? "dark" : "light");
  setTheme(next);
}

function syncFromStorage(): void {
  const next = getPreferredTheme();
  if (next !== currentDark) setTheme(next);
  else emit();
}

function bindStorage(): void {
  if (storageBound || typeof window === "undefined") return;
  storageBound = true;
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    syncFromStorage();
  });
}

export function subscribeTheme(cb: () => void): () => void {
  bindStorage();
  if (listeners.size === 0) {
    const stored = getPreferredTheme();
    if (stored !== currentDark) setTheme(stored);
    else applyThemeClass(currentDark);
  }
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useThemeDark(): boolean {
  return useSyncExternalStore(subscribeTheme, isDarkTheme, isDarkTheme);
}
