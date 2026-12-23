import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { PersonalStrategy } from "../PersonalStrategy";
import { personalApi } from "@/lib/api";

vi.mock("@/lib/api", () => ({
  personalApi: { list: vi.fn(), execute: vi.fn() },
}));

beforeEach(() => vi.clearAllMocks());

it("renders a dash instead of undefined when a quarter has no p-value or reason", async () => {
  vi.mocked(personalApi.list).mockResolvedValue([{
    source_id: "journal",
    version: "v1",
    run_id: "frozen",
    market: "us",
    through: "2026-01-05",
    quarters: [{ quarter: "Q1", passed: false, matched: 1, actual: 2 }],
    model: null,
  }]);
  render(<MemoryRouter><PersonalStrategy /></MemoryRouter>);
  expect(await screen.findByText(/p = —/)).toBeInTheDocument();
  expect(screen.queryByText(/undefined/)).not.toBeInTheDocument();
});
