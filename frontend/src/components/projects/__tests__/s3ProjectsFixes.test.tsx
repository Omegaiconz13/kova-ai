import { useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, MemoryRouter, Route, Routes, RouterProvider } from "react-router";
import i18n from "@/i18n";
import { Projects } from "@/pages/Projects";
import { NotePanel } from "../NotePanel";
import { IdeaPanel } from "../IdeaPanel";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";
import { Layout } from "@/components/layout/Layout";
import { useSessionsStore } from "@/stores/sessions";

const apiMock = vi.hoisted(() => ({
  listProjects: vi.fn(),
  createProject: vi.fn(),
  updateProject: vi.fn(),
  getProject: vi.fn(),
  createProjectIdea: vi.fn(),
  getProjectIdea: vi.fn(),
  setIdeaLifecycle: vi.fn(),
  getProjectNote: vi.fn(),
  createProjectNote: vi.fn(),
  reviseProjectNote: vi.fn(),
  compareProjectNote: vi.fn(),
  exportProjectNoteComparison: vi.fn(),
  exportProjectNote: vi.fn(),
  listSessions: vi.fn(),
  deleteSession: vi.fn(),
  renameSession: vi.fn(),
}));

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return { ...actual, api: apiMock };
});

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

vi.mock("@/hooks/useDarkMode", () => ({
  useDarkMode: () => ({ dark: false, toggle: vi.fn() }),
}));

vi.mock("@/stores/agent", () => ({
  useAgentStore: (selector: (state: {
    sseStatus: string;
    sseRetryAttempt: number;
    streamingSessionId: null;
  }) => unknown) => selector({
    sseStatus: "connected",
    sseRetryAttempt: 0,
    streamingSessionId: null,
  }),
}));

const summary = {
  project_id: "prj_1", name: "Momentum study", question: "Does 12-1 momentum survive costs?", status: "active",
  source: "user", session_id: null, turn_id: null, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-02T00:00:00Z",
  idea_count: 2, note_count: 1, run_count: 3,
};

const ideaDetail = {
  idea: {
    idea_id: "idea_1", project_id: "prj_1", kind: "strategy", title: "12-1 momentum", universe: "SPX", stage: "testing",
    lifecycle: "active", thesis: "Winners keep winning.", signal_definition: "12-1 month return", validation_status: "unvalidated",
    disabled_reason: null,
  },
  runs: [],
  links: [],
  governance: { registered: false, four_eyes_violation: false, note: "no owner recorded" },
  bench_history: [],
  decay_history: [],
  evidence: null,
};

const noteRevision = {
  revision_id: "note_1_r2", note_id: "note_1", project_id: "prj_1", revision_number: 2, previous_revision_id: "note_1_r1",
  subject: "Cost review", universe: "SPX", content: "Costs halve the Sharpe.", content_hash: "h2", provenance_hash: "p2",
  data_as_of: "2026-12-02", created_at: "2026-12-02T10:00:00Z", evidence: [{ source_uri: "https://example.test/a" }],
  evidence_missing: false, verification_status: "unverified", completeness: "complete", idea_id: "idea_1",
  goal_id: null, session_id: null, run_id: null, source: "user",
};

const noteDetail = {
  note: noteRevision,
  revisions: [
    { revision_id: "note_1_r1", revision_number: 1, data_as_of: "2026-12-01", verification_status: "verified", created_at: "2026-12-01T10:00:00Z" },
    { revision_id: "note_1_r2", revision_number: 2, data_as_of: "2026-12-02", verification_status: "unverified", created_at: "2026-12-02T10:00:00Z" },
  ],
};

function renderProjects(path: string) {
  const router = createMemoryRouter(
    [{ path: "/projects", element: <Projects /> }, { path: "/projects/:projectId", element: <Projects /> }],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe("S3 frontend B regressions", () => {
  beforeAll(async () => { await i18n.changeLanguage("en"); });
  beforeEach(() => {
    Object.values(apiMock).forEach((mock) => mock.mockReset());
    window.localStorage.removeItem("qa-sidebar");
    useSessionsStore.getState().reset();
    apiMock.listProjects.mockResolvedValue({ projects: [summary] });
    apiMock.getProject.mockResolvedValue({ project: summary, ideas: [], notes: [], links: [] });
    apiMock.getProjectIdea.mockResolvedValue(ideaDetail);
    apiMock.getProjectNote.mockResolvedValue(noteDetail);
    apiMock.listSessions.mockResolvedValue([]);
  });

  it("M89: surfaces a refresh failure after saving a note revision instead of showing a stale success notice", async () => {
    const onChanged = vi.fn();
    apiMock.getProjectNote
      .mockResolvedValueOnce(noteDetail)
      .mockRejectedValueOnce(new Error("refresh failed"));
    apiMock.reviseProjectNote.mockResolvedValue({ revision: { ...noteRevision, revision_number: 3 }, created: true });

    render(<NotePanel noteId="note_1" onClose={vi.fn()} onChanged={onChanged} />);
    expect(await screen.findByText("Costs halve the Sharpe.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Add revision" }));
    fireEvent.change(screen.getByLabelText("Content (Markdown)"), { target: { value: "Costs cut the Sharpe by 60%." } });
    fireEvent.click(screen.getByRole("button", { name: "Save revision" }));

    await waitFor(() => expect(apiMock.reviseProjectNote).toHaveBeenCalled());
    expect(await screen.findByRole("alert")).toHaveTextContent("refresh failed");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
  }, 60_000);

  it("L77: reports a lifecycle write as succeeded when the follow-up refresh fails", async () => {
    const onChanged = vi.fn();
    apiMock.getProjectIdea
      .mockResolvedValueOnce(ideaDetail)
      .mockRejectedValueOnce("offline");
    apiMock.setIdeaLifecycle.mockResolvedValue({
      idea: { ...ideaDetail.idea, lifecycle: "disabled", disabled_reason: "decayed" },
    });

    render(
      <MemoryRouter>
        <IdeaPanel ideaId="idea_1" onClose={vi.fn()} onChanged={onChanged} />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("heading", { name: "12-1 momentum" })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "decayed" } });
    fireEvent.click(screen.getByRole("button", { name: "Disable" }));

    await waitFor(() => expect(apiMock.setIdeaLifecycle).toHaveBeenCalledWith("idea_1", "disable", "decayed"));
    expect(await screen.findByRole("status")).toHaveTextContent("Lifecycle set to Disabled.");
    expect(await screen.findByRole("alert")).toHaveTextContent("Unable to load research projects.");
    expect(screen.getByLabelText("Reason")).toHaveValue("");
    expect(onChanged).toHaveBeenCalled();
  }, 60_000);

  it("M90: moves focus into the dialog when the confirm action is disabled", () => {
    function DisabledDialogHarness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Open disabled dialog</button>
          <ConfirmDialog
            open={open}
            title="Confirm?"
            confirmLabel="Confirm"
            cancelLabel="Cancel"
            confirmDisabled
            onConfirm={vi.fn()}
            onCancel={() => setOpen(false)}
          />
        </>
      );
    }

    render(<DisabledDialogHarness />);
    const trigger = screen.getByRole("button", { name: "Open disabled dialog" });
    trigger.focus();
    fireEvent.click(trigger);

    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  });

  it("K12-low: logs render errors and lets the user reset or reload", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let shouldThrow = true;
    function Flaky() {
      if (shouldThrow) throw new Error("boom");
      return <div>Recovered content</div>;
    }

    render(<ErrorBoundary><Flaky /></ErrorBoundary>);
    expect(screen.getByText("boom")).toBeInTheDocument();
    expect(errorSpy).toHaveBeenCalledWith("ErrorBoundary caught an error", expect.any(Error), expect.any(String));
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();

    shouldThrow = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText("Recovered content")).toBeInTheDocument();
  });

  it("L78: keeps the sessions drawer beside the rail and shows history inline once the sidebar expands", async () => {
    window.localStorage.setItem("qa-sidebar", "collapsed");
    apiMock.listSessions.mockResolvedValue([{ session_id: "session-1", title: "Session one" }]);

    render(
      <MemoryRouter initialEntries={["/agent"]}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/agent" element={<div>Agent content</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Sessions" }));
    expect(await screen.findByText("Session one")).toBeInTheDocument();
    const drawer = document.getElementById("sidebar-sessions")!;
    expect(drawer).toHaveClass("start-[60px]");
    expect(drawer).not.toHaveClass("md:start-[260px]");

    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
    const sidebar = screen.getByRole("complementary", { name: "Kova AI sidebar" });
    expect(sidebar).toHaveClass("w-64");
    expect(sidebar).toHaveAttribute("data-nav-mode", "pinned");
    expect(sidebar.querySelector("#sidebar-sessions")).not.toBeNull();
    expect(within(sidebar).getByText("Session one")).toBeInTheDocument();
  }, 60_000);

  it("L79: keeps each in-flight archive button disabled while another project's request finishes", async () => {
    const first = { ...summary, project_id: "prj_1", name: "First project" };
    const second = { ...summary, project_id: "prj_2", name: "Second project" };
    let projects = [first, second];
    apiMock.listProjects.mockImplementation(async () => ({ projects }));
    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;
    apiMock.updateProject.mockImplementation((id: string) => new Promise((resolve) => {
      if (id === "prj_1") resolveFirst = resolve;
      else resolveSecond = resolve;
    }));

    renderProjects("/projects");
    const archiveFirst = await screen.findByRole("button", { name: "Archive First project" });
    const archiveSecond = screen.getByRole("button", { name: "Archive Second project" });

    fireEvent.click(archiveFirst);
    await waitFor(() => expect(apiMock.updateProject).toHaveBeenCalledWith("prj_1", { status: "archived" }));
    expect(archiveFirst).toBeDisabled();

    fireEvent.click(archiveSecond);
    await waitFor(() => expect(apiMock.updateProject).toHaveBeenCalledWith("prj_2", { status: "archived" }));
    expect(archiveSecond).toBeDisabled();
    expect(archiveFirst).toBeDisabled();

    projects = [{ ...first, status: "archived" }, second];
    await act(async () => resolveFirst({ project: { ...first, status: "archived" } }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Restore First project" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Archive Second project" })).toBeDisabled();

    projects = [{ ...first, status: "archived" }, { ...second, status: "archived" }];
    await act(async () => resolveSecond({ project: { ...second, status: "archived" } }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Restore Second project" })).toBeEnabled());
  }, 60_000);
});
