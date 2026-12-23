import { MemoryRouter } from "react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { JournalPage } from "../JournalPage";
import {
  loadJournalBackup,
  loadTrades,
  saveTrades,
  type TradeExecution,
} from "@/lib/journal";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const realTrade: TradeExecution = {
  id: "real-1",
  symbol: "AAPL",
  side: "LONG",
  entryPrice: 200,
  exitPrice: 210,
  size: 10,
  fees: 1,
  pnl: 99,
  openedAt: "2026-12-01T14:30:00.000Z",
  closedAt: "2026-12-01T15:30:00.000Z",
  setupTag: "Breakout",
  notes: "Real fill",
};

const confirmSpy = vi.fn(() => true);

function renderJournal() {
  return render(
    <MemoryRouter initialEntries={["/journal"]}>
      <JournalPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  confirmSpy.mockClear();
  window.confirm = confirmSpy;
});

test("keeps the real journal backup when sample trades are loaded twice", async () => {
  saveTrades([realTrade]);
  renderJournal();

  fireEvent.click(screen.getByRole("button", { name: "Load sample trades" }));
  await waitFor(() => {
    expect(loadTrades().every((trade) => trade.id.startsWith("sample-"))).toBe(true);
  });
  expect(loadJournalBackup()?.trades.map((trade) => trade.id)).toEqual(["real-1"]);
  expect(screen.getByRole("button", { name: /restore backup \(1\)/i })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Load sample trades" }));
  await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(2));
  expect(confirmSpy.mock.calls[1][0]).toMatch(/backup of 1 journal trade stays untouched/i);
  expect(loadJournalBackup()?.trades.map((trade) => trade.id)).toEqual(["real-1"]);
  expect(screen.getByRole("button", { name: /restore backup \(1\)/i })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: /restore backup \(1\)/i }));
  await waitFor(() => {
    expect(loadTrades().map((trade) => trade.id)).toEqual(["real-1"]);
  });
});
