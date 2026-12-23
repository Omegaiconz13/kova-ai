import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import i18n from "@/i18n";
import { DeskRun } from "@/pages/DeskRun";

const { desk, getSwarmRun, swarmSseUrl, cancelSwarmRun } = vi.hoisted(() => ({
  desk: { definition: vi.fn(), debates: vi.fn() },
  getSwarmRun: vi.fn(),
  swarmSseUrl: vi.fn(),
  cancelSwarmRun: vi.fn(),
}));
vi.mock("@/lib/api", async (original) => ({
  ...await original<typeof import("@/lib/api")>(),
  api: { desk, getSwarmRun, swarmSseUrl, cancelSwarmRun },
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
  getSwarmRun.mockReset();
  swarmSseUrl.mockReset().mockResolvedValue("/swarm/runs/new-run/events");
  cancelSwarmRun.mockReset();
  vi.stubGlobal("EventSource", TestStream);
});
afterEach(() => vi.unstubAllGlobals());

function renderRun() {
  render(<MemoryRouter initialEntries={["/desk/runs/new-run"]}><Routes>
    <Route path="/desk/runs/:runId" element={<DeskRun />} />
  </Routes></MemoryRouter>);
}

it.each([
  ["stays active", () => getSwarmRun.mockResolvedValue(running)],
  ["fails to reload", () => getSwarmRun.mockRejectedValue(new Error("Temporary detail failure"))],
])("re-enables cancel when the run %s after cancellation", async (_, arrange) => {
  getSwarmRun.mockResolvedValueOnce(running);
  arrange();
  const pending = Promise.withResolvers<{ status: string }>();
  cancelSwarmRun.mockReturnValueOnce(pending.promise);
  renderRun();
  const cancel = await screen.findByRole("button", { name: "Cancel run" });
  await waitFor(() => expect(swarmSseUrl).toHaveBeenCalled());
  fireEvent.click(cancel);
  expect(cancel).toBeDisabled();
  await act(async () => pending.resolve({ status: "cancelled" }));
  await waitFor(() => expect(getSwarmRun).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(cancel).toBeEnabled());
  expect(cancelSwarmRun).toHaveBeenCalledExactlyOnceWith("new-run");
});
