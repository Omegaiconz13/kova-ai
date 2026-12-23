import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import type { Mock } from "vitest";
import { OptionsPayoffChart } from "../OptionsPayoffChart";

vi.mock("@/lib/echarts", () => ({
  echarts: { init: vi.fn() },
  CHART_GROUP: "quant-charts",
  connectCharts: vi.fn(),
}));

import { echarts } from "@/lib/echarts";

let setOption: Mock;

beforeEach(() => {
  setOption = vi.fn();
  vi.mocked(echarts.init).mockImplementation((() => ({
    setOption,
    resize: vi.fn(),
    dispose: vi.fn(),
    group: "",
  })) as unknown as typeof echarts.init);
});

describe("OptionsPayoffChart", () => {
  it("escapes comparison series names in the tooltip HTML", () => {
    const label = "<img src=x onerror=alert(1)>";
    render(
      <OptionsPayoffChart
        curve={{ spot: [80, 100, 120], pnl: [-10, 20, 40] }}
        entrySpot={100}
        breakevens={[96]}
        comparisonCurves={[{ label, curve: { spot: [80, 100, 120], pnl: [-20, 10, 30] } }]}
      />,
    );

    const option = setOption.mock.calls[0][0] as {
      tooltip: { formatter: (params: unknown) => string };
    };
    const html = option.tooltip.formatter([
      { seriesName: label, marker: "", value: [100, 10], axisValue: 100 },
    ]);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});
