import {
  MAX_VISIBLE_CANDLES,
  candleBody,
  candleDirection,
  candleDirectionLabel,
  clampVisibleRange,
  keyboardZoomAction,
  moveSelection,
  resetRange,
  visibleBars,
  zoomRange,
  type ChartBar,
} from "../chartAccessibility";

function makeBars(count: number): ChartBar[] {
  return Array.from({ length: count }, (_, index) => ({
    time: 1_700_000_000_000 + index * 60_000,
    open: 100 + index,
    high: 101 + index,
    low: 99 + index,
    close: 100.5 + index,
    volume: 1000 + index,
  }));
}

describe("visibleBars", () => {
  it("returns the last 500 bars when no range is given", () => {
    const bars = makeBars(650);
    const visible = visibleBars(bars, null);
    expect(visible).toHaveLength(MAX_VISIBLE_CANDLES);
    expect(visible[0].time).toBe(bars[150].time);
    expect(visible[visible.length - 1].time).toBe(bars[649].time);
  });

  it("filters to a range and caps at 500", () => {
    const bars = makeBars(650);
    const range = { from: bars[0].time, to: bars[649].time };
    const visible = visibleBars(bars, range);
    expect(visible).toHaveLength(500);
    expect(visible[visible.length - 1].time).toBe(bars[649].time);
  });

  it("falls back to the latest bars for an empty range", () => {
    const bars = makeBars(20);
    const visible = visibleBars(bars, { from: 0, to: 1 });
    expect(visible).toHaveLength(20);
  });
});

describe("clampVisibleRange", () => {
  it("keeps a range that already shows at most 500 candles", () => {
    const bars = makeBars(600);
    const range = { from: bars[200].time, to: bars[599].time };
    expect(clampVisibleRange(bars, range)).toEqual(range);
  });

  it("trims a wider range to the most recent 500 candles", () => {
    const bars = makeBars(650);
    const clamped = clampVisibleRange(bars, { from: bars[0].time, to: bars[649].time });
    expect(clamped).not.toBeNull();
    expect(clamped!.from).toBe(bars[150].time);
    expect(clamped!.to).toBe(bars[649].time);
  });

  it("resets an invalid range to the last 500 bars", () => {
    const bars = makeBars(600);
    const clamped = clampVisibleRange(bars, { from: 10, to: 5 });
    expect(clamped).toEqual(resetRange(bars));
  });
});

describe("zoomRange", () => {
  it("zooms in and out around the right edge", () => {
    const bars = makeBars(500);
    const all = resetRange(bars)!;
    const zoomedIn = zoomRange(bars, all, 0.5)!;
    expect(zoomedIn.to).toBe(all.to);
    expect(zoomedIn.from).toBeGreaterThan(all.from);
    const zoomedOut = zoomRange(bars, zoomedIn, 2)!;
    expect(zoomedOut.to).toBe(all.to);
    expect(zoomedOut.from).toBe(all.from);
  });

  it("never zooms out past 500 candles", () => {
    const bars = makeBars(900);
    const current = { from: bars[600].time, to: bars[899].time };
    const zoomed = zoomRange(bars, current, 4)!;
    expect(zoomed.from).toBe(bars[400].time);
    expect(zoomed.to).toBe(bars[899].time);
  });

  it("returns null without bars", () => {
    expect(zoomRange([], null, 0.8)).toBeNull();
  });
});

describe("candle direction and body", () => {
  it("labels direction from open and close", () => {
    expect(candleDirection({ open: 10, close: 11 })).toBe("up");
    expect(candleDirection({ open: 10, close: 9 })).toBe("down");
    expect(candleDirection({ open: 10, close: 10 })).toBe("flat");
    expect(candleDirectionLabel("up")).toBe("Up");
    expect(candleDirectionLabel("down")).toBe("Down");
    expect(candleDirectionLabel("flat")).toBe("Flat");
  });

  it("uses hollow for up/flat and filled for down", () => {
    expect(candleBody("up")).toBe("hollow");
    expect(candleBody("flat")).toBe("hollow");
    expect(candleBody("down")).toBe("filled");
  });
});

describe("keyboard helpers", () => {
  it("moves selection with arrows, Home/End and Page keys", () => {
    expect(moveSelection(5, 10, "ArrowLeft")).toBe(4);
    expect(moveSelection(5, 10, "ArrowRight")).toBe(6);
    expect(moveSelection(5, 10, "Home")).toBe(0);
    expect(moveSelection(5, 10, "End")).toBe(9);
    expect(moveSelection(5, 20, "PageUp")).toBe(0);
    expect(moveSelection(5, 20, "PageDown")).toBe(15);
    expect(moveSelection(5, 10, "Enter")).toBeNull();
    expect(moveSelection(0, 0, "ArrowRight")).toBeNull();
  });

  it("maps zoom keys", () => {
    expect(keyboardZoomAction("+")).toBe("in");
    expect(keyboardZoomAction("=")).toBe("in");
    expect(keyboardZoomAction("-")).toBe("out");
    expect(keyboardZoomAction("_")).toBe("out");
    expect(keyboardZoomAction("0")).toBe("reset");
    expect(keyboardZoomAction("r")).toBe("reset");
    expect(keyboardZoomAction("x")).toBeNull();
  });
});
