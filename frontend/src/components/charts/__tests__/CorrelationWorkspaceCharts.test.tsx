import { fireEvent, render, screen } from "@testing-library/react";
import { RollingCorrelationChart } from "../RollingCorrelationChart";
import { ReturnScatterChart } from "../ReturnScatterChart";
import { CorrelationPairRanking } from "../CorrelationPairRanking";
import { linearFit } from "@/lib/correlation";

const captured = vi.hoisted(() => ({ option: null as any }));
vi.mock("@/hooks/useChartLifecycle", () => ({
  useChartLifecycle: (_ref: unknown, build: () => unknown) => { captured.option = build(); },
}));

describe("RollingCorrelationChart", () => {
  const dates = ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04"];
  const values = [null, null, 0.5, -0.25];

  it("plots the rolling series on a fixed -1..1 axis with a zero line and the window r reference", () => {
    render(
      <RollingCorrelationChart
        dates={dates}
        values={values}
        window={2}
        staticCorrelation={0.5}
        labelA="AAPL"
        labelB="SPY"
      />,
    );
    const option = captured.option;
    expect(option.yAxis.min).toBe(-1);
    expect(option.yAxis.max).toBe(1);
    const series = option.series[0];
    expect(series.data).toEqual([null, null, 0.5, -0.25]);
    const markLines = series.markLine.data as Array<{ yAxis: number; label?: { formatter?: string } }>;
    expect(markLines.map((line) => line.yAxis)).toEqual([0, 0.5]);
    expect(markLines[1].label?.formatter).toContain("Pearson r +0.50");
    expect(option.tooltip.formatter([{ dataIndex: 2 }])).toContain("2026-01-03");
    expect(option.tooltip.formatter([{ dataIndex: 2 }])).toContain("+0.500");
    expect(option.tooltip.formatter([{ dataIndex: 0 }])).toContain("—");
  });

  it("shows a marker when only one rolling observation is valid", () => {
    render(
      <RollingCorrelationChart
        dates={dates}
        values={[null, null, null, 0.5]}
        window={4}
        staticCorrelation={0.5}
        labelA="AAPL"
        labelB="SPY"
      />,
    );
    const series = captured.option.series[0];
    expect(series.showSymbol).toBe(true);
    expect(series.symbol).toBe("circle");
  });

  it("hides per-point markers once the rolling line has segments", () => {
    render(
      <RollingCorrelationChart
        dates={dates}
        values={[null, 0.2, 0.5, -0.25]}
        window={2}
        staticCorrelation={0.5}
        labelA="AAPL"
        labelB="SPY"
      />,
    );
    expect(captured.option.series[0].showSymbol).toBe(false);
  });

  it("omits the reference line when the pair correlation is undefined", () => {
    render(
      <RollingCorrelationChart
        dates={dates}
        values={values}
        window={2}
        staticCorrelation={null}
        labelA="AAPL"
        labelB="SPY"
      />,
    );
    const markLines = captured.option.series[0].markLine.data as Array<{ yAxis: number }>;
    expect(markLines.map((line) => line.yAxis)).toEqual([0]);
  });
});

describe("ReturnScatterChart", () => {
  const points = [
    { date: "2026-01-01", x: 0.01, y: 0.02 },
    { date: "2026-01-02", x: -0.02, y: -0.03 },
    { date: "2026-01-03", x: 0.03, y: 0.05 },
  ];
  const fit = linearFit(points.map((p) => p.x), points.map((p) => p.y))!;

  it("plots returns in percent with an OLS fit line spanning the x extents", () => {
    render(<ReturnScatterChart points={points} fit={fit} labelA="AAPL" labelB="SPY" />);
    const option = captured.option;
    const [scatter, line] = option.series;
    expect(scatter.type).toBe("scatter");
    expect(scatter.data).toEqual([
      [1, 2, "2026-01-01"],
      [-2, -3, "2026-01-02"],
      [3, 5, "2026-01-03"],
    ]);
    expect(line.type).toBe("line");
    expect(line.data[0][0]).toBe(-2);
    expect(line.data[1][0]).toBe(3);
    expect(line.data[0][1]).toBeCloseTo((fit.intercept + fit.slope * -0.02) * 100, 2);
    expect(line.data[1][1]).toBeCloseTo((fit.intercept + fit.slope * 0.03) * 100, 2);
    expect(line.itemStyle.color).toBe(line.lineStyle.color);
  });

  it("formats scatter tooltips with the date and both returns, ignoring the fit line", () => {
    render(<ReturnScatterChart points={points} fit={fit} labelA="AAPL" labelB="SPY" />);
    const formatter = captured.option.tooltip.formatter;
    expect(formatter({ seriesType: "scatter", value: [1, 2, "2026-01-01"] })).toContain("2026-01-01");
    expect(formatter({ seriesType: "scatter", value: [1, 2, "2026-01-01"] })).toContain("1.00%");
    expect(formatter({ seriesType: "line", value: [-2, -3] })).toBe("");
  });
});

describe("CorrelationPairRanking", () => {
  const labels = ["AAPL", "MSFT", "SPY"];
  const matrix = [
    [1, 0.4, 0.8],
    [0.4, 1, -0.6],
    [0.8, -0.6, 1],
  ];

  it("lists the most correlated and anti-correlated pairs and selects on click", () => {
    const onSelectPair = vi.fn();
    render(
      <CorrelationPairRanking labels={labels} matrix={matrix} selectedPair={["AAPL", "SPY"]} onSelectPair={onSelectPair} />,
    );
    expect(screen.getByText("Most correlated")).toBeInTheDocument();
    expect(screen.getByText("Most anti-correlated")).toBeInTheDocument();
    const selected = screen.getByRole("button", { name: /AAPL.*SPY.*\+0\.80/ });
    expect(selected).toHaveAttribute("aria-pressed", "true");
    const anti = screen.getByRole("button", { name: /MSFT.*SPY.*-0\.60/ });
    expect(anti).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(anti);
    expect(onSelectPair).toHaveBeenCalledWith("MSFT", "SPY");
  });

  it("explains empty buckets instead of inventing pairs", () => {
    render(
      <CorrelationPairRanking
        labels={["A", "B"]}
        matrix={[[1, 0.5], [0.5, 1]]}
        selectedPair={null}
        onSelectPair={() => {}}
      />,
    );
    expect(screen.getByText("No negative pairs in this window.")).toBeInTheDocument();
    expect(screen.queryByText("No positive pairs in this window.")).not.toBeInTheDocument();
  });
});
