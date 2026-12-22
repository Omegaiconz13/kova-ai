/**
 * Landing data layer — same-origin, read-only fetches for the public landing page.
 *
 * No auth headers, no localStorage, no secrets, no user data. Every call uses
 * AbortController timeouts and validates that the response is JSON (the SPA
 * fallback returns HTTP 200 HTML for unknown paths).
 */

export class LandingApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status = 0, code?: string) {
    super(message);
    this.name = "LandingApiError";
    this.status = status;
    this.code = code;
  }
}

type FetchOptions = {
  timeoutMs?: number;
  signal?: AbortSignal;
  method?: "GET" | "POST";
  body?: unknown;
};

async function fetchJson<T>(path: string, options: FetchOptions = {}): Promise<T> {
  const { timeoutMs = 8000, signal, method = "GET", body } = options;
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) controller.abort(signal.reason);
  else signal?.addEventListener("abort", onAbort, { once: true });
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(path, {
      method,
      headers: {
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      credentials: "same-origin",
      cache: "no-store",
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new LandingApiError(`Request failed (${response.status})`, response.status);
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) {
      throw new LandingApiError("Unexpected response format", response.status, "not_json");
    }
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof LandingApiError) throw error;
    if (controller.signal.aborted) {
      throw new LandingApiError("Request timed out", 0, "timeout");
    }
    throw new LandingApiError(error instanceof Error ? error.message : "Network error", 0, "network");
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

export type LandingQuote = {
  symbol: string;
  price: number;
  pct: number;
  open?: number;
  high?: number;
  low?: number;
  volume?: number;
  spark: number[];
  live: boolean;
  source: string;
  updated_at?: number;
  updatedAt?: number;
};

export type LandingQuotesResponse = {
  ok: boolean;
  source: string;
  quotes: LandingQuote[];
  errors: Record<string, { code?: string; message?: string }>;
  needsApiKey: boolean;
  message?: string;
};

export type DeskTemplate = {
  id: string;
  title: string;
  description: string;
  agent_count: number | null;
};

export type LandingSummary = {
  ok: boolean;
  generated_at: string;
  service: {
    status: string;
    version: string | null;
    update_available: boolean;
  };
  counts: {
    data_sources: number | null;
    engines: number | null;
    alphas: number | null;
    desk_roles: number | null;
    desk_templates: number | null;
    broker_connectors: number | null;
    mcp_tools: number | null;
    ui_languages: number | null;
  };
  desk_templates: DeskTemplate[];
  degraded: string[];
};

export type AlphaRecord = {
  id: string;
  zoo: string;
  theme: string | string[];
  universe: string | string[];
  nickname?: string;
  decay_horizon?: number;
  min_warmup_bars?: number;
};

export type AlphaListResponse = {
  status?: string;
  alphas: AlphaRecord[];
  total: number;
  returned: number;
  truncated: boolean;
};

export type AlphaReadiness = {
  universes: Record<string, { ready: boolean; reason?: string; description?: string; metadata_tag?: string }>;
  zoo_counts: Record<string, number>;
};

export type DeskCatalog = {
  templates: string[];
  definitions: string[];
};

export type DeskPreset = {
  name: string;
  title: string;
  description: string;
  agent_count: number;
  variables: Array<{ name: string; value_type: string; required: boolean; default: string | null }>;
  source: string;
};

export type DeskRole = {
  role_id: string;
  name_en: string;
  group: string;
  modes?: unknown[];
  skills?: unknown[];
};

export type DeskRolesResponse = {
  cards: DeskRole[];
  lenses: unknown[];
  max_debate_rounds?: number;
};

export type DeskNode = {
  node_id: string;
  kind: string;
  mode?: string;
  role_ref?: { role_id: string; revision?: number };
  position?: { x: number; y: number };
};

export type DeskEdge = {
  source: string;
  target: string;
  binding?: { output_port?: string; input_port?: string };
};

export type DeskDefinition = {
  definition_id: string;
  revision?: number;
  nodes: DeskNode[];
  edges: DeskEdge[];
};

export type DataCapabilities = {
  ok?: boolean;
  historical_bars?: {
    markets?: Record<string, string[]>;
  };
  history_datasets?: {
    sources?: Array<{
      source: string;
      markets?: string[];
      intervals?: string[] | null;
      requires_auth?: boolean;
      availability?: string;
      coverage?: string;
    }>;
    intervals?: string[];
  };
};

export type DataSourceSettings = {
  lse_api_key_configured?: boolean;
  lse_sdk_installed?: boolean;
  tushare_token_configured?: boolean;
  baostock_installed?: boolean;
  source_orders?: Array<{ market: string; effective_order?: string[] }>;
};

export type ConnectionProfile = {
  id: string;
  connector: string;
  label: string;
  environment: string;
  transport: string;
  readonly?: boolean;
  portfolio_eligible?: boolean;
};

export type ConnectionsResponse = {
  status?: string;
  connections?: unknown[];
  profiles?: ConnectionProfile[];
};

export type OptionLeg = {
  option_type: "call" | "put";
  strike: number;
  qty: number;
  premium?: number;
};

export type OptionsPayoffRequest = {
  legs: OptionLeg[];
  entry_spot: number;
  expiry_days: number;
  risk_free_rate?: number;
  volatility?: number;
  multiplier?: number;
  commission_rate?: number;
  spot_points?: number;
  scenario_iv_values?: number[];
};

export type OptionsPayoffResponse = {
  status: "ok";
  summary: {
    net_premium: number;
    entry_commission: number;
    entry_cost: number;
    entry_side: "debit" | "credit" | "flat";
    breakevens: number[];
    max_profit: number | null;
    max_loss: number | null;
    profit_unbounded: boolean;
    loss_unbounded: boolean;
  };
  greeks: {
    delta: number;
    gamma: number;
    theta: number;
    vega: number;
    rho: number;
  };
  expiry_curve: {
    spot: number[];
    pnl: number[];
  };
  scenario_grid: {
    iv_values: number[];
    spot: number[];
    pnl: number[][];
  };
  limitations?: string[];
};

export type CleanInstallState = {
  portfolio: { status: string } | null;
  paperAccounts: number | null;
  projects: number | null;
  automations: number | null;
  brokerBridge: { connected: boolean; code?: string } | null;
  shannon: { configured: boolean } | null;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatTemplateTitle(id: string): string {
  const slug = id.split("/").pop() ?? id;
  return slug
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function settledValue<T>(result: PromiseSettledResult<T>): T | null {
  return result.status === "fulfilled" ? result.value : null;
}

// ---------------------------------------------------------------------------
// Summary (client aggregate of existing read-only endpoints)
// ---------------------------------------------------------------------------

type ApiInfo = { service?: string; version?: string; health?: string };
type RawQuotes = {
  ok?: boolean;
  source?: string;
  quotes?: Record<string, {
    price?: number;
    pct?: number;
    open?: number;
    high?: number;
    low?: number;
    volume?: number;
    spark?: number[];
    live?: boolean;
    source?: string;
    updatedAt?: number;
  }>;
  errors?: Record<string, { code?: string; message?: string }>;
  needsApiKey?: boolean;
  message?: string;
};

export async function fetchLandingSummary(signal?: AbortSignal): Promise<LandingSummary> {
  const [api, alphas, catalog, connections, capabilities] = await Promise.allSettled([
    fetchJson<ApiInfo>("/api", { timeoutMs: 10000, signal }),
    fetchJson<AlphaListResponse>("/alpha/list?limit=1000", { timeoutMs: 15000, signal }),
    fetchJson<DeskCatalog>("/api/desk/catalog", { timeoutMs: 15000, signal }),
    fetchJson<ConnectionsResponse>("/api/connections", { timeoutMs: 10000, signal }),
    fetchJson<DataCapabilities>("/data/capabilities", { timeoutMs: 15000, signal }),
  ]);

  const apiValue = settledValue(api);
  const alphaValue = settledValue(alphas);
  const catalogValue = settledValue(catalog);
  const connectionsValue = settledValue(connections);
  const capabilitiesValue = settledValue(capabilities);

  const degraded: string[] = [];
  if (!apiValue) degraded.push("service");
  if (!alphaValue) degraded.push("alphas");
  if (!catalogValue) degraded.push("desk_templates");
  if (!connectionsValue) degraded.push("broker_connectors");
  if (!capabilitiesValue) degraded.push("data_sources");

  if (degraded.length === 5) {
    throw new LandingApiError("Live system data unavailable", 0, "unavailable");
  }

  const templates: DeskTemplate[] = (catalogValue?.templates ?? []).map((id) => ({
    id,
    title: formatTemplateTitle(id),
    description: "",
    agent_count: null,
  }));

  const connectors = new Set(
    (connectionsValue?.profiles ?? []).map((profile) => profile.connector).filter(Boolean),
  );

  const sourceSet = new Set<string>();
  for (const sources of Object.values(capabilitiesValue?.historical_bars?.markets ?? {})) {
    for (const source of sources) sourceSet.add(source);
  }

  return {
    ok: true,
    generated_at: new Date().toISOString(),
    service: {
      status: apiValue ? "ready" : "unknown",
      version: apiValue?.version ?? null,
      update_available: false,
    },
    counts: {
      data_sources: sourceSet.size > 0 ? sourceSet.size : null,
      engines: 13,
      alphas: alphaValue?.total ?? null,
      desk_roles: null,
      desk_templates: catalogValue ? templates.length : null,
      broker_connectors: connectionsValue ? connectors.size : null,
      mcp_tools: 76,
      ui_languages: 11,
    },
    desk_templates: templates,
    degraded,
  };
}

// ---------------------------------------------------------------------------
// Quotes
// ---------------------------------------------------------------------------

export const LANDING_SYMBOLS = ["SPY", "QQQ", "NVDA", "BTCUSDT"] as const;

export async function fetchLandingQuotes(
  symbols: readonly string[] = LANDING_SYMBOLS,
  signal?: AbortSignal,
): Promise<LandingQuotesResponse> {
  const query = encodeURIComponent(symbols.join(","));
  const raw = await fetchJson<RawQuotes>(`/api/markets/quotes?symbols=${query}`, {
    timeoutMs: 60000,
    signal,
  });

  const quotes: LandingQuote[] = Object.entries(raw.quotes ?? {}).map(([symbol, quote]) => ({
    symbol,
    price: Number(quote.price ?? 0),
    pct: Number(quote.pct ?? 0),
    open: quote.open != null ? Number(quote.open) : undefined,
    high: quote.high != null ? Number(quote.high) : undefined,
    low: quote.low != null ? Number(quote.low) : undefined,
    volume: quote.volume != null ? Number(quote.volume) : undefined,
    spark: Array.isArray(quote.spark) ? quote.spark.map(Number).filter(Number.isFinite) : [],
    live: Boolean(quote.live),
    source: quote.source ?? raw.source ?? "lse-data",
    updated_at: quote.updatedAt ? Math.floor(quote.updatedAt / 1000) : undefined,
    updatedAt: quote.updatedAt ?? undefined,
  }));

  const errors = raw.errors ?? {};
  if (!raw.ok && quotes.length === 0) {
    throw new LandingApiError(raw.message ?? "Market data unavailable", 0, "unavailable");
  }

  return {
    ok: Boolean(raw.ok) && quotes.length > 0,
    source: raw.source ?? "lse-data",
    quotes,
    errors,
    needsApiKey: Boolean(raw.needsApiKey),
    message: raw.message,
  };
}

// ---------------------------------------------------------------------------
// Evidence Field / Ground truth
// ---------------------------------------------------------------------------

export async function fetchAlphas(signal?: AbortSignal): Promise<AlphaListResponse> {
  const raw = await fetchJson<AlphaListResponse>("/alpha/list?limit=1000", { timeoutMs: 15000, signal });
  return {
    status: raw.status,
    alphas: Array.isArray(raw.alphas) ? raw.alphas : [],
    total: Number(raw.total ?? 0),
    returned: Number(raw.returned ?? 0),
    truncated: Boolean(raw.truncated),
  };
}

export async function fetchAlphaReadiness(signal?: AbortSignal): Promise<AlphaReadiness> {
  return fetchJson<AlphaReadiness>("/alpha/readiness", { timeoutMs: 15000, signal });
}

export async function fetchDataCapabilities(signal?: AbortSignal): Promise<DataCapabilities> {
  return fetchJson<DataCapabilities>("/data/capabilities", { timeoutMs: 15000, signal });
}

export async function fetchDataSourceSettings(signal?: AbortSignal): Promise<DataSourceSettings> {
  return fetchJson<DataSourceSettings>("/settings/data-sources", { timeoutMs: 15000, signal });
}

export async function fetchConnections(signal?: AbortSignal): Promise<ConnectionsResponse> {
  return fetchJson<ConnectionsResponse>("/api/connections", { timeoutMs: 8000, signal });
}

// ---------------------------------------------------------------------------
// Desk
// ---------------------------------------------------------------------------

export async function fetchDeskCatalog(signal?: AbortSignal): Promise<DeskCatalog> {
  const raw = await fetchJson<DeskCatalog>("/api/desk/catalog", { timeoutMs: 15000, signal });
  return {
    templates: Array.isArray(raw.templates) ? raw.templates : [],
    definitions: Array.isArray(raw.definitions) ? raw.definitions : [],
  };
}

export async function fetchDeskPresets(signal?: AbortSignal): Promise<DeskPreset[]> {
  const raw = await fetchJson<DeskPreset[]>("/api/desk/presets", { timeoutMs: 45000, signal });
  return (Array.isArray(raw) ? raw : []).filter((preset) => preset.source === "bundled");
}

export async function fetchDeskRoles(signal?: AbortSignal): Promise<DeskRolesResponse> {
  const raw = await fetchJson<DeskRolesResponse>("/api/desk/roles", { timeoutMs: 60000, signal });
  return {
    cards: Array.isArray(raw.cards) ? raw.cards : [],
    lenses: Array.isArray(raw.lenses) ? raw.lenses : [],
    max_debate_rounds: raw.max_debate_rounds,
  };
}

export async function fetchDeskDefinition(
  definitionId = "builtin/technical_analysis_panel",
  signal?: AbortSignal,
): Promise<DeskDefinition> {
  const raw = await fetchJson<DeskDefinition>(`/api/desk/definitions/${definitionId}`, {
    timeoutMs: 30000,
    signal,
  });
  return {
    definition_id: raw.definition_id ?? definitionId,
    revision: raw.revision,
    nodes: Array.isArray(raw.nodes) ? raw.nodes : [],
    edges: Array.isArray(raw.edges) ? raw.edges : [],
  };
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export async function fetchOptionsPayoff(
  body: OptionsPayoffRequest,
  signal?: AbortSignal,
): Promise<OptionsPayoffResponse> {
  const raw = await fetchJson<OptionsPayoffResponse & { status?: string; error?: string }>("/options/payoff", {
    method: "POST",
    body,
    timeoutMs: 45000,
    signal,
  });
  if (raw.status !== "ok") {
    throw new LandingApiError(raw.error ?? "Options engine unavailable", 0, "unavailable");
  }
  return raw as OptionsPayoffResponse;
}

// ---------------------------------------------------------------------------
// Clean install state
// ---------------------------------------------------------------------------

type PortfolioRaw = { status?: string };
type ProjectsRaw = { projects?: unknown[] } | unknown[];
type AutomationsRaw = { tasks?: unknown[]; total?: number };
type BrokerRaw = { ok?: boolean; connected?: boolean; error?: { code?: string } };
type ShannonRaw = { configured?: boolean };

export async function fetchCleanInstallState(signal?: AbortSignal): Promise<CleanInstallState> {
  const [portfolio, paper, projects, automations, broker, shannon] = await Promise.allSettled([
    fetchJson<PortfolioRaw>("/api/portfolio", { timeoutMs: 8000, signal }),
    fetchJson<unknown[]>("/api/paper-accounts", { timeoutMs: 8000, signal }),
    fetchJson<ProjectsRaw>("/api/projects", { timeoutMs: 8000, signal }),
    fetchJson<AutomationsRaw>("/api/automations", { timeoutMs: 8000, signal }),
    fetchJson<BrokerRaw>("/api/journal/broker/brokers", { timeoutMs: 8000, signal }),
    fetchJson<ShannonRaw>("/api/shannon/status", { timeoutMs: 8000, signal }),
  ]);

  const portfolioValue = settledValue(portfolio);
  const paperValue = settledValue(paper);
  const projectsValue = settledValue(projects);
  const automationsValue = settledValue(automations);
  const brokerValue = settledValue(broker);
  const shannonValue = settledValue(shannon);

  const projectCount = Array.isArray(projectsValue)
    ? projectsValue.length
    : Array.isArray(projectsValue?.projects)
      ? projectsValue.projects.length
      : null;

  return {
    portfolio: portfolioValue ? { status: portfolioValue.status ?? "unknown" } : null,
    paperAccounts: Array.isArray(paperValue) ? paperValue.length : null,
    projects: projectCount,
    automations: automationsValue
      ? Array.isArray(automationsValue.tasks)
        ? automationsValue.tasks.length
        : automationsValue.total ?? null
      : null,
    brokerBridge: brokerValue
      ? { connected: Boolean(brokerValue.connected ?? brokerValue.ok), code: brokerValue.error?.code }
      : null,
    shannon: shannonValue ? { configured: Boolean(shannonValue.configured) } : null,
  };
}
