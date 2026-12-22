import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import i18n from "@/i18n";
import { ModelsSettingsPanel } from "@/components/settings/ModelsSettingsPanel";
import { toast } from "sonner";

const apiMock = vi.hoisted(() => ({
  getLLMSettings: vi.fn(),
  listCustomProviders: vi.fn(),
  listLLMModels: vi.fn(),
  testCustomProvider: vi.fn(),
  saveCustomProvider: vi.fn(),
  activateCustomProvider: vi.fn(),
  updateLLMSettings: vi.fn(),
}));

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    api: apiMock,
    isAuthRequiredError: vi.fn(() => false),
  };
});

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
  },
}));

function llmSettings(overrides: Record<string, unknown> = {}) {
  return {
    provider: "gemini",
    model_name: "gemini-2.5-flash",
    base_url: "https://generativelanguage.googleapis.com/v1beta/openai/",
    api_key_env: "GEMINI_API_KEY",
    api_key_configured: true,
    api_key_required: true,
    temperature: 0,
    timeout_seconds: 120,
    max_retries: 5,
    reasoning_effort: "",
    sse_timeout_seconds: 300,
    env_path: "~/.vibe-trading/.env",
    providers: [
      {
        name: "gemini",
        label: "Gemini",
        api_key_env: "GEMINI_API_KEY",
        base_url_env: "GEMINI_BASE_URL",
        default_model: "gemini-2.5-flash",
        default_base_url: "https://generativelanguage.googleapis.com/v1beta/openai/",
        api_key_required: true,
        auth_type: "api_key",
      },
    ],
    ...overrides,
  };
}

describe("ModelsSettingsPanel custom provider flow", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    vi.clearAllMocks();
    apiMock.getLLMSettings.mockResolvedValue(llmSettings());
    apiMock.listCustomProviders.mockResolvedValue({ status: "ok", providers: [] });
    apiMock.listLLMModels.mockResolvedValue({
      provider: "custom",
      models: ["gpt-a", "gpt-b"],
      source: "provider",
      warning_code: null,
    });
  });

  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage("en");
  });

  it("reveals custom provider fields and loads models automatically", async () => {
    render(<ModelsSettingsPanel />);

    const providerSelect = await screen.findByDisplayValue("Gemini");
    fireEvent.change(providerSelect, { target: { value: "custom:new" } });

    expect(screen.getByText("Custom OpenAI-compatible providers")).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("My provider"), {
      target: { value: "My Provider" },
    });
    fireEvent.change(screen.getByPlaceholderText("https://api.example.com/v1"), {
      target: { value: "https://api.example.com/v1" },
    });
    fireEvent.change(screen.getByPlaceholderText("Enter key for one-time test"), {
      target: { value: "sk-test" },
    });

    await waitFor(() => expect(apiMock.listLLMModels).toHaveBeenCalledWith({
      provider: "custom",
      base_url: "https://api.example.com/v1",
      api_key: "sk-test",
      refresh: false,
    }), { timeout: 3000 });
    expect(await screen.findByText("Loaded 2 available models.")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveValue("gpt-a");
  });

  it("tests, saves, activates, and selects a custom provider", async () => {
    const profile = {
      id: "my-provider",
      label: "My Provider",
      base_url: "https://api.example.com/v1",
      model: "gpt-a",
      api_key_configured: true,
      active: false,
    };
    const activeProfile = { ...profile, active: true };
    const updatedSettings = llmSettings({
      provider: "custom",
      model_name: "gpt-a",
      base_url: "https://api.example.com/v1",
    });
    apiMock.testCustomProvider.mockResolvedValue({
      status: "ok",
      test_id: "test-1",
      response_preview: "PROVIDER_TEST_OK",
      latency_ms: 12,
    });
    apiMock.saveCustomProvider.mockResolvedValue({ status: "ok", provider: profile });
    apiMock.activateCustomProvider.mockResolvedValue({
      status: "ok",
      active_id: "my-provider",
      model: "gpt-a",
      base_url: "https://api.example.com/v1",
    });
    apiMock.updateLLMSettings.mockResolvedValue(updatedSettings);
    apiMock.listCustomProviders
      .mockResolvedValueOnce({ status: "ok", providers: [] })
      .mockResolvedValue({ status: "ok", providers: [activeProfile] });

    render(<ModelsSettingsPanel />);

    const providerSelect = await screen.findByDisplayValue("Gemini");
    fireEvent.change(providerSelect, { target: { value: "custom:new" } });
    fireEvent.change(screen.getByPlaceholderText("My provider"), {
      target: { value: "My Provider" },
    });
    fireEvent.change(screen.getByPlaceholderText("https://api.example.com/v1"), {
      target: { value: "https://api.example.com/v1" },
    });
    fireEvent.change(screen.getByPlaceholderText("Enter key for one-time test"), {
      target: { value: "sk-test" },
    });
    await waitFor(() => expect(apiMock.listLLMModels).toHaveBeenCalled(), { timeout: 3000 });
    await screen.findByText("Loaded 2 available models.");

    fireEvent.click(screen.getByRole("button", { name: "Test and use provider" }));

    await waitFor(() => expect(apiMock.testCustomProvider).toHaveBeenCalledWith({
      base_url: "https://api.example.com/v1",
      model: "gpt-a",
      api_key: "sk-test",
    }));
    await waitFor(() => expect(apiMock.saveCustomProvider).toHaveBeenCalledWith({
      id: "my-provider",
      label: "My Provider",
      base_url: "https://api.example.com/v1",
      model: "gpt-a",
      api_key: "sk-test",
      test_id: "test-1",
    }));
    await waitFor(() => expect(apiMock.activateCustomProvider).toHaveBeenCalledWith("my-provider"));
    await waitFor(() => expect(apiMock.updateLLMSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "custom",
        model_name: "gpt-a",
        base_url: "https://api.example.com/v1",
      }),
    ));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(screen.getByRole("combobox", { name: "Provider" })).toHaveValue("custom:my-provider");
  });
});
