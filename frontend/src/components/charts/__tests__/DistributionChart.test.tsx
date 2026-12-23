import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import type { Mock } from "vitest";
import { DistributionChart } from "../DistributionChart";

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

describe("DistributionChart", () => {
  it("handles large sample arrays without a spread RangeError", () => {
    const samples = Array.from({ length: 150_000 }, (_, index) => (index % 100) / 100);

    expect(() =>
      render(<DistributionChart samples={samples} markerValue={0.5} markerLabel="Observed" />),
    ).not.toThrow();
    expect(setOption).toHaveBeenCalled();
  });
});
