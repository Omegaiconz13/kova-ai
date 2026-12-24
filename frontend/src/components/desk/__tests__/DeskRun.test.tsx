import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import i18n from "@/i18n";
import { DeskRun } from "@/pages/DeskRun";

const { desk, getDeskRun, deskSseUrl, cancelDeskRun } = vi.hoisted(() => ({
  desk: { definition: vi.fn(), debates: vi.fn() },
  getDeskRun: vi.fn(),
  deskSseUrl: vi.fn(),
  cancelDeskRun: vi.fn(),
}));
vi.mock("@/lib/api", async (original) => ({
  ...await original<typeof import("@/lib/api")>(),
  api: { desk, getDeskRun, deskSseUrl, cancelDeskRun },
}));

class TestStream extends EventTarget {
  close = vi.fn();
  onerror?: () => void;
}

const running = { id: "new-run", kind: "desk", preset_name: "builtin/investment_committee", status: "running" };

beforeEach(async () => {
  await i18n.changeLanguage("en");
  desk.definition.mockReset().mockResolvedValue({ definition_id: "builtin/investment_committee" });
  desk.debates.mockReset().mockResolvedValue([]);
  getDeskRun.mockReset();
  deskSseUrl.mockReset().mockResolvedValue("/api/desk/runs/new-run/events");
  cancelDeskRun.mockReset();
  vi.stubGlobal("EventSource", TestStream);
});
afterEach(() => vi.unstubAllGlobals());

function renderRun() {
  render(<MemoryRouter initialEntries={["/desk/runs/new-run"]}><Routes>
    <Route path="/desk/runs/:runId" element={<DeskRun />} />
  </Routes></MemoryRouter>);
}

it.each([
  ["stays active", () => getDeskRun.mockResolvedValue(running)],
  ["fails to reload", () => getDeskRun.mockRejectedValue(new Error("Temporary detail failure"))],
])("re-enables cancel when the run %s after cancellation", async (_, arrange) => {
  getDeskRun.mockResolvedValueOnce(running);
  arrange();
  const pending = Promise.withResolvers<{ status: string }>();
  cancelDeskRun.mockReturnValueOnce(pending.promise);
  renderRun();
  const cancel = await screen.findByRole("button", { name: "Cancel run" });
  await waitFor(() => expect(deskSseUrl).toHaveBeenCalled());
  fireEvent.click(cancel);
  expect(cancel).toBeDisabled();
  await act(async () => pending.resolve({ status: "cancelled" }));
  await waitFor(() => expect(getDeskRun).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(cancel).toBeEnabled());
  expect(cancelDeskRun).toHaveBeenCalledExactlyOnceWith("new-run");
});
