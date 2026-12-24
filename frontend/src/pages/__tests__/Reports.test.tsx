import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Reports } from "../Reports";

const apiMock = vi.hoisted(() => ({
  listRuns: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  api: apiMock,
}));

describe("Reports page", () => {
  beforeEach(() => {
    apiMock.listRuns.mockReset();
  });

  it("gives a first-time user an actionable path to create a backtest", async () => {
    apiMock.listRuns.mockResolvedValue([]);
    render(<Reports />, { wrapper: MemoryRouter });
    expect(await screen.findByText("No reports yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start with the research assistant" })).toHaveAttribute("href", "/app");
  });

  it("lists backtest reports newest first with Full Report links and skips non-report runs", async () => {
    apiMock.listRuns.mockResolvedValue([
      {
        run_id: "old-report",
        status: "success",
        created_at: "2026-06-01T00:00:00Z",
        prompt: "Old report",
        codes: ["MSFT"],
        total_return: 0.05,
        sharpe: 1.1,
      },
      {
        run_id: "chat-only",
        status: "success",
        created_at: "2026-06-03T00:00:00Z",
        prompt: "No metrics",
        codes: [],
      },
      {
        run_id: "new-report",
        status: "success",
        created_at: "2026-06-04T00:00:00Z",
        prompt: "New report",
        codes: ["AAPL"],
        total_return: 0.12,
        sharpe: 1.8,
      },
    ]);

    render(<Reports />, { wrapper: MemoryRouter });

    expect(await screen.findByText("Backtest Report Library")).toBeInTheDocument();
    expect(apiMock.listRuns).toHaveBeenCalledWith(100);
    expect(screen.queryByText("chat-only")).not.toBeInTheDocument();
    const reportRunLinks = screen.getAllByRole("link", { name: /-report$/ });
    expect(reportRunLinks[0]).toHaveAttribute("href", "/runs/new-report");
    expect(reportRunLinks[1]).toHaveAttribute("href", "/runs/old-report");
    const fullReportLinks = screen.getAllByRole("link", { name: "Full Report" });
    expect(fullReportLinks[0]).toHaveAttribute("href", "/runs/new-report");
    expect(fullReportLinks[1]).toHaveAttribute("href", "/runs/old-report");
    expect(screen.getByRole("textbox", { name: "Search" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Status" })).toBeInTheDocument();
  });

  it("filters reports by search text", async () => {
    apiMock.listRuns.mockResolvedValue([
      {
        run_id: "aapl-report",
        status: "success",
        created_at: "2026-06-04T00:00:00Z",
        prompt: "Apple strategy",
        codes: ["AAPL"],
        total_return: 0.12,
      },
      {
        run_id: "msft-report",
        status: "success",
        created_at: "2026-06-03T00:00:00Z",
        prompt: "Microsoft strategy",
        codes: ["MSFT"],
        total_return: 0.08,
      },
    ]);

    render(<Reports />, { wrapper: MemoryRouter });
    await screen.findByText("aapl-report");

    fireEvent.change(screen.getByRole("textbox", { name: "Search" }), {
      target: { value: "MSFT" },
    });

    expect(screen.queryByText("aapl-report")).not.toBeInTheDocument();
    expect(screen.getByText("msft-report")).toBeInTheDocument();
  });

  it("includes runs created early on the start date in local time", async () => {
    const originalTz = process.env.TZ;
    process.env.TZ = "Africa/Kampala";
    try {
      apiMock.listRuns.mockResolvedValue([
        {
          run_id: "early-report",
          status: "success",
          created_at: "2026-12-23 01:30:00",
          prompt: "Early report",
          total_return: 0.1,
        },
      ]);
      render(<Reports />, { wrapper: MemoryRouter });
      await screen.findByText("early-report");
      fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2026-12-23" } });
      expect(screen.getByText("early-report")).toBeInTheDocument();
    } finally {
      process.env.TZ = originalTz;
    }
  });

  it("disables refresh while the initial load is pending", async () => {
    let resolveInitial!: (value: unknown) => void;
    apiMock.listRuns.mockReturnValueOnce(new Promise((resolve) => { resolveInitial = resolve; }));
    render(<Reports />, { wrapper: MemoryRouter });
    const refresh = screen.getByRole("button", { name: "Refresh" });
    expect(refresh).toBeDisabled();
    await act(async () => {
      resolveInitial([
        {
          run_id: "loaded-report",
          status: "success",
          created_at: "2026-06-04T00:00:00Z",
          prompt: "Loaded report",
          total_return: 0.1,
        },
      ]);
    });
    expect(await screen.findByText("loaded-report")).toBeInTheDocument();
    expect(refresh).toBeEnabled();
  });

  it("keeps metric-less runs in stable order when sorting by return", async () => {
    apiMock.listRuns.mockResolvedValue([
      { run_id: "a-report", status: "success", created_at: "2026-06-01T00:00:00Z", total_return: 0.1 },
      { run_id: "b-report", status: "success", created_at: "2026-06-02T00:00:00Z", sharpe: 1.0 },
      { run_id: "c-report", status: "success", created_at: "2026-06-03T00:00:00Z", total_return: 0.5 },
      { run_id: "d-report", status: "success", created_at: "2026-06-04T00:00:00Z", sharpe: 2.0 },
      { run_id: "e-report", status: "success", created_at: "2026-06-05T00:00:00Z", total_return: -0.2 },
      { run_id: "f-report", status: "success", created_at: "2026-06-06T00:00:00Z", sharpe: 3.0 },
    ]);
    render(<Reports />, { wrapper: MemoryRouter });
    await screen.findByText("a-report");
    fireEvent.change(screen.getByRole("combobox", { name: "Sort" }), { target: { value: "return_desc" } });
    const order = screen.getAllByRole("link", { name: /-report$/ }).map((link) => link.textContent);
    expect(order).toEqual(["c-report", "a-report", "e-report", "b-report", "d-report", "f-report"]);
  });
});
