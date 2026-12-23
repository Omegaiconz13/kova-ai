import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Mock } from "vitest";
import type { PriceBar } from "@/lib/api";
import { CandlestickChart } from "../CandlestickChart";

vi.mock("@/lib/echarts", () => ({
  echarts: { init: vi.fn() },
  CHART_GROUP: "quant-charts",
  connectCharts: vi.fn(),
}));

import { echarts } from "@/lib/echarts";

interface FakeChart {
  setOption: Mock;
  getOption: Mock;
  resize: Mock;
  dispose: Mock;
  group: string;
}

let chart: FakeChart;
let zoom: { start: number; end: number } | null;

beforeEach(() => {
  zoom = null;
  chart = {
    setOption: vi.fn(),
    getOption: vi.fn(() => (zoom ? { dataZoom: [zoom] } : {})),
    resize: vi.fn(),
    dispose: vi.fn(),
    group: "",
  };
  vi.mocked(echarts.init).mockImplementation((() => chart) as unknown as typeof echarts.init);
});

const bars: PriceBar[] = Array.from({ length: 30 }, (_, index) => ({
  time: `2024-01-${String(index + 1).padStart(2, "0")}`,
  open: 100 + index,
  high: 102 + index,
  low: 99 + index,
  close: 101 + index,
  volume: 1000 + index,
}));

function lastOption(): {
  legend: { data: string[] };
  dataZoom: Array<{ start?: number; end?: number }>;
} {
  const call = chart.setOption.mock.calls[chart.setOption.mock.calls.length - 1];
  return call[0] as {
    legend: { data: string[] };
    dataZoom: Array<{ start?: number; end?: number }>;
  };
}

describe("CandlestickChart", () => {
  it("lists all three BOLL bands in the legend", () => {
    render(<CandlestickChart data={bars} />);

    fireEvent.click(screen.getByRole("button", { name: /Indicators/ }));
    fireEvent.click(screen.getByLabelText("BOLL"));

    const legend = lastOption().legend.data;
    expect(legend).toContain("BOLL+");
    expect(legend).toContain("BOLL");
    expect(legend).toContain("BOLL-");
  });

  it("preserves the user's dataZoom across marker updates and resets it on range change", () => {
    const { rerender } = render(<CandlestickChart data={bars} markers={[]} />);
    expect(lastOption().dataZoom[0].start).toBe(0);
    expect(lastOption().dataZoom[0].end).toBe(100);

    zoom = { start: 42, end: 77 };
    rerender(
      <CandlestickChart
        data={bars}
        markers={[{ time: bars[5].time, side: "BUY", price: bars[5].close }]}
      />,
    );
    expect(lastOption().dataZoom[0].start).toBe(42);
    expect(lastOption().dataZoom[0].end).toBe(77);

    fireEvent.click(screen.getByRole("button", { name: "1M" }));
    expect(lastOption().dataZoom[0].start).toBeCloseTo(100 - (22 / 30) * 100, 4);
    expect(lastOption().dataZoom[0].end).toBe(100);
  });

  it("preserves the user's dataZoom across a live bar refresh and resets it for a new series", () => {
    const { rerender } = render(<CandlestickChart data={bars} />);
    zoom = { start: 42, end: 77 };
    const refreshed = [...bars, { ...bars[bars.length - 1], time: "2024-01-31", close: 140 }];
    rerender(<CandlestickChart data={refreshed} />);
    expect(lastOption().dataZoom[0].start).toBe(42);
    expect(lastOption().dataZoom[0].end).toBe(77);

    rerender(<CandlestickChart data={bars.slice(5)} />);
    expect(lastOption().dataZoom[0].start).toBe(0);
    expect(lastOption().dataZoom[0].end).toBe(100);
  });
});
