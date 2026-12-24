import { toggleTheme, useThemeDark } from "@/lib/theme-store";

export function useDarkMode() {
  const dark = useThemeDark();
  return { dark, toggle: toggleTheme };
}
