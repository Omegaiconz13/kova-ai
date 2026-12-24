import { useCallback, useEffect, useRef, useState } from "react";
import { safeGet, safeSet } from "@/lib/storage";
import { publishThemeChange } from "@/lib/theme-store";

const STORAGE_KEY = "qa-theme";

// Dark is the locked default theme (pitch-dark 60-30-10 palette). Light is used
// only when the user saved it explicitly with the theme toggle; the OS
// preference no longer decides, matching public/theme-boot.js.
function getPreferredTheme(): boolean {
  return safeGet(STORAGE_KEY) !== "light";
}

export function useDarkMode() {
  const [dark, setDark] = useState(getPreferredTheme);
  const darkRef = useRef(dark);

  useEffect(() => {
    darkRef.current = dark;
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
    publishThemeChange();
  }, [dark]);

  useEffect(() => {
    const syncTheme = (nextDark: boolean) => {
      const changed = darkRef.current !== nextDark;
      darkRef.current = nextDark;
      setDark(nextDark);
      if (!changed) publishThemeChange();
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY && event.key !== null) return;
      syncTheme(getPreferredTheme());
    };
    window.addEventListener("storage", onStorage);

    return () => {
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const toggle = useCallback(() => {
    const nextDark = !darkRef.current;
    darkRef.current = nextDark;
    safeSet(STORAGE_KEY, nextDark ? "dark" : "light");
    setDark(nextDark);
  }, []);

  return { dark, toggle };
}
