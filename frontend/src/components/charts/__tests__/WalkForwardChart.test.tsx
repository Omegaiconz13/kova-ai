import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import type { Mock } from "vitest";
import { WalkForwardChart } from "../WalkForwardChart";

vi.mock("@/lib/echarts", () => ({
  echarts: { init: vi.fn() },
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

describe("WalkForwardChart", () => {
  it("escapes window dates in the tooltip HTML", () => {
    render(
      <WalkForwardChart
        windows={[
          {
            window: 1,
            start: "<img src=x onerror=alert(1)>",
            end: "2024-02-01",
            return: 0.05,
            sharpe: 1.2,
            max_dd: -0.02,
            trades: 4,
            win_rate: 0.5,
          },
        ]}
      />,
    );

    const option = setOption.mock.calls[0][0] as {
      tooltip: { formatter: (params: unknown) => string };
    };
    const html = option.tooltip.formatter([
      { dataIndex: 0, axisValue: "W1", seriesName: "Return", marker: "", value: 5 },
    ]);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});
