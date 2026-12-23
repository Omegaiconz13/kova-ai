import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import type { Mock } from "vitest";
import type { EquityPoint } from "@/lib/api";
import { EquityChart } from "../EquityChart";

vi.mock("@/lib/echarts", () => ({
  echarts: { init: vi.fn() },
  CHART_GROUP: "quant-charts",
  connectCharts: vi.fn(),
}));

import { echarts } from "@/lib/echarts";

interface FakeChart {
  setOption: Mock;
  resize: Mock;
  dispose: Mock;
  group: string;
}

let chart: FakeChart;

beforeEach(() => {
  chart = { setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn(), group: "" };
  vi.mocked(echarts.init).mockImplementation((() => chart) as unknown as typeof echarts.init);
});

interface OptionSeries {
  name?: string;
  data?: Array<number | string | null>;
  markLine?: { data?: Array<{ yAxis?: number }> };
}

function lastOption(): { series: OptionSeries[] } {
  const call = chart.setOption.mock.calls[chart.setOption.mock.calls.length - 1];
  return call[0] as { series: OptionSeries[] };
}

describe("EquityChart", () => {
  it("treats missing or non-finite drawdown and equity as null and skips the markLine", () => {
    const data = [
      { time: "2024-01-01", equity: "100", drawdown: "" },
      { time: "2024-01-02", equity: "101", drawdown: undefined },
      { time: "2024-01-03", equity: "", drawdown: "bad" },
    ] as unknown as EquityPoint[];

    render(<EquityChart data={data} />);

    const option = lastOption();
    const equity = option.series.find((series) => series.name === "Equity");
    const drawdown = option.series.find((series) => series.name === "Drawdown%");
    expect(equity?.data).toEqual([100, 101, null]);
    expect(drawdown?.data).toEqual([null, null, null]);
    expect(drawdown?.markLine).toBeUndefined();
  });

  it("treats whitespace-only cells as missing instead of zero", () => {
    const data = [
      { time: "2024-01-01", equity: "  ", drawdown: " " },
      { time: "2024-01-02", equity: "101", drawdown: " " },
    ] as unknown as EquityPoint[];

    render(<EquityChart data={data} />);

    const option = lastOption();
    const equity = option.series.find((series) => series.name === "Equity");
    const drawdown = option.series.find((series) => series.name === "Drawdown%");
    expect(equity?.data).toEqual([null, 101]);
    expect(drawdown?.data).toEqual([null, null]);
    expect(drawdown?.markLine).toBeUndefined();
  });

  it("handles large equity arrays without a spread RangeError", () => {
    const data: EquityPoint[] = Array.from({ length: 150_000 }, (_, index) => ({
      time: `t${index}`,
      equity: String(100 + index * 0.01),
      drawdown: index === 123_456 ? "-0.25" : "0",
    }));

    expect(() => render(<EquityChart data={data} />)).not.toThrow();

    const option = lastOption();
    const drawdown = option.series.find((series) => series.name === "Drawdown%");
    expect(drawdown?.data).toHaveLength(150_000);
    expect(drawdown?.markLine?.data?.[0]?.yAxis).toBe(-25);
  });
});
