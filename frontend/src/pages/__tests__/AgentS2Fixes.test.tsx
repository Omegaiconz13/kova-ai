import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import i18n from "@/i18n";
import { Agent } from "../Agent";
import { useAgentStore } from "@/stores/agent";

const apiMock = vi.hoisted(() => ({
  getGoal: vi.fn(),
  getLLMSettings: vi.fn(),
  getRunPreview: vi.fn(),
  getSessionThread: vi.fn(),
  getSessionProject: vi.fn(),
  getSessionModel: vi.fn(),
  getLiveStatus: vi.fn(),
  listPendingInputs: vi.fn(),
  sendMessage: vi.fn(),
  cancelSession: vi.fn(),
  createGoal: vi.fn(),
  sseUrl: vi.fn((sid: string) => `/sessions/${sid}/events`),
}));

const sseMock = vi.hoisted(() => ({
  connect: vi.fn(),
  disconnect: vi.fn(),
  onStatusChange: vi.fn(),
}));

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  const { threadFixture } = await import("./threadFixture");
  return {
    ...actual,
    api: {
      ...apiMock,
      getSessionThread: async (sid: string) => {
        const rows = await apiMock.getSessionThread(sid);
        return Array.isArray(rows) ? threadFixture(rows) : rows;
      },
      listPendingInputs: async () => ({ items: [] }),
    },
  };
});

vi.mock("@/hooks/useSSE", () => ({ useSSE: () => sseMock }));
vi.mock("@/components/chat/ModelRuntimeBar", () => ({ ModelRuntimeBar: () => null }));

type Handlers = Record<string, (data: Record<string, unknown>) => void>;

async function renderSession(sessionId = "session-one") {
  const router = createMemoryRouter([{ path: "/", element: <Agent /> }], {
    initialEntries: [`/?session=${sessionId}`],
  });
  render(<RouterProvider router={router} />);
  await waitFor(() => expect(sseMock.connect).toHaveBeenCalled());
  const handlers = sseMock.connect.mock.calls.at(-1)![1] as Handlers;
  return { router, handlers };
}

const goalSnapshot = {
  goal: {
    goal_id: "goal-1",
    session_id: "session-one",
    status: "active",
    objective: "research X",
    ui_summary: "research X",
    source: "user",
    protocol: "default",
    risk_tier: "low",
    tokens_used: 0,
    turns_used: 0,
    time_used_seconds: 0,
    budget_wrapup_sent: false,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  },
  claims: [],
  criteria: [],
  evidence: [],
  evidence_count: 0,
};

const steadyProfile = {
  ordinal: 1,
  label: "Steady",
  universe: ["AAPL"],
  max_order_usd: 250,
  daily_trade_cap: 2,
  leverage: "none",
  instruments: ["equity"],
};

const balancedProfile = {
  ordinal: 2,
  label: "Balanced",
  universe: ["AAPL"],
  max_order_usd: 750,
  daily_trade_cap: 5,
  leverage: "none",
  instruments: ["equity"],
};

function mandateProposalPage(profiles: Record<string, unknown>[]) {
  const at = Date.parse("2026-12-01T00:00:00Z") / 1000;
  const proposal = {
    type: "mandate.proposal",
    proposal_id: `mp_${"a".repeat(32)}`,
    session_id: "session-one",
    intent_normalized: "tech, ~$5000",
    account: { broker: "robinhood", type: "cash", funded_by: "user" },
    ceilings_ref: "caps_1",
    profiles,
  };
  return {
    session_id: "session-one",
    has_more: false,
    cursor: 2,
    items: [
      { seq: 1, ts: at, turn_id: "turn-1", type: "user", content: "set up" },
      {
        seq: 2, ts: at + 1, turn_id: "turn-1", type: "tool_result",
        tool_call_id: "c1", name: "propose_mandate_profiles", status: "ok",
        content: JSON.stringify(proposal),
      },
    ],
  };
}

function liveStatusWithMandate(overrides: {
  broker?: string;
  expired?: boolean;
  expiresAt?: string;
  selectedOrdinal?: number;
  proposalId?: string;
} = {}) {
  const broker = overrides.broker ?? "robinhood";
  return {
    global_halted: false,
    brokers: [
      {
        auth: { broker, oauth_token_present: true, is_live_broker: true },
        runner: { broker, alive: false },
        halted: false,
        mandate: {
          broker,
          account_ref: "acct-1",
          created_at: "2026-12-01T00:00:00Z",
          expires_at: overrides.expiresAt ?? "2999-01-01T00:00:00Z",
          expired: overrides.expired ?? false,
          ...(overrides.selectedOrdinal !== undefined ? { selected_ordinal: overrides.selectedOrdinal } : {}),
          ...(overrides.proposalId !== undefined ? { proposal_id: overrides.proposalId } : {}),
          limits: {
            max_order_notional_usd: 750,
            max_total_exposure_usd: 1000,
            max_leverage: 1,
            max_trades_per_day: 5,
            allowed_instruments: ["equity"],
            account_funding_usd: 1000,
          },
        },
      },
    ],
  };
}

describe("Agent S2 fixes", () => {
  beforeAll(async () => { await i18n.changeLanguage("en"); });

  beforeEach(() => {
    cleanup();
    useAgentStore.getState().reset();
    sseMock.connect.mockReset();
    apiMock.getGoal.mockReset().mockResolvedValue(null);
    apiMock.getLLMSettings.mockReset().mockResolvedValue({ sse_timeout_seconds: 90, providers: [] });
    apiMock.getRunPreview.mockReset().mockResolvedValue(null);
    apiMock.getSessionThread.mockReset().mockResolvedValue([]);
    apiMock.getSessionProject.mockReset().mockResolvedValue({ project: null });
    apiMock.getSessionModel.mockReset().mockResolvedValue(null);
    apiMock.getLiveStatus.mockReset().mockResolvedValue({ brokers: [], global_halted: false });
    apiMock.sendMessage.mockReset();
    apiMock.cancelSession.mockReset().mockResolvedValue({ pending_inputs: [] });
    apiMock.createGoal.mockReset().mockResolvedValue(goalSnapshot);
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  });

  it("rolls back the optimistic user message when sending fails", async () => {
    apiMock.sendMessage.mockRejectedValue(new Error("network down"));
    await renderSession();

    const composer = screen.getByRole("textbox");
    fireEvent.change(composer, { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() => expect(apiMock.sendMessage).toHaveBeenCalledWith("session-one", "hello"));
    expect(await screen.findByText("Failed to send message, please retry.")).toBeInTheDocument();
    const messages = useAgentStore.getState().messages;
    expect(messages.some((message) => message.type === "user")).toBe(false);
    expect(messages.some((message) => message.meta?.pendingSend)).toBe(false);
    expect(messages.some((message) => message.type === "error")).toBe(true);
  });

  it("rolls back the optimistic goal message when the kickoff send fails", async () => {
    apiMock.sendMessage.mockRejectedValue(new Error("network down"));
    await renderSession();

    fireEvent.click(screen.getByTitle("More options"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Research Goal" }));
    const composer = screen.getByRole("textbox");
    fireEvent.change(composer, { target: { value: "research X" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() => expect(apiMock.createGoal).toHaveBeenCalled());
    expect(await screen.findByText("network down")).toBeInTheDocument();
    const messages = useAgentStore.getState().messages;
    expect(messages.some((message) => message.type === "user")).toBe(false);
    expect(messages.some((message) => message.meta?.pendingSend)).toBe(false);
  });

  it("keeps a question card answerable when queueing the answer fails", async () => {
    apiMock.getSessionThread.mockResolvedValue({
      items: [
        { seq: 1, turn_id: "attempt-1", ts: 1, type: "turn_start", prompt: "go" },
        {
          seq: 2,
          turn_id: "attempt-1",
          ts: 2,
          type: "question",
          question_id: "q1",
          prompt: "Choose one",
          options: ["Alpha", "Beta"],
          allow_free_text: true,
        },
      ],
      cursor: 2,
      has_more: false,
    });
    apiMock.sendMessage.mockRejectedValue(new Error("network down"));
    const { handlers } = await renderSession();
    act(() => { handlers["run.started"]({ turn_id: "attempt-1" }); });
    expect(useAgentStore.getState().status).toBe("streaming");

    const option = await screen.findByRole("button", { name: "Beta" });
    fireEvent.click(option);

    await waitFor(() => expect(apiMock.sendMessage).toHaveBeenCalledWith("session-one", "Beta"));
    await waitFor(() => expect(option).not.toBeDisabled());
    expect(screen.queryByText("Beta", { selector: "p" })).toBeNull();
  });

  it("does not cancel the streaming turn when Escape closes a dialog", async () => {
    const { handlers } = await renderSession();
    act(() => { handlers["run.started"]({ turn_id: "attempt-1" }); });
    expect(useAgentStore.getState().status).toBe("streaming");

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.appendChild(dialog);
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(apiMock.cancelSession).not.toHaveBeenCalled();
    dialog.remove();

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await waitFor(() => expect(apiMock.cancelSession).toHaveBeenCalledWith("session-one"));
  });

  it("does not cancel the streaming turn when Escape was already handled", async () => {
    const { handlers } = await renderSession();
    act(() => { handlers["run.started"]({ turn_id: "attempt-1" }); });

    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    event.preventDefault();
    act(() => { document.dispatchEvent(event); });

    expect(apiMock.cancelSession).not.toHaveBeenCalled();
  });

  it("feeds the live token counter from item.delta run.usage frames", async () => {
    const { handlers } = await renderSession();
    act(() => { handlers["run.started"]({ turn_id: "attempt-1" }); });

    act(() => {
      handlers["item.delta"]({
        turn_id: "attempt-1",
        kind: "run.usage",
        iter: 1,
        input_tokens: 100,
        output_tokens: 50,
      });
    });
    expect(await screen.findByText(/↑100 ↓50/)).toBeInTheDocument();

    act(() => {
      handlers["item.delta"]({
        turn_id: "attempt-1",
        kind: "run.usage",
        iter: 2,
        input_tokens: 200,
        output_tokens: 80,
      });
    });
    expect(await screen.findByText(/↑300 ↓130/)).toBeInTheDocument();
  });

  it("rebuilds consent cards and live-action chips from thread history across session switches", async () => {
    const at = Date.parse("2026-12-01T00:00:00Z") / 1000;
    const mandateProposal = {
      type: "mandate.proposal",
      proposal_id: `mp_${"a".repeat(32)}`,
      session_id: "session-one",
      intent_normalized: "tech, ~$5000",
      account: { broker: "robinhood", type: "cash", funded_by: "user" },
      ceilings_ref: "caps_1",
      profiles: [
        {
          ordinal: 1,
          label: "Steady",
          universe: ["AAPL"],
          max_order_usd: 250,
          daily_trade_cap: 2,
          leverage: "none",
          instruments: ["equity"],
        },
      ],
    };
    const scheduledProposal = {
      type: "scheduled_research.proposal",
      proposal_id: `srp_${"b".repeat(32)}`,
      operation: "create",
      status: "pending",
      expires_at: 1_800_000_000_000,
      job: {
        id: "job-1",
        title: "Weekly momentum review",
        state: "pending",
        source: { kind: "prompt", prompt: "review" },
        schedule: { expression: "0 9 * * 1", timezone: "UTC", next_run_at: null, end_at: null },
        delivery: { channel: null, target_ref: null, target_label: null, status: "pending" },
      },
    };
    const liveAction = {
      audit_id: "la_abc123",
      ts: "2026-12-01T00:00:00Z",
      kind: "order_rejected",
      intent_normalized: "buy AAPL",
      outcome: "rejected",
      broker: "robinhood",
    };
    const threadPage = {
      session_id: "session-one",
      has_more: false,
      cursor: 7,
      items: [
        { seq: 1, ts: at, turn_id: "turn-1", type: "turn_start", prompt: "set up" },
        { seq: 2, ts: at, turn_id: "turn-1", type: "user", content: "set up" },
        {
          seq: 3, ts: at + 1, turn_id: "turn-1", type: "tool_result",
          tool_call_id: "c1", name: "propose_mandate_profiles", status: "ok",
          content: JSON.stringify(mandateProposal),
        },
        {
          seq: 4, ts: at + 2, turn_id: "turn-1", type: "tool_result",
          tool_call_id: "c2", name: "scheduled_research", status: "ok",
          content: JSON.stringify(scheduledProposal),
        },
        {
          seq: 5, ts: at + 3, turn_id: "turn-1", type: "tool_result",
          tool_call_id: "c3", name: "place_order", status: "ok",
          content: JSON.stringify({ status: "ok", live_action: liveAction }),
        },
        { seq: 6, ts: at + 4, turn_id: "turn-1", type: "assistant", phase: "final", content: "Ready." },
        { seq: 7, ts: at + 4, turn_id: "turn-1", type: "turn_end", status: "completed", summary: "Ready." },
      ],
    };
    apiMock.getSessionThread.mockImplementation((sid: string) => (
      sid === "session-one" ? Promise.resolve(threadPage) : Promise.resolve([])
    ));

    const { router, handlers } = await renderSession();
    expect(await screen.findByText("tech, ~$5000")).toBeInTheDocument();
    expect(screen.getByText("Weekly momentum review")).toBeInTheDocument();
    expect(screen.getByText("order rejected")).toBeInTheDocument();

    act(() => { handlers["mandate.proposal"](mandateProposal); });
    expect(screen.getAllByText("tech, ~$5000")).toHaveLength(1);

    await act(async () => { await router.navigate("/?session=session-two"); });
    await waitFor(() => expect(screen.queryByText("tech, ~$5000")).not.toBeInTheDocument());
    expect(screen.queryByText("order rejected")).not.toBeInTheDocument();

    await act(async () => { await router.navigate("/?session=session-one"); });
    expect(await screen.findByText("tech, ~$5000")).toBeInTheDocument();
    expect(screen.getByText("Weekly momentum review")).toBeInTheDocument();
    expect(screen.getByText("order rejected")).toBeInTheDocument();
  });

  it("renders a committed mandate as the active badge when history rebuilds its proposal", async () => {
    apiMock.getSessionThread.mockResolvedValue(mandateProposalPage([steadyProfile, balancedProfile]));
    apiMock.getLiveStatus.mockResolvedValue(liveStatusWithMandate());

    await renderSession();

    expect(await screen.findByText(i18n.t("mandate.mandateActive", { id: "#2" }))).toBeInTheDocument();
    expect(screen.getByText(/≤\$750\/order/)).toBeInTheDocument();
    expect(apiMock.getLiveStatus).toHaveBeenCalled();
    expect(screen.queryByText("tech, ~$5000")).toBeNull();
    expect(screen.queryByRole("button", { name: i18n.t("mandate.commit", { label: "Steady" }) })).toBeNull();
    expect(screen.queryByRole("button", { name: i18n.t("mandate.commit", { label: "Balanced" }) })).toBeNull();
  });

  it("uses the committed ordinal when two profiles share the same limits", async () => {
    const twinOne = { ...balancedProfile, ordinal: 1, label: "Twin A", universe: ["AAPL"] };
    const twinTwo = { ...balancedProfile, ordinal: 2, label: "Twin B", universe: ["MSFT"] };
    apiMock.getSessionThread.mockResolvedValue(mandateProposalPage([twinOne, twinTwo]));
    apiMock.getLiveStatus.mockResolvedValue(liveStatusWithMandate({ selectedOrdinal: 2 }));

    await renderSession();

    expect(await screen.findByText(i18n.t("mandate.mandateActive", { id: "#2" }))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t("mandate.mandateActive", { id: "#1" }))).toBeNull();
  });

  it("keeps a rebuilt proposal actionable when the active mandate belongs to another proposal", async () => {
    apiMock.getSessionThread.mockResolvedValue(mandateProposalPage([steadyProfile, balancedProfile]));
    apiMock.getLiveStatus.mockResolvedValue(liveStatusWithMandate({
      selectedOrdinal: 2,
      proposalId: `mp_${"b".repeat(32)}`,
    }));

    await renderSession();

    expect(await screen.findByText("tech, ~$5000")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: i18n.t("mandate.commit", { label: "Balanced" }) })).toBeEnabled();
    expect(screen.queryByText(i18n.t("mandate.mandateActive", { id: "#2" }))).toBeNull();
  });

  it("keeps the rebuilt proposal actionable when the matching mandate is expired", async () => {
    apiMock.getSessionThread.mockResolvedValue(mandateProposalPage([steadyProfile, balancedProfile]));
    apiMock.getLiveStatus.mockResolvedValue(liveStatusWithMandate({
      expired: true,
      expiresAt: "2020-01-01T00:00:00Z",
    }));

    await renderSession();

    expect(await screen.findByText("tech, ~$5000")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: i18n.t("mandate.commit", { label: "Steady" }) })).toBeEnabled();
    expect(screen.queryByText(i18n.t("mandate.mandateActive", { id: "#2" }))).toBeNull();
  });

  it("keeps the rebuilt proposal actionable when the active mandate is another broker's", async () => {
    apiMock.getSessionThread.mockResolvedValue(mandateProposalPage([steadyProfile, balancedProfile]));
    apiMock.getLiveStatus.mockResolvedValue(liveStatusWithMandate({ broker: "ibkr" }));

    await renderSession();

    expect(await screen.findByText("tech, ~$5000")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: i18n.t("mandate.commit", { label: "Steady" }) })).toBeEnabled();
    expect(screen.queryByText(i18n.t("mandate.mandateActive", { id: "#2" }))).toBeNull();
  });

  it("keeps the rebuilt proposal actionable when live status cannot be read", async () => {
    apiMock.getSessionThread.mockResolvedValue(mandateProposalPage([steadyProfile, balancedProfile]));
    apiMock.getLiveStatus.mockRejectedValue(new Error("offline"));

    await renderSession();

    expect(await screen.findByText("tech, ~$5000")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: i18n.t("mandate.commit", { label: "Steady" }) })).toBeEnabled();
    expect(screen.queryByText(i18n.t("mandate.mandateActive", { id: "#2" }))).toBeNull();
  });
});
