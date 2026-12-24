import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { LandingPage } from "../LandingPage";
import type {
  AlphaListResponse,
  AlphaReadiness,
  CleanInstallState,
  DataCapabilities,
  DataSourceSettings,
  DeskCatalog,
  DeskDefinition,
  DeskPreset,
  DeskRolesResponse,
  LandingQuotesResponse,
  LandingSummary,
  OptionsPayoffResponse,
} from "@/lib/landingApi";

const api = vi.hoisted(() => ({
  fetchLandingSummary: vi.fn(),
  fetchLandingQuotes: vi.fn(),
  fetchAlphas: vi.fn(),
  fetchAlphaReadiness: vi.fn(),
  fetchDeskCatalog: vi.fn(),
  fetchDataCapabilities: vi.fn(),
  fetchDataSourceSettings: vi.fn(),
  fetchCleanInstallState: vi.fn(),
  fetchDeskPresets: vi.fn(),
  fetchDeskRoles: vi.fn(),
  fetchDeskDefinition: vi.fn(),
  fetchOptionsPayoff: vi.fn(),
}));

vi.mock("@/lib/landingApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/landingApi")>();
  return { ...actual, ...api };
});

const motionState = vi.hoisted(() => ({ reduced: false }));

vi.mock("motion/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("motion/react")>();
  return { ...actual, useReducedMotion: () => motionState.reduced };
});

const SUMMARY: LandingSummary = {
  ok: true,
  generated_at: "2026-12-22T08:00:00.000Z",
  service: { status: "ready", version: "0.1.20", update_available: false },
  counts: {
    data_sources: 26,
    engines: 13,
    alphas: 478,
    desk_roles: null,
    desk_templates: 31,
    broker_connectors: 20,
    mcp_tools: 76,
    ui_languages: 11,
  },
  desk_templates: [],
  degraded: [],
};

const QUOTES: LandingQuotesResponse = {
  ok: true,
  source: "lse-data",
  quotes: [
    {
      symbol: "SPY",
      price: 512.34,
      pct: 0.42,
      spark: [510, 510.8, 511.4, 512.34],
      live: true,
      source: "lse-data",
      updatedAt: Date.parse("2026-12-22T08:00:00.000Z"),
    },
    {
      symbol: "BTCUSDT",
      price: 64210.5,
      pct: -1.2,
      spark: [65000, 64600, 64210.5],
      live: true,
      source: "lse-data",
      updatedAt: Date.parse("2026-12-22T08:00:00.000Z"),
    },
  ],
  errors: {},
  needsApiKey: false,
};

const ALPHAS: AlphaListResponse = {
  status: "ok",
  alphas: [
    {
      id: "gtja191/alpha_001",
      zoo: "gtja191",
      theme: "momentum",
      universe: "sp500",
      nickname: "Momentum 001",
      decay_horizon: 12,
      min_warmup_bars: 60,
    },
  ],
  total: 478,
  returned: 1,
  truncated: false,
};

const READINESS: AlphaReadiness = {
  universes: {
    sp500: { ready: true, reason: "Data present" },
    nifty100: { ready: false, reason: "Missing bars" },
  },
  zoo_counts: { gtja191: 191 },
};

const CATALOG: DeskCatalog = {
  templates: ["builtin/technical_analysis_panel", "builtin/earnings_review"],
  definitions: [],
};

const CAPABILITIES: DataCapabilities = {
  historical_bars: {
    markets: {
      us_equity: ["yfinance", "lse"],
      crypto: ["yfinance", "local"],
    },
  },
  history_datasets: {
    sources: [
      { source: "yfinance", markets: ["us_equity", "crypto"], requires_auth: false },
      { source: "lse", markets: ["us_equity"], requires_auth: true },
      { source: "local", markets: ["crypto"], requires_auth: false },
    ],
    intervals: ["1d"],
  },
};

const DATA_SOURCES: DataSourceSettings = {
  lse_api_key_configured: true,
  lse_sdk_installed: true,
  tushare_token_configured: false,
  baostock_installed: false,
};

const CLEAN_INSTALL: CleanInstallState = {
  portfolio: { status: "empty" },
  paperAccounts: 0,
  projects: 0,
  automations: 0,
  brokerBridge: { connected: false, code: "bridge_offline" },
  shannon: { configured: false },
};

const PRESETS: DeskPreset[] = [
  {
    name: "technical_analysis_panel",
    title: "Technical Analysis Panel",
    description: "A panel of technical analysts.",
    agent_count: 4,
    variables: [],
    source: "bundled",
  },
];

const ROLES: DeskRolesResponse = {
  cards: [{ role_id: "technical_analyst", name_en: "Technical Analyst", group: "analysis" }],
  lenses: [],
  max_debate_rounds: 2,
};

const DEFINITION: DeskDefinition = {
  definition_id: "builtin/technical_analysis_panel",
  nodes: [
    { node_id: "chair", kind: "chair", mode: "chair", position: { x: 0, y: 0 } },
    { node_id: "ta", kind: "role", mode: "technical_analyst", position: { x: 120, y: 80 } },
  ],
  edges: [{ source: "ta", target: "chair" }],
};

const PAYOFF: OptionsPayoffResponse = {
  status: "ok",
  summary: {
    net_premium: -500,
    entry_commission: 0,
    entry_cost: 500,
    entry_side: "debit",
    breakevens: [105],
    max_profit: null,
    max_loss: -500,
    profit_unbounded: true,
    loss_unbounded: false,
  },
  greeks: { delta: 0.52, gamma: 0.03, theta: -0.12, vega: 0.18, rho: 0.07 },
  expiry_curve: { spot: [80, 100, 120], pnl: [-500, -500, 1500] },
  scenario_grid: {
    iv_values: [0.2, 0.3],
    spot: [80, 100, 120],
    pnl: [
      [-500, -500, 1500],
      [-500, -500, 1600],
    ],
  },
  limitations: ["European exercise"],
};

class IntersectionObserverMock {
  root = null;
  rootMargin = "";
  thresholds = [];
  private callback: IntersectionObserverCallback;

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
  }

  observe(target: Element) {
    this.callback(
      [{ isIntersecting: true, target } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }

  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

const originalMatchMedia = window.matchMedia;
const originalGetContext = HTMLCanvasElement.prototype.getContext;

function setReducedMotion(matches: boolean) {
  motionState.reduced = matches;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: matches && query.includes("prefers-reduced-motion"),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

function mockLiveData() {
  api.fetchLandingSummary.mockResolvedValue(SUMMARY);
  api.fetchLandingQuotes.mockResolvedValue(QUOTES);
  api.fetchAlphas.mockResolvedValue(ALPHAS);
  api.fetchAlphaReadiness.mockResolvedValue(READINESS);
  api.fetchDeskCatalog.mockResolvedValue(CATALOG);
  api.fetchDataCapabilities.mockResolvedValue(CAPABILITIES);
  api.fetchDataSourceSettings.mockResolvedValue(DATA_SOURCES);
  api.fetchCleanInstallState.mockResolvedValue(CLEAN_INSTALL);
  api.fetchDeskPresets.mockResolvedValue(PRESETS);
  api.fetchDeskRoles.mockResolvedValue(ROLES);
  api.fetchDeskDefinition.mockResolvedValue(DEFINITION);
  api.fetchOptionsPayoff.mockResolvedValue(PAYOFF);
}

function mockOffline() {
  const offline = () => Promise.reject(new Error("offline"));
  api.fetchLandingSummary.mockImplementation(offline);
  api.fetchLandingQuotes.mockImplementation(offline);
  api.fetchAlphas.mockImplementation(offline);
  api.fetchAlphaReadiness.mockImplementation(offline);
  api.fetchDeskCatalog.mockImplementation(offline);
  api.fetchDataCapabilities.mockImplementation(offline);
  api.fetchDataSourceSettings.mockImplementation(offline);
  api.fetchCleanInstallState.mockImplementation(offline);
  api.fetchDeskPresets.mockImplementation(offline);
  api.fetchDeskRoles.mockImplementation(offline);
  api.fetchDeskDefinition.mockImplementation(offline);
  api.fetchOptionsPayoff.mockImplementation(offline);
}

function renderLanding() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <LandingPage />
    </MemoryRouter>,
  );
}

beforeAll(() => {
  vi.stubGlobal("IntersectionObserver", IntersectionObserverMock);
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => null,
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  setReducedMotion(false);
  mockLiveData();
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
});

afterAll(() => {
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: originalGetContext,
  });
  vi.unstubAllGlobals();
});

describe("LandingPage", () => {
  it("renders the hero claim over the animated background with live counts and the primary CTA", async () => {
    renderLanding();

    expect(
      screen.getByRole("heading", { level: 1, name: /ask in plain english\s+backtest the idea/i }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /launch the agent/i })[0]).toHaveAttribute("href", "/app");
    expect(screen.queryByRole("link", { name: /open the terminal/i })).not.toBeInTheDocument();
    expect(document.querySelector(".landing-kicker")).not.toBeInTheDocument();
    expect(screen.queryByText(/contour desk/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/not live data/i)).not.toBeInTheDocument();

    const proof = screen.getByLabelText("Live system counts");
    expect((await within(proof).findAllByText("478")).length).toBeGreaterThan(0);
    expect(within(proof).getAllByText("26").length).toBeGreaterThan(0);
    expect(within(proof).getAllByText("13").length).toBeGreaterThan(0);
    expect(within(proof).getAllByText("31").length).toBeGreaterThan(0);
    expect(within(proof).getAllByText("20").length).toBeGreaterThan(0);
    expect(await within(proof).findByText("API v0.1.20")).toBeInTheDocument();
    expect(within(proof).getByText("Live")).toBeInTheDocument();

    expect(document.querySelector(".hero-copy")).toBeInTheDocument();
    expect(document.querySelector(".hero-artifact")).not.toBeInTheDocument();
    const motionBg = document.querySelector(".hero-motion-bg") as HTMLElement | null;
    expect(motionBg).toBeInTheDocument();
    const video = motionBg?.querySelector("video") as HTMLVideoElement | null;
    expect(video).toBeInTheDocument();
    expect(video).toHaveAttribute("src", "/landing/hero-motion-bg.mp4");
    expect(video).toHaveAttribute("poster", "/landing/hero-motion-bg-poster.jpg");
    expect(video).toHaveAttribute("playsinline");
    expect(video?.muted).toBe(true);
    expect(video?.loop).toBe(true);
    expect(document.querySelector("#tape .tradingview-widget-container")).toBeInTheDocument();
  }, 30000);

  it("renders evidence, ground truth, desk, options, clean install, open source and FAQ from live data", async () => {
    renderLanding();

    expect(await screen.findByText("Momentum 001")).toBeInTheDocument();
    expect(screen.getAllByText("S&P 500").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Missing bars").length).toBeGreaterThan(0);
    expect(screen.getByRole("img", { name: /US equities, yfinance, free/i })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /US equities, yfinance, free/i })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /US equities, lse/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/\bLSE\b/)).not.toBeInTheDocument();
    expect(screen.getByText("Optional data keys")).toBeInTheDocument();
    expect(screen.getByText(/Provider keys are optional and managed in the/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "main dashboard" })).toHaveAttribute("href", "/settings?tab=data");
    expect(screen.queryByText(/Open the terminal/i)).not.toBeInTheDocument();

    expect(await screen.findByText("4 agents")).toBeInTheDocument();
    expect(await screen.findByText("Technical Analyst")).toBeInTheDocument();
    expect(screen.getByText("2 nodes / 1 edge")).toBeInTheDocument();

    expect(await screen.findByText("Long Call expiry payoff")).toBeInTheDocument();
    expect(screen.getByText("Portfolio Greeks")).toBeInTheDocument();
    expect(screen.getByText("Spot × IV scenario P&L")).toBeInTheDocument();
    expect(screen.getByText("European exercise")).toBeInTheDocument();

    expect(screen.getByText("Empty")).toBeInTheDocument();
    expect(screen.getAllByText("None").length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText("Offline")).toBeInTheDocument();
    expect(screen.getAllByText("Not configured").length).toBeGreaterThan(0);

    expect(screen.getByText("MCP tools")).toBeInTheDocument();
    expect(screen.getAllByText("76").length).toBeGreaterThan(0);
    expect(screen.getAllByText("MIT").length).toBeGreaterThan(0);

    expect(screen.getByText(/paper and shadow accounts never send broker orders/i)).toBeInTheDocument();
  }, 30000);

  it("refetches the payoff when an options preset is selected", async () => {
    renderLanding();
    expect(await screen.findByText("Long Call expiry payoff")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /iron condor/i }));

    expect(await screen.findByText("Iron Condor expiry payoff")).toBeInTheDocument();
    await waitFor(() => {
      expect(api.fetchOptionsPayoff).toHaveBeenCalledTimes(2);
    });
    const lastCall = api.fetchOptionsPayoff.mock.calls.at(-1)?.[0];
    expect(lastCall.legs).toHaveLength(4);
  }, 30000);

  it("switches install tabs and copies the install command", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    renderLanding();

    fireEvent.click(screen.getByRole("tab", { name: "Docker" }));
    expect(await screen.findByText(/docker compose up --build/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "MCP" }));
    expect(await screen.findByText(/or: vibe-trading-mcp/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /copy install commands/i }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("vibe-trading-mcp");
    });
    expect(await screen.findByText("Copied")).toBeInTheDocument();
  }, 30000);

  it("selects an alpha from the browse list and shows its inspector", async () => {
    renderLanding();
    const button = await screen.findByRole("button", { name: /momentum 001/i });
    fireEvent.click(button);

    const inspector = screen.getByText("Decay horizon").closest(".ev-inspector") as HTMLElement;
    expect(within(inspector).getByText("gtja191/alpha_001")).toBeInTheDocument();
    expect(within(inspector).getByText("12")).toBeInTheDocument();
    expect(within(inspector).getByText("60")).toBeInTheDocument();
  }, 30000);

  it("opens the mobile menu, closes it with Escape and returns focus to the trigger", async () => {
    renderLanding();
    const trigger = screen.getByRole("button", { name: /open menu/i });
    fireEvent.click(trigger);

    expect(screen.getByRole("navigation", { name: "Mobile" })).toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    fireEvent.keyDown(document, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("navigation", { name: "Mobile" })).not.toBeInTheDocument();
    });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  }, 30000);

  it("renders honest unavailable states with retry controls when every endpoint fails", async () => {
    mockOffline();
    renderLanding();

    expect(await screen.findByText("Live counts unavailable.")).toBeInTheDocument();
    expect(document.querySelector("#tape .tradingview-widget-container")).toBeInTheDocument();
    expect(await screen.findByText("Alpha catalog unavailable.")).toBeInTheDocument();
    expect((await screen.findAllByText("Readiness unavailable")).length).toBeGreaterThan(0);
    expect(await screen.findByText("Coverage map unavailable")).toBeInTheDocument();
    expect(await screen.findByText("Source settings unavailable")).toBeInTheDocument();
    expect(await screen.findByText("Desk catalog unavailable")).toBeInTheDocument();
    expect(await screen.findByText("Options engine unavailable.")).toBeInTheDocument();
    expect(await screen.findByText("Local state unavailable.")).toBeInTheDocument();
    expect(await screen.findByText("Topology unavailable.")).toBeInTheDocument();
    expect(await screen.findByText("Roles unavailable.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Retry" }).length).toBeGreaterThan(0);
    expect(screen.queryByText(/sample/i)).not.toBeInTheDocument();
  }, 30000);

  it("renders the static fallback and all content when reduced motion is requested", async () => {
    setReducedMotion(true);
    renderLanding();

    expect(
      screen.getByRole("heading", { level: 1, name: /ask in plain english\s+backtest the idea/i }),
    ).toBeInTheDocument();
    expect(await screen.findByText("Momentum 001")).toBeInTheDocument();
    expect(await screen.findByText("Long Call expiry payoff")).toBeInTheDocument();
    expect(document.querySelector(".hero-copy")).toBeInTheDocument();
    expect(document.querySelector(".hero-artifact")).not.toBeInTheDocument();
    expect(document.querySelector("#tape .tape-static")).toBeInTheDocument();
    expect(document.querySelector("#tape .tradingview-widget-container")).not.toBeInTheDocument();
    const motionBg = document.querySelector(".hero-motion-bg") as HTMLElement | null;
    expect(motionBg).toBeInTheDocument();
    expect(motionBg?.querySelector("video")).not.toBeInTheDocument();
    const poster = motionBg?.querySelector("img") as HTMLImageElement | null;
    expect(poster).toBeInTheDocument();
    expect(poster).toHaveAttribute("src", "/landing/hero-motion-bg-poster.jpg");
    expect(screen.queryByRole("button", { name: /pause market tape/i })).not.toBeInTheDocument();
  }, 30000);
});
