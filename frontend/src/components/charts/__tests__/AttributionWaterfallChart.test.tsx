import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import type { Mock } from "vitest";
import { AttributionWaterfallChart } from "../AttributionWaterfallChart";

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

describe("AttributionWaterfallChart", () => {
  it("stacks negative waterfall bars with stackStrategy all", () => {
    render(
      <AttributionWaterfallChart
        brinson={{
          mode: "asset_class",
          portfolio_return: -0.03,
          benchmark_return: -0.08,
          active_return: 0.05,
          allocation: 0.03,
          selection: 0.02,
          interaction: 0,
          sectors: [],
        }}
      />,
    );

    const option = chart.setOption.mock.calls[0][0] as {
      series: Array<{
        name?: string;
        stackStrategy?: string;
        data: Array<number | { value: number }>;
      }>;
    };
    expect(option.series).toHaveLength(2);
    for (const series of option.series) {
      expect(series.stackStrategy).toBe("all");
    }
    expect(option.series[0].data).toEqual([-8, -8, -5, -3, -3]);
    expect(
      option.series[1].data.map((entry) => (typeof entry === "number" ? entry : entry.value)),
    ).toEqual([8, 3, 2, 0, 3]);
  });
});
