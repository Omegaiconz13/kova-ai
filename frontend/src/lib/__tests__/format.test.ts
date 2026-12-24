import {
  formatAsOf,
  formatBps,
  formatCompact,
  formatCurrency,
  formatDate,
  formatDateTime,
  formatNumber,
  formatPercent,
  formatTime,
} from "../format";

describe("formatNumber", () => {
  it("formats with grouping and fixed digits", () => {
    expect(formatNumber(1234.5)).toBe("1,234.50");
    expect(formatNumber(1234.5, { digits: 0 })).toBe("1,235");
    expect(formatNumber(0.1234, { digits: 3 })).toBe("0.123");
  });

  it("adds a plus sign only when signed and positive", () => {
    expect(formatNumber(12.5, { signed: true })).toBe("+12.50");
    expect(formatNumber(-12.5, { signed: true })).toBe("-12.50");
    expect(formatNumber(0, { signed: true })).toBe("0.00");
  });

  it("returns the fallback for missing or non-finite values", () => {
    expect(formatNumber(null)).toBe("—");
    expect(formatNumber(undefined, { fallback: "n/a" })).toBe("n/a");
    expect(formatNumber(Number.NaN)).toBe("—");
    expect(formatNumber(Number.POSITIVE_INFINITY)).toBe("—");
  });
});

describe("formatPercent", () => {
  it("treats fractions as percentages by default", () => {
    expect(formatPercent(0.1234)).toBe("12.34%");
    expect(formatPercent(-0.05, { digits: 1 })).toBe("-5.0%");
    expect(formatPercent(0.5, { signed: true })).toBe("+50.00%");
  });

  it("accepts already-percent values when fromFraction is false", () => {
    expect(formatPercent(12.34, { fromFraction: false })).toBe("12.34%");
    expect(formatPercent(0, { fromFraction: false })).toBe("0.00%");
  });

  it("returns the fallback for missing values", () => {
    expect(formatPercent(null)).toBe("—");
  });
});

describe("formatBps", () => {
  it("formats basis points with a unit", () => {
    expect(formatBps(12.5)).toBe("12.5 bps");
    expect(formatBps(25, { digits: 0 })).toBe("25 bps");
    expect(formatBps(5, { signed: true })).toBe("+5.0 bps");
  });

  it("converts fractions to basis points when asked", () => {
    expect(formatBps(0.00125, { fromFraction: true })).toBe("12.5 bps");
    expect(formatBps(-0.0005, { fromFraction: true, digits: 0 })).toBe("-5 bps");
  });

  it("returns the fallback for missing values", () => {
    expect(formatBps(undefined)).toBe("—");
  });
});

describe("formatCurrency", () => {
  it("formats USD with a narrow symbol and sign", () => {
    expect(formatCurrency(1234.5)).toBe("$1,234.50");
    expect(formatCurrency(-500)).toBe("-$500.00");
    expect(formatCurrency(500, { signed: true })).toBe("+$500.00");
  });

  it("supports compact currency and other currencies", () => {
    expect(formatCurrency(1_250_000, { compact: true })).toBe("$1.3M");
    expect(formatCurrency(1234.5, { currency: "EUR" })).toBe("€1,234.50");
  });

  it("returns the fallback for missing values", () => {
    expect(formatCurrency(null)).toBe("—");
  });
});

describe("formatCompact", () => {
  it("abbreviates large numbers", () => {
    expect(formatCompact(15_000)).toBe("15K");
    expect(formatCompact(2_300_000)).toBe("2.3M");
    expect(formatCompact(-1_500_000_000)).toBe("-1.5B");
    expect(formatCompact(999)).toBe("999");
  });

  it("supports signed output and missing values", () => {
    expect(formatCompact(2_300_000, { signed: true })).toBe("+2.3M");
    expect(formatCompact(null)).toBe("—");
  });
});

describe("date formatting", () => {
  const iso = "2026-12-24T14:32:05.000Z";

  it("formats dates, date-times and times in a fixed zone", () => {
    expect(formatDate(iso, { timeZone: "UTC" })).toBe("Dec 24, 2026");
    expect(formatDateTime(iso, { timeZone: "UTC" })).toBe("Dec 24, 2026, 2:32 PM");
    expect(formatTime(iso, { timeZone: "UTC" })).toBe("2:32:05 PM");
  });

  it("returns the fallback for invalid or missing dates", () => {
    expect(formatDate(null)).toBe("—");
    expect(formatDateTime("not-a-date")).toBe("—");
    expect(formatTime(undefined, { fallback: "n/a" })).toBe("n/a");
  });

  it("formats as-of stamps relative to the current day", () => {
    const now = new Date("2026-12-24T18:00:00.000Z");
    expect(formatAsOf(iso, { timeZone: "UTC", now })).toBe("as of 02:32:05 PM");
    expect(formatAsOf("2026-12-20T09:05:00.000Z", { timeZone: "UTC", now })).toBe(
      "as of Dec 20, 2026, 09:05 AM",
    );
    expect(formatAsOf(null)).toBe("as of —");
  });
});
