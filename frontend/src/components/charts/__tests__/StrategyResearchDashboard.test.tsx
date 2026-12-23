import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { Mock } from "vitest";
import type { RunData } from "@/lib/api";
import { StrategyResearchDashboard } from "../StrategyResearchDashboard";
import { echarts } from "@/lib/echarts";

// Regression test for: a portfolio-construction / risk-snapshot run (only
// risk_xray / rebalance_notes, no equity curve or trades) rendered the full
// backtest dashboard shell with every KPI and chart silently blank/dashed --
// indistinguishable from a broken page. It should instead point to the
// Studio tab, which is where that run's actual numbers render.

vi.mock("@/lib/echarts", () => ({
  echarts: { init: vi.fn() },
}));

interface FakeChart {
  setOption: Mock;
  resize: Mock;
  dispose: Mock;
  group: string;
}

const charts: FakeChart[] = [];

beforeEach(() => {
  charts.length = 0;
  vi.mocked(echarts.init).mockImplementation((() => {
    const chart: FakeChart = { setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn(), group: "" };
    charts.push(chart);
    return chart;
  }) as unknown as typeof echarts.init);
});

function makeRun(overrides: Partial<RunData> = {}): RunData {
  return {
    status: "success",
    run_id: "run-riskxray",
    ...overrides,
  };
}

function chartOption(index: number): Record<string, unknown> {
  const chart = charts[index];
  const call = chart.setOption.mock.calls[chart.setOption.mock.calls.length - 1];
  return call[0] as Record<string, unknown>;
}

function seriesOf(option: Record<string, unknown>): Array<{ name?: string; data?: Array<number | null> }> {
  return option.series as Array<{ name?: string; data?: Array<number | null> }>;
}

function equityCurve(length = 25) {
  return Array.from({ length }, (_, index) => ({
    time: `2026-01-${String(index + 1).padStart(2, "0")}`,
    equity: 100 * Math.pow(1 + (index % 2 === 0 ? 0.01 : -0.005), index + 1),
    drawdown: 0,
  }));
}

describe("StrategyResearchDashboard empty state", () => {
  it("points to Studio instead of a blank KPI shell for a risk_xray-only run", () => {
    render(<StrategyResearchDashboard run={makeRun({ risk_xray: { concentration: { hhi: 0.018 } } })} />);

    expect(screen.getByText("This run has no backtest data to chart")).toBeInTheDocument();
    expect(screen.getByText(/Studio tab/)).toBeInTheDocument();
    expect(screen.queryByText("Sharpe")).not.toBeInTheDocument();
  });

  it("also applies for a rebalance_notes-only run", () => {
    render(<StrategyResearchDashboard run={makeRun({
      rebalance_notes: { summary: { target_change_count: 3, turnover_total: 0.3, turnover_mean: 0.1, turnover_max: 0.15 } },
    })} />);

    expect(screen.getByText("This run has no backtest data to chart")).toBeInTheDocument();
  });

  it("renders the normal dashboard when equity/trade data is present, even alongside risk_xray", () => {
    render(<StrategyResearchDashboard run={makeRun({
      risk_xray: { concentration: { hhi: 0.018 } },
      equity_curve: [
        { time: "2026-01-01", equity: 100, drawdown: 0 },
        { time: "2026-01-02", equity: 101, drawdown: 0 },
      ],
      metrics: {
        final_value: 1_010_000,
        total_return: 0.01,
        annual_return: 0.01,
        max_drawdown: -0.01,
        sharpe: 1.2,
        win_rate: 0.5,
        trade_count: 2,
      },
    })} />);

    expect(screen.queryByText("This run has no backtest data to chart")).not.toBeInTheDocument();
    expect(screen.getByText("Sharpe")).toBeInTheDocument();
  });

  it("falls back to trade_log when the artifact trade array is empty", () => {
    render(<StrategyResearchDashboard run={makeRun({
      risk_xray: { concentration: { hhi: 0.018 } },
      artifacts_trades_csv: [],
      trade_log: [{
        timestamp: "2026-01-02",
        code: "AAPL",
        side: "sell",
        price: "101",
        qty: "1",
        pnl: "1",
        reason: "exit signal",
      }],
    })} />);

    expect(screen.queryByText("This run has no backtest data to chart")).not.toBeInTheDocument();
    expect(screen.getByText("exit signal")).toBeInTheDocument();
  });
});

describe("StrategyResearchDashboard rolling Sharpe and numeric parsing", () => {
  it("derives rolling Sharpe returns from equity when the ret column is absent", () => {
    render(<StrategyResearchDashboard run={makeRun({ equity_curve: equityCurve() })} />);

    const sharpe = seriesOf(chartOption(1)).find((series) => series.name === "Rolling Sharpe (20)");
    expect(sharpe).toBeDefined();
    const values = sharpe!.data!;
    expect(values.slice(0, 20).every((value) => value === null)).toBe(true);
    expect(values[20]).not.toBeNull();
    expect(Number.isFinite(values[20])).toBe(true);
  });

  it("computes rolling Sharpe for options_portfolio equity rows without ret", () => {
    const artifacts_equity_csv = equityCurve().map((row) => ({
      date: row.time,
      equity: String(row.equity),
    }));
    render(<StrategyResearchDashboard run={makeRun({ artifacts_equity_csv })} />);

    const sharpe = seriesOf(chartOption(1)).find((series) => series.name === "Rolling Sharpe (20)");
    expect(sharpe).toBeDefined();
    expect(sharpe!.data![20]).not.toBeNull();
    expect(Number.isFinite(sharpe!.data![20])).toBe(true);
  });

  it("renders dashes for null metrics and omits blank benchmark/drawdown cells", () => {
    render(
      <StrategyResearchDashboard
        run={makeRun({
          artifacts_equity_csv: [
            { date: "2026-01-01", equity: "100", benchmark_equity: "", drawdown: "" },
            { date: "2026-01-02", equity: "101", benchmark_equity: "", drawdown: "" },
          ],
          metrics: {
            final_value: 101,
            total_return: 0.01,
            annual_return: null as unknown as number,
            max_drawdown: -0.01,
            sharpe: null as unknown as number,
            win_rate: 0.5,
            trade_count: 2,
          },
        })}
      />,
    );

    expect(screen.queryByText("0.0%")).not.toBeInTheDocument();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(2);
    expect(seriesOf(chartOption(0)).some((series) => series.name === "Benchmark")).toBe(false);
    const drawdown = seriesOf(chartOption(1)).find((series) => series.name === "Drawdown");
    expect(drawdown?.data).toEqual([null, null]);
  });

  it("annualizes rolling Sharpe using the run's bars-per-year factor", () => {
    const equity_curve = equityCurve();
    render(
      <StrategyResearchDashboard
        run={makeRun({
          equity_curve,
          run_card: { annualisation: { bars_per_year: 8760 } },
        })}
      />,
    );

    const sharpe = seriesOf(chartOption(1)).find((series) => series.name === "Rolling Sharpe (20)");
    const value = sharpe!.data![20]!;
    const returns = equity_curve.slice(1).map((row, index) => row.equity / equity_curve[index].equity - 1);
    const sample = returns.slice(0, 20);
    const mean = sample.reduce((sum, item) => sum + item, 0) / sample.length;
    const variance = sample.reduce((sum, item) => sum + (item - mean) ** 2, 0) / (sample.length - 1);
    const expected = (mean / Math.sqrt(variance)) * Math.sqrt(8760);
    expect(value).toBeCloseTo(expected, 6);
  });

  it("derives the annualization factor from the run interval when bars_per_year is absent", () => {
    const equity_curve = equityCurve();
    render(
      <StrategyResearchDashboard
        run={makeRun({
          equity_curve,
          run_card: { backtest: { interval: "1H", source: "okx" } },
        })}
      />,
    );

    const sharpe = seriesOf(chartOption(1)).find((series) => series.name === "Rolling Sharpe (20)");
    const value = sharpe!.data![20]!;
    const returns = equity_curve.slice(1).map((row, index) => row.equity / equity_curve[index].equity - 1);
    const sample = returns.slice(0, 20);
    const mean = sample.reduce((sum, item) => sum + item, 0) / sample.length;
    const variance = sample.reduce((sum, item) => sum + (item - mean) ** 2, 0) / (sample.length - 1);
    const expected = (mean / Math.sqrt(variance)) * Math.sqrt(8760);
    expect(value).toBeCloseTo(expected, 6);
  });

  it("treats whitespace-only CSV cells as missing instead of zero", () => {
    render(
      <StrategyResearchDashboard
        run={makeRun({
          artifacts_equity_csv: [
            { date: "2026-01-01", equity: "100", benchmark_equity: " ", drawdown: " " },
            { date: "2026-01-02", equity: "101", benchmark_equity: " ", drawdown: " " },
          ],
        })}
      />,
    );

    expect(screen.queryByText("0.0%")).not.toBeInTheDocument();
    expect(seriesOf(chartOption(0)).some((series) => series.name === "Benchmark")).toBe(false);
    const drawdown = seriesOf(chartOption(1)).find((series) => series.name === "Drawdown");
    expect(drawdown?.data).toEqual([null, null]);
  });

  it("derives calendar-day annualization when bars_per_year is deliberately null", () => {
    const equity_curve = Array.from({ length: 40 }, (_, index) => ({
      time: new Date(Date.UTC(2026, 0, 5 + index)).toISOString().slice(0, 10),
      equity: 100 + index,
      drawdown: 0,
    }));
    render(
      <StrategyResearchDashboard
        run={makeRun({
          equity_curve,
          run_card: { annualisation: { bars_per_year: null }, backtest: { interval: "1H", source: "okx" } },
        })}
      />,
    );

    const expectedFactor = Math.trunc(40 / (39 / 365.25));
    const sharpe = seriesOf(chartOption(1)).find((series) => series.name === "Rolling Sharpe (20)");
    const value = sharpe!.data![20]!;
    const returns = equity_curve.slice(1).map((row, index) => row.equity / equity_curve[index].equity - 1);
    const sample = returns.slice(0, 20);
    const mean = sample.reduce((sum, item) => sum + item, 0) / sample.length;
    const variance = sample.reduce((sum, item) => sum + (item - mean) ** 2, 0) / (sample.length - 1);
    const expected = (mean / Math.sqrt(variance)) * Math.sqrt(expectedFactor);
    expect(value).toBeCloseTo(expected, 6);
  });
});
