import { useRef } from "react";
import { act, render } from "@testing-library/react";
import i18n from "@/i18n";
import { useChartLifecycle } from "../useChartLifecycle";

const chart = vi.hoisted(() => ({ init: vi.fn(), setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn(), dark: false }));
vi.mock("@/lib/echarts", () => ({ echarts: { init: chart.init }, CHART_GROUP: "analysis", connectCharts: vi.fn() }));
vi.mock("@/lib/theme-store", () => ({ useThemeDark: () => chart.dark }));
function Plot({ visible, value }: { visible: boolean; value: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useChartLifecycle(ref, () => ({ series: [{ data: [value] }] }), [visible, value]);
  return visible ? <div ref={ref} /> : null;
}
function SwappedPlot({ value, swap }: { value: number; swap: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useChartLifecycle(ref, () => ({ series: [{ data: [value] }] }), [value]);
  return <div key={swap ? "b" : "a"} ref={ref} />;
}
beforeEach(() => { vi.clearAllMocks(); chart.dark = false; chart.init.mockImplementation(() => chart); });
it("reuses a chart for data and theme edits, replaces removed series, and disposes it", () => {
  const page = render(<Plot visible value={1} />);
  page.rerender(<Plot visible value={2} />); chart.dark = true;
  page.rerender(<Plot visible value={3} />);
  expect(chart.init).toHaveBeenCalledTimes(1);
  expect(chart.setOption).toHaveBeenLastCalledWith({ series: [{ data: [3] }] }, { notMerge: true });
  page.rerender(<Plot visible={false} value={3} />);
  expect(chart.dispose).toHaveBeenCalledTimes(1);
  page.rerender(<Plot visible value={4} />); page.unmount();
  expect(chart.init).toHaveBeenCalledTimes(2); expect(chart.dispose).toHaveBeenCalledTimes(2);
});
it("rebuilds the option when only the theme changes", () => {
  const page = render(<Plot visible value={1} />);
  expect(chart.setOption).toHaveBeenCalledTimes(1);
  chart.dark = true;
  page.rerender(<Plot visible value={1} />);
  expect(chart.setOption).toHaveBeenCalledTimes(2);
  expect(chart.init).toHaveBeenCalledTimes(1);
  page.unmount();
});
it("rebuilds the option when the language changes", async () => {
  const page = render(<Plot visible value={1} />);
  const callsBefore = chart.setOption.mock.calls.length;
  try {
    await act(async () => { await i18n.changeLanguage("zh-CN"); });
    expect(chart.setOption.mock.calls.length).toBeGreaterThan(callsBefore);
  } finally {
    await act(async () => { await i18n.changeLanguage("en"); });
    page.unmount();
  }
});
it("re-initializes the chart when the container node changes with stable deps", () => {
  const page = render(<SwappedPlot value={1} swap={false} />);
  expect(chart.init).toHaveBeenCalledTimes(1);
  expect(chart.setOption).toHaveBeenCalledTimes(1);
  page.rerender(<SwappedPlot value={1} swap />);
  expect(chart.dispose).toHaveBeenCalledTimes(1);
  expect(chart.init).toHaveBeenCalledTimes(2);
  expect(chart.setOption).toHaveBeenCalledTimes(2);
  page.unmount();
  expect(chart.dispose).toHaveBeenCalledTimes(2);
});
it("re-initializes the chart when the container disappears and returns with stable deps", () => {
  const page = render(<Plot visible value={1} />);
  expect(chart.init).toHaveBeenCalledTimes(1);
  page.rerender(<Plot visible={false} value={1} />);
  expect(chart.dispose).toHaveBeenCalledTimes(1);
  page.rerender(<Plot visible value={1} />);
  expect(chart.init).toHaveBeenCalledTimes(2);
  expect(chart.setOption).toHaveBeenLastCalledWith({ series: [{ data: [1] }] }, { notMerge: true });
  page.unmount();
  expect(chart.dispose).toHaveBeenCalledTimes(2);
});
