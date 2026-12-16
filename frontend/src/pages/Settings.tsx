import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ArrowUpRight,
  Cpu,
  Database,
  HardDrive,
  KeyRound,
  Loader2,
  MessagesSquare,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  SlidersHorizontal,
  type LucideIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { SoftwareUpdateSettings } from "@/components/settings/SoftwareUpdateSettings";
import { ChannelSettings } from "@/components/settings/ChannelSettings";
import { CustomProviderManager } from "@/components/settings/CustomProviderManager";
import { ModelPicker } from "@/components/settings/ModelPicker";
import { HistoryStorageSettings } from "@/components/settings/HistoryStorageSettings";
import { TimeDisplaySettings } from "@/components/settings/TimeDisplaySettings";
import { SourcePrioritySettings } from "@/components/settings/SourcePrioritySettings";
import { api, gildataFeatures, type GildataFeature, isAuthRequiredError, type DataSourceSettings, type LLMProviderOption, type LLMSettings } from "@/lib/api";
import { getApiAuthKey, setApiAuthKey } from "@/lib/apiAuth";
import { effortLabelKey } from "@/lib/reasoningEffort";
import { cn } from "@/lib/utils";

interface LLMFormState {
  provider: string;
  model_name: string;
  base_url: string;
  temperature: number;
  timeout_seconds: number;
  max_retries: number;
  reasoning_effort: string;
}

const fieldClass =
  "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-primary focus:ring-2 focus:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-60";
const labelClass = "text-[13px] font-medium text-foreground";
const hintClass = "text-xs leading-relaxed text-muted-foreground";
const cardClass = "rounded-xl border border-border bg-card p-5";
const primaryButtonClass =
  "inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-[#c90812] disabled:cursor-not-allowed disabled:opacity-60";
const secondaryButtonClass =
  "inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border px-3 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60";

const SETTINGS_TABS = [
  { id: "models", labelKey: "settings.tabs.models", icon: Cpu },
  { id: "data", labelKey: "settings.tabs.data", icon: Database },
  { id: "channels", labelKey: "settings.tabs.channels", icon: MessagesSquare },
  { id: "system", labelKey: "settings.tabs.system", icon: HardDrive },
] as const;
type SettingsTab = (typeof SETTINGS_TABS)[number]["id"];
const SETTINGS_TAB_IDS = SETTINGS_TABS.map((tab) => tab.id);

function parseSettingsTab(value: string | null): SettingsTab {
  return value && (SETTINGS_TAB_IDS as readonly string[]).includes(value)
    ? (value as SettingsTab)
    : "models";
}

function SettingsSectionHeader({
  icon: Icon,
  title,
  description,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
}) {
  return (
    <div className="mb-5 space-y-1">
      <div className="flex items-center gap-2">
        <Icon className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
        <h2 className="text-base font-medium">{title}</h2>
      </div>
      {description ? (
        <p className="text-sm leading-relaxed text-muted-foreground">{description}</p>
      ) : null}
    </div>
  );
}

function toForm(settings: LLMSettings): LLMFormState {
  return {
    provider: settings.provider,
    model_name: settings.model_name,
    base_url: settings.base_url,
    temperature: settings.temperature,
    timeout_seconds: settings.timeout_seconds,
    max_retries: settings.max_retries,
    reasoning_effort: settings.reasoning_effort || "",
  };
}

export function Settings() {
  const { t } = useTranslation();
  const isDesktop = window.vibeDesktop?.isDesktop === true;
  const [settings, setSettings] = useState<LLMSettings | null>(null);
  const [dataSettings, setDataSettings] = useState<DataSourceSettings | null>(null);
  const [form, setForm] = useState<LLMFormState | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelListHint, setModelListHint] = useState<string | null>(null);
  const [effortLevelsByModel, setEffortLevelsByModel] = useState<Record<string, string[]> | null>(null);
  const [modelLabels, setModelLabels] = useState<Record<string, string>>({});
  const [defaultEffortsByModel, setDefaultEffortsByModel] = useState<Record<string, string>>({});
  const [localApiKey, setLocalApiKeyState] = useState(() => getApiAuthKey());
  const [clearApiKey, setClearApiKey] = useState(false);
  const [tushareToken, setTushareToken] = useState("");
  const [clearTushareToken, setClearTushareToken] = useState(false);
  const [features, setFeatures] = useState<GildataFeature[]>([]);
  const [gildataToken, setGildataToken] = useState("");
  const [clearGildataToken, setClearGildataToken] = useState(false);
  const [lseApiKey, setLseApiKey] = useState("");
  const [clearLseApiKey, setClearLseApiKey] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dataSaving, setDataSaving] = useState(false);
  const [settingsLoadError, setSettingsLoadError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;

    Promise.allSettled([
      api.getLLMSettings(),
      api.getDataSourceSettings(),
    ])
      .then(([llmResult, dataSourceResult]) => {
        if (!alive) return;

        if (llmResult.status === "fulfilled") {
          setSettings(llmResult.value);
          setForm(toForm(llmResult.value));
          setModelOptions(Array.from(new Set([
            llmResult.value.model_name,
            llmResult.value.providers.find((provider) => provider.name === llmResult.value.provider)?.default_model ?? "",
            ...(llmResult.value.providers.find((provider) => provider.name === llmResult.value.provider)?.model_options ?? []),
          ].filter(Boolean))));
        } else {
          const message = llmResult.reason instanceof Error
            ? llmResult.reason.message
            : t("settings.unknownError", { defaultValue: "Unknown error" });
          setSettingsLoadError(message);
          if (isAuthRequiredError(llmResult.reason)) {
            toast.error(message);
          } else {
            toast.error(t("settings.loadLlmSettingsFailed", { message }));
          }
        }

        if (dataSourceResult.status === "fulfilled") {
          setDataSettings(dataSourceResult.value);
          setFeatures(dataSourceResult.value.gildata_features ?? []);
        } else {
          const message = dataSourceResult.reason instanceof Error
            ? dataSourceResult.reason.message
            : t("settings.unknownError", { defaultValue: "Unknown error" });
          setSettingsLoadError(message);
          if (isAuthRequiredError(dataSourceResult.reason)) {
            toast.error(message);
          } else {
            toast.error(t("settings.loadDataSourceSettingsFailed", { message }));
          }
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [t]);

  const providers = settings?.providers ?? [];
  const selectedProvider = useMemo<LLMProviderOption | undefined>(
    () => providers.find((provider) => provider.name === form?.provider),
    [form?.provider, providers],
  );

  const applyProviderDefaults = (provider = selectedProvider) => {
    if (!provider || !form) return;
    setForm({
      ...form,
      model_name: provider.default_model,
      base_url: provider.default_base_url,
    });
    setModelOptions(Array.from(new Set([provider.default_model, ...(provider.model_options ?? [])])));
    setModelListHint(null);
    setEffortLevelsByModel(null);
    setModelLabels({});
    setDefaultEffortsByModel({});
  };

  const onProviderChange = (name: string) => {
    const provider = providers.find((item) => item.name === name);
    if (!provider || !form) return;
    setForm({
      ...form,
      provider: provider.name,
      model_name: provider.default_model,
      base_url: provider.default_base_url,
    });
    setApiKey("");
    setClearApiKey(false);
    setModelOptions(Array.from(new Set([provider.default_model, ...(provider.model_options ?? [])])));
    setModelListHint(null);
    setEffortLevelsByModel(null);
    setModelLabels({});
    setDefaultEffortsByModel({});
  };

  // The provider the form shows now; a model list answering for an earlier one
  // (the CLI can take seconds) must not overwrite the current options.
  const currentProviderRef = useRef(form?.provider);
  currentProviderRef.current = form?.provider;

  const refreshModels = async ({ refresh }: { refresh: boolean }) => {
    if (!form || !selectedProvider) return;
    const requestedProvider = form.provider;
    setModelsLoading(true);
    setModelListHint(null);
    try {
      const result = await api.listLLMModels({
        provider: form.provider,
        base_url: form.base_url,
        api_key: apiKey.trim() || undefined,
        refresh,
      });
      if (currentProviderRef.current !== requestedProvider) return;
      setModelOptions(Array.from(new Set([
        form.model_name,
        selectedProvider.default_model,
        ...(selectedProvider.model_options ?? []),
        ...result.models,
      ].filter(Boolean))));
      setEffortLevelsByModel(result.effort_levels ?? null);
      setModelLabels(result.model_labels ?? {});
      setDefaultEffortsByModel(result.default_effort_levels ?? {});
      const warningMessages = {
        oauth_discovery_unsupported: t("settings.modelDiscoveryOauthUnsupported"),
        api_key_required: t("settings.modelDiscoveryApiKeyRequired"),
        model_list_unavailable: t("settings.modelDiscoveryUnavailable"),
      };
      setModelListHint(
        result.warning_code
          ? warningMessages[result.warning_code]
          : t("settings.modelsLoaded", { count: result.models.length }),
      );
    } catch (error) {
      if (currentProviderRef.current !== requestedProvider) return;
      setModelListHint(error instanceof Error ? error.message : t("settings.modelsLoadFailed"));
    } finally {
      setModelsLoading(false);
    }
  };

  // The CLI reports which models the login can run and the levels each accepts,
  // so fetch that as soon as the provider is shown rather than on a button press.
  const hasAutomaticModelList = selectedProvider?.automatic_model_list
    ?? (selectedProvider?.auth_type === "claude_cli" || selectedProvider?.name === "openai-codex");
  useEffect(() => {
    if (hasAutomaticModelList) void refreshModels({ refresh: false });
    // refreshModels reads the form at call time; re-run only when the provider changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasAutomaticModelList, selectedProvider?.name]);

  // A model's own levels when the provider reports them, else the provider's.
  const visibleEffortLevels =
    (form && effortLevelsByModel?.[form.model_name]) ?? selectedProvider?.reasoning_efforts ?? [];
  // A level the selected model does not accept would be saved but never take
  // effect, so it is shown and saved as the provider default, with the reason.
  const unsupportedEffort =
    form?.reasoning_effort && !visibleEffortLevels.includes(form.reasoning_effort)
      ? form.reasoning_effort
      : null;
  const unsupportedEffortKey = unsupportedEffort ? effortLabelKey(unsupportedEffort) : undefined;

  const submitLocalApiKey = (event: FormEvent) => {
    event.preventDefault();
    setApiAuthKey(localApiKey);
    toast.success(t("settings.localApiKeySaved"));
    window.location.reload();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;
    setSaving(true);
    try {
      const desktop = window.vibeDesktop;
      const updated = await api.updateLLMSettings({
        ...form,
        reasoning_effort: unsupportedEffort ? "" : form.reasoning_effort,
        api_key: isDesktop ? undefined : apiKey.trim() || undefined,
        clear_api_key: isDesktop ? false : clearApiKey,
      });
      if (desktop && selectedProvider?.api_key_env && (apiKey.trim() || clearApiKey)) {
        await desktop.setCredential(
          selectedProvider.api_key_env,
          clearApiKey ? null : apiKey.trim(),
        );
      }
      setSettings(updated);
      setForm(toForm(updated));
      setApiKey("");
      setClearApiKey(false);
      toast.success(t("settings.llmSettingsSaved"));
      if (desktop && selectedProvider?.api_key_env && (apiKey.trim() || clearApiKey)) {
        toast.info(t("settings.desktopCredentialRestarting"));
        await desktop.restartBackend();
      }
    } catch (error) {
      toast.error(t("settings.saveLlmSettingsFailed", {
        message: error instanceof Error
          ? error.message
          : t("settings.unknownError", { defaultValue: "Unknown error" }),
      }));
    } finally {
      setSaving(false);
    }
  };

  const submitDataSources = async (event: FormEvent) => {
    event.preventDefault();
    setDataSaving(true);
    try {
      const desktop = window.vibeDesktop;
      const updated = await api.updateDataSourceSettings({
        tushare_token: isDesktop ? undefined : tushareToken.trim() || undefined,
        clear_tushare_token: isDesktop ? false : clearTushareToken,
        gildata_features: features,
        gildata_token: isDesktop ? undefined : gildataToken.trim() || undefined,
        clear_gildata_token: isDesktop ? false : clearGildataToken,
        lse_api_key: isDesktop ? undefined : lseApiKey.trim() || undefined,
        clear_lse_api_key: isDesktop ? false : clearLseApiKey,
      });
      if (desktop && (tushareToken.trim() || clearTushareToken)) {
        await desktop.setCredential(
          "TUSHARE_TOKEN",
          clearTushareToken ? null : tushareToken.trim(),
        );
      }
      if (desktop && (gildataToken.trim() || clearGildataToken)) {
        await desktop.setCredential(
          "GILDATA_TOKEN",
          clearGildataToken ? null : gildataToken.trim(),
        );
      }
      if (desktop && (lseApiKey.trim() || clearLseApiKey)) {
        await desktop.setCredential(
          "LSE_API_KEY",
          clearLseApiKey ? null : lseApiKey.trim(),
        );
      }
      setDataSettings(updated);
      setTushareToken("");
      setClearTushareToken(false);
      setGildataToken("");
      setClearGildataToken(false);
      setLseApiKey("");
      setClearLseApiKey(false);
      toast.success(t("settings.dataSourceSettingsSaved"));
      if (desktop && (tushareToken.trim() || clearTushareToken || gildataToken.trim() || clearGildataToken || lseApiKey.trim() || clearLseApiKey)) {
        toast.info(t("settings.desktopCredentialRestarting"));
        await desktop.restartBackend();
      }
    } catch (error) {
      toast.error(t("settings.saveDataSourceSettingsFailed", {
        message: error instanceof Error
          ? error.message
          : t("settings.unknownError", { defaultValue: "Unknown error" }),
      }));
    } finally {
      setDataSaving(false);
    }
  };

  const [activeTab, setActiveTab] = useState<SettingsTab>(() => {
    if (typeof window === "undefined") return "models";
    if (window.location.hash === "#history-storage") return "system";
    return parseSettingsTab(new URLSearchParams(window.location.search).get("tab"));
  });
  const [pendingHistoryScroll, setPendingHistoryScroll] = useState(() =>
    typeof window !== "undefined" && window.location.hash === "#history-storage",
  );

  useEffect(() => {
    const readLocation = () => {
      if (window.location.hash === "#history-storage") {
        setActiveTab("system");
        setPendingHistoryScroll(true);
        return;
      }
      setActiveTab(parseSettingsTab(new URLSearchParams(window.location.search).get("tab")));
    };
    const onHashChange = () => {
      if (window.location.hash === "#history-storage") {
        setActiveTab("system");
        setPendingHistoryScroll(true);
      }
    };
    window.addEventListener("popstate", readLocation);
    window.addEventListener("hashchange", onHashChange);
    return () => {
      window.removeEventListener("popstate", readLocation);
      window.removeEventListener("hashchange", onHashChange);
    };
  }, []);

  useEffect(() => {
    if (!pendingHistoryScroll || activeTab !== "system" || loading) return;
    const timer = window.setTimeout(() => {
      document.getElementById("history-storage")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
      setPendingHistoryScroll(false);
    }, 60);
    return () => window.clearTimeout(timer);
  }, [activeTab, loading, pendingHistoryScroll]);

  const selectTab = (tab: SettingsTab) => {
    setActiveTab(tab);
    setPendingHistoryScroll(false);
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    url.searchParams.set("tab", tab);
    url.hash = "";
    window.history.pushState({}, "", `${url.pathname}${url.search}`);
  };

  const localApiAccessSection = (
    <form onSubmit={submitLocalApiKey} className={cardClass}>
      <SettingsSectionHeader
        icon={KeyRound}
        title={t("settings.localApiAccess")}
        description={t("settings.localApiAccessDesc")}
      />
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto]">
        <label className="grid gap-2">
          <span className={labelClass}>{t("settings.serverApiKey")}</span>
          <input
            type="password"
            value={localApiKey}
            onChange={(event) => setLocalApiKeyState(event.target.value)}
            className={fieldClass}
            placeholder={t("settings.storedInBrowser")}
            autoComplete="current-password"
          />
          <span className={hintClass}>{t("settings.storedInBrowser")}</span>
        </label>
        <button type="submit" className={cn(primaryButtonClass, "self-start")}>
          <Save className="h-4 w-4" aria-hidden="true" />
          {t("settings.save")}
        </button>
      </div>
    </form>
  );

  const pageHeader = (
    <header className="flex flex-col gap-1">
      <h1 className="text-2xl font-medium tracking-tight">{t("settings.title")}</h1>
      <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">{t("settings.subtitle")}</p>
    </header>
  );

  const tabsBar = (
    <div
      role="tablist"
      aria-label={t("settings.tabs.label")}
      className="mt-5 flex flex-wrap items-center gap-1 border-b border-border"
    >
      {SETTINGS_TABS.map(({ id, labelKey, icon: Icon }) => {
        const selected = activeTab === id;
        return (
          <button
            key={id}
            id={`settings-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={`settings-panel-${id}`}
            onClick={() => selectTab(id)}
            className={cn(
              "relative -mb-px inline-flex h-10 items-center gap-2 border-b-2 px-3 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
              selected
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            {t(labelKey)}
          </button>
        );
      })}
    </div>
  );

  if (loading || !form || !settings || !dataSettings) {
    return (
      <div className="dark min-h-[calc(100vh-3rem)] bg-black text-foreground">
        <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-8">
          {pageHeader}
          {tabsBar}
          <div className="mt-6 flex min-h-40 items-center justify-center rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">
            {settingsLoadError ? (
              <div className="text-center">
                <div className="font-medium text-foreground">{t("settings.unavailable")}</div>
                <div className="mt-1">{settingsLoadError}</div>
              </div>
            ) : (
              <>
                <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" />
                {t("settings.loading")}
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  const usesManagedAuth = Boolean(
    selectedProvider?.auth_type && selectedProvider.auth_type !== "api_key",
  );
  const keyStatus = usesManagedAuth && selectedProvider?.login_command
    ? t(
        selectedProvider.auth_type === "oauth"
          ? "settings.providerUsesOauth"
          : "settings.providerUsesManagedAuth",
        { command: selectedProvider.login_command },
      )
    : settings.api_key_configured
      ? t("settings.configured")
      : settings.api_key_required
        ? t("settings.keepCurrentKey")
        : t("settings.noApiKeyRequired");
  const apiKeyDisabled = !selectedProvider?.api_key_required || clearApiKey;
  const tushareStatus = dataSettings.tushare_token_configured
    ? t("settings.configured")
    : t("settings.keepCurrentToken");
  const gildataStatus = dataSettings.gildata_token_configured
    ? t("settings.configured")
    : t("settings.keepCurrentToken");
  const lseStatus = dataSettings.lse_api_key_configured
    ? t("settings.configured")
    : t("settings.keepCurrentToken");
  const panelClass = "space-y-5 focus-visible:outline-none";

  return (
    <div className="dark min-h-[calc(100vh-3rem)] bg-black text-foreground">
      <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-8">
        {pageHeader}
        {tabsBar}

        <div className="mt-6">
          <div
            id="settings-panel-models"
            role="tabpanel"
            aria-labelledby="settings-tab-models"
            hidden={activeTab !== "models"}
            className={panelClass}
          >
            <div className="space-y-1">
              <h2 className="text-lg font-medium tracking-tight">{t("settings.llmSettings")}</h2>
              <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">{t("settings.llmSettingsDesc")}</p>
            </div>

            <form onSubmit={submit} className="space-y-4">
              <div className="grid gap-5 lg:grid-cols-2">
                <section className={cardClass}>
                  <div className="mb-5 flex items-center gap-2">
                    <Server className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                    <h3 className="text-base font-medium">{t("settings.connection")}</h3>
                  </div>

                  <div className="grid gap-4">
                    <label className="grid gap-2">
                      <span className={labelClass}>{t("settings.provider")}</span>
                      <select
                        value={form.provider}
                        onChange={(event) => onProviderChange(event.target.value)}
                        className={fieldClass}
                      >
                        {providers.map((provider) => (
                          <option key={provider.name} value={provider.name}>{provider.label}</option>
                        ))}
                      </select>
                      <span className={hintClass}>
                        {t("settings.providerChangeHint", {
                          defaultValue: "Changing providers updates the recommended model and endpoint.",
                        })}
                      </span>
                    </label>

                    <label className="grid gap-2">
                      <span className={labelClass}>{t("settings.model")}</span>
                      <div className="flex flex-wrap gap-2">
                        <ModelPicker
                          value={form.model_name}
                          options={modelOptions}
                          labels={modelLabels}
                          onChange={(modelName) => setForm({ ...form, model_name: modelName })}
                          ariaLabel={t("settings.model")}
                          optionsAriaLabel={t("settings.modelOptions")}
                        />
                        <button
                          type="button"
                          onClick={() => void refreshModels({ refresh: true })}
                          disabled={modelsLoading}
                          className={secondaryButtonClass}
                          title={t("settings.loadModels")}
                        >
                          {modelsLoading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
                          <span className="hidden sm:inline">{t("settings.loadModels")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => applyProviderDefaults()}
                          className={secondaryButtonClass}
                          title={t("settings.useProviderDefaults")}
                        >
                          <RotateCcw className="h-4 w-4" aria-hidden="true" />
                          <span className="hidden sm:inline">{t("settings.useProviderDefaults")}</span>
                        </button>
                      </div>
                      <span className={hintClass}>
                        {modelListHint || t("settings.modelPickerHint")}
                      </span>
                    </label>

                    <label className="grid gap-2">
                      <span className={labelClass}>{t("settings.baseUrl")}</span>
                      <input
                        value={form.base_url}
                        onChange={(event) => setForm({ ...form, base_url: event.target.value })}
                        className={fieldClass}
                        placeholder={selectedProvider?.default_base_url}
                        list={selectedProvider?.base_url_options?.length ? "llm-base-url-options" : undefined}
                        disabled={usesManagedAuth}
                      />
                      {selectedProvider?.base_url_options?.length ? (
                        <datalist id="llm-base-url-options">
                          {selectedProvider.base_url_options.map((baseUrl) => (
                            <option key={baseUrl} value={baseUrl} />
                          ))}
                        </datalist>
                      ) : null}
                    </label>

                    <div className="grid gap-2">
                      <label htmlFor="llm-api-key" className={labelClass}>
                        {usesManagedAuth
                          ? t("settings.authentication", { defaultValue: "Authentication" })
                          : t("settings.apiKey", { defaultValue: "API key" })}
                      </label>
                      <div className="relative">
                        <KeyRound className="pointer-events-none absolute start-3 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                        <input
                          id="llm-api-key"
                          type="password"
                          value={apiKey}
                          onChange={(event) => setApiKey(event.target.value)}
                          className={`${fieldClass} ps-9`}
                          placeholder={keyStatus}
                          autoComplete="current-password"
                          disabled={apiKeyDisabled}
                        />
                      </div>
                      <div className="flex items-start justify-between gap-3">
                        <span className={hintClass}>{keyStatus}</span>
                        {selectedProvider?.api_key_required ? (
                          <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                            <input
                              type="checkbox"
                              checked={clearApiKey}
                              onChange={(event) => {
                                setClearApiKey(event.target.checked);
                                if (event.target.checked) setApiKey("");
                              }}
                              className="h-3.5 w-3.5 accent-primary"
                            />
                            {t("settings.clearApiKey")}
                          </label>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </section>

                <section className={cardClass}>
                  <div className="mb-5 flex items-center gap-2">
                    <SlidersHorizontal className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                    <h3 className="text-base font-medium">{t("settings.generation")}</h3>
                  </div>

                  <div className="grid gap-4">
                    <label className="grid gap-2">
                      <span className={labelClass}>{t("settings.temperature")}</span>
                      <input
                        type="number"
                        min={0}
                        max={2}
                        step={0.1}
                        value={form.temperature}
                        onChange={(event) => setForm({ ...form, temperature: Number(event.target.value) })}
                        className={fieldClass}
                      />
                      <span className={hintClass}>{t("settings.temperatureDesc")}</span>
                    </label>

                    <div className="grid gap-4 sm:grid-cols-2">
                      <label className="grid gap-2">
                        <span className={labelClass}>{t("settings.timeoutSeconds")}</span>
                        <input
                          type="number"
                          min={1}
                          max={3600}
                          step={1}
                          value={form.timeout_seconds}
                          onChange={(event) => setForm({ ...form, timeout_seconds: Number(event.target.value) })}
                          className={fieldClass}
                        />
                      </label>

                      <label className="grid gap-2">
                        <span className={labelClass}>{t("settings.maxRetries")}</span>
                        <input
                          type="number"
                          min={0}
                          max={20}
                          step={1}
                          value={form.max_retries}
                          onChange={(event) => setForm({ ...form, max_retries: Number(event.target.value) })}
                          className={fieldClass}
                        />
                      </label>
                    </div>

                    <label className="grid gap-2">
                      <span className={labelClass}>{t("settings.reasoningEffort")}</span>
                      <select
                        value={unsupportedEffort ? "" : form.reasoning_effort}
                        onChange={(event) => setForm({ ...form, reasoning_effort: event.target.value })}
                        className={fieldClass}
                      >
                        <option value="">{t("settings.providerDefault")}</option>
                        {visibleEffortLevels.map((level) => {
                          const labelKey = effortLabelKey(level);
                          return (
                            <option key={level} value={level}>
                              {labelKey ? t(labelKey) : level}
                            </option>
                          );
                        })}
                      </select>
                      <span className={hintClass}>{t("settings.reasoningEffortDesc")}</span>
                      {form.provider === "openai-codex" && defaultEffortsByModel[form.model_name] && (
                        <span className={hintClass}>
                          {t("settings.providerDefault")}:{" "}
                          {effortLabelKey(defaultEffortsByModel[form.model_name])
                            ? t(effortLabelKey(defaultEffortsByModel[form.model_name])!)
                            : defaultEffortsByModel[form.model_name]}
                        </span>
                      )}
                      {unsupportedEffort && (
                        <span className={hintClass}>
                          {t("settings.reasoningEffortReset", {
                            level: unsupportedEffortKey ? t(unsupportedEffortKey) : unsupportedEffort,
                          })}
                        </span>
                      )}
                    </label>
                  </div>
                </section>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
                <div className="min-w-0 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{t("settings.saved")}: </span>
                  <span className="break-all font-mono">{settings.env_path}</span>
                </div>
                <button type="submit" disabled={saving} className={primaryButtonClass}>
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
                  {saving ? t("settings.saving") : t("settings.save")}
                </button>
              </div>
            </form>

            <CustomProviderManager onActivated={() => {
              void api.getLLMSettings().then((value) => { setSettings(value); setForm(toForm(value)); });
            }} />
          </div>

          <div
            id="settings-panel-data"
            role="tabpanel"
            aria-labelledby="settings-tab-data"
            hidden={activeTab !== "data"}
            className={panelClass}
          >
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start">
              <form onSubmit={submitDataSources} className={cardClass}>
                <SettingsSectionHeader
                  icon={Database}
                  title={t("settings.dataSourceSettings")}
                  description={t("settings.dataSourceSettingsDesc")}
                />

                <div className="grid gap-5">
                  <div className="grid gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label htmlFor="data-lse-api-key" className={labelClass}>
                        {t("settings.lseApiKey")}
                        <span className="ms-2 rounded-md border border-border bg-muted/50 px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                          {t("settings.chartsDataTag")}
                        </span>
                      </label>
                      <span className={cn("text-[11px]", dataSettings.lse_api_key_configured ? "text-success" : "text-muted-foreground")}>
                        {lseStatus}
                      </span>
                    </div>
                    <div className="relative">
                      <KeyRound className="pointer-events-none absolute start-3 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      <input
                        id="data-lse-api-key"
                        type="password"
                        value={lseApiKey}
                        onChange={(event) => setLseApiKey(event.target.value)}
                        className={`${fieldClass} ps-9`}
                        placeholder={lseStatus}
                        autoComplete="current-password"
                        disabled={clearLseApiKey}
                      />
                    </div>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <span className={hintClass}>{t("settings.lseApiKeyDesc")}</span>
                      <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={clearLseApiKey}
                          onChange={(event) => {
                            setClearLseApiKey(event.target.checked);
                            if (event.target.checked) setLseApiKey("");
                          }}
                          className="h-3.5 w-3.5 accent-primary"
                        />
                        {t("settings.clearLseApiKey")}
                      </label>
                    </div>
                    {dataSettings.lse_sdk_installed === false && (
                      <span className={cn(hintClass, "text-warning")}>{t("settings.lseSdkMissing")}</span>
                    )}
                  </div>

                  <div className="grid gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label htmlFor="data-tushare-token" className={labelClass}>{t("settings.tushareToken")}</label>
                      <span className={cn("text-[11px]", dataSettings.tushare_token_configured ? "text-success" : "text-muted-foreground")}>
                        {tushareStatus}
                      </span>
                    </div>
                    <div className="relative">
                      <KeyRound className="pointer-events-none absolute start-3 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      <input
                        id="data-tushare-token"
                        type="password"
                        value={tushareToken}
                        onChange={(event) => setTushareToken(event.target.value)}
                        className={`${fieldClass} ps-9`}
                        placeholder={tushareStatus}
                        autoComplete="current-password"
                        disabled={clearTushareToken}
                      />
                    </div>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <span className={hintClass}>
                        {t("settings.tushareTokenDesc", {
                          defaultValue: "Used for China A-share, futures, fund, and macro data. If unset, the project falls back to AKShare where available.",
                        })}
                      </span>
                      <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={clearTushareToken}
                          onChange={(event) => {
                            setClearTushareToken(event.target.checked);
                            if (event.target.checked) setTushareToken("");
                          }}
                          className="h-3.5 w-3.5 accent-primary"
                        />
                        {t("settings.clearTushareToken")}
                      </label>
                    </div>
                  </div>

                  <div className="grid gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label htmlFor="data-gildata-token" className={labelClass}>{t("settings.gildataToken")}</label>
                      <span className={cn("text-[11px]", dataSettings.gildata_token_configured ? "text-success" : "text-muted-foreground")}>
                        {gildataStatus}
                      </span>
                    </div>
                    <div className="relative">
                      <KeyRound className="pointer-events-none absolute start-3 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      <input
                        id="data-gildata-token"
                        type="password"
                        value={gildataToken}
                        onChange={(event) => setGildataToken(event.target.value)}
                        className={`${fieldClass} ps-9`}
                        placeholder={gildataStatus}
                        autoComplete="current-password"
                        disabled={clearGildataToken}
                      />
                    </div>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <span className={hintClass}>
                        {t("settings.gildataTokenDesc", {
                          defaultValue: "Optional Gildata data credentials.",
                        })}
                      </span>
                      <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={clearGildataToken}
                          onChange={(event) => {
                            setClearGildataToken(event.target.checked);
                            if (event.target.checked) setGildataToken("");
                          }}
                          className="h-3.5 w-3.5 accent-primary"
                        />
                        {t("settings.clearGildataToken")}
                      </label>
                    </div>
                  </div>

                  <fieldset id="gildata-settings" disabled={dataSaving} className="rounded-lg border border-border bg-background/40 p-4">
                    <legend className="px-1 text-[13px] font-medium">{t("gildata.features")}</legend>
                    <p className={cn(hintClass, "mb-3")}>{t("gildata.optInHelp")}</p>
                    <div className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
                      {gildataFeatures.map((feature) => (
                        <label key={feature} className="flex items-center gap-2 text-[13px] text-foreground">
                          <input
                            type="checkbox"
                            checked={features.includes(feature)}
                            onChange={(event) => setFeatures(event.target.checked
                              ? [...features, feature]
                              : features.filter((item) => item !== feature))}
                            className="h-4 w-4 rounded border-border bg-background accent-primary"
                          />
                          {t(`gildata.${feature}`)}
                        </label>
                      ))}
                    </div>
                    <a
                      href="https://www.gildata.com/products/datamap"
                      target="_blank"
                      rel="noreferrer"
                      className="mt-3 inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {t("gildata.website")}
                      <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                    </a>
                  </fieldset>

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                    <div className="min-w-0 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">{t("settings.saved")}: </span>
                      <span className="break-all font-mono">{dataSettings.env_path}</span>
                    </div>
                    <button type="submit" disabled={dataSaving} className={primaryButtonClass}>
                      {dataSaving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
                      {dataSaving ? t("settings.saving") : t("settings.saveDataSourceSettings")}
                    </button>
                  </div>
                </div>
              </form>

              <div className="space-y-5">
                <section className={cardClass}>
                  <div className="mb-3 flex items-start justify-between gap-3">
                    <h2 className="text-base font-medium">{t("settings.baostock")}</h2>
                    <span
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px]",
                        dataSettings.baostock_supported
                          ? "border-success/30 bg-success/10 text-success"
                          : "border-warning/30 bg-warning/10 text-warning-foreground",
                      )}
                    >
                      <span
                        className={cn(
                          "h-1.5 w-1.5 rounded-full",
                          dataSettings.baostock_supported ? "bg-success" : "bg-warning",
                        )}
                        aria-hidden="true"
                      />
                      {dataSettings.baostock_supported ? t("settings.loaderAvailable") : t("settings.noProjectLoader")}
                    </span>
                  </div>
                  <div className="space-y-2 text-sm leading-relaxed text-muted-foreground">
                    <p>{dataSettings.baostock_message}</p>
                    <p>
                      {dataSettings.baostock_installed
                        ? t("settings.pythonPackageInstalled")
                        : t("settings.pythonPackageNotInstalled")}
                    </p>
                  </div>
                </section>
                <TimeDisplaySettings />
              </div>
            </div>

            <SourcePrioritySettings />
          </div>

          <div
            id="settings-panel-channels"
            role="tabpanel"
            aria-labelledby="settings-tab-channels"
            hidden={activeTab !== "channels"}
            className={panelClass}
          >
            <ChannelSettings />
          </div>

          <div
            id="settings-panel-system"
            role="tabpanel"
            aria-labelledby="settings-tab-system"
            hidden={activeTab !== "system"}
            className={panelClass}
          >
            <HistoryStorageSettings />
            {!isDesktop && localApiAccessSection}
            <SoftwareUpdateSettings />
          </div>
        </div>
      </div>
    </div>
  );
}
