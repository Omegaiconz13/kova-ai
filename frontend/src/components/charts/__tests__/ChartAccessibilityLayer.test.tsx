import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { ChartAccessibilityLayer } from "../ChartAccessibilityLayer";
import type { ChartBar } from "@/lib/chartAccessibility";

function makeBars(count: number): ChartBar[] {
  return Array.from({ length: count }, (_, index) => ({
    time: 1_700_000_000_000 + index * 60_000,
    open: 100 + index,
    high: 102 + index,
    low: 99 + index,
    close: index % 2 === 0 ? 101 + index : 99.5 + index,
    volume: 1000 + index,
  }));
}

function Harness({ bars, onZoomIn = vi.fn(), onZoomOut = vi.fn(), onReset = vi.fn() }: {
  bars: ChartBar[];
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onReset?: () => void;
}) {
  return (
    <div>
      <button type="button">Outside</button>
      <ChartAccessibilityLayer
        symbol="BTCUSDT"
        timeframe="60"
        bars={bars}
        visibleRange={null}
        source="backend"
        asOf={bars[bars.length - 1]?.time ?? null}
        onZoomIn={onZoomIn}
        onZoomOut={onZoomOut}
        onReset={onReset}
      >
        <div data-testid="chart-child" />
      </ChartAccessibilityLayer>
    </div>
  );
}

describe("ChartAccessibilityLayer", () => {
  it("renders zoom, reset and data-table controls with provenance", () => {
    const onZoomIn = vi.fn();
    const onZoomOut = vi.fn();
    const onReset = vi.fn();
    render(<Harness bars={makeBars(5)} onZoomIn={onZoomIn} onZoomOut={onZoomOut} onReset={onReset} />);

    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset chart view" }));
    expect(onZoomIn).toHaveBeenCalledTimes(1);
    expect(onZoomOut).toHaveBeenCalledTimes(1);
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Source: backend")).toBeInTheDocument();
  });

  it("reveals candle values on keyboard focus and moves with arrow keys", () => {
    const bars = makeBars(5);
    render(<Harness bars={bars} />);
    const chart = screen.getByTestId("chart-focusable");
    chart.focus();
    expect(chart).toHaveFocus();

    const readout = screen.getByTestId("chart-candle-readout");
    expect(readout).toHaveTextContent("C 105.00");
    expect(readout).toHaveTextContent("Up");
    expect(readout).toHaveTextContent("hollow");

    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    expect(readout).toHaveTextContent("C 102.50");
    expect(readout).toHaveTextContent("Down");
    expect(readout).toHaveTextContent("filled");

    fireEvent.keyDown(chart, { key: "Home" });
    expect(readout).toHaveTextContent("C 101.00");
    fireEvent.keyDown(chart, { key: "End" });
    expect(readout).toHaveTextContent("C 105.00");
  });

  it("maps +, - and 0 to zoom and reset", () => {
    const onZoomIn = vi.fn();
    const onZoomOut = vi.fn();
    const onReset = vi.fn();
    render(<Harness bars={makeBars(5)} onZoomIn={onZoomIn} onZoomOut={onZoomOut} onReset={onReset} />);
    const chart = screen.getByTestId("chart-focusable");
    fireEvent.keyDown(chart, { key: "+" });
    fireEvent.keyDown(chart, { key: "-" });
    fireEvent.keyDown(chart, { key: "0" });
    expect(onZoomIn).toHaveBeenCalledTimes(1);
    expect(onZoomOut).toHaveBeenCalledTimes(1);
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it("opens an OHLC table fallback with direction text and at most 500 rows", () => {
    render(<Harness bars={makeBars(650)} />);
    fireEvent.click(screen.getByRole("button", { name: "Data table" }));
    const table = screen.getByRole("table");
    expect(table).toHaveAccessibleName(/OHLC candles for BTCUSDT 60/);
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(501);
    expect(within(table).getAllByText("Hollow").length).toBeGreaterThan(0);
    expect(within(table).getAllByText("Filled").length).toBeGreaterThan(0);
    expect(within(table).getAllByText("Up").length).toBeGreaterThan(0);
    expect(within(table).getAllByText("Down").length).toBeGreaterThan(0);
    expect(table.parentElement?.className).toContain("overflow-x-auto");
  });

  it("never steals focus when live bars update", () => {
    const { rerender } = render(<Harness bars={makeBars(5)} />);
    const outside = screen.getByRole("button", { name: "Outside" });
    outside.focus();
    expect(outside).toHaveFocus();
    rerender(<Harness bars={makeBars(6)} />);
    expect(outside).toHaveFocus();

    const chart = screen.getByTestId("chart-focusable");
    chart.focus();
    rerender(<Harness bars={makeBars(7)} />);
    expect(chart).toHaveFocus();
    expect(screen.getByTestId("chart-candle-readout")).toHaveTextContent("C 107.00");
  });
});
