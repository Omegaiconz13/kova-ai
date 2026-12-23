import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Compare } from "../Compare";
import type { RunData } from "@/lib/api";

const apiMock = vi.hoisted(() => ({
  listRuns: vi.fn(),
  getRun: vi.fn(),
}));
const toastMock = vi.hoisted(() => ({ error: vi.fn() }));
const chartMock = vi.hoisted(() => ({ setOption: vi.fn(), dispose: vi.fn(), resize: vi.fn() }));

vi.mock("@/lib/api", () => ({ api: apiMock }));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/lib/echarts", () => ({
  echarts: {
    init: () => ({ setOption: chartMock.setOption, dispose: chartMock.dispose, resize: chartMock.resize, group: "" }),
  },
  CHART_GROUP: "compare",
  connectCharts: vi.fn(),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const runs = [
  { run_id: "right", prompt: "Right", status: "success" },
  { run_id: "old", prompt: "Old", status: "success" },
  { run_id: "new", prompt: "New", status: "success" },
];

describe("Compare page", () => {
  beforeEach(() => {
    apiMock.listRuns.mockReset();
    apiMock.getRun.mockReset();
    toastMock.error.mockReset();
    chartMock.setOption.mockReset();
    chartMock.dispose.mockReset();
    chartMock.resize.mockReset();
    apiMock.listRuns.mockResolvedValue(runs);
  });

  it("keeps the newest result when an older request resolves later", async () => {
    const oldRequest = deferred<RunData>();
    const newRequest = deferred<RunData>();
    apiMock.getRun.mockImplementation((runId: string) => {
      if (runId === "old") return oldRequest.promise;
      if (runId === "new") return newRequest.promise;
      return Promise.resolve({ status: "success", run_id: runId });
    });

    render(<Compare />);
    const selectors = await screen.findAllByRole("combobox");
    await waitFor(() => expect(selectors[0]).toHaveValue("old"));
    fireEvent.change(selectors[0], { target: { value: "new" } });

    await act(async () => {
      newRequest.resolve({ status: "success", run_id: "new", metrics: { total_return: 0.3 } });
      await newRequest.promise;
    });
    expect(await screen.findByText("30.00%")).toBeInTheDocument();

    await act(async () => {
      oldRequest.resolve({ status: "success", run_id: "old", metrics: { total_return: 0.1 } });
      await oldRequest.promise;
    });

    expect(screen.getByText("30.00%")).toBeInTheDocument();
    expect(screen.queryByText("10.00%")).not.toBeInTheDocument();
  });

  it("ignores an older error and keeps loading the current selection", async () => {
    const oldRequest = deferred<RunData>();
    const newRequest = deferred<RunData>();
    apiMock.getRun.mockImplementation((runId: string) => {
      if (runId === "old") return oldRequest.promise;
      if (runId === "new") return newRequest.promise;
      return Promise.resolve({ status: "success", run_id: runId });
    });

    const { container } = render(<Compare />);
    const selectors = await screen.findAllByRole("combobox");
    await waitFor(() => expect(selectors[0]).toHaveValue("old"));
    fireEvent.change(selectors[0], { target: { value: "new" } });

    await act(async () => {
      oldRequest.reject(new Error("old request failed"));
      await oldRequest.promise.catch(() => undefined);
    });

    expect(toastMock.error).not.toHaveBeenCalled();
    expect(container.querySelector(".animate-pulse")).toBeInTheDocument();
    expect(screen.queryByText("Select two runs to compare their metrics.")).not.toBeInTheDocument();

    await act(async () => {
      newRequest.resolve({ status: "success", run_id: "new", metrics: { total_return: 0.2 } });
      await newRequest.promise;
    });
    expect(await screen.findByText("20.00%")).toBeInTheDocument();
  });

  it.each([
    [-0.3, "-20.00%", "Worse:"],
    [0, "+10.00%", "Better:"],
    [-0.1, "0.00%", null],
  ])("compares signed drawdown of %s against -0.1", async (rightDrawdown, delta, verdict) => {
    apiMock.getRun.mockImplementation((runId: string) => Promise.resolve({
      status: "success",
      run_id: runId,
      metrics: { max_drawdown: runId === "right" ? rightDrawdown : -0.1 },
    }));

    render(<Compare />);

    expect(await screen.findByText(delta)).toBeInTheDocument();
    if (verdict) {
      expect(screen.getByText(verdict)).toHaveClass("sr-only");
    } else {
      expect(screen.queryByText(/^(Better|Worse):$/)).not.toBeInTheDocument();
    }
  });

  it("localizes the title and gives metric deltas non-color verdicts", async () => {
    apiMock.getRun.mockImplementation((runId: string) => Promise.resolve({
      status: "success",
      run_id: runId,
      metrics: runId === "right"
        ? { total_return: 0.2, volatility: 0.2 }
        : { total_return: 0.1, volatility: 0.1 },
    }));

    render(<Compare />);

    expect(screen.getByRole("heading", { level: 1, name: "Strategy Comparison" })).toHaveClass("text-2xl", "font-semibold");
    expect(await screen.findByText("Better:")).toHaveClass("sr-only");
    expect(screen.getByText("Worse:")).toHaveClass("sr-only");
    expect(screen.getByText("\u2191")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("\u2193")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByRole("table").parentElement).toHaveClass("overflow-x-auto");
  });

  it("escapes run prompts interpolated into the equity tooltip", async () => {
    const malicious = "<svg/onload=alert()>";
    apiMock.listRuns.mockResolvedValue([
      { run_id: "right", prompt: "Safe", status: "success" },
      { run_id: "old", prompt: malicious, status: "success" },
    ]);
    apiMock.getRun.mockImplementation((runId: string) => Promise.resolve({
      status: "success",
      run_id: runId,
      metrics: { total_return: 0.1 },
      equity_curve: [{ time: "2026-01-02", equity: 100 }],
    }));

    render(<Compare />);
    await waitFor(() => expect(chartMock.setOption).toHaveBeenCalled());
    const option = chartMock.setOption.mock.calls.at(-1)![0];
    expect(option.series[0].name).toBe(malicious);
    const html = option.tooltip.formatter([
      { axisValue: "2026-01-02", marker: "", seriesName: option.series[0].name, value: 100 },
    ]);
    expect(html).toContain("&lt;svg/onload=alert()&gt;");
    expect(html).not.toContain("<svg");
  });

  it("shows a retryable error instead of the empty state when the run list fails", async () => {
    apiMock.listRuns.mockRejectedValueOnce(new Error("list boom")).mockResolvedValueOnce(runs);
    apiMock.getRun.mockResolvedValue({ status: "success", run_id: "x", metrics: { total_return: 0.1 } });

    render(<Compare />);
    expect(await screen.findByText("list boom")).toBeInTheDocument();
    expect(screen.queryByText("Select two runs to compare their metrics.")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    const selectors = await screen.findAllByRole("combobox");
    await waitFor(() => expect(selectors[0]).toHaveValue("old"));
    expect(screen.queryByText("list boom")).not.toBeInTheDocument();
  });

  it("shows a retryable error when a selected run fails to load", async () => {
    apiMock.listRuns.mockResolvedValue(runs);
    apiMock.getRun.mockImplementation((runId: string) => {
      if (runId === "old") return Promise.reject(new Error("run boom"));
      return Promise.resolve({ status: "success", run_id: runId, metrics: { total_return: 0.2 } });
    });

    render(<Compare />);
    expect(await screen.findByText(/run boom/)).toBeInTheDocument();
    expect(screen.queryByText("Select two runs to compare their metrics.")).not.toBeInTheDocument();

    apiMock.getRun.mockImplementation((runId: string) => Promise.resolve({
      status: "success",
      run_id: runId,
      metrics: { total_return: 0.3 },
    }));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("30.00%")).toBeInTheDocument();
    expect(screen.queryByText(/run boom/)).not.toBeInTheDocument();
  });
});
