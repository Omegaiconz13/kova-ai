import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");

function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

async function waitForLiveLanding(page: Page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator(".hero-proof-value").first()).not.toHaveText("—");
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe("desktop landing", () => {
  test("renders live data, brand, canvas evidence and passes axe", async ({ page }) => {
    const errors = collectErrors(page);
    await waitForLiveLanding(page);

    await expect(page.getByRole("heading", { level: 1 })).toContainText("Ask in plain English");
    const heroVideo = page.locator(".hero-motion-bg video");
    await expect(heroVideo).toBeVisible();
    await expect(heroVideo).toHaveAttribute("src", "/landing/hero-motion-bg.mp4");
    await page.waitForFunction(
      () => {
        const video = document.querySelector(".hero-motion-bg video") as HTMLVideoElement | null;
        return Boolean(video && video.readyState >= 2 && video.videoWidth > 0);
      },
      null,
      { timeout: 30_000 },
    );
    await expect(page.getByRole("link", { name: "Launch the agent" }).first()).toHaveAttribute(
      "href",
      "/app",
    );
    await expect(page.getByRole("link", { name: /open the terminal/i })).toHaveCount(0);
    await expect(page.locator(".landing-brand-mark").first()).toBeVisible();
    await expect(page.locator(".hero-proof")).toContainText("478");
    await expect(page.locator(".hero-proof")).toContainText("API v");
    await expect(page.locator(".hero-artifact")).toHaveCount(0);
    const heroLayout = await page.evaluate(() => {
      const copy = document.querySelector(".hero-copy")!.getBoundingClientRect();
      const title = document.querySelector(".hero-title")!.getBoundingClientRect();
      const trust = document.querySelector(".hero-trust")!.getBoundingClientRect();
      const actions = document.querySelector(".hero-actions")!.getBoundingClientRect();
      return {
        textAlign: getComputedStyle(document.querySelector(".hero-copy")!).textAlign,
        centered: Math.abs((title.left + title.right) / 2 - (copy.left + copy.right) / 2),
        ctaBelowTrust: actions.top >= trust.bottom,
      };
    });
    expect(heroLayout.textAlign).toBe("center");
    expect(heroLayout.centered).toBeLessThanOrEqual(2);
    expect(heroLayout.ctaBelowTrust).toBe(true);
    await expect(page.locator("body")).not.toContainText(/\bLSE\b/);
    const tickerFrame = page.locator("#tape .tradingview-widget-container iframe");
    await expect(tickerFrame).toBeVisible({ timeout: 45_000 });
    await expect(tickerFrame).toHaveAttribute("src", /tradingview-widget\.com\/embed-widget\/ticker-tape/);
    await expect(page.locator("#tape .tape-toggle")).toHaveCount(0);

    const background = await page.evaluate(
      () => getComputedStyle(document.querySelector(".landing-root")!).backgroundColor,
    );
    expect(background).toBe("rgb(0, 0, 0)");
    await expectNoHorizontalOverflow(page);

    await page.locator("#evidence").scrollIntoViewIfNeeded();
    await page.waitForTimeout(900);
    const drawn = await page.evaluate(() => {
      const canvas = document.querySelector(".ev-canvas") as HTMLCanvasElement | null;
      if (!canvas) return false;
      const context = canvas.getContext("2d");
      if (!context) return false;
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let count = 0;
      for (let index = 3; index < data.length; index += 4) {
        if (data[index] > 0) count += 1;
      }
      return count > 100;
    });
    expect(drawn).toBe(true);
    const palette = await page.evaluate(() => {
      const canvas = document.querySelector(".ev-canvas") as HTMLCanvasElement | null;
      const context = canvas?.getContext("2d");
      if (!canvas || !context) return { red: 0, green: 0 };
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let red = 0;
      let green = 0;
      for (let index = 0; index < data.length; index += 4) {
        if (data[index + 3] < 40) continue;
        const r = data[index];
        const g = data[index + 1];
        const b = data[index + 2];
        if (r > 150 && r > g * 2 && r > b * 1.5) red += 1;
        if (g > 150 && g > r * 1.4 && g > b * 1.2) green += 1;
      }
      return { red, green };
    });
    expect(palette.red).toBeGreaterThan(20);
    expect(palette.green).toBeGreaterThan(20);

    const ringHash = () =>
      page.evaluate(() => {
        const canvas = document.querySelector(".ev-canvas") as HTMLCanvasElement | null;
        if (!canvas) return 0;
        const data = canvas.toDataURL();
        let hash = 0;
        for (let index = 0; index < data.length; index += 1) {
          hash = (hash * 31 + data.charCodeAt(index)) | 0;
        }
        return hash;
      });
    const ringBefore = await ringHash();
    await page.waitForTimeout(450);
    const ringAfter = await ringHash();
    expect(ringAfter).not.toBe(ringBefore);

    await page.locator("#desk").scrollIntoViewIfNeeded();
    await expect(page.getByText("Technical Analysis Panel").first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("Technical Analyst")).toBeVisible({ timeout: 75_000 });
    await expect(page.locator(".desk-topology")).toBeVisible();

    await page.locator("#options").scrollIntoViewIfNeeded();
    await expect(page.getByRole("heading", { name: "Long Call expiry payoff" })).toBeVisible({
      timeout: 60_000,
    });
    await page.getByRole("button", { name: /Iron Condor/ }).click();
    await expect(page.getByRole("heading", { name: "Iron Condor expiry payoff" })).toBeVisible({
      timeout: 60_000,
    });

    await page.locator("#open").scrollIntoViewIfNeeded();
    await page.getByRole("tab", { name: "Docker" }).click();
    await expect(page.getByText(/docker compose up --build/)).toBeVisible();

    await page.locator("#faq").scrollIntoViewIfNeeded();
    await page.getByRole("button", { name: /Where does my data live/ }).click();
    await expect(page.getByText(/Broker credentials stay in your OS keychain/)).toBeVisible();

    const resources = await page.evaluate(() =>
      performance.getEntriesByType("resource").map((entry) => entry.name),
    );
    expect(resources.some((name) => /echarts|vela|gsap|vendor-charts/i.test(name))).toBe(false);

    await page.addScriptTag({ content: axeSource });
    const results = await page.evaluate(async () => {
      const axe = (window as unknown as { axe: { run: (context: Document, options: unknown) => Promise<{ violations: Array<{ id: string; impact: string | null; help: string; nodes: unknown[] }> }> } }).axe;
      return axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      });
    });
    const serious = results.violations.filter((violation) =>
      ["serious", "critical"].includes(violation.impact ?? ""),
    );
    expect(
      serious.map((violation) => ({
        id: violation.id,
        help: violation.help,
        nodes: violation.nodes.length,
      })),
    ).toEqual([]);

    expect(errors).toEqual([]);
  });

  test("aligns panels to equal heights and columns", async ({ page }) => {
    await waitForLiveLanding(page);
    await expect(page.getByText("Technical Analysis Panel").first()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator(".gt-matrix")).toBeVisible({ timeout: 60_000 });

    await page.locator("#evidence").scrollIntoViewIfNeeded();
    await page.waitForTimeout(900);
    const ev = await page.evaluate(() => {
      const left = document.querySelector(".ev-stage")!.getBoundingClientRect();
      const right = document.querySelector(".ev-side")!.getBoundingClientRect();
      return { diff: Math.abs(left.bottom - right.bottom) };
    });
    expect(ev.diff).toBeLessThanOrEqual(2);

    await page.locator("#ground").scrollIntoViewIfNeeded();
    await page.waitForTimeout(900);
    const gt = await page.evaluate(() => {
      const left = document.querySelector(".gt-grid > .gt-panel")!.getBoundingClientRect();
      const side = document.querySelector(".gt-side")!.getBoundingClientRect();
      const panels = Array.from(document.querySelectorAll(".gt-side > .gt-panel")).map((node) =>
        node.getBoundingClientRect(),
      );
      return {
        heightDiff: Math.abs(left.height - side.height),
        bottomDiff: Math.abs(left.bottom - side.bottom),
        panelDiff: panels.length === 2 ? Math.abs(panels[0].height - panels[1].height) : 999,
      };
    });
    expect(gt.heightDiff).toBeLessThanOrEqual(2);
    expect(gt.bottomDiff).toBeLessThanOrEqual(2);
    expect(gt.panelDiff).toBeLessThanOrEqual(2);

    await page.locator("#desk").scrollIntoViewIfNeeded();
    await page.waitForTimeout(900);
    const desk = await page.evaluate(() => {
      const left = document.querySelector(".desk-grid > .desk-panel")!.getBoundingClientRect();
      const side = document.querySelector(".desk-side")!.getBoundingClientRect();
      return {
        widthDiff: Math.abs(left.width - side.width),
        heightDiff: Math.abs(left.height - side.height),
        bottomDiff: Math.abs(left.bottom - side.bottom),
      };
    });
    expect(desk.widthDiff).toBeLessThanOrEqual(2);
    expect(desk.heightDiff).toBeLessThanOrEqual(2);
    expect(desk.bottomDiff).toBeLessThanOrEqual(2);
  });

  test("keyboard skip link and focus styles work", async ({ page }) => {
    await waitForLiveLanding(page);
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to main content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main$/);
  });

  test("shows honest fallbacks when the API returns the SPA shell", async ({ page }) => {
    const errors = collectErrors(page);
    await page.route(
      /\/(api|alpha|data|options|settings)(\/|$)/,
      (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/html",
          body: "<!doctype html><html><body>SPA fallback</body></html>",
        }),
    );
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.getByText("Live counts unavailable.")).toBeVisible();
    await expect(page.locator("#tape .tradingview-widget-container")).toBeVisible();
    await page.locator("#options").scrollIntoViewIfNeeded();
    await expect(page.getByText("Options engine unavailable.")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("Local state unavailable.")).toBeVisible();
    await expect(page.getByText("Coverage map unavailable")).toBeVisible();
    await expect(page.getByText("Desk catalog unavailable")).toBeVisible();
    await page.locator("#desk").scrollIntoViewIfNeeded();
    await expect(page.getByText("Topology unavailable.")).toBeVisible();
    await expect(page.getByText("Roles unavailable.")).toBeVisible();
    await expect(page.getByText(/sample/i)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test.describe("mobile landing", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("fits the viewport, opens the menu and draws the evidence field", async ({ page }) => {
    const errors = collectErrors(page);
    await waitForLiveLanding(page);
    await expectNoHorizontalOverflow(page);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator(".landing-burger")).toBeVisible();
    await expect(page.locator(".landing-nav-links")).toBeHidden();

    await page.locator(".landing-burger").click();
    await expect(page.getByRole("navigation", { name: "Mobile" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("navigation", { name: "Mobile" })).toHaveCount(0);
    await expect(page.locator(".landing-burger")).toBeFocused();

    await page.locator("#evidence").scrollIntoViewIfNeeded();
    await page.waitForTimeout(700);
    const drawn = await page.evaluate(() => {
      const canvas = document.querySelector(".ev-canvas") as HTMLCanvasElement | null;
      if (!canvas) return false;
      const context = canvas.getContext("2d");
      if (!context) return false;
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let count = 0;
      for (let index = 3; index < data.length; index += 4) {
        if (data[index] > 0) count += 1;
      }
      return count > 100;
    });
    expect(drawn).toBe(true);
    await expectNoHorizontalOverflow(page);
    expect(errors).toEqual([]);
  });
});

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("disables motion and uses the static artifact and quote list", async ({ page }) => {
    const errors = collectErrors(page);
    await waitForLiveLanding(page);
    await expect(page.locator(".hero-copy")).toBeVisible();
    await expect(page.locator(".hero-artifact")).toHaveCount(0);
    await expect(page.locator(".landing-scroll-progress")).toHaveCount(0);
    await expect(page.locator(".hero-motion-bg img")).toBeVisible();
    await expect(page.locator(".hero-motion-bg video")).toHaveCount(0);
    await expect(page.locator("#tape .tape-static")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("#tape .tape-static li").first()).toBeVisible();
    await expect(page.locator("#tape .tradingview-widget-container")).toHaveCount(0);
    await expect(page.locator("#tape .tape-track")).toHaveCount(0);

    await page.locator("#evidence").scrollIntoViewIfNeeded();
    await page.waitForFunction(
      () => document.querySelector(".ev-stage-counts")?.textContent?.includes("478"),
      null,
      { timeout: 30_000 },
    );
    await page.waitForTimeout(300);
    const ringHash = () =>
      page.evaluate(() => {
        const canvas = document.querySelector(".ev-canvas") as HTMLCanvasElement | null;
        if (!canvas) return 0;
        const data = canvas.toDataURL();
        let hash = 0;
        for (let index = 0; index < data.length; index += 1) {
          hash = (hash * 31 + data.charCodeAt(index)) | 0;
        }
        return hash;
      });
    const ringBefore = await ringHash();
    await page.waitForTimeout(450);
    expect(await ringHash()).toBe(ringBefore);

    await expectNoHorizontalOverflow(page);
    expect(errors).toEqual([]);
  });
});
