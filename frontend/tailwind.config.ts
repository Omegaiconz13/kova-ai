import type { Config } from "tailwindcss";

export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        border: "hsl(var(--border))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        muted: { DEFAULT: "hsl(var(--muted))", foreground: "hsl(var(--muted-foreground))" },
        primary: { DEFAULT: "hsl(var(--primary))", foreground: "hsl(var(--primary-foreground))" },
        destructive: { DEFAULT: "hsl(var(--destructive))", foreground: "hsl(var(--destructive-foreground))" },
        card: { DEFAULT: "hsl(var(--card))", foreground: "hsl(var(--card-foreground))" },
        popover: { DEFAULT: "hsl(var(--popover))", foreground: "hsl(var(--popover-foreground))" },
        success: "hsl(var(--success))",
        positive: "hsl(var(--success))",
        danger: "hsl(var(--danger))",
        warning: "hsl(var(--warning))",
        info: "hsl(var(--info))",
        ring: "hsl(var(--ring))",
        brand: "hsl(var(--brand))",
        // UltraFinance UI kit tokens: resolve through the CSS variables set by UltraFinanceTheme.
        page: "var(--page)",
        panel: "var(--panel)",
        canvas: "var(--canvas)",
        well: "var(--well)",
        raise: "var(--raise)",
        hover: "var(--hover)",
        thumb: "var(--thumb)",
        scrim: "var(--scrim)",
        ink: {
          DEFAULT: "var(--ink)",
          2: "var(--ink-2)",
          3: "var(--ink-3)",
          4: "var(--ink-4)",
        },
        strong: "var(--strong)",
        edge: { DEFAULT: "var(--edge)", 2: "var(--edge-2)" },
        line: {
          1: "var(--line-1)",
          2: "var(--line-2)",
          3: "var(--line-3)",
          4: "var(--line-4)",
        },
        accent: {
          DEFAULT: "var(--accent)",
          ink: "var(--accent-ink)",
          soft: "var(--accent-soft)",
        },
        up: {
          DEFAULT: "var(--up)",
          ink: "var(--up-ink)",
          soft: "var(--up-soft)",
          strong: "var(--up-strong)",
        },
        down: {
          DEFAULT: "var(--down)",
          ink: "var(--down-ink)",
          soft: "var(--down-soft)",
          strong: "var(--down-strong)",
        },
        long: { DEFAULT: "var(--long)", ink: "var(--long-ink)" },
        short: { DEFAULT: "var(--short)", ink: "var(--short-ink)" },
        cta: { DEFAULT: "var(--cta)", ink: "var(--cta-ink)" },
        good: "var(--good)",
        warn: "var(--warn)",
        bad: "var(--bad)",
      },
      fontFamily: {
        sans: ["Inter", "system-ui", "sans-serif"],
        // Display serif for the hero greeting only — system stack, no webfont.
        // Deliberately NOT used for answers/tables (numeric content stays sans/mono).
        serif: ["Georgia", "Songti SC", "Noto Serif SC", "serif"],
        mono: ["JetBrains Mono", "ui-monospace", "monospace"],
      },
      borderRadius: { lg: "var(--radius)", md: "calc(var(--radius) - 2px)", sm: "calc(var(--radius) - 4px)" },
      ringOffsetColor: { DEFAULT: "hsl(var(--background))" },
    },
  },
  plugins: [
    require("@tailwindcss/typography"),
    // UltraFinance kit components use `stroked:*` for the theme's stroke setting.
    function ({ addVariant }: { addVariant: (name: string, definition: string) => void }) {
      addVariant("stroked", '[data-uf-stroke="on"] &');
    },
  ],
} satisfies Config;
