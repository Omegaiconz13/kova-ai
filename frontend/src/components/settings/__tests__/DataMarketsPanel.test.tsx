import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import i18n from "@/i18n";
import { DataMarketsPanel } from "@/components/settings/DataMarketsPanel";
import { toast } from "sonner";

const apiMock = vi.hoisted(() => ({
  getDataSourceSettings: vi.fn(),
  updateDataSourceSettings: vi.fn(),
}));

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    api: apiMock,
  };
});

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
  },
}));

function provider(
  id: string,
  label: string,
  group: "keyed" | "builtin",
  overrides: Record<string, unknown> = {},
) {
  const credentialEnv = group === "keyed"
    ? ({ tushare: "TUSHARE_TOKEN", gildata: "GILDATA_TOKEN" }[id] ?? `${id.toUpperCase()}_API_KEY`)
    : null;
  return {
    id,
    label,
    description: `${label} description`,
    group,
    enabled: true,
    configured: true,
    requires_key: group === "keyed",
    credential_env: credentialEnv,
    credential_label: group === "keyed" ? `${label} API key` : null,
    credential_configured: group === "keyed",
    status: "ready",
    status_detail: null,
    ...overrides,
  };
}

function dataSourceSettings(overrides: Record<string, unknown> = {}) {
  return {
    tushare_token_configured: true,
    gildata_token_configured: true,
    lse_api_key_configured: true,
    lse_sdk_installed: true,
    baostock_supported: true,
    baostock_installed: true,
    baostock_message: "BaoStock available",
    env_path: "agent/.env",
    gildata_features: ["fin_query"],
    disabled_sources: [],
    providers: [
      provider("lse", "LSE Data", "keyed"),
      provider("tushare", "Tushare", "keyed"),
      provider("gildata", "Gildata", "keyed"),
      provider("fmp", "FMP", "keyed"),
      provider("yahoo", "Yahoo Finance", "builtin"),
      provider("sina", "Sina", "builtin"),
      provider("yfinance", "yfinance", "builtin"),
      provider("local", "Local files", "builtin"),
    ],
    source_orders: [
      {
        market: "us_equity",
        env_var: "MARKET_DATA_ORDER_US_EQUITY",
        default_order: ["yahoo", "sina", "yfinance", "local"],
        effective_order: ["yahoo", "sina", "yfinance", "local"],
        override: null,
        override_invalid: false,
      },
      {
        market: "a_share",
        env_var: "MARKET_DATA_ORDER_A_SHARE",
        default_order: ["tencent", "tushare", "local"],
        effective_order: ["tencent", "tushare", "local"],
        override: null,
        override_invalid: false,
      },
    ],
    ...overrides,
  };
}

describe("DataMarketsPanel", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    apiMock.getDataSourceSettings.mockReset();
    apiMock.updateDataSourceSettings.mockReset();
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
  });

  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage("en");
  });

  it("toggles a provider and persists the disabled source list", async () => {
    const initial = dataSourceSettings();
    const updated = dataSourceSettings({
      disabled_sources: ["fmp"],
      providers: initial.providers.map((item) =>
        item.id === "fmp" ? { ...item, enabled: false, status: "disabled" } : item,
      ),
    });
    apiMock.getDataSourceSettings.mockResolvedValue(initial);
    apiMock.updateDataSourceSettings.mockResolvedValue(updated);

    render(<DataMarketsPanel />);

    const toggle = await screen.findByRole("switch", { name: "Turn FMP on or off" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);

    await waitFor(() => expect(apiMock.updateDataSourceSettings).toHaveBeenCalledWith({
      disabled_sources: ["fmp"],
    }));
    await waitFor(() =>
      expect(screen.getByRole("switch", { name: "Turn FMP on or off" }))
        .toHaveAttribute("aria-checked", "false"),
    );
  });

  it("restores the toggle when saving a provider switch fails", async () => {
    apiMock.getDataSourceSettings.mockResolvedValue(dataSourceSettings());
    apiMock.updateDataSourceSettings.mockRejectedValue(new Error("Could not save"));

    render(<DataMarketsPanel />);

    const toggle = await screen.findByRole("switch", { name: "Turn FMP on or off" });
    fireEvent.click(toggle);

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByRole("switch", { name: "Turn FMP on or off" }))
      .toHaveAttribute("aria-checked", "true");
  });

  it("hides the free built-in providers and the backend env path", async () => {
    apiMock.getDataSourceSettings.mockResolvedValue(dataSourceSettings());

    render(<DataMarketsPanel />);

    await screen.findByText("Data providers");
    expect(screen.queryByText("Built-in providers")).not.toBeInTheDocument();
    expect(screen.queryByText("Disabled built-in providers")).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Turn yfinance on or off" })).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Turn Yahoo Finance on or off" })).not.toBeInTheDocument();
    expect(screen.queryByText("agent/.env")).not.toBeInTheDocument();
  });

  it("offers a recovery control for a previously disabled built-in provider", async () => {
    const initial = dataSourceSettings({
      disabled_sources: ["yahoo"],
      providers: dataSourceSettings().providers.map((item) =>
        item.id === "yahoo" ? { ...item, enabled: false, status: "disabled" } : item,
      ),
    });
    const updated = dataSourceSettings();
    apiMock.getDataSourceSettings.mockResolvedValue(initial);
    apiMock.updateDataSourceSettings.mockResolvedValue(updated);

    render(<DataMarketsPanel />);

    expect(await screen.findByText("Disabled built-in providers")).toBeInTheDocument();
    expect(screen.getByText("Yahoo Finance")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Re-enable" }));

    await waitFor(() => expect(apiMock.updateDataSourceSettings).toHaveBeenCalledWith({
      disabled_sources: [],
    }));
    await waitFor(() =>
      expect(screen.queryByText("Disabled built-in providers")).not.toBeInTheDocument(),
    );
  });

  it("shows read-only automatic priority and omits disabled providers", async () => {
    const initial = dataSourceSettings({
      disabled_sources: ["yahoo"],
      providers: dataSourceSettings().providers.map((item) =>
        item.id === "yahoo" ? { ...item, enabled: false, status: "disabled" } : item,
      ),
    });
    apiMock.getDataSourceSettings.mockResolvedValue(initial);

    render(<DataMarketsPanel />);

    await screen.findByText("Data providers");
    expect(screen.queryByRole("button", { name: /Move up/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Move down/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show fallback order by market" }));

    expect(screen.getByText("US Equities")).toBeInTheDocument();
    expect(screen.getByText("Sina · yfinance · Local files")).toBeInTheDocument();
    expect(screen.queryByText(/Yahoo Finance ·/)).not.toBeInTheDocument();
  });

  it("shows key inputs for every editable keyed provider without extra clicks", async () => {
    apiMock.getDataSourceSettings.mockResolvedValue(dataSourceSettings());

    render(<DataMarketsPanel />);

    expect(await screen.findByLabelText("London Strategic Edge API key")).toBeInTheDocument();
    expect(screen.getByLabelText("Tushare token")).toBeInTheDocument();
    expect(screen.getByLabelText("Gildata token")).toBeInTheDocument();
    expect(screen.getByLabelText("FMP API key")).toBeInTheDocument();
    expect(screen.getByText(/Enter an API key or token below/i)).toBeInTheDocument();
  });

  it("saves a new keyed provider credential inline", async () => {
    const initial = dataSourceSettings({
      providers: dataSourceSettings().providers.map((item) =>
        item.id === "fmp"
          ? { ...item, credential_configured: false, status: "needs_key" }
          : item,
      ),
    });
    const updated = dataSourceSettings();
    apiMock.getDataSourceSettings.mockResolvedValue(initial);
    apiMock.updateDataSourceSettings.mockResolvedValue(updated);

    render(<DataMarketsPanel />);

    fireEvent.change(await screen.findByLabelText("FMP API key"), {
      target: { value: "fmp-secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(apiMock.updateDataSourceSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        fmp_api_key: "fmp-secret",
        gildata_features: ["fin_query"],
      }),
    ));
    await waitFor(() => expect(screen.getByLabelText("FMP API key")).toHaveValue(""));
  });

  it("clears a saved keyed provider credential", async () => {
    const initial = dataSourceSettings();
    apiMock.getDataSourceSettings.mockResolvedValue(initial);
    apiMock.updateDataSourceSettings.mockResolvedValue(initial);

    render(<DataMarketsPanel />);

    fireEvent.click(await screen.findByRole("checkbox", { name: "Clear saved LSE API key" }));
    fireEvent.click(screen.getByRole("button", { name: /save data source settings/i }));

    await waitFor(() => expect(apiMock.updateDataSourceSettings).toHaveBeenCalledWith(
      expect.objectContaining({ clear_lse_api_key: true }),
    ));
  });
});
