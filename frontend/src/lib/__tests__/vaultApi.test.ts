import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

async function loadApiModule() {
  vi.resetModules();
  return import("../api");
}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("vault api client", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", {
      getItem: vi.fn((key: string) => (key === "vibe_trading_api_auth_key" ? "vault-key" : "en")),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("builds the vault search query and sends the bearer header", async () => {
    const fetch = vi.fn().mockResolvedValue(
      jsonResponse({ total: 0, count: 0, offset: 0, items: [] }),
    );
    vi.stubGlobal("fetch", fetch);
    const { api } = await loadApiModule();
    await api.searchVault({
      q: "ema cross",
      language: "PineScript",
      status: "translated",
      indicator: "ema",
      limit: 25,
      offset: 50,
    });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(
      "/vault/strategies?q=ema+cross&language=PineScript&indicator=ema&status=translated&limit=25&offset=50",
    );
    expect(init.headers).toMatchObject({ Authorization: "Bearer vault-key" });
  });

  it("loads a strategy with source included and materializes its engine", async () => {
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse({})));
    vi.stubGlobal("fetch", fetch);
    const { api } = await loadApiModule();
    await api.getVaultStrategy("strategy/with space", true);
    await api.materializeVaultStrategy("8-hours-ema");
    expect(fetch.mock.calls[0][0]).toBe(
      "/vault/strategies/strategy%2Fwith%20space?include_source=true",
    );
    expect(fetch.mock.calls[1][0]).toBe("/vault/strategies/8-hours-ema/engine");
  });

  it("posts validation with bar and seed parameters", async () => {
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse({ ok: true })));
    vi.stubGlobal("fetch", fetch);
    const { api } = await loadApiModule();
    await api.validateVaultStrategy("8-hours-ema", { bars: 300, seed: 7 });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("/vault/strategies/8-hours-ema/validate?bars=300&seed=7");
    expect(init.method).toBe("POST");
  });

  it("loads vault coverage", async () => {
    const fetch = vi.fn().mockResolvedValue(jsonResponse({ total: 5806 }));
    vi.stubGlobal("fetch", fetch);
    const { api } = await loadApiModule();
    await api.getVaultCoverage();
    expect(fetch.mock.calls[0][0]).toBe("/vault/coverage");
  });
});
