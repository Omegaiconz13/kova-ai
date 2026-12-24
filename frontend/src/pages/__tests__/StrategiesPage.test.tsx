import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import type {
  VaultCoverage,
  VaultEngineResponse,
  VaultStrategyDetail,
  VaultStrategySummary,
  VaultValidationResponse,
} from "@/lib/vault";
import { StrategiesPage } from "../StrategiesPage";

vi.mock("@/lib/api", () => ({
  api: {
    listAlphas: vi.fn(),
    getVaultCoverage: vi.fn(),
    searchVault: vi.fn(),
    getVaultStrategy: vi.fn(),
    materializeVaultStrategy: vi.fn(),
    validateVaultStrategy: vi.fn(),
  },
}));

vi.mock("@/components/strategies/StrategyComposer", async () => {
  const React = await import("react");
  const StrategyComposer = React.forwardRef(function MockStrategyComposer(
    _props: unknown,
    ref: React.Ref<unknown>,
  ) {
    React.useImperativeHandle(ref, () => ({ fill: vi.fn(), clear: vi.fn(), focus: vi.fn() }));
    return React.createElement("textarea", { "aria-label": "Describe a strategy idea" });
  });
  return { StrategyComposer };
});

const coverage: VaultCoverage = {
  vault: {
    repo: "https://github.com/brainbrick-trades/The-Quant-Trading-Vault",
    commit: "c9d6fa49486855899a92fea65004f440533049aa",
    license: "MIT",
  },
  total: 5806,
  summary: {
    language_status: {
      PineScript: { translated: 4502, unsupported: 781 },
      javascript: { translated: 10, not_portable: 352 },
      python: { translated: 2, not_portable: 129 },
    },
  },
  status_counts: { not_portable: 511, translated: 4514, unsupported: 781 },
  reason_counts: { multi_timeframe_security: 691, fmz_account_tool: 183 },
  languages: ["PineScript", "javascript", "python"],
  top_authors: [{ author: "ChaoZhang", count: 120 }],
  top_indicators: [
    { indicator: "ema", count: 900 },
    { indicator: "rsi", count: 400 },
  ],
};

const translatedSummary: VaultStrategySummary = {
  id: "8-hours-ema",
  slug: "8-hours-ema",
  name: "8-Hours-EMA",
  author: "alice",
  language: "javascript",
  description: "## Overview\n\n![IMG](https://example.com/chart.png)\n\nEMA crossover bot.",
  indicators: ["ema"],
  source_lines: 42,
  status: "translated",
  reason_code: null,
  reason: null,
};

const unsupportedSummary: VaultStrategySummary = {
  id: "mtf-breakout",
  slug: "mtf-breakout",
  name: "MTF Breakout",
  author: "bob",
  language: "PineScript",
  description: "Uses request.security.",
  indicators: [],
  source_lines: 80,
  status: "unsupported",
  reason_code: "multi_timeframe_security",
  reason: "uses request.security multi-timeframe data",
};

const translatedDetail: VaultStrategyDetail = {
  ...translatedSummary,
  source: '//@version=5\nstrategy("EMA")\nplot(close)',
  source_lines: 3,
  port: {
    template: "ma_cross",
    engine_hash: "abc123def4567890",
    engine_lines: 69,
    params: { fast_period: 12, slow_period: 169 },
    inputs: [{ name: "fast", title: "Fast length", default: 12, kind: "int" }],
    decl: { title: "8-Hours-EMA" },
    warnings: [],
  },
  backtest: {
    start: "2024-01-01 00:00:00",
    end: "2024-02-01 00:00:00",
    period: "1h",
    exchanges: [{ eid: "Futures_Binance", currency: "BTC_USDT" }],
  },
  arguments: [{ name: "fastLen", default: "12", description: "Fast length" }],
};

const unsupportedDetail: VaultStrategyDetail = {
  ...unsupportedSummary,
  source: "//@version=5\nrequest.security(syminfo.tickerid, 'D', close)",
  source_lines: 2,
};

const engine: VaultEngineResponse = {
  id: "8-hours-ema",
  slug: "8-hours-ema",
  name: "8-Hours-EMA",
  language: "javascript",
  status: "translated",
  template: "ma_cross",
  engine_source: "class SignalEngine:\n    pass\n",
  engine_hash: "abc123def4567890",
  engine_lines: 2,
  warnings: [],
  params: { fast_period: 12 },
};

const validation: VaultValidationResponse = {
  id: "8-hours-ema",
  ok: true,
  syntax_ok: true,
  ast_guard_ok: true,
  load_ok: true,
  contract_ok: true,
  signal_changes: 18,
  nonzero_bars: 12,
  error: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  window.scrollTo = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  vi.mocked(api.listAlphas).mockResolvedValue({ total: 1580 } as never);
  vi.mocked(api.getVaultCoverage).mockResolvedValue(coverage);
  vi.mocked(api.searchVault).mockResolvedValue({
    total: 2,
    count: 2,
    offset: 0,
    items: [translatedSummary, unsupportedSummary],
  });
  vi.mocked(api.getVaultStrategy).mockImplementation((async (id: string) =>
    id === "8-hours-ema" ? translatedDetail : unsupportedDetail) as never);
  vi.mocked(api.materializeVaultStrategy).mockResolvedValue(engine);
  vi.mocked(api.validateVaultStrategy).mockResolvedValue(validation);
});

function renderPage(initialEntry = "/strategies") {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <StrategiesPage />
    </MemoryRouter>,
  );
}

describe("StrategiesPage studio", () => {
  it("renders the command deck with live vault and factor counts", async () => {
    renderPage();
    expect(
      screen.getByRole("heading", { name: "Turn Ideas Into Quant Strategies" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Strategy Studio" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: "Quant Vault" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Paper runs" })).toBeInTheDocument();
    expect(screen.getByText("How to use Strategies")).toBeInTheDocument();

    const vaultLink = screen.getByRole("link", { name: /Quant Vault/ });
    expect(vaultLink).toHaveAttribute("href", "/strategies?tab=vault");
    expect(await screen.findByText("5,806 strategies · 4,514 translated")).toBeInTheDocument();
    expect(await screen.findByText("1,580 factors")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open in Options Lab/ })).toHaveAttribute(
      "href",
      "/options",
    );
    expect(screen.getByRole("link", { name: /Factor library/ })).toHaveAttribute(
      "href",
      "/quant-lab?tab=factors",
    );
    expect(screen.getByText("12 strategies")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Long Call/ })).toHaveAttribute(
      "href",
      "/strategies/long_call",
    );
    expect(screen.getAllByRole("link", { name: /Open strategy/ })).toHaveLength(12);
  }, 20000);

  it("filters presets by outlook, search and platform", async () => {
    renderPage();
    await screen.findByText("1,580 factors");
    fireEvent.click(screen.getByRole("button", { name: /^Bearish/ }));
    expect(screen.getByRole("link", { name: /Long Put/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Long Call/ })).not.toBeInTheDocument();
    expect(screen.getByText("2 strategies")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^All outlooks/ }));
    fireEvent.change(screen.getByLabelText("Search strategies"), { target: { value: "iron" } });
    expect(screen.getByRole("link", { name: /Iron Condor/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Iron Butterfly/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Long Call/ })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search strategies"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Platforms"), { target: { value: "mt5" } });
    expect(screen.getByText("No strategies here yet")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show all strategies" }));
    expect(screen.getByText("12 strategies")).toBeInTheDocument();
  }, 20000);
});

describe("StrategiesPage Quant Vault", () => {
  it("browses the vault, materializes an engine and validates it", async () => {
    renderPage();
    fireEvent.click(screen.getByRole("tab", { name: "Quant Vault" }));

    expect(await screen.findByText(/Browse 5,806 community strategies/)).toBeInTheDocument();
    expect(await screen.findByText("8-Hours-EMA")).toBeInTheDocument();
    expect(screen.getByText("MTF Breakout")).toBeInTheDocument();
    expect(screen.getByText("Showing 2 of 2")).toBeInTheDocument();
    expect(api.searchVault).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 25, offset: 0 }),
      expect.anything(),
    );

    fireEvent.click(screen.getByRole("button", { name: /8-Hours-EMA/ }));
    expect(await screen.findByText("EMA crossover bot.")).toBeInTheDocument();
    expect(screen.queryByText(/IMG/)).not.toBeInTheDocument();
    expect(api.getVaultStrategy).toHaveBeenCalledWith("8-hours-ema", true, expect.anything());

    fireEvent.click(screen.getByRole("tab", { name: "Source" }));
    expect(await screen.findByText(/strategy\("EMA"\)/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Materialize engine" }));
    expect(api.materializeVaultStrategy).toHaveBeenCalledWith("8-hours-ema");
    expect(await screen.findByText("class SignalEngine:")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Translated engine" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: "Run validation" }));
    expect(api.validateVaultStrategy).toHaveBeenCalledWith("8-hours-ema");
    expect(await screen.findByText("All checks passed")).toBeInTheDocument();
    expect(screen.getByText(/Signal changes/)).toBeInTheDocument();
    expect(screen.getByText("18")).toBeInTheDocument();
  }, 20000);

  it("shows the reason and disables engine actions for non-translated strategies", async () => {
    renderPage("/strategies?tab=vault&strategy=mtf-breakout");
    const panel = await screen.findByRole("tabpanel");
    expect(
      await within(panel).findByText("uses request.security multi-timeframe data"),
    ).toBeInTheDocument();
    expect(within(panel).getByText(/multi_timeframe_security/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Materialize engine" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Run validation" })).toBeDisabled();
    expect(api.getVaultStrategy).toHaveBeenCalledWith("mtf-breakout", true, expect.anything());
  }, 20000);

  it("filters vault results by status and search", async () => {
    renderPage("/strategies?tab=vault");
    await screen.findByText("8-Hours-EMA");

    fireEvent.click(screen.getByRole("button", { name: /^Translated/ }));
    await waitFor(() => {
      expect(api.searchVault).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "translated", offset: 0 }),
        expect.anything(),
      );
    });

    fireEvent.change(screen.getByLabelText("Search the Quant Vault"), {
      target: { value: "ema" },
    });
    await waitFor(
      () => {
        expect(api.searchVault).toHaveBeenLastCalledWith(
          expect.objectContaining({ q: "ema", status: "translated" }),
          expect.anything(),
        );
      },
      { timeout: 5000 },
    );
  }, 20000);
});

describe("StrategiesPage paper runs", () => {
  it("shows the empty state with a path back to the strategy library", async () => {
    renderPage("/strategies?tab=paper");
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole("heading", { name: "Paper runs" })).toBeInTheDocument();
    expect(screen.getByText("No paper runs yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Browse strategies/ })).toHaveAttribute(
      "href",
      "/strategies",
    );
  }, 20000);
});
