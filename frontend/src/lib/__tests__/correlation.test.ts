import { describe, expect, it } from "vitest";
import {
  CORR_NEGATIVE,
  CORR_POSITIVE,
  correlationColor,
  correlationTextColor,
  formatCorrelation,
  linearFit,
  pearson,
  rankCorrelationPairs,
  rollingCorrelation,
  strongestPair,
} from "../correlation";

describe("pearson", () => {
  it("returns 1 for identical series and -1 for opposite series", () => {
    expect(pearson([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1, 10);
    expect(pearson([1, 2, 3, 4], [8, 6, 4, 2])).toBeCloseTo(-1, 10);
  });

  it("returns null for zero-variance or short series", () => {
    expect(pearson([1, 1, 1], [1, 2, 3])).toBeNull();
    expect(pearson([1], [2])).toBeNull();
  });
});

describe("rollingCorrelation", () => {
  it("leaves warmup bars null and matches pearson on each trailing window", () => {
    const x = [0.01, -0.02, 0.03, 0.01, -0.01, 0.02];
    const y = [0.02, -0.01, 0.02, 0.03, -0.02, 0.01];
    const rolling = rollingCorrelation(x, y, 3);
    expect(rolling.slice(0, 2)).toEqual([null, null]);
    expect(rolling[2]).toBeCloseTo(pearson(x.slice(0, 3), y.slice(0, 3))!, 10);
    expect(rolling[5]).toBeCloseTo(pearson(x.slice(3, 6), y.slice(3, 6))!, 10);
  });

  it("returns null when the window has no variation", () => {
    expect(rollingCorrelation([0, 0, 0, 0], [1, 2, 3, 4], 3)).toEqual([null, null, null, null]);
  });
});

describe("linearFit", () => {
  it("recovers slope, intercept and R² of an exact line", () => {
    const fit = linearFit([1, 2, 3, 4], [3, 5, 7, 9]);
    expect(fit).not.toBeNull();
    expect(fit!.slope).toBeCloseTo(2, 10);
    expect(fit!.intercept).toBeCloseTo(1, 10);
    expect(fit!.r2).toBeCloseTo(1, 10);
  });

  it("returns null for zero-variance x", () => {
    expect(linearFit([1, 1, 1], [1, 2, 3])).toBeNull();
  });
});

describe("rankCorrelationPairs", () => {
  const labels = ["A", "B", "C", "D"];
  const matrix = [
    [1, 0.8, -0.6, null],
    [0.8, 1, -0.2, 0.3],
    [-0.6, -0.2, 1, 0.1],
    [null, 0.3, 0.1, 1],
  ];

  it("ranks positive pairs descending and negative pairs ascending", () => {
    const { correlated, antiCorrelated } = rankCorrelationPairs(labels, matrix);
    expect(correlated.map((p) => [p.a, p.b, p.r])).toEqual([["A", "B", 0.8], ["B", "D", 0.3], ["C", "D", 0.1]]);
    expect(antiCorrelated.map((p) => [p.a, p.b, p.r])).toEqual([["A", "C", -0.6], ["B", "C", -0.2]]);
  });

  it("skips undefined pairs", () => {
    const { correlated, antiCorrelated } = rankCorrelationPairs(labels, matrix);
    expect([...correlated, ...antiCorrelated].some((p) => p.a === "A" && p.b === "D")).toBe(false);
  });
});

describe("strongestPair", () => {
  it("picks the largest absolute correlation and falls back to the first two labels", () => {
    expect(strongestPair(["A", "B", "C"], [[1, 0.2, -0.9], [0.2, 1, 0.1], [-0.9, 0.1, 1]])).toEqual(["A", "C"]);
    expect(strongestPair(["A", "B"], [[1, null], [null, 1]])).toEqual(["A", "B"]);
    expect(strongestPair(["A"], [[1]])).toBeNull();
  });
});

describe("formatCorrelation", () => {
  it("formats signed values and missing evidence", () => {
    expect(formatCorrelation(0.5, 2, true)).toBe("+0.50");
    expect(formatCorrelation(-0.5, 2, true)).toBe("-0.50");
    expect(formatCorrelation(0, 2, true)).toBe("0.00");
    expect(formatCorrelation(null)).toBe("—");
  });
});

describe("correlationColor", () => {
  it("maps the extremes to the diverging scale ends and zero to the dark midpoint", () => {
    expect(correlationColor(-1)).toBe("#4f46e5");
    expect(correlationColor(1)).toBe("#c2410c");
    expect(correlationColor(0)).toBe("#14161d");
    expect(correlationColor(-2)).toBe(correlationColor(-1));
    expect(correlationColor(2)).toBe(correlationColor(1));
  });

  it("keeps text readable on the dark cells", () => {
    expect(correlationTextColor(0)).toBe("#E5E7EB");
    expect(correlationTextColor(0.8)).toBe("#FFFFFF");
    expect(CORR_POSITIVE).not.toBe(CORR_NEGATIVE);
  });
});
