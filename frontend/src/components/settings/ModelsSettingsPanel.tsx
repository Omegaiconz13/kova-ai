import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { KeyRound, Loader2, RefreshCw, RotateCcw, Save, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { ModelPicker } from "@/components/settings/ModelPicker";
import {
  fieldClass,
  hintClass,
  labelClass,
  primaryButtonClass,
  secondaryButtonClass,
  sectionHeadingClass,
} from "@/components/settings/settingsUi";
import {
  api,
  isAuthRequiredError,
  type CustomProviderProfile,
  type LLMProviderOption,
  type LLMSettings,
} from "@/lib/api";
import { effortLabelKey } from "@/lib/reasoningEffort";

interface LLMFormState {
  provider: string;
  model_name: string;
  base_url: string;
  temperature: number | "";
  timeout_seconds: number | "";
  max_retries: number | "";
  reasoning_effort: string;
}

interface SettingsLoadError {
  key: "settings.loadLlmSettingsFailed";
  message: string | null;
}

function numberOrEmpty(value: string): number | "" {
  if (value === "") return "";
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : "";
}

interface CustomDraft {
  label: string;
  base_url: string;
  api_key: string;
  model: string;
}

type CustomStage = "testing" | "saving" | "activating" | null;

const CUSTOM_PREFIX = "custom:";
const NEW_CUSTOM_VALUE = `${CUSTOM_PREFIX}new`;

export interface ProviderSelection {
  kind: "custom" | "builtin";
  value: string;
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

function selectionForSettings(settings: LLMSettings, profiles: CustomProviderProfile[]): string {
  if (settings.provider !== "custom") return settings.provider;
  const active = profiles.find((profile) => profile.active);
  return active ? `${CUSTOM_PREFIX}${active.id}` : NEW_CUSTOM_VALUE;
}

function customProfileId(label: string, existing: CustomProviderProfile[]): string {
  const base = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "")
    .slice(0, 64) || "custom";
  const ids = new Set(existing.map((profile) => profile.id));
  let candidate = base;
  let suffix = 2;
  while (ids.has(candidate)) {
    const tail = `-${suffix++}`;
    candidate = `${base.slice(0, 64 - tail.length)}${tail}`;
  }
  return candidate;
}

export function ModelsSettingsPanel({
  refreshToken = 0,
  onSelectionChange,
}: {
  refreshToken?: number;
  onSelectionChange?: (selection: ProviderSelection) => void;
} = {}) {
  const { t } = useTranslation();
  const isDesktop = window.vibeDesktop?.isDesktop === true;
  const [settings, setSettings] = useState<LLMSettings | null>(null);
  const [form, setForm] = useState<LLMFormState | null>(null);
  const [customProfiles, setCustomProfiles] = useState<CustomProviderProfile[]>([]);
  const [selectedValue, setSelectedValue] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelListHint, setModelListHint] = useState<string | null>(null);
  const [effortLevelsByModel, setEffortLevelsByModel] = useState<Record<string, string[]> | null>(null);
  const [modelLabels, setModelLabels] = useState<Record<string, string>>({});
  const [defaultEffortsByModel, setDefaultEffortsByModel] = useState<Record<string, string>>({});
  const [customDraft, setCustomDraft] = useState<CustomDraft>({ label: "", base_url: "", api_key: "", model: "" });
  const [customModels, setCustomModels] = useState<string[]>([]);
  const [customModelsLoading, setCustomModelsLoading] = useState(false);
  const [customModelsHint, setCustomModelsHint] = useState<string | null>(null);
  const [customRefresh, setCustomRefresh] = useState(0);
  const [customBusy, setCustomBusy] = useState<CustomStage>(null);
  const [customError, setCustomError] = useState<string | null>(null);
  const [usingProfileId, setUsingProfileId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<SettingsLoadError | null>(null);
  const formRef = useRef(form);
  formRef.current = form;

  const applySettings = (value: LLMSettings, profiles: CustomProviderProfile[] = customProfiles) => {
    const provider = value.providers.find((item) => item.name === value.provider);
    setSettings(value);
    setForm(toForm(value));
    setSelectedValue(selectionForSettings(value, profiles));
    setModelOptions(Array.from(new Set([
      value.model_name,
      provider?.default_model ?? "",
      ...(provider?.model_options ?? []),
    ].filter(Boolean))));
    setModelListHint(null);
    setEffortLevelsByModel(null);
    setModelLabels({});
    setDefaultEffortsByModel({});
  };

  useEffect(() => {
    let alive = true;

    Promise.allSettled([
      Promise.resolve().then(() => api.getLLMSettings()),
      Promise.resolve().then(() => api.listCustomProviders()),
    ])
      .then(([llmResult, customResult]) => {
        if (!alive) return;
        if (llmResult.status === "fulfilled") {
          const value = llmResult.value;
          const profiles = customResult.status === "fulfilled" ? (customResult.value?.providers ?? []) : [];
          setCustomProfiles(profiles);
          applySettings(value, profiles);
        } else {
          const message = llmResult.reason instanceof Error ? llmResult.reason.message : null;
          setLoadError({ key: "settings.loadLlmSettingsFailed", message });
          const detail = message ?? t("settings.unknownError", { defaultValue: "Unknown error" });
          if (isAuthRequiredError(llmResult.reason)) {
            toast.error(detail);
          } else {
            toast.error(t("settings.loadLlmSettingsFailed", { message: detail }));
          }
        }
        if (customResult.status === "rejected") {
          const message = customResult.reason instanceof Error
            ? customResult.reason.message
            : t("customProviders.loadFailed");
          toast.error(message);
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
    };
    // Load once on mount so a language switch does not overwrite unsaved edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const lastRefreshTokenRef = useRef(refreshToken);
  useEffect(() => {
    if (lastRefreshTokenRef.current === refreshToken) return;
    lastRefreshTokenRef.current = refreshToken;
    let alive = true;
    Promise.allSettled([
      Promise.resolve().then(() => api.getLLMSettings()),
      Promise.resolve().then(() => api.listCustomProviders()),
    ]).then(([llmResult, customResult]) => {
      if (!alive) return;
      if (llmResult.status === "fulfilled") {
        const profiles = customResult.status === "fulfilled"
          ? (customResult.value?.providers ?? [])
          : customProfiles;
        if (customResult.status === "fulfilled") setCustomProfiles(profiles);
        applySettings(llmResult.value, profiles);
      } else {
        toast.error(t("settings.loadLlmSettingsFailed", {
          message: llmResult.reason instanceof Error
            ? llmResult.reason.message
            : t("settings.unknownError", { defaultValue: "Unknown error" }),
        }));
      }
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);

  const providers = useMemo(
    () => (settings?.providers ?? []).filter((provider) => provider.name !== "custom"),
    [settings],
  );
  const selectedProvider: LLMProviderOption | undefined = useMemo(
    () => providers.find((provider) => provider.name === selectedValue),
    [providers, selectedValue],
  );
  const selectedCustomProfile = useMemo(() => {
    if (!selectedValue.startsWith(CUSTOM_PREFIX) || selectedValue === NEW_CUSTOM_VALUE) return undefined;
    return customProfiles.find((profile) => profile.id === selectedValue.slice(CUSTOM_PREFIX.length));
  }, [customProfiles, selectedValue]);
  const isAddingCustom = selectedValue === NEW_CUSTOM_VALUE;

  useEffect(() => {
    onSelectionChange?.({
      kind: selectedValue.startsWith(CUSTOM_PREFIX) ? "custom" : "builtin",
      value: selectedValue,
    });
  }, [onSelectionChange, selectedValue]);

  const currentSelectionRef = useRef(selectedValue);
  currentSelectionRef.current = selectedValue;
  const modelRequestRef = useRef(0);

  const refreshModels = async ({ refresh }: { refresh: boolean }) => {
    if (!form || !selectedProvider) return;
    const requestedSelection = selectedValue;
    const requestId = ++modelRequestRef.current;
    setModelsLoading(true);
    setModelListHint(null);
    try {
      const result = await api.listLLMModels({
        provider: form.provider,
        base_url: form.base_url,
        api_key: apiKey.trim() || undefined,
        refresh,
      });
      if (currentSelectionRef.current !== requestedSelection || modelRequestRef.current !== requestId) return;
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
      if (currentSelectionRef.current !== requestedSelection || modelRequestRef.current !== requestId) return;
      setModelListHint(error instanceof Error ? error.message : t("settings.modelsLoadFailed"));
    } finally {
      if (modelRequestRef.current === requestId) setModelsLoading(false);
    }
  };

  const hasAutomaticModelList = selectedProvider?.automatic_model_list
    ?? (selectedProvider?.auth_type === "claude_cli" || selectedProvider?.name === "openai-codex");
  useEffect(() => {
    if (selectedProvider && !isAddingCustom && hasAutomaticModelList) {
      void refreshModels({ refresh: false });
    }
    // refreshModels reads the form at call time; re-run only when the provider changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasAutomaticModelList, selectedProvider?.name]);

  const customBaseUrl = customDraft.base_url.trim();
  const customApiKey = customDraft.api_key.trim();
  const customRequestIdRef = useRef(0);
  useEffect(() => {
    if (!isAddingCustom) return;
    setCustomModels([]);
    setCustomModelsLoading(false);
    setCustomModelsHint(null);
    if (!/^https?:\/\//i.test(customBaseUrl) || !customApiKey) return;
    const requestId = ++customRequestIdRef.current;
    const timer = window.setTimeout(async () => {
      setCustomModelsLoading(true);
      setCustomModelsHint(null);
      try {
        const result = await api.listLLMModels({
          provider: "custom",
          base_url: customBaseUrl,
          api_key: customApiKey,
          refresh: false,
        });
        if (customRequestIdRef.current !== requestId) return;
        const models = Array.from(new Set(result.models.filter(Boolean)));
        setCustomModels(models);
        setCustomModelsHint(
          result.warning_code === "model_list_unavailable"
            ? t("settings.modelDiscoveryUnavailable")
            : t("settings.modelsLoaded", { count: models.length }),
        );
        setCustomDraft((current) => (current.model ? current : { ...current, model: models[0] ?? "" }));
      } catch (error) {
        if (customRequestIdRef.current !== requestId) return;
        setCustomModels([]);
        setCustomModelsHint(
          error instanceof Error && error.message
            ? error.message
            : t("settings.modelDiscoveryUnavailable"),
        );
      } finally {
        if (customRequestIdRef.current === requestId) setCustomModelsLoading(false);
      }
    }, 650);
    return () => {
      window.clearTimeout(timer);
      customRequestIdRef.current += 1;
    };
  }, [customBaseUrl, customApiKey, customRefresh, isAddingCustom, t]);

  const resetProviderSpecificState = () => {
    setApiKey("");
    setClearApiKey(false);
    setModelListHint(null);
    setEffortLevelsByModel(null);
    setModelLabels({});
    setDefaultEffortsByModel({});
    setModelsLoading(false);
  };

  const onProviderChange = (value: string) => {
    if (!form) return;
    setSelectedValue(value);
    resetProviderSpecificState();
    setCustomError(null);
    if (value.startsWith(CUSTOM_PREFIX)) {
      if (value === NEW_CUSTOM_VALUE) {
        setForm({ ...form, provider: "custom", model_name: "", base_url: "", reasoning_effort: "" });
        setModelOptions([]);
        setCustomDraft({ label: "", base_url: "", api_key: "", model: "" });
        setCustomModels([]);
        setCustomModelsHint(null);
        return;
      }
      const profile = customProfiles.find((item) => item.id === value.slice(CUSTOM_PREFIX.length));
      if (!profile) return;
      setForm({
        ...form,
        provider: "custom",
        model_name: profile.model,
        base_url: profile.base_url,
        reasoning_effort: "",
      });
      setModelOptions([profile.model]);
      return;
    }
    const provider = providers.find((item) => item.name === value);
    if (!provider) return;
    setForm({
      ...form,
      provider: provider.name,
      model_name: provider.default_model,
      base_url: provider.default_base_url,
    });
    setModelOptions(Array.from(new Set([provider.default_model, ...(provider.model_options ?? [])])));
  };

  const applyProviderDefaults = () => {
    if (!selectedProvider || !form) return;
    setForm({
      ...form,
      model_name: selectedProvider.default_model,
      base_url: selectedProvider.default_base_url,
    });
    setModelOptions(Array.from(new Set([
      selectedProvider.default_model,
      ...(selectedProvider.model_options ?? []),
    ])));
    setModelListHint(null);
    setEffortLevelsByModel(null);
    setModelLabels({});
    setDefaultEffortsByModel({});
  };

  const visibleEffortLevels =
    (form && effortLevelsByModel?.[form.model_name]) ?? selectedProvider?.reasoning_efforts ?? [];
  const unsupportedEffort =
    form?.reasoning_effort && !visibleEffortLevels.includes(form.reasoning_effort)
      ? form.reasoning_effort
      : null;
  const unsupportedEffortKey = unsupportedEffort ? effortLabelKey(unsupportedEffort) : null;

  const saveSettings = async () => {
    if (!form || !settings) return;
    const activeCustom = selectedCustomProfile?.active ? selectedCustomProfile : undefined;
    if (form.provider === "custom" && !activeCustom) return;
    const submittedForm = form;
    const temperature = form.temperature === "" ? settings.temperature : form.temperature;
    const timeoutSeconds = form.timeout_seconds === "" ? settings.timeout_seconds : form.timeout_seconds;
    const maxRetries = form.max_retries === "" ? settings.max_retries : form.max_retries;
    setSaving(true);
    try {
      const desktop = window.vibeDesktop;
      const updated = await api.updateLLMSettings(
        activeCustom
          ? {
              provider: "custom",
              model_name: activeCustom.model,
              base_url: activeCustom.base_url,
              temperature,
              timeout_seconds: timeoutSeconds,
              max_retries: maxRetries,
              reasoning_effort: "",
            }
          : {
              ...form,
              temperature,
              timeout_seconds: timeoutSeconds,
              max_retries: maxRetries,
              reasoning_effort: unsupportedEffort ? "" : form.reasoning_effort,
              api_key: isDesktop ? undefined : apiKey.trim() || undefined,
              clear_api_key: isDesktop ? false : clearApiKey,
            },
      );
      if (desktop && selectedProvider?.api_key_env && (apiKey.trim() || clearApiKey)) {
        await desktop.setCredential(
          selectedProvider.api_key_env,
          clearApiKey ? null : apiKey.trim(),
        );
      }
      setSettings(updated);
      if (formRef.current === submittedForm) setForm(toForm(updated));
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

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (isAddingCustom) {
      void testAndUseCustom();
      return;
    }
    void saveSettings();
  };

  const testAndUseCustom = async () => {
    if (!form || !settings || customBusy) return;
    const label = customDraft.label.trim();
    const baseUrl = customDraft.base_url.trim();
    const key = customDraft.api_key.trim();
    const model = customDraft.model.trim();
    if (!label || !baseUrl || !key || !model) return;
    setCustomBusy("testing");
    setCustomError(null);
    try {
      const tested = await api.testCustomProvider({ base_url: baseUrl, model, api_key: key });
      setCustomBusy("saving");
      const id = customProfileId(label, customProfiles);
      await api.saveCustomProvider({
        id,
        label,
        base_url: baseUrl,
        model,
        api_key: key,
        test_id: tested.test_id,
      });
      setCustomBusy("activating");
      const activated = await api.activateCustomProvider(id);
      let updated: LLMSettings | null = null;
      try {
        updated = await api.updateLLMSettings({
          provider: "custom",
          model_name: activated.model,
          base_url: activated.base_url,
          temperature: form.temperature === "" ? settings.temperature : form.temperature,
          timeout_seconds: form.timeout_seconds === "" ? settings.timeout_seconds : form.timeout_seconds,
          max_retries: form.max_retries === "" ? settings.max_retries : form.max_retries,
          reasoning_effort: "",
        });
      } catch (generationError) {
        toast.error(t("settings.saveLlmSettingsFailed", {
          message: generationError instanceof Error
            ? generationError.message
            : t("settings.unknownError", { defaultValue: "Unknown error" }),
        }));
      }
      if (!updated) updated = await api.getLLMSettings();
      const profiles = await api.listCustomProviders();
      setSettings(updated);
      setForm(toForm(updated));
      setCustomProfiles(profiles.providers);
      setSelectedValue(`${CUSTOM_PREFIX}${id}`);
      setModelOptions([activated.model]);
      setCustomDraft({ label: "", base_url: "", api_key: "", model: "" });
      setCustomModels([]);
      setCustomModelsHint(null);
      toast.success(t("customProviders.activated", { label }));
    } catch (error) {
      const message = error instanceof Error ? error.message : t("customProviders.saveFailed");
      setCustomError(message);
      toast.error(message);
    } finally {
      setCustomBusy(null);
    }
  };

  const useSavedCustomProfile = async (profile: CustomProviderProfile) => {
    setUsingProfileId(profile.id);
    setCustomError(null);
    try {
      await api.activateCustomProvider(profile.id);
      const [nextSettings, nextProfiles] = await Promise.all([
        api.getLLMSettings(),
        api.listCustomProviders(),
      ]);
      setSettings(nextSettings);
      setForm(toForm(nextSettings));
      setCustomProfiles(nextProfiles.providers);
      setSelectedValue(`${CUSTOM_PREFIX}${profile.id}`);
      setModelOptions([profile.model]);
      toast.success(t("customProviders.activated", { label: profile.label }));
    } catch (error) {
      const message = error instanceof Error ? error.message : t("customProviders.activationFailed");
      setCustomError(message);
      toast.error(message);
    } finally {
      setUsingProfileId(null);
    }
  };

  if (loading || !form || !settings) {
    return (
      <div className="space-y-6">
        <div className="space-y-1">
          <h2 className={sectionHeadingClass}>{t("settings.llmSettings")}</h2>
          <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">{t("settings.llmSettingsDesc")}</p>
        </div>
        <div className="flex min-h-40 items-center justify-center rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">
          {loadError ? (
            <div className="text-center">
              <div className="font-medium text-foreground">{t("settings.unavailable")}</div>
              <div className="mt-1">
                {t(loadError.key, {
                  message: loadError.message ?? t("settings.unknownError", { defaultValue: "Unknown error" }),
                })}
              </div>
            </div>
          ) : (
            <>
              <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" />
              {t("settings.loading")}
            </>
          )}
        </div>
      </div>
    );
  }

  const usesManagedAuth = Boolean(selectedProvider?.auth_type && selectedProvider.auth_type !== "api_key");
  const providerMatchesSaved = form.provider === settings.provider;
  const keyConfigured = providerMatchesSaved && settings.api_key_configured;
  const keyRequired = providerMatchesSaved
    ? settings.api_key_required
    : Boolean(selectedProvider?.api_key_required);
  const keyStatus = keyConfigured
    ? t("settings.configured")
    : keyRequired
      ? t("settings.keepCurrentKey")
      : usesManagedAuth && selectedProvider?.login_command
        ? t("settings.providerUsesManagedAuth", { command: selectedProvider.login_command })
        : t("settings.noApiKeyRequired");
  const apiKeyDisabled = !selectedProvider?.api_key_required || clearApiKey;
  const isActiveCustom = Boolean(selectedCustomProfile?.active);
  const canSaveSettings = !isAddingCustom && (!selectedCustomProfile || isActiveCustom);
  const customButtonLabel = customBusy === "testing"
    ? t("customProviders.testing")
    : customBusy === "saving"
      ? t("customProviders.saving")
      : customBusy === "activating"
        ? t("customProviders.activating")
        : t("customProviders.testAndUse");

  return (
    <div className="space-y-8">
      <div className="space-y-1">
        <h2 className={sectionHeadingClass}>{t("settings.llmSettings")}</h2>
        <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">{t("settings.llmSettingsDesc")}</p>
      </div>

      <form onSubmit={submit} className="space-y-8">
        <section className="space-y-5">
          <div className="grid gap-5">
            <label className="grid gap-2">
              <span className={labelClass}>{t("settings.provider")}</span>
              <select
                value={selectedValue}
                onChange={(event) => onProviderChange(event.target.value)}
                className={fieldClass}
                disabled={saving}
              >
                <optgroup label={t("customProviders.builtInGroup")}>
                  {providers.map((provider) => (
                    <option key={provider.name} value={provider.name}>{provider.label}</option>
                  ))}
                </optgroup>
                <optgroup label={t("customProviders.optionGroup")}>
                  {customProfiles.map((profile) => (
                    <option key={profile.id} value={`${CUSTOM_PREFIX}${profile.id}`}>
                      {profile.label}
                    </option>
                  ))}
                  <option value={NEW_CUSTOM_VALUE}>{t("customProviders.optionAdd")}</option>
                </optgroup>
              </select>
            </label>

            {isAddingCustom ? (
              <div className="grid gap-5 rounded-xl border border-border bg-card p-5">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  <h3 className="text-sm font-medium">{t("customProviders.title")}</h3>
                </div>
                <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
                  {t("customProviders.description")}
                </p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="grid gap-2">
                    <span className={labelClass}>{t("customProviders.label")}</span>
                    <input
                      value={customDraft.label}
                      onChange={(event) => {
                        setCustomDraft((current) => ({ ...current, label: event.target.value }));
                        setCustomError(null);
                      }}
                      className={fieldClass}
                      placeholder={t("customProviders.labelPlaceholder")}
                      autoComplete="off"
                      disabled={customBusy !== null}
                    />
                  </label>
                  <label className="grid gap-2">
                    <span className={labelClass}>{t("customProviders.baseUrl")}</span>
                    <input
                      value={customDraft.base_url}
                      onChange={(event) => {
                        setCustomDraft((current) => ({ ...current, base_url: event.target.value }));
                        setCustomError(null);
                      }}
                      className={`${fieldClass} font-mono`}
                      placeholder="https://api.example.com/v1"
                      type="url"
                      autoComplete="url"
                      disabled={customBusy !== null}
                    />
                    <span className={hintClass}>{t("customProviders.urlHint")}</span>
                  </label>
                  <label className="grid gap-2 sm:col-span-2">
                    <span className={labelClass}>{t("customProviders.key")}</span>
                    <div className="relative">
                      <KeyRound className="pointer-events-none absolute start-3 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      <input
                        value={customDraft.api_key}
                        onChange={(event) => {
                          setCustomDraft((current) => ({ ...current, api_key: event.target.value }));
                          setCustomError(null);
                        }}
                        className={`${fieldClass} ps-9 font-mono`}
                        placeholder={t("customProviders.keyPlaceholder")}
                        type="password"
                        autoComplete="new-password"
                        disabled={customBusy !== null}
                      />
                    </div>
                  </label>
                  <div className="grid gap-2 sm:col-span-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className={labelClass}>{t("customProviders.model")}</span>
                      {customModelsLoading ? (
                        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          {t("settings.loading")}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <ModelPicker
                        value={customDraft.model}
                        options={customModels}
                        onChange={(model) => {
                          setCustomDraft((current) => ({ ...current, model }));
                          setCustomError(null);
                        }}
                        ariaLabel={t("customProviders.model")}
                        optionsAriaLabel={t("settings.modelOptions")}
                      />
                      <button
                        type="button"
                        onClick={() => setCustomRefresh((value) => value + 1)}
                        disabled={customModelsLoading || customBusy !== null || !customBaseUrl || !customApiKey}
                        className={secondaryButtonClass}
                        title={t("settings.loadModels")}
                        aria-label={t("settings.loadModels")}
                      >
                        {customModelsLoading
                          ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                          : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
                        <span className="hidden sm:inline">{t("settings.loadModels")}</span>
                      </button>
                    </div>
                    <span className={hintClass}>
                      {customModelsHint
                        || (!customBaseUrl || !customApiKey
                          ? t("settings.modelDiscoveryApiKeyRequired")
                          : t("settings.modelPickerHint"))}
                    </span>
                  </div>
                </div>
                {customError ? (
                  <div role="alert" className="rounded-lg border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">
                    {customError}
                  </div>
                ) : null}
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="submit"
                    disabled={customBusy !== null || !customDraft.label.trim() || !customBaseUrl || !customApiKey || !customDraft.model.trim()}
                    className={primaryButtonClass}
                  >
                    {customBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
                    {customButtonLabel}
                  </button>
                  <span className="text-xs text-muted-foreground">{t("customProviders.saveHint")}</span>
                </div>
              </div>
            ) : selectedCustomProfile ? (
              <div className="grid gap-4 rounded-xl border border-border bg-card p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                      <span className="text-sm font-medium">{selectedCustomProfile.label}</span>
                    </div>
                    <p className="break-all font-mono text-xs text-muted-foreground">
                      {selectedCustomProfile.model} · {selectedCustomProfile.base_url}
                    </p>
                  </div>
                  {selectedCustomProfile.active ? (
                    <span className="text-xs font-medium text-success">{t("customProviders.active")}</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void useSavedCustomProfile(selectedCustomProfile)}
                      disabled={usingProfileId !== null || customBusy !== null}
                      className={primaryButtonClass}
                    >
                      {usingProfileId === selectedCustomProfile.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
                      {usingProfileId === selectedCustomProfile.id ? t("customProviders.using") : t("customProviders.use")}
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                    {selectedCustomProfile.api_key_configured ? t("customProviders.keyStored") : t("customProviders.keyPrivate")}
                  </span>
                  <span>{t("customProviders.description")}</span>
                </div>
                {customError ? (
                  <div role="alert" className="rounded-lg border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">
                    {customError}
                  </div>
                ) : null}
              </div>
            ) : selectedProvider ? (
              <div className="grid gap-5">
                <div className="grid gap-2">
                  <span className={labelClass}>{t("settings.model")}</span>
                  <div className="flex flex-wrap gap-2">
                    <fieldset disabled={saving} className="contents">
                      <ModelPicker
                        value={form.model_name}
                        options={modelOptions}
                        labels={modelLabels}
                        onChange={(modelName) => setForm({ ...form, model_name: modelName })}
                        ariaLabel={t("settings.model")}
                        optionsAriaLabel={t("settings.modelOptions")}
                      />
                    </fieldset>
                    <button
                      type="button"
                      onClick={() => void refreshModels({ refresh: true })}
                      disabled={modelsLoading || saving}
                      className={secondaryButtonClass}
                      title={t("settings.loadModels")}
                      aria-label={t("settings.loadModels")}
                    >
                      {modelsLoading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
                      <span className="hidden sm:inline">{t("settings.loadModels")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => applyProviderDefaults()}
                      disabled={saving}
                      className={secondaryButtonClass}
                      title={t("settings.useProviderDefaults")}
                    >
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                      <span className="hidden sm:inline">{t("settings.useProviderDefaults")}</span>
                    </button>
                  </div>
                  <span className={hintClass}>{modelListHint || t("settings.modelPickerHint")}</span>
                </div>

                <label className="grid gap-2">
                  <span className={labelClass}>{t("settings.baseUrl")}</span>
                  <input
                    value={form.base_url}
                    onChange={(event) => setForm({ ...form, base_url: event.target.value })}
                    className={fieldClass}
                    placeholder={selectedProvider.default_base_url}
                    list={selectedProvider.base_url_options?.length ? "llm-base-url-options" : undefined}
                    disabled={usesManagedAuth || saving}
                  />
                  {selectedProvider.base_url_options?.length ? (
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
                      disabled={apiKeyDisabled || saving}
                    />
                  </div>
                  <div className="flex items-start justify-between gap-3">
                    <span className={hintClass}>{keyStatus}</span>
                    {selectedProvider.api_key_required ? (
                      <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={clearApiKey}
                          onChange={(event) => {
                            setClearApiKey(event.target.checked);
                            if (event.target.checked) setApiKey("");
                          }}
                          className="h-3.5 w-3.5 accent-primary"
                          disabled={saving}
                        />
                        {t("settings.clearApiKey")}
                      </label>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </section>

        <section className="space-y-5">
          <h3 className={sectionHeadingClass}>{t("settings.generation")}</h3>
          <div className="grid gap-5 sm:grid-cols-2">
            <label className="grid gap-2">
              <span className={labelClass}>{t("settings.temperature")}</span>
              <input
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={form.temperature}
                onChange={(event) => setForm({ ...form, temperature: numberOrEmpty(event.target.value) })}
                className={fieldClass}
                disabled={saving}
              />
              <span className={hintClass}>{t("settings.temperatureDesc")}</span>
            </label>

            <label className="grid gap-2">
              <span className={labelClass}>{t("settings.reasoningEffort")}</span>
              <select
                value={unsupportedEffort ? "" : form.reasoning_effort}
                onChange={(event) => setForm({ ...form, reasoning_effort: event.target.value })}
                className={fieldClass}
                disabled={saving || (Boolean(selectedCustomProfile) && !isActiveCustom)}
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

            <label className="grid gap-2">
              <span className={labelClass}>{t("settings.timeoutSeconds")}</span>
              <input
                type="number"
                min={1}
                max={3600}
                step={1}
                value={form.timeout_seconds}
                onChange={(event) => setForm({ ...form, timeout_seconds: numberOrEmpty(event.target.value) })}
                className={fieldClass}
                disabled={saving}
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
                onChange={(event) => setForm({ ...form, max_retries: numberOrEmpty(event.target.value) })}
                className={fieldClass}
                disabled={saving}
              />
            </label>
          </div>
        </section>

        {canSaveSettings ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{t("settings.saved")}</span>
            </div>
            <button type="submit" disabled={saving} className={primaryButtonClass}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
              {saving ? t("settings.saving") : t("settings.save")}
            </button>
          </div>
        ) : null}
      </form>
    </div>
  );
}
