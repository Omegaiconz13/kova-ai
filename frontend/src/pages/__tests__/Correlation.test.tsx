import { act, fireEvent, render, screen } from "@testing-library/react";
import { shannon } from "@/lib/shannon";
vi.mock("@/lib/shannon", () => ({ shannon: { status: vi.fn() } }));
import { Correlation } from "../Correlation";
import { clearAnalysisState } from "@/hooks/useAnalysisState";
import type { CorrelationAnalysisResponse } from "@/lib/api";
import { pearson } from "@/lib/correlation";

const apiMock = vi.hoisted(() => ({ getCorrelationAnalysis: vi.fn() }));
vi.mock("@/lib/api", () => ({ api: apiMock }));
vi.mock("@/components/charts/CorrelationMatrix", () => ({
  CorrelationMatrix: ({ labels }: { labels: string[] }) => <div data-testid="correlation-result">{labels.join(",")}</div>,
}));
vi.mock("@/components/charts/ShannonPortfolio", () => ({ ShannonPortfolio: () => <div>Shannon diagnosis panel</div> }));
vi.mock("@/components/charts/RegimeTimeline", () => ({ RegimeTimeline: () => <div>timeline</div> }));
vi.mock("@/components/charts/RollingCorrelationChart", () => ({
  RollingCorrelationChart: ({ labelA, labelB, window, values, staticCorrelation }: { labelA: string; labelB: string; window: number; values: (number | null)[]; staticCorrelation: number | null }) => (
    <div data-testid="rolling-chart">{labelA}/{labelB}@{window}:{values.length}:{staticCorrelation === null ? "none" : staticCorrelation.toFixed(3)}</div>
  ),
}));
vi.mock("@/components/charts/ReturnScatterChart", () => ({
  ReturnScatterChart: ({ labelA, labelB, points, fit }: { labelA: string; labelB: string; points: unknown[]; fit: { r2: number } | null }) => (
    <div data-testid="scatter-chart">{labelA}/{labelB}:{points.length}:{fit ? fit.r2.toFixed(3) : "none"}</div>
  ),
}));

function response(label: string): CorrelationAnalysisResponse {
  return { correlation: { labels: [label], matrix: [[1]] }, regime: null, errors: {},
    coverage: { requested: [label], missing: [], observations: 30, first_date: "2026-01-01", last_date: "2026-02-12", diagnostics: {} } };
}
function responseWithRegime(label: string): CorrelationAnalysisResponse {
  return {
    ...response(label),
    regime: {
      labels: ["risk_on"], dates: ["2026-01-01"], density: [0.5], smoothed: [0.5], fused: [0.5], episodes: [],
      params: { days: 30, corr_window: 20, edge_threshold: 0.5, smooth_window: 5, enter_threshold: 0.5, exit_threshold: 0.4 },
    },
  };
}
function seriesDates(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `2026-01-${String(i + 1).padStart(2, "0")}`);
}
function responseWithSeries(count = 30): CorrelationAnalysisResponse {
  const dates = seriesDates(count);
  const a = dates.map((_, i) => Math.sin(i) * 0.01);
  const b = dates.map((_, i) => Math.cos(i) * 0.01);
  return {
    correlation: {
      labels: ["AAPL", "MSFT", "SPY"],
      matrix: [[1, 0.4, 0.8], [0.4, 1, -0.6], [0.8, -0.6, 1]],
      window: 90, method: "pearson",
      dates,
      returns: { AAPL: a, MSFT: b, SPY: a.map((v) => v * 0.8) },
    },
    regime: null, errors: {},
    coverage: { requested: ["AAPL", "MSFT", "SPY"], missing: [], observations: count, first_date: dates[0], last_date: dates[count - 1], diagnostics: {} },
  };
}
beforeEach(() => { vi.mocked(shannon.status).mockResolvedValue({configured: false}); clearAnalysisState("correlation"); apiMock.getCorrelationAnalysis.mockReset(); });

it("marks old results and rejects a late response after editing the query", async () => {
  apiMock.getCorrelationAnalysis.mockResolvedValueOnce(response("OLD"));
  let resolve!: (r: CorrelationAnalysisResponse) => void;
  apiMock.getCorrelationAnalysis.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
  render(<Correlation />);
  fireEvent.click(screen.getByRole("button", { name: "Compute" }));
  expect(await screen.findByTestId("correlation-result")).toHaveTextContent("OLD");
  fireEvent.click(screen.getByRole("button", { name: "Compute" }));
  const signal = apiMock.getCorrelationAnalysis.mock.calls[1][4] as AbortSignal;
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "AAPL,SPY" } });
  expect(signal.aborted).toBe(true);
  expect(screen.getByText("Showing the previous parameters’ result", { exact: false })).toBeInTheDocument();
  await act(async () => resolve(response("STALE")));
  expect(screen.getByTestId("correlation-result")).toHaveTextContent("OLD");
});
it("retains a matrix when the regime cannot be calculated and restores it on return", async () => {
  apiMock.getCorrelationAnalysis.mockResolvedValue({ ...response("VALID"), errors: { regime: "Not enough overlapping observations" } });
  const page = render(<Correlation />);
  fireEvent.click(screen.getByRole("button", { name: "Compute" }));
  expect(await screen.findByTestId("correlation-result")).toHaveTextContent("VALID");
  expect(screen.getByRole("alert")).toHaveTextContent("Not enough overlapping observations");
  page.unmount(); render(<Correlation />);
  expect(screen.getByTestId("correlation-result")).toHaveTextContent("VALID");
  expect(apiMock.getCorrelationAnalysis).toHaveBeenCalledTimes(1);
});
it("rejects duplicate assets and accepts Chinese delimiters", () => {
  apiMock.getCorrelationAnalysis.mockResolvedValue(response("OK"));
  render(<Correlation />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "aapl，AAPL.US" } });
  expect(screen.getByRole("button", { name: "Compute" })).toBeDisabled();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "AAPL；SPY MSFT" } });
  fireEvent.click(screen.getByRole("button", { name: "Compute" }));
  expect(apiMock.getCorrelationAnalysis).toHaveBeenCalledWith("AAPL,SPY,MSFT", 90, "pearson", false, expect.any(AbortSignal));
});

it("keeps correlation as default and retains its result across diagnosis tab switches", async () => {
  vi.mocked(shannon.status).mockResolvedValue({configured: true});
  apiMock.getCorrelationAnalysis.mockResolvedValue(response("RETAINED"));
  render(<Correlation />);
  expect(screen.queryByText("Shannon diagnosis panel")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Compute" }));
  expect(await screen.findByTestId("correlation-result")).toHaveTextContent("RETAINED");
  fireEvent.click(screen.getByRole("tab", { name: "Portfolio diagnosis (Shannon)" }));
  expect(screen.getByText("Shannon diagnosis panel")).toBeVisible();
  expect(screen.getByTestId("correlation-result")).not.toBeVisible();
  fireEvent.click(screen.getByRole("tab", { name: "Correlation Matrix" }));
  expect(screen.getByTestId("correlation-result")).toBeVisible();
  expect(apiMock.getCorrelationAnalysis).toHaveBeenCalledTimes(1);
});

it("hides the diagnosis tab while the capability is unavailable", async () => {
  apiMock.getCorrelationAnalysis.mockResolvedValue(response("FREE"));
  render(<Correlation />);
  fireEvent.click(screen.getByRole("button", { name: "Compute" }));
  expect(await screen.findByTestId("correlation-result")).toHaveTextContent("FREE");
  expect(screen.queryByRole("tab", { name: /Shannon/ })).not.toBeInTheDocument();
});

it("hides the regime timeline when the checkbox is unchecked", async () => {
  apiMock.getCorrelationAnalysis.mockResolvedValue(responseWithRegime("VALID"));
  render(<Correlation />);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Compute" }));
  expect(await screen.findByText("timeline")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox"));
  expect(screen.queryByText("timeline")).not.toBeInTheDocument();
});

it("labels correlation windows as observation counts", async () => {
  apiMock.getCorrelationAnalysis.mockResolvedValue(response("OK"));
  render(<Correlation />);
  expect(screen.getByRole("button", { name: "90 obs" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "90d" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "60 obs" }));
  fireEvent.click(screen.getByRole("button", { name: "Compute" }));
  expect(apiMock.getCorrelationAnalysis).toHaveBeenCalledWith(
    "000001.SZ,600519.SH,000858.SZ,601318.SH", 60, "pearson", false, expect.any(AbortSignal),
  );
});

it("shows the workspace empty state before the first computation", () => {
  render(<Correlation />);
  expect(screen.getByText("See how your instruments move together")).toBeInTheDocument();
  expect(screen.queryByTestId("correlation-result")).not.toBeInTheDocument();
});

it("renders rolling correlation and return scatter for the strongest pair and switches pairs", async () => {
  apiMock.getCorrelationAnalysis.mockResolvedValue(responseWithSeries());
  render(<Correlation />);
  fireEvent.click(screen.getByRole("button", { name: "Compute" }));
  expect(await screen.findByTestId("correlation-result")).toHaveTextContent("AAPL,MSFT,SPY");
  expect(screen.getByTestId("rolling-chart")).toHaveTextContent("AAPL/SPY@20:30");
  expect(screen.getByTestId("scatter-chart")).toHaveTextContent("AAPL/SPY:30:");

  fireEvent.click(screen.getByRole("button", { name: /MSFT.*SPY/ }));
  expect(screen.getByTestId("rolling-chart")).toHaveTextContent("MSFT/SPY@20:30");
  expect(screen.getByTestId("scatter-chart")).toHaveTextContent("MSFT/SPY:30:");

  fireEvent.click(screen.getByRole("button", { name: "30 bars" }));
  expect(screen.getByTestId("rolling-chart")).toHaveTextContent("MSFT/SPY@30:30");

  fireEvent.change(screen.getByLabelText("Asset A"), { target: { value: "AAPL" } });
  expect(screen.getByTestId("rolling-chart")).toHaveTextContent("AAPL/SPY@30:30");
});

it("explains an insufficient rolling window and recovers with a shorter one", async () => {
  apiMock.getCorrelationAnalysis.mockResolvedValue(responseWithSeries(15));
  render(<Correlation />);
  fireEvent.click(screen.getByRole("button", { name: "Compute" }));
  expect(await screen.findByText(/Not enough observations for a 20-bar rolling window/)).toBeInTheDocument();
  expect(screen.queryByTestId("rolling-chart")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "10 bars" }));
  expect(screen.getByTestId("rolling-chart")).toHaveTextContent("AAPL/SPY@10:15");
});

it("explains an undefined pair instead of drawing fabricated charts", async () => {
  apiMock.getCorrelationAnalysis.mockResolvedValue({
    ...responseWithSeries(),
    correlation: {
      labels: ["AAPL", "SPY"],
      matrix: [[1, null], [null, 1]],
      window: 90, method: "pearson",
      dates: seriesDates(30),
      returns: { AAPL: seriesDates(30).map(() => 0), SPY: seriesDates(30).map((_, i) => i * 0.001) },
    },
  });
  render(<Correlation />);
  fireEvent.click(screen.getByRole("button", { name: "Compute" }));
  expect(await screen.findByText(/Correlation is undefined for this pair/)).toBeInTheDocument();
  expect(screen.queryByTestId("rolling-chart")).not.toBeInTheDocument();
  expect(screen.queryByTestId("scatter-chart")).not.toBeInTheDocument();
});

it("uses the full-window Pearson r as the rolling reference even for Spearman results", async () => {
  const a = Array.from({ length: 24 }, (_, i) => Math.sin(i * 1.3) * 0.01);
  const b = Array.from({ length: 24 }, (_, i) => Math.cos(i * 0.7) * 0.01);
  const dates = seriesDates(24);
  apiMock.getCorrelationAnalysis.mockResolvedValue({
    correlation: {
      labels: ["AAPL", "SPY"],
      matrix: [[1, 0.9], [0.9, 1]],
      window: 90, method: "spearman",
      dates,
      returns: { AAPL: a, SPY: b },
    },
    regime: null, errors: {},
    coverage: { requested: ["AAPL", "SPY"], missing: [], observations: 24, first_date: dates[0], last_date: dates[23], diagnostics: {} },
  });
  render(<Correlation />);
  fireEvent.click(screen.getByRole("button", { name: "Compute" }));
  const chart = await screen.findByTestId("rolling-chart");
  expect(chart).toHaveTextContent(`:${pearson(a, b)!.toFixed(3)}`);
  expect(chart).not.toHaveTextContent(":0.900");
});

it("asks to recompute when a stored result has no return series", async () => {
  apiMock.getCorrelationAnalysis.mockResolvedValue({
    ...response("AAPL"),
    correlation: { labels: ["AAPL", "SPY"], matrix: [[1, 0.5], [0.5, 1]] },
  });
  render(<Correlation />);
  fireEvent.click(screen.getByRole("button", { name: "Compute" }));
  expect(await screen.findByText(/Return series unavailable for this result/)).toBeInTheDocument();
  expect(screen.queryByTestId("rolling-chart")).not.toBeInTheDocument();
});
