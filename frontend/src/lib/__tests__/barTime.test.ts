import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { barInstant, compareBarTimes, formatBarTime, getBarTimeMode, setBarTimeMode, useBarTimeMode } from "../barTime";

describe("formatBarTime", () => {
  const aShareOpen = "2026-01-05T09:30:00+08:00";
  const usOpen = "2026-01-05T09:30:00-05:00";

  it("shows an intraday bar on the viewer's clock by default", () => {
    expect(formatBarTime(aShareOpen, "local", "Asia/Shanghai")).toBe("2026-01-05 09:30");
    expect(formatBarTime(aShareOpen, "local", "America/New_York")).toBe("2026-01-04 20:30");
    // A Beijing viewer sees the New York open at 22:30.
    expect(formatBarTime(usOpen, "local", "Asia/Shanghai")).toBe("2026-01-05 22:30");
  });

  it("keeps the exchange wall clock and names its offset in exchange mode", () => {
    expect(formatBarTime(aShareOpen, "exchange")).toBe("2026-01-05 09:30 UTC+8");
    expect(formatBarTime(usOpen, "exchange")).toBe("2026-01-05 09:30 UTC-5");
    expect(formatBarTime("2026-01-05T14:30:00+00:00", "exchange")).toBe("2026-01-05 14:30 UTC");
    expect(formatBarTime("2026-01-05T09:15:00+05:30", "exchange")).toBe("2026-01-05 09:15 UTC+5:30");
  });

  it("accepts the space-separated form the engine writes in CSVs", () => {
    expect(formatBarTime("2026-01-05 09:30:00+08:00", "local", "UTC")).toBe("2026-01-05 01:30");
  });

  it("never converts a session date or a time without an offset", () => {
    expect(formatBarTime("2026-01-05", "local", "America/New_York")).toBe("2026-01-05");
    expect(formatBarTime("2026-01-05 09:30:00", "local", "America/New_York")).toBe("2026-01-05 09:30:00");
  });

  it("converts across a DST transition day", () => {
    expect(formatBarTime("2026-03-08T06:30:00+00:00", "local", "America/New_York")).toBe("2026-03-08 01:30");
    expect(formatBarTime("2026-03-08T07:30:00+00:00", "local", "America/New_York")).toBe("2026-03-08 03:30");
    expect(formatBarTime("2026-11-01T05:30:00+00:00", "local", "America/New_York")).toBe("2026-11-01 01:30");
    expect(formatBarTime("2026-11-01T06:30:00+00:00", "local", "America/New_York")).toBe("2026-11-01 01:30");
  });

  it("truncates seconds when formatting", () => {
    expect(formatBarTime("2026-01-05T09:30:45+08:00", "local", "UTC")).toBe("2026-01-05 01:30");
    expect(formatBarTime("2026-01-05T09:30:45.123+08:00", "exchange")).toBe("2026-01-05 09:30 UTC+8");
  });
});

describe("barInstant", () => {
  it("parses timestamps carrying an offset into epoch milliseconds", () => {
    expect(barInstant("2026-01-05T09:30:00+08:00")).toBe(Date.UTC(2026, 0, 5, 1, 30));
    expect(barInstant("2026-01-05 09:30:00+08:00")).toBe(Date.UTC(2026, 0, 5, 1, 30));
    expect(barInstant("2026-01-05T09:30:00Z")).toBe(Date.UTC(2026, 0, 5, 9, 30));
  });

  it("returns null for session dates and times without an offset", () => {
    expect(barInstant("2026-01-05")).toBeNull();
    expect(barInstant("2026-01-05 09:30:00")).toBeNull();
  });
});

describe("compareBarTimes", () => {
  it("orders bars on different exchange clocks by instant", () => {
    const shanghai = "2026-01-05T09:30:00+08:00"; // 01:30Z
    const london = "2026-01-05T08:00:00+00:00"; // 08:00Z
    expect(compareBarTimes(shanghai, london)).toBeLessThan(0);
    expect(["2026-01-05T08:00:00+00:00", shanghai].sort(compareBarTimes)[0]).toBe(shanghai);
  });

  it("keeps string order for session dates", () => {
    expect(compareBarTimes("2026-01-05", "2026-01-06")).toBeLessThan(0);
  });
});

describe("bar time mode", () => {
  afterEach(() => setBarTimeMode("local"));

  it("defaults to the viewer's clock and persists a switch", () => {
    expect(getBarTimeMode()).toBe("local");
    setBarTimeMode("exchange");
    expect(getBarTimeMode()).toBe("exchange");
  });

  it("defaults to local with empty storage", () => {
    setBarTimeMode("local");
    localStorage.removeItem("vibe-trading.barTimeMode");
    expect(getBarTimeMode()).toBe("local");
  });

  it("keeps the selected mode in memory when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    const { result, unmount } = renderHook(() => useBarTimeMode());
    expect(result.current).toBe("local");
    act(() => setBarTimeMode("exchange"));
    expect(result.current).toBe("exchange");
    expect(getBarTimeMode()).toBe("exchange");
    unmount();
  });
});
