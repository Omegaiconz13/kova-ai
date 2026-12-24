import { render, screen } from "@testing-library/react";
import { CorrelationMatrix } from "../CorrelationMatrix";
import { CORR_DIAGONAL, CORR_SELECTED, correlationColor } from "@/lib/correlation";

const captured = vi.hoisted(() => ({ option: null as any }));
vi.mock("@/hooks/useChartLifecycle", () => ({
  useChartLifecycle: (_ref: unknown, build: () => unknown) => { captured.option = build(); },
}));

it("keeps unknown cells distinct from measured zero in labels and escaped tooltips", () => {
  render(<CorrelationMatrix labels={["<A>", "B", "C"]} matrix={[
    [1, null, 0], [null, 1, 0.5], [0, 0.5, 1],
  ]} />);
  const option = captured.option;
  const series = option.series[0];
  const unknown = series.data.find((d: any) => d.value[0] === 1 && d.value[1] === 0);
  const zero = series.data.find((d: any) => d.value[0] === 2 && d.value[1] === 0);
  expect(series.label.formatter(unknown)).toBe("—");
  expect(series.label.formatter(zero)).toBe("0.00");
  expect(unknown.itemStyle.opacity).toBeLessThan(1);
  expect(option.tooltip.formatter({ data: unknown })).toContain("undefined");
  expect(option.tooltip.formatter({ data: unknown })).toContain("&lt;A&gt;");
  expect(option.tooltip.formatter({ data: zero })).toContain("0.0000");
});

it("colours cells on the dark diverging scale and mutes the diagonal", () => {
  render(<CorrelationMatrix labels={["A", "B", "C"]} matrix={[
    [1, 0.8, -0.8], [0.8, 1, 0.1], [-0.8, 0.1, 1],
  ]} />);
  const data = captured.option.series[0].data as Array<{ value: [number, number, number]; itemStyle: { color: string } }>;
  const cell = (x: number, y: number) => data.find((d) => d.value[0] === x && d.value[1] === y)!;
  expect(cell(1, 0).itemStyle.color).toBe(correlationColor(0.8));
  expect(cell(2, 0).itemStyle.color).toBe(correlationColor(-0.8));
  expect(cell(0, 0).itemStyle.color).toBe(CORR_DIAGONAL);
  expect(cell(1, 1).itemStyle.color).toBe(CORR_DIAGONAL);
});

it("outlines both symmetric cells of the selected pair", () => {
  render(<CorrelationMatrix labels={["A", "B", "C"]} matrix={[
    [1, 0.8, -0.8], [0.8, 1, 0.1], [-0.8, 0.1, 1],
  ]} selectedPair={["A", "B"]} />);
  const data = captured.option.series[0].data as Array<{ value: [number, number, number]; itemStyle: { borderColor?: string; borderWidth?: number } }>;
  const cell = (x: number, y: number) => data.find((d) => d.value[0] === x && d.value[1] === y)!;
  expect(cell(1, 0).itemStyle.borderColor).toBe(CORR_SELECTED);
  expect(cell(1, 0).itemStyle.borderWidth).toBe(2);
  expect(cell(0, 1).itemStyle.borderColor).toBe(CORR_SELECTED);
  expect(cell(2, 0).itemStyle.borderColor).toBeUndefined();
});

it("renders a labelled colour legend so the scale is not colour-only", () => {
  render(<CorrelationMatrix labels={["A", "B"]} matrix={[[1, 0.5], [0.5, 1]]} />);
  expect(screen.getByText("Opposite")).toBeInTheDocument();
  expect(screen.getByText("Together")).toBeInTheDocument();
  expect(screen.getByRole("img")).toHaveAccessibleName(/2 assets/);
});
