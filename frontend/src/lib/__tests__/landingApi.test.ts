import {
  LandingApiError,
  fetchAlphas,
  fetchAlphaReadiness,
  fetchCleanInstallState,
  fetchDataCapabilities,
  fetchDataSourceSettings,
  fetchDeskCatalog,
  fetchDeskDefinition,
  fetchDeskPresets,
  fetchDeskRoles,
  fetchLandingQuotes,
  fetchLandingSummary,
  fetchOptionsPayoff,
} from "../landingApi";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => body,
  } as unknown as Response;
}

function htmlResponse(status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "text/html" }),
    json: async () => {
      throw new Error("not json");
    },
  } as unknown as Response;
}

type Routes = Record<string, () => Response | Promise<Response>>;

function routeFetch(routes: Routes) {
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const key = Object.keys(routes).find((candidate) =>
      candidate.endsWith("*") ? url.startsWith(candidate.slice(0, -1)) : url === candidate,
    );
    if (!key) throw new Error(`Unexpected fetch: ${url}`);
    return routes[key]();
  });
}

const SUMMARY_ROUTES: Routes = {
  "/api": () => jsonResponse({ service: "vibe-trading", version: "0.1.20", health: "ok" }),
  "/alpha/list?limit=1000": () =>
    jsonResponse({
      status: "ok",
      alphas: [{ id: "gtja191/alpha_001", zoo: "gtja191", theme: "momentum", universe: "sp500" }],
      total: 478,
      returned: 1,
      truncated: false,
    }),
  "/api/desk/catalog": () =>
    jsonResponse({
      templates: ["builtin/technical_analysis_panel", "builtin/earnings_review"],
      definitions: [],
    }),
  "/api/connections": () =>
    jsonResponse({
      profiles: [
        { id: "1", connector: "ibkr", label: "IBKR paper", environment: "paper", transport: "bridge" },
        { id: "2", connector: "ibkr", label: "IBKR live", environment: "live", transport: "bridge" },
        { id: "3", connector: "alpaca", label: "Alpaca", environment: "paper", transport: "http" },
      ],
    }),
  "/data/capabilities": () =>
    jsonResponse({
      historical_bars: {
        markets: { us_equity: ["yfinance", "lse"], crypto: ["yfinance", "local"] },
      },
    }),
};

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchLandingSummary", () => {
  it("aggregates counts from the existing read-only endpoints", async () => {
    routeFetch(SUMMARY_ROUTES);
    const summary = await fetchLandingSummary();

    expect(summary.ok).toBe(true);
    expect(summary.service).toEqual({ status: "ready", version: "0.1.20", update_available: false });
    expect(summary.counts).toEqual({
      data_sources: 3,
      engines: 13,
      alphas: 478,
      desk_roles: null,
      desk_templates: 2,
      broker_connectors: 2,
      mcp_tools: 76,
      ui_languages: 11,
    });
    expect(summary.desk_templates.map((template) => template.title)).toEqual([
      "Technical Analysis Panel",
      "Earnings Review",
    ]);
    expect(summary.degraded).toEqual([]);
  });

  it("reports degraded sections when one endpoint fails", async () => {
    routeFetch({
      ...SUMMARY_ROUTES,
      "/api/connections": () => Promise.reject(new Error("offline")),
    });
    const summary = await fetchLandingSummary();

    expect(summary.degraded).toEqual(["broker_connectors"]);
    expect(summary.counts.broker_connectors).toBeNull();
    expect(summary.counts.alphas).toBe(478);
  });

  it("throws a LandingApiError when every endpoint fails", async () => {
    routeFetch({});
    await expect(fetchLandingSummary()).rejects.toMatchObject({
      name: "LandingApiError",
      code: "unavailable",
    });
  });

  it("rejects the SPA HTML fallback instead of treating it as data", async () => {
    routeFetch({
      ...SUMMARY_ROUTES,
      "/api/desk/catalog": () => htmlResponse(200),
    });
    const summary = await fetchLandingSummary();
    expect(summary.degraded).toContain("desk_templates");
    expect(summary.counts.desk_templates).toBeNull();
  });
});

describe("fetchLandingQuotes", () => {
  it("maps raw quotes, sparklines and timestamps", async () => {
    routeFetch({
      "/api/markets/quotes*": () =>
        jsonResponse({
          ok: true,
          source: "lse-data",
          quotes: {
            SPY: {
              price: 512.34,
              pct: 0.42,
              open: 510,
              high: 513,
              low: 509,
              volume: 1000,
              spark: [510, 511, 512.34],
              live: true,
              source: "lse-data",
              updatedAt: 1766390400000,
            },
          },
          errors: {},
          needsApiKey: false,
        }),
    });

    const response = await fetchLandingQuotes(["SPY"]);
    expect(response.ok).toBe(true);
    expect(response.source).toBe("lse-data");
    expect(response.quotes).toHaveLength(1);
    expect(response.quotes[0]).toMatchObject({
      symbol: "SPY",
      price: 512.34,
      pct: 0.42,
      spark: [510, 511, 512.34],
      live: true,
      source: "lse-data",
      updatedAt: 1766390400000,
      updated_at: 1766390400,
    });
  });

  it("keeps partial quotes and errors when the feed is degraded", async () => {
    routeFetch({
      "/api/markets/quotes*": () =>
        jsonResponse({
          ok: false,
          source: "lse-data",
          quotes: { SPY: { price: 512.34, pct: 0.42, spark: [] } },
          errors: { BTCUSDT: { code: "no_data", message: "No bars" } },
          needsApiKey: false,
        }),
    });

    const response = await fetchLandingQuotes(["SPY", "BTCUSDT"]);
    expect(response.ok).toBe(false);
    expect(response.quotes).toHaveLength(1);
    expect(response.errors.BTCUSDT.code).toBe("no_data");
  });

  it("throws when the feed returns no quotes and ok is false", async () => {
    routeFetch({
      "/api/markets/quotes*": () =>
        jsonResponse({ ok: false, source: "lse-data", quotes: {}, errors: {}, needsApiKey: true, message: "Key required" }),
    });
    await expect(fetchLandingQuotes(["SPY"])).rejects.toMatchObject({
      name: "LandingApiError",
      code: "unavailable",
      message: "Key required",
    });
  });

  it("defaults a missing source to the unified Kova feed instead of LSE Data", async () => {
    routeFetch({
      "/api/markets/quotes*": () =>
        jsonResponse({
          ok: true,
          quotes: { SPY: { price: 512.34, pct: 0.42, spark: [510, 512.34], live: true } },
          errors: {},
          needsApiKey: false,
        }),
    });
    const response = await fetchLandingQuotes(["SPY"]);
    expect(response.source).toBe("kova");
    expect(response.quotes[0]?.source).toBe("kova");
  });
});

describe("options payoff", () => {
  it("POSTs the legs as JSON and returns the computed payoff", async () => {
    routeFetch({
      "/options/payoff": () =>
        jsonResponse({
          status: "ok",
          summary: { entry_cost: 500 },
          greeks: { delta: 0.5 },
          expiry_curve: { spot: [100], pnl: [-500] },
          scenario_grid: { iv_values: [0.3], spot: [100], pnl: [[-500]] },
        }),
    });

    const result = await fetchOptionsPayoff({
      legs: [{ option_type: "call", strike: 100, qty: 1 }],
      entry_spot: 100,
      expiry_days: 30,
    });

    expect(result.summary.entry_cost).toBe(500);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/options/payoff");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ "Content-Type": "application/json" });
    expect(JSON.parse(init.body)).toMatchObject({
      legs: [{ option_type: "call", strike: 100, qty: 1 }],
      entry_spot: 100,
      expiry_days: 30,
    });
  });

  it("rejects a non-JSON response", async () => {
    routeFetch({ "/options/payoff": () => htmlResponse(200) });
    await expect(
      fetchOptionsPayoff({ legs: [], entry_spot: 100, expiry_days: 30 }),
    ).rejects.toMatchObject({ code: "not_json" });
  });
});

describe("clean install state", () => {
  it("reads real local endpoint state without inventing values", async () => {
    routeFetch({
      "/api/portfolio": () => jsonResponse({ status: "empty" }),
      "/api/paper-accounts": () => jsonResponse([]),
      "/api/projects": () => jsonResponse({ projects: [] }),
      "/api/automations": () => jsonResponse({ tasks: [], total: 0 }),
      "/api/journal/broker/brokers": () => jsonResponse({ ok: false, error: { code: "bridge_offline" } }),
      "/api/shannon/status": () => jsonResponse({ configured: false }),
    });

    const state = await fetchCleanInstallState();
    expect(state).toEqual({
      portfolio: { status: "empty" },
      paperAccounts: 0,
      projects: 0,
      automations: 0,
      brokerBridge: { connected: false, code: "bridge_offline" },
      shannon: { configured: false },
    });
  });

  it("returns null for endpoints that fail", async () => {
    routeFetch({
      "/api/portfolio": () => jsonResponse({ status: "empty" }),
      "/api/paper-accounts": () => Promise.reject(new Error("offline")),
      "/api/projects": () => jsonResponse({ projects: [] }),
      "/api/automations": () => Promise.reject(new Error("offline")),
      "/api/journal/broker/brokers": () => Promise.reject(new Error("offline")),
      "/api/shannon/status": () => Promise.reject(new Error("offline")),
    });

    const state = await fetchCleanInstallState();
    expect(state.portfolio).toEqual({ status: "empty" });
    expect(state.paperAccounts).toBeNull();
    expect(state.projects).toBe(0);
    expect(state.automations).toBeNull();
    expect(state.brokerBridge).toBeNull();
    expect(state.shannon).toBeNull();
  });
});

describe("desk and library fetchers", () => {
  it("keeps only bundled presets", async () => {
    routeFetch({
      "/api/desk/presets": () =>
        jsonResponse([
          { name: "a", title: "A", description: "", agent_count: 2, variables: [], source: "bundled" },
          { name: "b", title: "B", description: "", agent_count: 3, variables: [], source: "user" },
        ]),
    });
    const presets = await fetchDeskPresets();
    expect(presets.map((preset) => preset.name)).toEqual(["a"]);
  });

  it("normalizes the desk definition and defaults to the technical panel", async () => {
    routeFetch({
      "/api/desk/definitions/builtin/technical_analysis_panel": () =>
        jsonResponse({ definition_id: "builtin/technical_analysis_panel", nodes: [{ node_id: "chair", kind: "chair" }], edges: [] }),
    });
    const definition = await fetchDeskDefinition();
    expect(definition.definition_id).toBe("builtin/technical_analysis_panel");
    expect(definition.nodes).toHaveLength(1);
    expect(definition.edges).toEqual([]);
  });

  it("normalizes alpha, readiness, catalog, capabilities, settings and roles responses", async () => {
    routeFetch({
      "/alpha/list?limit=1000": () => jsonResponse({ alphas: [{ id: "a", zoo: "z", theme: "t", universe: "u" }], total: 1 }),
      "/alpha/readiness": () => jsonResponse({ universes: { sp500: { ready: true } }, zoo_counts: { z: 1 } }),
      "/api/desk/catalog": () => jsonResponse({ templates: ["builtin/a"] }),
      "/data/capabilities": () => jsonResponse({ historical_bars: { markets: { us_equity: ["yfinance"] } } }),
      "/settings/data-sources": () => jsonResponse({ lse_api_key_configured: true }),
      "/api/desk/roles": () => jsonResponse({ cards: [{ role_id: "r", name_en: "R", group: "g" }], lenses: [] }),
    });

    const alphas = await fetchAlphas();
    expect(alphas.total).toBe(1);
    expect(alphas.truncated).toBe(false);
    expect((await fetchAlphaReadiness()).universes.sp500.ready).toBe(true);
    expect((await fetchDeskCatalog()).templates).toEqual(["builtin/a"]);
    expect((await fetchDataCapabilities()).historical_bars?.markets?.us_equity).toEqual(["yfinance"]);
    expect((await fetchDataSourceSettings()).lse_api_key_configured).toBe(true);
    expect((await fetchDeskRoles()).cards).toHaveLength(1);
  });
});

describe("LandingApiError", () => {
  it("carries status and code", () => {
    const error = new LandingApiError("Request failed", 500, "server");
    expect(error.name).toBe("LandingApiError");
    expect(error.status).toBe(500);
    expect(error.code).toBe("server");
  });
});
