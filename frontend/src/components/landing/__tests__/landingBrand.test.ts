import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();

function read(path: string): string {
  return readFileSync(join(ROOT, path), "utf8");
}

function walk(dir: string, extensions: string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(ROOT, dir))) {
    if (entry === "__tests__") continue;
    const full = join(dir, entry);
    if (statSync(join(ROOT, full)).isDirectory()) {
      out.push(...walk(full, extensions));
    } else if (extensions.some((extension) => entry.endsWith(extension))) {
      out.push(full);
    }
  }
  return out;
}

const landingSources = [
  ...walk("src/components/landing", [".ts", ".tsx", ".css"]),
  "src/pages/LandingPage.tsx",
  "src/lib/landingApi.ts",
  "src/hooks/useLandingSummary.ts",
  "src/hooks/useMarketQuotes.ts",
  "src/hooks/useLiveResource.ts",
];

const landingCss = landingSources.filter((path) => path.endsWith(".css"));
const landingTsx = landingSources.filter((path) => path.endsWith(".tsx") || path.endsWith(".ts"));

const BRAND_ASSETS = [
  "src/components/common/BrandMark.tsx",
  "public/brand/kova-ai-icon.svg",
  "public/brand/kova-ai-icon-dark.svg",
  "public/brand/kova-ai-app-icon.svg",
  "public/logo.svg",
  "public/favicon.svg",
];

const BANNED_HEXES = [
  // Rejected Contour Desk palette.
  "#0e2b24",
  "#d8f26b",
  "#d97745",
  "#f3efe3",
  "#9db8aa",
  "#3e6b5a",
  "#09201b",
  "#143a31",
  // Rejected first-redesign palette (navy/slate/emerald/cyan).
  "#0a0e17",
  "#111827",
  "#10b981",
  "#06b6d4",
  "#f8fafc",
  "#64748b",
  "#7c8ba1",
  "#172033",
  "#1e293b",
  "#334155",
  "#94a3b8",
  "#059669",
  // Green is not part of the landing palette; positive states use Ice Blue.
  "#22c55e",
];

const BRAND_HEXES = [
  "#000000",
  "#0b0b0d",
  "#141418",
  "#232329",
  "#e50914",
  "#38bdf8",
  "#f5f5f7",
  "#8e8e95",
  "#f87171",
];

describe("landing brand contract", () => {
  it("defines the Kova Pure Black / Netflix Red / Ice Blue palette and typefaces as tokens", () => {
    const tokens = read("src/components/landing/styles/tokens.css").toLowerCase();
    for (const hex of BRAND_HEXES) {
      expect(tokens, `tokens.css is missing ${hex}`).toContain(hex);
    }
    expect(tokens).toContain('"inter"');
    expect(tokens).toContain('"jetbrains mono"');
    expect(tokens).toContain("--bg: var(--pure-black)");
    expect(tokens).toContain("--surface: var(--carbon-panel)");
    expect(tokens).toContain("--surface-raised: var(--graphite-lift)");
    expect(tokens).toContain("--border: var(--border-base)");
    expect(tokens).toContain("--accent: var(--netflix-red)");
    expect(tokens).toContain("--accent-2: var(--ice-blue)");
    expect(tokens).toContain("--accent-ink: #ffffff");
    expect(tokens).toContain("--focus: var(--ice-blue)");
    expect(tokens).toContain("--gain: var(--ice-blue)");
    expect(tokens).toContain("--loss: var(--loss-red)");
    expect(tokens).toContain("--loss-text: #f87171");
    expect(tokens).toContain("--particle-green: #4ade80");
  });

  it("never uses the rejected Contour Desk palette, the wrong navy/emerald palette or off-brand typefaces", () => {
    const files = [...landingSources, ...BRAND_ASSETS, "index.html", "package.json"];
    for (const path of files) {
      const text = read(path).toLowerCase();
      for (const hex of BANNED_HEXES) {
        expect(text, `${path} contains banned ${hex}`).not.toContain(hex);
      }
      expect(text, `${path} mentions Bricolage`).not.toContain("bricolage");
      expect(text, `${path} mentions Instrument Sans`).not.toContain("instrument sans");
      expect(text, `${path} mentions Fragment Mono`).not.toContain("fragment mono");
      expect(text, `${path} mentions lenis`).not.toContain("lenis");
    }
  });

  it("keeps the landing flat: no shadows, glows, backdrop filters or transition: all", () => {
    for (const path of landingCss) {
      const text = read(path).toLowerCase();
      expect(text, `${path} uses box-shadow`).not.toContain("box-shadow");
      expect(text, `${path} uses drop-shadow`).not.toContain("drop-shadow");
      expect(text, `${path} uses text-shadow`).not.toContain("text-shadow");
      expect(text, `${path} uses backdrop-filter`).not.toContain("backdrop-filter");
      expect(text, `${path} uses transition: all`).not.toContain("transition: all");
    }
  });

  it("keeps the landing free of heavy chart, 3D and animation libraries", () => {
    for (const path of landingTsx) {
      const text = read(path);
      expect(text, `${path} imports echarts`).not.toMatch(/from ["']echarts/);
      expect(text, `${path} imports vela`).not.toMatch(/from ["']@luxalgo\/vela/);
      expect(text, `${path} imports gsap`).not.toMatch(/from ["']gsap/);
      expect(text, `${path} imports three`).not.toMatch(/from ["']three/);
      expect(text, `${path} imports ogl`).not.toMatch(/from ["']ogl/);
    }
  });

  it("uses the Aligned Axis mark with the original Kova red, ice and frame colors", () => {
    const mark = read("src/components/landing/LandingMark.tsx");
    expect(mark).toContain("#F5F5F7");
    expect(mark).toContain("#E50914");
    expect(mark).toContain("#38BDF8");
    expect(mark).toContain("#000000");

    const brandMark = read("src/components/common/BrandMark.tsx");
    expect(brandMark).toContain("#000000");
    expect(brandMark).toContain("#F5F5F7");
    expect(brandMark).toContain("#E50914");
    expect(brandMark).toContain("#38BDF8");

    for (const path of BRAND_ASSETS.filter((asset) => asset.endsWith(".svg"))) {
      const svg = read(path);
      expect(svg).toContain("<svg");
      expect(svg).toContain("#E50914");
      expect(svg).toContain("#38BDF8");
      expect(svg.toLowerCase()).not.toContain("#0e2b24");
      expect(svg.toLowerCase()).not.toContain("#d8f26b");
      expect(svg.toLowerCase()).not.toContain("#10b981");
      expect(svg.toLowerCase()).not.toContain("#06b6d4");
    }

    expect(read("public/brand/kova-ai-icon.svg")).toContain("#000000");
    for (const path of [
      "public/brand/kova-ai-icon-dark.svg",
      "public/brand/kova-ai-app-icon.svg",
      "public/logo.svg",
      "public/favicon.svg",
    ]) {
      expect(read(path)).toContain("#F5F5F7");
    }
    for (const path of [
      "public/brand/kova-ai-app-icon.svg",
      "public/logo.svg",
      "public/favicon.svg",
    ]) {
      expect(read(path)).toContain("#000000");
    }
  });

  it("sets the landing document title, theme color, favicon and boot screen to pure black and Netflix Red", () => {
    const html = read("index.html");
    expect(html).toContain("<title>Kova AI: Ask in plain English. Backtest the idea.</title>");
    expect(html).toContain('name="theme-color" content="#000000"');
    expect(html).toContain('href="/brand/kova-ai-app-icon.svg"');
    expect(html).toContain("html.landing-active { background-color: #000000; }");
    expect(html).toContain("background: #000000;");
    expect(html).toContain("background: #E50914;");
    expect(html).toContain('name="description"');
  });

  it("removes the rejected Contour Desk copy and fake-data labels from the landing", () => {
    for (const path of [...landingTsx, "index.html"]) {
      const text = read(path);
      expect(text, `${path} still mentions Contour Desk`).not.toMatch(/contour desk/i);
      expect(text, `${path} still says not live data`).not.toMatch(/not live data/i);
      expect(text, `${path} still says sample data`).not.toMatch(/sample (data|price|portfolio)/i);
      expect(text, `${path} invents testimonials`).not.toMatch(/testimonial|trusted by/i);
    }
  });

  it("keeps the landing copy aligned with the safety model", () => {
    const faq = read("src/components/landing/sections/Faq.tsx");
    const cta = read("src/components/landing/sections/FinalCta.tsx");
    const footer = read("src/components/landing/LandingFooter.tsx");
    const normalize = (text: string) => text.replace(/\s+/g, " ");
    expect(normalize(faq)).toContain("Paper and shadow accounts never send broker orders.");
    expect(normalize(cta)).toContain(
      "Research and paper by default; live trading is opt-in, mandate-gated and kill-switch protected.",
    );
    expect(normalize(footer)).toContain(
      "Research and paper by default. Live trading is opt-in, mandate-gated and kill-switch protected.",
    );
    expect(footer).toContain("Charts powered by Vela");
  });

  it("does not ship the old Contour Desk components or stylesheet", () => {
    const landingFiles = walk("src/components/landing", [".ts", ".tsx", ".css"]).map((path) =>
      relative(ROOT, join(ROOT, path)),
    );
    for (const removed of [
      "ContourTerrain.tsx",
      "HeroArtifact.tsx",
      "MarketRidge.tsx",
      "MarketTape.tsx",
      "RouteWorkbench.tsx",
      "DeskTrace.tsx",
      "JournalHazards.tsx",
      "ForwardWalk.tsx",
      "CountUp.tsx",
      "smoothScroll.ts",
    ]) {
      expect(landingFiles.some((path) => path.endsWith(removed))).toBe(false);
    }
    expect(() => read("src/pages/LandingPage.css")).toThrow();
  });
});
