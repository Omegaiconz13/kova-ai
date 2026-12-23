import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { vi, expect, it } from "vitest";
import { AutomationPanel } from "../AutomationPanel";
import { request } from "@/lib/api";

vi.mock("@/lib/api", () => ({ request: vi.fn() }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const task = {
  id: "paper:one",
  kind: "paper",
  label: "First account",
  enabled: 1,
  ai: 0,
  due: 2_000_000_000,
  queued: 0,
  running: false,
  host: "api",
  details: { last_success: "2026-12-11" },
  history: [],
};

function respond(changes = {}) {
  vi.mocked(request).mockResolvedValueOnce({
    tasks: [{ ...task, ...changes }],
    total: 1,
    allowed: true,
    paper_allowed: true,
    research: { executable: true },
  });
}

it("shows first-run status, then pauses without promising another date", async () => {
  respond({ details: {} });
  render(<AutomationPanel account="one" />);
  expect(await screen.findByText("automation.never")).toBeVisible();
  expect(screen.getByText(/automation.on/)).toBeVisible();
  vi.mocked(request).mockResolvedValueOnce({ accepted: true });
  respond({ enabled: 0 });
  fireEvent.click(screen.getByText("automation.pause"));
  expect(await screen.findByText("automation.resume")).toBeVisible();
  expect(screen.getByText("—")).toBeVisible();
  expect(request).toHaveBeenCalledWith(
    "/api/automations?key=paper%3Aone&action=pause",
    { method: "POST" },
  );
});

it("keeps historical progress separate from offline execution", async () => {
  respond({
    host: null,
    history: [{ seq: 1, ended: 1_790_000_000, outcome: "settled", calls: 0 }],
  });
  render(<AutomationPanel account="one" />);
  expect(await screen.findByText("automation.offline")).toBeVisible();
  expect(screen.getByText(/2026-12-11/)).toBeVisible();
  expect(screen.getByText("paper.advance")).toBeEnabled();
  expect(screen.getByText("automation.unknown")).toBeVisible();
});

it("keeps the last good state and shows an alert when a poll fails", async () => {
  vi.mocked(request).mockReset();
  respond();
  render(
    <MemoryRouter>
      <AutomationPanel />
    </MemoryRouter>,
  );
  expect(await screen.findByText("First account")).toBeVisible();
  vi.mocked(request).mockRejectedValueOnce(new Error("offline"));
  fireEvent(document, new Event("visibilitychange"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "scheduled.statusFailed",
  );
  expect(screen.getByText("First account")).toBeVisible();
});

it("shows an alert instead of unknown when the first load fails", async () => {
  vi.mocked(request).mockReset();
  vi.mocked(request).mockRejectedValueOnce(new Error("offline"));
  render(
    <MemoryRouter>
      <AutomationPanel />
    </MemoryRouter>,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "scheduled.statusFailed",
  );
  expect(screen.queryByText("automation.unknown")).toBeNull();
});

it("keeps thesis review dates visible and excludes AI diagnosis", async () => {
  respond({
    id: "thesis:AAPL",
    kind: "thesis",
    label: "AAPL",
    details: {
      horizons: { "1M": "2026-07-01", "3M": "2026-09-01" },
      reviews: ["| 1M | 2026-07-01 | +1% |"],
    },
  });
  render(
    <MemoryRouter>
      <AutomationPanel />
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.getByText(/✓ 1M/)).toBeVisible());
  expect(screen.getByRole("cell", { name: "+1%" })).toBeVisible();
  expect(screen.getByText(/3M/)).toBeVisible();
  expect(screen.queryByRole("checkbox")).toBeNull();
});
