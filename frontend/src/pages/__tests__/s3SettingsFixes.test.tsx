import { act, cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import {
  api,
  ApiError,
  type ChannelConfigEntry,
  type ChannelsConfigResponse,
  type ChannelRuntimeStatus,
  type DataSourceSettings,
  type LLMSettings,
} from "@/lib/api";
import { setApiAuthKey, withAuthTicket } from "@/lib/apiAuth";
import { normalizeMathDelimiters } from "@/lib/markdown";
import { downloadExport } from "@/lib/projects";
import { parseHoldings } from "@/lib/shannon";
import { ChannelConfigPanel } from "@/components/settings/ChannelConfigPanel";
import { ChannelSettings } from "@/components/settings/ChannelSettings";
import { CustomProviderManager } from "@/components/settings/CustomProviderManager";
import { HistoryStorageSettings } from "@/components/settings/HistoryStorageSettings";
import { SoftwareUpdateSettings } from "@/components/settings/SoftwareUpdateSettings";
import { DeskRun } from "@/pages/DeskRun";
import { Settings } from "@/pages/Settings";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

const MiB = 1024 ** 2;

configure({ asyncUtilTimeout: 20_000 });
vi.setConfig({ testTimeout: 60_000 });

function fieldByLabel(text: string): HTMLInputElement {
  return screen.getByText(text).closest("label")!.querySelector("input")!;
}

function llmSettings(overrides: Partial<LLMSettings> = {}): LLMSettings {
  return {
    provider: "openrouter",
    model_name: "deepseek/deepseek-v3.2",
    base_url: "https://openrouter.ai/api/v1",
    api_key_env: "OPENROUTER_API_KEY",
    api_key_configured: true,
    api_key_required: true,
    temperature: 0.1,
    timeout_seconds: 120,
    max_retries: 2,
    reasoning_effort: "",
    sse_timeout_seconds: 300,
    env_path: "agent/.env",
    providers: [
      {
        name: "openrouter",
        label: "OpenRouter",
        api_key_env: "OPENROUTER_API_KEY",
        base_url_env: "OPENROUTER_BASE_URL",
        default_model: "deepseek/deepseek-v3.2",
        default_base_url: "https://openrouter.ai/api/v1",
        api_key_required: true,
        auth_type: "api_key",
        reasoning_efforts: ["low", "medium", "high"],
      },
      {
        name: "copilot",
        label: "GitHub Copilot SDK",
        api_key_env: "COPILOT_GITHUB_TOKEN",
        base_url_env: "COPILOT_BASE_URL",
        default_model: "claude-sonnet-5",
        default_base_url: "https://api.githubcopilot.com",
        api_key_required: false,
        auth_type: "gh_cli",
        login_command: "gh auth login",
      },
      {
        name: "openai",
        label: "OpenAI",
        api_key_env: "OPENAI_API_KEY",
        base_url_env: "OPENAI_BASE_URL",
        default_model: "gpt-5",
        default_base_url: "https://api.openai.com/v1",
        api_key_required: true,
        auth_type: "api_key",
      },
    ],
    ...overrides,
  };
}

function dataSourceSettings(): DataSourceSettings {
  return {
    tushare_token_configured: false,
    gildata_features: [],
    gildata_token_configured: false,
    baostock_supported: true,
    baostock_installed: true,
    baostock_message: "BaoStock available",
    env_path: "agent/.env",
    source_orders: [],
  };
}

function channelStatus(): ChannelRuntimeStatus {
  return {
    running: false,
    inbound_queue: 0,
    outbound_queue: 0,
    session_count: 0,
    channels: {
      dingtalk: {
        name: "dingtalk",
        display_name: "DingTalk",
        configured: true,
        enabled: false,
        available: true,
        loaded: true,
        running: false,
        error: "",
        install_hint: "",
      },
    },
  };
}

function dingtalkEntry(overrides: Partial<ChannelConfigEntry> = {}): ChannelConfigEntry {
  return {
    display_name: "DingTalk",
    available: true,
    loaded: true,
    install_hint: "",
    error: "",
    supports_test: true,
    sdk_available: true,
    fields: [
      { key: "client_id", type: "text", secret: false, required: true, help_key: "settings.channels.fields.dingtalk.client_id" },
      { key: "client_secret", type: "password", secret: true, required: true, help_key: "settings.channels.fields.dingtalk.client_secret" },
      { key: "allow_from", type: "list", secret: false, required: false, help_key: "settings.channels.fields.dingtalk.allow_from" },
      { key: "group_user_isolation", type: "bool", secret: false, required: false, help_key: "settings.channels.fields.dingtalk.group_user_isolation" },
    ],
    values: {
      enabled: false,
      client_id: "ding_appkey",
      allow_from: ["user-1"],
      group_user_isolation: false,
    },
    secrets: { client_secret: { set: true, masked: "****abcd" } },
    ...overrides,
  };
}

function qqEntry(overrides: Partial<ChannelConfigEntry> = {}): ChannelConfigEntry {
  return {
    display_name: "QQ",
    available: true,
    loaded: true,
    install_hint: "",
    error: "",
    supports_test: true,
    sdk_available: true,
    fields: [
      { key: "app_id", type: "text", secret: false, required: true, help_key: "settings.channels.fields.qq.app_id" },
      { key: "secret", type: "password", secret: true, required: true, help_key: "settings.channels.fields.qq.secret" },
      { key: "allow_from", type: "list", secret: false, required: false, help_key: "settings.channels.fields.qq.allow_from" },
    ],
    values: {
      enabled: false,
      app_id: "102000001",
      allow_from: [],
    },
    secrets: { secret: { set: true, masked: "****9f2c" } },
    ...overrides,
  };
}

function channelsConfig(channels: Record<string, ChannelConfigEntry> = { dingtalk: dingtalkEntry() }): ChannelsConfigResponse {
  return {
    config_path: "~/.vibe-trading/agent.json",
    writable: true,
    runtime_running: false,
    channels,
  };
}

function stubSettingsMount(
  settings: LLMSettings,
  options: {
    data?: DataSourceSettings;
    channels?: ChannelsConfigResponse;
    status?: ChannelRuntimeStatus;
    providers?: Array<Record<string, unknown>>;
  } = {},
) {
  vi.spyOn(api, "getLLMSettings").mockResolvedValue(settings);
  vi.spyOn(api, "getDataSourceSettings").mockResolvedValue(options.data ?? dataSourceSettings());
  vi.spyOn(api, "getChannelStatus").mockResolvedValue(options.status ?? channelStatus());
  vi.spyOn(api, "getChannelsConfig").mockResolvedValue(options.channels ?? channelsConfig());
  vi.spyOn(api, "listCustomProviders").mockResolvedValue({
    status: "ok",
    providers: (options.providers ?? []) as never,
  });
  vi.spyOn(api, "historyStorage").mockResolvedValue({
    quota_bytes: 256 * MiB,
    retention_days: 30,
    used_bytes: 0,
    reserved_bytes: 0,
    path: "/tmp",
  });
  vi.spyOn(api, "historyJobs").mockResolvedValue([]);
  vi.spyOn(api, "dataScans").mockResolvedValue([]);
  vi.spyOn(api, "dataCapabilities").mockResolvedValue({
    history_datasets: { markets: [], intervals: [], sources: [] },
  });
  vi.spyOn(api, "listLLMModels").mockResolvedValue({
    provider: settings.provider,
    models: [],
    source: "default",
    warning_code: null,
  });
}

beforeEach(async () => {
  localStorage.clear();
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("M85 api path encoding", () => {
  const malicious = "../settings/llm";
  const encoded = "..%2Fsettings%2Fllm";
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => "{}",
      headers: new Headers({ "content-type": "application/json" }),
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  const lastUrl = () => String(fetchMock.mock.calls.at(-1)?.[0]);

  it("encodes run ids in every run helper", async () => {
    await api.getRun(malicious);
    expect(lastUrl()).toBe(`/runs/${encoded}`);
    await api.getRunPreview(malicious);
    expect(lastUrl()).toBe(`/runs/${encoded}/preview`);
    await api.getRunCode(malicious);
    expect(lastUrl()).toBe(`/runs/${encoded}/code`);
    await api.getRunFactor(malicious);
    expect(lastUrl()).toBe(`/runs/${encoded}/factor`);
    await api.getRunPine(malicious);
    expect(lastUrl()).toBe(`/runs/${encoded}/pine`);
    await api.getRunAttribution(malicious);
    expect(lastUrl()).toBe(`/runs/${encoded}/attribution`);
  });

  it("encodes session ids in every session helper", async () => {
    await api.deleteSession(malicious);
    expect(lastUrl()).toBe(`/sessions/${encoded}`);
    await api.renameSession(malicious, "title");
    expect(lastUrl()).toBe(`/sessions/${encoded}`);
    await api.autoTitleSession(malicious);
    expect(lastUrl()).toBe(`/sessions/${encoded}/title/auto`);
    await api.sendMessage(malicious, "hello");
    expect(lastUrl()).toBe(`/sessions/${encoded}/messages`);
    await api.cancelSession(malicious);
    expect(lastUrl()).toBe(`/sessions/${encoded}/cancel`);
    await api.getSessionThread(malicious);
    expect(lastUrl()).toBe(`/sessions/${encoded}/thread`);
    await api.listPendingInputs(malicious);
    expect(lastUrl()).toBe(`/sessions/${encoded}/pending-inputs`);
    await api.discardPendingInput(malicious, "input/1");
    expect(lastUrl()).toBe(`/sessions/${encoded}/pending-inputs/input%2F1`);
    await api.createGoal(malicious, { objective: "test" });
    expect(lastUrl()).toBe(`/sessions/${encoded}/goal`);
    await api.getGoal(malicious);
    expect(lastUrl()).toBe(`/sessions/${encoded}/goal`);
    await api.updateGoal(malicious, { goal_id: "g", expected_goal_id: "g" });
    expect(lastUrl()).toBe(`/sessions/${encoded}/goal`);
    await api.updateGoalStatus(malicious, { goal_id: "g", expected_goal_id: "g", status: "active" });
    expect(lastUrl()).toBe(`/sessions/${encoded}/goal/status`);
    expect(api.sseUrl(malicious)).toBe(`/sessions/${encoded}/events`);
  });

  it("encodes swarm ids in every swarm helper", async () => {
    await api.getSwarmRun(malicious);
    expect(lastUrl()).toBe(`/swarm/runs/${encoded}`);
    await expect(api.swarmSseUrl(malicious)).resolves.toBe(`/swarm/runs/${encoded}/events`);
    await api.cancelSwarmRun(malicious);
    expect(lastUrl()).toBe(`/swarm/runs/${encoded}/cancel`);
    await api.retrySwarmRun(malicious);
    expect(lastUrl()).toBe(`/api/desk/runs/${encoded}/retry`);
  });
});

describe("K12-low DeskRun run id encoding", () => {
  it("passes the raw run id to desk api helpers so the api layer encodes it once", async () => {
    const runId = "run id/50%";
    const encodedId = encodeURIComponent(runId);
    const getDeskRun = vi.spyOn(api, "getDeskRun")
      .mockResolvedValueOnce({ id: runId, kind: "desk", revision: 1, status: "pending" })
      .mockResolvedValue({ id: runId, kind: "desk", revision: 1, status: "failed", can_resume: true });
    const deskSseUrl = vi.spyOn(api, "deskSseUrl").mockResolvedValue("/api/desk/runs/events");
    const cancelDeskRun = vi.spyOn(api, "cancelDeskRun").mockResolvedValue({ status: "cancelled" });
    const retryDeskRun = vi.spyOn(api, "retryDeskRun").mockResolvedValue({ id: "resumed-run", status: "pending" });
    class TestStream extends EventTarget {
      onerror?: () => void;
      close = vi.fn();
      constructor(readonly url: string) { super(); }
    }
    vi.stubGlobal("EventSource", TestStream);

    render(
      <MemoryRouter initialEntries={[`/desk/runs/${encodedId}`]}>
        <Routes><Route path="/desk/runs/:runId" element={<DeskRun />} /></Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(getDeskRun).toHaveBeenNthCalledWith(1, runId));
    await waitFor(() => expect(deskSseUrl).toHaveBeenCalledWith(runId, 0));

    fireEvent.click(await screen.findByRole("button", { name: "Cancel run" }));
    await waitFor(() => expect(cancelDeskRun).toHaveBeenCalledWith(runId));
    await waitFor(() => expect(getDeskRun).toHaveBeenNthCalledWith(2, runId));

    fireEvent.click(await screen.findByRole("button", { name: "Resume unfinished work" }));
    await waitFor(() => expect(retryDeskRun).toHaveBeenCalledWith(runId, true));

    expect(getDeskRun).not.toHaveBeenCalledWith(encodedId);
    expect(deskSseUrl).not.toHaveBeenCalledWith(encodedId, expect.anything());
    expect(cancelDeskRun).not.toHaveBeenCalledWith(encodedId);
    expect(retryDeskRun).not.toHaveBeenCalledWith(encodedId, expect.anything());
  });
});

describe("L66 withAuthTicket timeout and abort", () => {
  beforeEach(() => {
    setApiAuthKey("test-key");
  });

  it("aborts a hung ticket request after the timeout", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        signal = init.signal ?? undefined;
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        });
      }),
    );

    const pending = withAuthTicket("http://api/stream");
    const assertion = expect(pending).rejects.toThrow(/timed out/i);
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
    expect(signal?.aborted).toBe(true);
  });

  it("honors an external abort signal", async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
      ),
    );

    const pending = withAuthTicket("http://api/stream", controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow();
  });
});

describe("L67 downloadExport", () => {
  it("revokes the blob URL after the click has been handled", () => {
    vi.useFakeTimers();
    const createObjectURL = vi.fn(() => "blob:test");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    downloadExport({
      filename: "note.md",
      media_type: "text/markdown",
      content: "# hi",
      sha256: "abc",
    });

    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:test");
  });
});

describe("L65 markdown delimiter normalization", () => {
  it("leaves escaped backslash delimiters untouched", () => {
    expect(normalizeMathDelimiters("\\\\(x\\\\)")).toBe("\\\\(x\\\\)");
    expect(normalizeMathDelimiters("\\\\[x\\\\]")).toBe("\\\\[x\\\\]");
  });

  it("leaves existing $$ math untouched", () => {
    const math = "$$a \\\\(b\\\\) \\\\[4pt] c$$";
    expect(normalizeMathDelimiters(math)).toBe(math);
  });

  it("still normalizes unescaped delimiters next to escaped ones", () => {
    expect(normalizeMathDelimiters("\\\\(x\\\\) and \\(y\\)")).toBe("\\\\(x\\\\) and $$y$$");
  });
});

describe("L68 parseHoldings trailing separators", () => {
  it("skips empty entries from trailing commas", () => {
    expect(parseHoldings("600000.SH 60%,\n000001.SZ 40%,")).toEqual([
      { code: "600000.SH", weight: 0.6 },
      { code: "000001.SZ", weight: 0.4 },
    ]);
  });
});

describe("M87 Settings API key status", () => {
  it("resets the key status when switching providers", async () => {
    stubSettingsMount(llmSettings());
    render(<MemoryRouter><Settings /></MemoryRouter>);

    const providerSelect = await screen.findByDisplayValue("OpenRouter");
    expect(screen.getByText("Configured")).toBeInTheDocument();

    fireEvent.change(providerSelect, { target: { value: "copilot" } });
    expect(
      await screen.findByText("This provider manages authentication. Run: gh auth login"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Configured")).not.toBeInTheDocument();

    fireEvent.change(providerSelect, { target: { value: "openai" } });
    expect(screen.getByText("Leave blank to keep the current key")).toBeInTheDocument();
    expect(screen.queryByText("Configured")).not.toBeInTheDocument();
  });
});

describe("L70 + K12-M24 custom provider activation", () => {
  it("resets stale model options and effort metadata after activation", async () => {
    const initial = llmSettings({
      provider: "claude-cli",
      model_name: "claude-opus-5-5",
      base_url: "",
      api_key_configured: true,
      api_key_required: false,
      providers: [
        {
          name: "claude-cli",
          label: "Claude Code CLI (local login)",
          api_key_env: null,
          base_url_env: "CLAUDE_CLI_BASE_URL",
          default_model: "claude-opus-5-5",
          default_base_url: "",
          api_key_required: false,
          auth_type: "claude_cli",
          automatic_model_list: true,
          reasoning_efforts: ["low", "high"],
        },
      ],
    });
    const updated = llmSettings({
      provider: "custom-demo",
      model_name: "claude-opus-5-5",
      base_url: "https://example.com/v1",
      api_key_configured: true,
      api_key_required: true,
      providers: [
        {
          name: "custom-demo",
          label: "Demo",
          api_key_env: "CUSTOM_DEMO_API_KEY",
          base_url_env: "CUSTOM_DEMO_BASE_URL",
          default_model: "claude-opus-5-5",
          default_base_url: "https://example.com/v1",
          api_key_required: true,
          auth_type: "api_key",
          model_options: ["claude-opus-5-5", "alt-model"],
          reasoning_efforts: ["medium"],
        },
      ],
    });
    stubSettingsMount(initial, {
      providers: [
        {
          id: "demo",
          label: "Demo",
          base_url: "https://example.com/v1",
          model: "claude-opus-5-5",
          api_key_configured: true,
          active: false,
        },
      ],
    });
    vi.mocked(api.getLLMSettings)
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(updated);
    vi.mocked(api.listLLMModels).mockResolvedValue({
      provider: "claude-cli",
      models: ["claude-opus-5-5", "old-model"],
      source: "provider",
      warning_code: null,
      effort_levels: { "claude-opus-5-5": ["low", "high"] },
      model_labels: { "old-model": "Old Model" },
    });
    vi.spyOn(api, "activateCustomProvider").mockResolvedValue({
      status: "ok",
      active_id: "demo",
      model: "claude-opus-5-5",
      base_url: "https://example.com/v1",
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);

    render(<MemoryRouter><Settings /></MemoryRouter>);
    expect(await screen.findByText("Loaded 2 available models.")).toBeInTheDocument();
    fireEvent.change(screen.getByDisplayValue("Claude Code CLI (local login)"), {
      target: { value: "custom:demo" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Activate" }));

    await waitFor(() => expect(api.activateCustomProvider).toHaveBeenCalledWith("demo"));
    await waitFor(() => expect(api.getLLMSettings).toHaveBeenCalledTimes(2));

    const modelInput = screen.getByRole("combobox", { name: "Model" });
    expect(modelInput).toHaveValue("claude-opus-5-5");
    fireEvent.click(modelInput);
    expect(await screen.findByText("alt-model")).toBeInTheDocument();
    expect(screen.queryByText("old-model")).not.toBeInTheDocument();

    const effortSelect = screen.getByText("Reasoning Effort").closest("label")!.querySelector("select")!;
    expect(Array.from(effortSelect.options).map((option) => option.value)).toEqual(["", "medium"]);
  });

  it("surfaces a failed refetch after activation instead of an unhandled rejection", async () => {
    const initial = llmSettings();
    stubSettingsMount(initial, {
      providers: [
        {
          id: "demo",
          label: "Demo",
          base_url: "https://example.com/v1",
          model: "demo-model",
          api_key_configured: true,
          active: false,
        },
      ],
    });
    vi.mocked(api.getLLMSettings)
      .mockResolvedValueOnce(initial)
      .mockRejectedValueOnce(new Error("refetch failed"));
    vi.spyOn(api, "activateCustomProvider").mockResolvedValue({
      status: "ok",
      active_id: "demo",
      model: "demo-model",
      base_url: "https://example.com/v1",
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);

    render(<MemoryRouter><Settings /></MemoryRouter>);
    fireEvent.change(await screen.findByDisplayValue("OpenRouter"), {
      target: { value: "custom:demo" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Activate" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Failed to load LLM settings: refetch failed"),
    );
  });
});

describe("L74 refreshModels request guard", () => {
  it("keeps loading while the current provider request is still pending", async () => {
    let resolveFirst: (value: Awaited<ReturnType<typeof api.listLLMModels>>) => void = () => {};
    let resolveSecond: (value: Awaited<ReturnType<typeof api.listLLMModels>>) => void = () => {};
    const settings = llmSettings({
      provider: "claude-cli",
      model_name: "claude-opus-5-5",
      base_url: "",
      api_key_configured: true,
      api_key_required: false,
      providers: [
        {
          name: "claude-cli",
          label: "Claude Code CLI (local login)",
          api_key_env: null,
          base_url_env: "CLAUDE_CLI_BASE_URL",
          default_model: "claude-opus-5-5",
          default_base_url: "",
          api_key_required: false,
          auth_type: "claude_cli",
          automatic_model_list: true,
        },
        {
          name: "openai-codex",
          label: "OpenAI Codex",
          api_key_env: null,
          base_url_env: null,
          default_model: "openai-codex/gpt-6-sol",
          default_base_url: "https://chatgpt.com/backend-api/codex/responses",
          api_key_required: false,
          auth_type: "oauth",
          automatic_model_list: true,
        },
      ],
    });
    stubSettingsMount(settings);
    vi.mocked(api.listLLMModels)
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));

    render(<MemoryRouter><Settings /></MemoryRouter>);
    await waitFor(() => expect(api.listLLMModels).toHaveBeenCalledTimes(1));
    const loadButton = screen.getByRole("button", { name: /Load models/ });
    expect(loadButton).toBeDisabled();

    fireEvent.change(screen.getByDisplayValue("Claude Code CLI (local login)"), {
      target: { value: "openai-codex" },
    });
    await waitFor(() => expect(api.listLLMModels).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolveFirst({
        provider: "claude-cli",
        models: ["claude-opus-5-5"],
        source: "provider",
        warning_code: null,
      });
    });
    expect(loadButton).toBeDisabled();

    await act(async () => {
      resolveSecond({
        provider: "openai-codex",
        models: ["openai-codex/gpt-6-sol"],
        source: "provider",
        warning_code: null,
      });
    });
    await waitFor(() => expect(loadButton).toBeEnabled());
  });
});

describe("K12-M22 Settings save and load guards", () => {
  it("disables inputs while saving and preserves edits typed during the round trip", async () => {
    let resolveUpdate: (value: LLMSettings) => void = () => {};
    const settings = llmSettings();
    stubSettingsMount(settings);
    vi.spyOn(api, "updateLLMSettings").mockReturnValue(
      new Promise((resolve) => { resolveUpdate = resolve; }),
    );

    render(<MemoryRouter><Settings /></MemoryRouter>);
    const temperature = await waitFor(() => fieldByLabel("Temperature"));
    const providerSelect = screen.getByDisplayValue("OpenRouter");
    fireEvent.click(temperature.closest("form")!.querySelector('button[type="submit"]')!);

    expect(providerSelect).toBeDisabled();
    expect(temperature).toBeDisabled();

    fireEvent.change(temperature, { target: { value: "0.9" } });
    await act(async () => {
      resolveUpdate({ ...settings, temperature: 0.2 });
    });

    await waitFor(() => expect(temperature).toBeEnabled());
    expect(temperature).toHaveValue(0.9);
  });

  it("does not reload settings and revert edits when the UI language changes", async () => {
    stubSettingsMount(llmSettings());
    render(<MemoryRouter><Settings /></MemoryRouter>);
    const temperature = await waitFor(() => fieldByLabel("Temperature"));
    fireEvent.change(temperature, { target: { value: "0.9" } });
    expect(api.getLLMSettings).toHaveBeenCalledTimes(1);

    await act(async () => {
      await i18n.changeLanguage("de");
    });

    expect(api.getLLMSettings).toHaveBeenCalledTimes(1);
    expect(temperature).toHaveValue(0.9);
  });

  it("re-translates a settings load error on a language switch without reloading or dropping edits", async () => {
    stubSettingsMount(llmSettings());
    vi.mocked(api.getLLMSettings).mockRejectedValueOnce(new Error("offline"));
    render(<MemoryRouter><Settings /></MemoryRouter>);

    expect(await screen.findByText("Failed to load LLM settings: offline")).toBeInTheDocument();
    expect(api.getLLMSettings).toHaveBeenCalledTimes(1);
    const apiKeyInput = fieldByLabel("Server API key");
    fireEvent.change(apiKeyInput, { target: { value: "edited-key" } });

    await act(async () => {
      await i18n.changeLanguage("de");
    });

    expect(
      await screen.findByText("LLM-Einstellungen konnten nicht geladen werden: offline"),
    ).toBeInTheDocument();
    expect(api.getLLMSettings).toHaveBeenCalledTimes(1);
    expect(api.getDataSourceSettings).toHaveBeenCalledTimes(1);
    expect(fieldByLabel("Server-API-Schlüssel")).toHaveValue("edited-key");
  });
});

describe("K12-low empty numeric inputs", () => {
  it("keeps the saved temperature when the field is cleared", async () => {
    const settings = llmSettings({ temperature: 0.1, timeout_seconds: 120, max_retries: 2 });
    stubSettingsMount(settings);
    vi.spyOn(api, "updateLLMSettings").mockResolvedValue(settings);

    render(<MemoryRouter><Settings /></MemoryRouter>);
    const temperature = await waitFor(() => fieldByLabel("Temperature"));
    const timeout = fieldByLabel("Timeout (seconds)");
    const retries = fieldByLabel("Max Retries");
    fireEvent.change(temperature, { target: { value: "" } });
    fireEvent.change(timeout, { target: { value: "" } });
    fireEvent.change(retries, { target: { value: "" } });
    fireEvent.click(temperature.closest("form")!.querySelector('button[type="submit"]')!);

    await waitFor(() => expect(api.updateLLMSettings).toHaveBeenCalled());
    expect(api.updateLLMSettings).toHaveBeenCalledWith(
      expect.objectContaining({ temperature: 0.1, timeout_seconds: 120, max_retries: 2 }),
    );
  });

  it("keeps the stored quota and retention when the fields are cleared", async () => {
    vi.spyOn(api, "historyStorage").mockResolvedValue({
      quota_bytes: 512 * MiB,
      retention_days: 45,
      used_bytes: MiB,
      reserved_bytes: 0,
      path: "/tmp",
    });
    vi.spyOn(api, "historyJobs").mockResolvedValue([]);
    vi.spyOn(api, "dataScans").mockResolvedValue([]);
    vi.spyOn(api, "dataCapabilities").mockResolvedValue({
      history_datasets: { markets: [], intervals: [], sources: [] },
    });
    vi.spyOn(api, "saveHistoryStorage").mockResolvedValue({
      quota_bytes: 512 * MiB,
      retention_days: 45,
      used_bytes: MiB,
      reserved_bytes: 0,
      path: "/tmp",
    });

    render(<HistoryStorageSettings />);
    const quota = await screen.findByLabelText("Disk limit (MiB)");
    const days = screen.getByLabelText("Remove after unused days");
    await waitFor(() => expect(quota).toHaveValue(512));
    fireEvent.change(quota, { target: { value: "" } });
    fireEvent.change(days, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save", exact: true }));

    await waitFor(() => expect(api.saveHistoryStorage).toHaveBeenCalledWith(512 * MiB, 45));
  });
});

describe("M86 ChannelConfigPanel enable errors", () => {
  async function renderPanel() {
    const onChanged = vi.fn().mockResolvedValue(undefined);
    render(
      <ChannelConfigPanel
        name="dingtalk"
        entry={dingtalkEntry()}
        writable
        configPath="~/.vibe-trading/agent.json"
        onChanged={onChanged}
      />,
    );
    await screen.findByDisplayValue("ding_appkey");
    return onChanged;
  }

  it("does not offer Enable anyway for a validation error", async () => {
    vi.spyOn(api, "putChannelConfig").mockRejectedValue(
      new ApiError("invalid fields: client_id", 422, "validation_error"),
    );
    await renderPanel();

    fireEvent.click(screen.getByRole("checkbox", { name: "Enable channel" }));

    expect(
      await screen.findByText("Failed to enable the channel: invalid fields: client_id"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Enable anyway" })).not.toBeInTheDocument();
    expect(
      screen.queryByText("The provider rejected these credentials, so the channel was not enabled."),
    ).not.toBeInTheDocument();
  });

  it("does not mislabel a network probe failure as credential rejection", async () => {
    vi.spyOn(api, "putChannelConfig").mockRejectedValue(
      new ApiError("connection timed out", 422, "network"),
    );
    await renderPanel();

    fireEvent.click(screen.getByRole("checkbox", { name: "Enable channel" }));

    expect(await screen.findByRole("button", { name: "Enable anyway" })).toBeInTheDocument();
    expect(
      screen.getByText("Failed to enable the channel: connection timed out"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("The provider rejected these credentials, so the channel was not enabled."),
    ).not.toBeInTheDocument();
  });
});

describe("L71 ChannelConfigPanel draft merge", () => {
  it("keeps unsaved edits in another expanded panel after saving one panel", async () => {
    vi.spyOn(api, "getChannelStatus").mockResolvedValue(channelStatus());
    const first = channelsConfig({ dingtalk: dingtalkEntry(), qq: qqEntry() });
    const refreshed = channelsConfig({
      dingtalk: dingtalkEntry({ values: { ...dingtalkEntry().values, client_id: "ding_saved" } }),
      qq: qqEntry({ values: { ...qqEntry().values, allow_from: ["qq-refreshed"] } }),
    });
    vi.spyOn(api, "getChannelsConfig")
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(refreshed);
    vi.spyOn(api, "putChannelConfig").mockResolvedValue({
      channel: refreshed.channels.dingtalk,
      applied: "hot_swapped",
    });

    render(<ChannelSettings />);
    await screen.findByText("IM Channels");
    fireEvent.click(await screen.findByRole("button", { name: "Configure DingTalk" }));
    fireEvent.click(await screen.findByRole("button", { name: "Configure QQ" }));
    const qqInput = await screen.findByDisplayValue("102000001");
    fireEvent.change(qqInput, { target: { value: "changed-app-id" } });

    const dingInput = screen.getByDisplayValue("ding_appkey");
    fireEvent.change(dingInput, {
      target: { value: "ding_saved" },
    });
    fireEvent.click(dingInput.closest("form")!.querySelector('button[type="submit"]')!);

    await waitFor(() => expect(api.putChannelConfig).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.getChannelsConfig).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("qq-refreshed")).toBeInTheDocument();
    expect(screen.getByDisplayValue("changed-app-id")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("102000001")).not.toBeInTheDocument();
  });
});

describe("L72 ChannelSettings refresh errors", () => {
  it("surfaces status failures and clears stale config on refetch failure", async () => {
    vi.spyOn(api, "getChannelStatus")
      .mockResolvedValueOnce(channelStatus())
      .mockRejectedValueOnce(new Error("status boom"));
    vi.spyOn(api, "getChannelsConfig")
      .mockResolvedValueOnce(channelsConfig())
      .mockRejectedValueOnce(new Error("config boom"));
    vi.spyOn(api, "putChannelConfig").mockResolvedValue({
      channel: dingtalkEntry(),
      applied: "hot_swapped",
    });

    render(<ChannelSettings />);
    await screen.findByText("IM Channels");
    fireEvent.click(await screen.findByRole("button", { name: "Configure DingTalk" }));
    await screen.findByDisplayValue("ding_appkey");
    fireEvent.change(screen.getByPlaceholderText("Keep current (****abcd)"), {
      target: { value: "new-secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save configuration" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Failed to refresh IM channels: status boom"),
    );
    await waitFor(() => expect(screen.queryByDisplayValue("ding_appkey")).not.toBeInTheDocument());
  });
});

describe("M88 HistoryStorageSettings load guard", () => {
  it("disables save until storage loads and seeds inputs from the first successful poll", async () => {
    vi.useFakeTimers();
    vi.spyOn(api, "historyStorage")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({
        quota_bytes: 512 * MiB,
        retention_days: 45,
        used_bytes: MiB,
        reserved_bytes: 0,
        path: "/tmp",
      });
    vi.spyOn(api, "historyJobs").mockResolvedValue([]);
    vi.spyOn(api, "dataScans").mockResolvedValue([]);
    vi.spyOn(api, "dataCapabilities").mockResolvedValue({
      history_datasets: { markets: [], intervals: [], sources: [] },
    });

    render(<HistoryStorageSettings />);
    await act(async () => {});
    expect(screen.getByRole("alert")).toHaveTextContent("offline");
    expect(screen.getByRole("button", { name: "Save", exact: true })).toBeDisabled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    expect(screen.getByLabelText("Disk limit (MiB)")).toHaveValue(512);
    expect(screen.getByLabelText("Remove after unused days")).toHaveValue(45);
  });
});

describe("L69 HistoryStorageSettings idempotent download", () => {
  it("resumes the created job on retry instead of creating a duplicate", async () => {
    vi.spyOn(api, "historyStorage").mockResolvedValue({
      quota_bytes: 256 * MiB,
      retention_days: 30,
      used_bytes: MiB,
      reserved_bytes: 0,
      path: "/tmp",
    });
    vi.spyOn(api, "historyJobs").mockResolvedValue([]);
    vi.spyOn(api, "dataScans").mockResolvedValue([]);
    vi.spyOn(api, "dataCapabilities").mockResolvedValue({
      history_datasets: { markets: [], intervals: [], sources: [] },
    });
    vi.spyOn(api, "planHistory").mockResolvedValue({
      chunks: 2,
      estimated_max_rows: 96,
      estimated_uncompressed_bytes: 20000,
      storage: {
        quota_bytes: 256 * MiB,
        retention_days: 30,
        used_bytes: MiB,
        reserved_bytes: 0,
        path: "/tmp",
      },
    });
    vi.spyOn(api, "createHistory").mockResolvedValue({
      id: "job-1",
      state: "paused",
      pinned: 0,
      error: null,
    });
    vi.spyOn(api, "historyAction")
      .mockRejectedValueOnce(new Error("resume failed"))
      .mockResolvedValue({ id: "job-1", state: "queued", pinned: 0, error: null });

    render(<HistoryStorageSettings />);
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2021-11-15" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2021-11-16" } });
    fireEvent.click(screen.getByRole("button", { name: "Estimate first" }));
    await screen.findByRole("button", { name: "Download", exact: true });

    fireEvent.click(screen.getByRole("button", { name: "Download", exact: true }));
    await waitFor(() => expect(api.historyAction).toHaveBeenCalledWith("job-1", "resume"));
    expect(await screen.findByRole("alert")).toHaveTextContent("resume failed");

    fireEvent.click(screen.getByRole("button", { name: "Download", exact: true }));
    await waitFor(() => expect(api.historyAction).toHaveBeenCalledTimes(2));
    expect(api.createHistory).toHaveBeenCalledTimes(1);
    expect(api.historyAction).toHaveBeenLastCalledWith("job-1", "resume");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Download", exact: true })).not.toBeInTheDocument(),
    );
  });
});

describe("L73 SoftwareUpdateSettings install state", () => {
  it("re-enables Check after a successful install", async () => {
    const desktop = {
      isDesktop: true,
      checkForUpdates: vi.fn().mockResolvedValue({
        current_version: "0.3.0",
        latest_version: "0.3.1",
        available: true,
        method: "desktop",
        recovery: "none",
      }),
      installUpdate: vi.fn().mockResolvedValue(undefined),
    };
    vi.stubGlobal("vibeDesktop", desktop);

    render(<SoftwareUpdateSettings />);
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    fireEvent.click(await screen.findByRole("button", { name: "Update and restart" }));

    await waitFor(() => expect(desktop.installUpdate).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Check for updates" })).toBeEnabled(),
    );
    expect(
      screen.queryByText("Downloading and verifying the update. The app will restart after installation."),
    ).not.toBeInTheDocument();
  });
});

describe("L75 CustomProviderManager refresh failures", () => {
  it("reports a refresh failure separately after a successful save", async () => {
    vi.spyOn(api, "listCustomProviders")
      .mockResolvedValueOnce({ status: "ok", providers: [] })
      .mockRejectedValueOnce(new Error("refresh boom"));
    vi.spyOn(api, "testCustomProvider").mockResolvedValue({
      status: "ok",
      test_id: "test-123",
      response_preview: "PROVIDER_TEST_OK",
      latency_ms: 42,
    });
    vi.spyOn(api, "saveCustomProvider").mockResolvedValue({
      status: "ok",
      provider: {
        id: "demo",
        label: "Demo",
        base_url: "https://example.com/v1",
        model: "demo-model",
        api_key_configured: true,
        active: false,
      },
    });

    render(<CustomProviderManager />);
    await screen.findByText("No custom providers yet. Add one below and test it before saving.");
    fireEvent.change(screen.getByRole("textbox", { name: "API Base URL" }), {
      target: { value: "https://example.com/v1" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Model" }), {
      target: { value: "demo-model" },
    });
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "secret-value" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Provider ID" }), {
      target: { value: "demo" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Display name" }), {
      target: { value: "Demo" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByText(/Test passed: PROVIDER_TEST_OK/);
    fireEvent.click(screen.getByRole("button", { name: "Save tested provider" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Provider saved in the local credential vault"),
    );
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("refresh boom"));
  });

  it("reports a refresh failure separately after a successful activation", async () => {
    vi.spyOn(api, "listCustomProviders")
      .mockResolvedValueOnce({
        status: "ok",
        providers: [
          {
            id: "demo",
            label: "Demo",
            base_url: "https://example.com/v1",
            model: "demo-model",
            api_key_configured: true,
            active: false,
          },
        ],
      })
      .mockRejectedValueOnce(new Error("refresh boom"));
    vi.spyOn(api, "activateCustomProvider").mockResolvedValue({
      status: "ok",
      active_id: "demo",
      model: "demo-model",
      base_url: "https://example.com/v1",
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const onActivated = vi.fn();

    render(<CustomProviderManager onActivated={onActivated} />);
    fireEvent.click(await screen.findByRole("button", { name: "Activate" }));

    await waitFor(() => expect(onActivated).toHaveBeenCalled());
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Demo is now active"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("refresh boom"));
  });
});
