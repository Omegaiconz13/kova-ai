import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ExternalLink, Loader2, Save } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  api,
  gildataFeatures,
  type DataSourceProvider,
  type DataSourceSettings,
  type GildataFeature,
  type UpdateDataSourceSettingsRequest,
} from "@/lib/api";
import {
  cardClass,
  fieldClass,
  hintClass,
  labelClass,
  primaryButtonClass,
  secondaryButtonClass,
  sectionHeadingClass,
} from "@/components/settings/settingsUi";
import { marketLabel } from "@/components/settings/marketLabels";

const CREDENTIAL_FIELDS = [
  { env: "LSE_API_KEY", request: "lse_api_key", clearRequest: "clear_lse_api_key" },
  { env: "TUSHARE_TOKEN", request: "tushare_token", clearRequest: "clear_tushare_token" },
  { env: "GILDATA_TOKEN", request: "gildata_token", clearRequest: "clear_gildata_token" },
  { env: "FMP_API_KEY", request: "fmp_api_key", clearRequest: "clear_fmp_api_key" },
  { env: "FINNHUB_API_KEY", request: "finnhub_api_key", clearRequest: "clear_finnhub_api_key" },
  { env: "ALPHAVANTAGE_API_KEY", request: "alphavantage_api_key", clearRequest: "clear_alphavantage_api_key" },
  { env: "TIINGO_API_KEY", request: "tiingo_api_key", clearRequest: "clear_tiingo_api_key" },
  { env: "TWELVE_DATA_API_KEY", request: "twelve_data_api_key", clearRequest: "clear_twelve_data_api_key" },
  { env: "OANDA_API_KEY", request: "oanda_api_key", clearRequest: "clear_oanda_api_key" },
] as const;

type CredentialEnv = (typeof CREDENTIAL_FIELDS)[number]["env"];

const STATUS_DOT: Record<DataSourceProvider["status"], string> = {
  ready: "bg-emerald-500",
  needs_key: "bg-amber-500",
  missing_package: "bg-amber-500",
  not_configured: "bg-muted-foreground/50",
  disabled: "bg-muted-foreground/40",
};

const STATUS_TEXT: Record<DataSourceProvider["status"], string> = {
  ready: "text-emerald-600 dark:text-emerald-400",
  needs_key: "text-amber-600 dark:text-amber-400",
  missing_package: "text-amber-600 dark:text-amber-400",
  not_configured: "text-muted-foreground",
  disabled: "text-muted-foreground",
};

function ToggleSwitch({
  checked,
  label,
  disabled,
  busy,
  onChange,
}: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  busy?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 ${
        checked ? "border-primary bg-primary" : "border-border bg-muted"
      }`}
    >
      <span
        className={`inline-flex h-4 w-4 items-center justify-center rounded-full bg-white shadow-sm transition-transform ${
          checked ? "translate-x-[18px]" : "translate-x-0.5"
        }`}
      >
        {busy ? <Loader2 className="h-2.5 w-2.5 animate-spin text-muted-foreground" aria-hidden="true" /> : null}
      </span>
    </button>
  );
}

export function DataMarketsPanel() {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<DataSourceSettings | null>(null);
  const [features, setFeatures] = useState<GildataFeature[]>([]);
  const [credentialDrafts, setCredentialDrafts] = useState<Partial<Record<CredentialEnv, string>>>({});
  const [credentialClears, setCredentialClears] = useState<Partial<Record<CredentialEnv, boolean>>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ key: "settings.loadDataSourceSettingsFailed"; message: string | null } | null>(null);
  const [savingCredentials, setSavingCredentials] = useState(false);
  const [togglingProviderId, setTogglingProviderId] = useState<string | null>(null);
  const [showPriority, setShowPriority] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadError(null);
    api.getDataSourceSettings()
      .then((next) => {
        if (!alive) return;
        setSettings(next);
        setFeatures(next.gildata_features ?? []);
      })
      .catch((error) => {
        if (!alive) return;
        setLoadError({
          key: "settings.loadDataSourceSettingsFailed",
          message: error instanceof Error ? error.message : null,
        });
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

  const providers = settings?.providers ?? [];
  const keyedProviders = providers.filter((provider) => provider.group === "keyed");
  const disabledBuiltins = providers.filter((provider) => provider.group === "builtin" && !provider.enabled);
  const providerById = useMemo(
    () => new Map(providers.map((provider) => [provider.id, provider])),
    [providers],
  );

  const toggleProvider = async (provider: DataSourceProvider, nextEnabled: boolean) => {
    if (!settings || togglingProviderId) return;
    const disabled = new Set(settings.disabled_sources ?? []);
    if (nextEnabled) disabled.delete(provider.id);
    else disabled.add(provider.id);
    const disabledSources = Array.from(disabled).sort();
    const previous = settings;
    setSettings({
      ...settings,
      disabled_sources: disabledSources,
      providers: settings.providers?.map((item) =>
        item.id === provider.id ? { ...item, enabled: nextEnabled } : item,
      ),
    });
    setTogglingProviderId(provider.id);
    try {
      const updated = await api.updateDataSourceSettings({ disabled_sources: disabledSources });
      setSettings(updated);
      if (updated.gildata_features) setFeatures(updated.gildata_features);
    } catch (error) {
      setSettings(previous);
      toast.error(
        error instanceof Error
          ? error.message
          : t("settings.saveDataSourceSettingsFailed", { message: "" }),
      );
    } finally {
      setTogglingProviderId(null);
    }
  };

  const submitCredentials = async (event: FormEvent) => {
    event.preventDefault();
    if (!settings) return;
    const desktop = window.vibeDesktop;
    const isDesktop = desktop?.isDesktop === true;
    setSavingCredentials(true);
    const payload: UpdateDataSourceSettingsRequest = { gildata_features: features };
    const desktopUpdates: Array<{ env: CredentialEnv; value: string | null }> = [];
    for (const field of CREDENTIAL_FIELDS) {
      const value = (credentialDrafts[field.env] ?? "").trim();
      const clear = Boolean(credentialClears[field.env]);
      if (isDesktop) {
        if (value || clear) desktopUpdates.push({ env: field.env, value: clear ? null : value });
      } else {
        if (value) (payload as Record<string, unknown>)[field.request] = value;
        if (clear) (payload as Record<string, unknown>)[field.clearRequest] = true;
      }
    }
    try {
      const updated = await api.updateDataSourceSettings(payload);
      if (desktop && desktopUpdates.length) {
        for (const update of desktopUpdates) {
          await desktop.setCredential(update.env, update.value);
        }
      }
      setSettings(updated);
      setFeatures(updated.gildata_features ?? features);
      setCredentialDrafts({});
      setCredentialClears({});
      toast.success(t("settings.dataSourceSettingsSaved"));
      if (desktop && desktopUpdates.length) {
        toast.info(t("settings.desktopCredentialRestarting"));
        await desktop.restartBackend();
      }
    } catch (error) {
      toast.error(
        t("settings.saveDataSourceSettingsFailed", {
          message: error instanceof Error ? error.message : t("settings.unknownError", { defaultValue: "Unknown error" }),
        }),
      );
    } finally {
      setSavingCredentials(false);
    }
  };

  const statusLabel = (provider: DataSourceProvider) => {
    switch (provider.status) {
      case "ready":
        return t("settings.dataProviders.statusReady");
      case "needs_key":
        return t("settings.dataProviders.statusNeedsKey");
      case "missing_package":
        return t("settings.pythonPackageNotInstalled");
      case "not_configured":
        return t("settings.dataProviders.statusNotConfigured");
      default:
        return t("settings.off");
    }
  };

  const credentialLabel = (provider: DataSourceProvider, env: CredentialEnv) => {
    if (env === "LSE_API_KEY") return t("settings.lseApiKey");
    if (env === "TUSHARE_TOKEN") return t("settings.tushareToken");
    if (env === "GILDATA_TOKEN") return t("settings.gildataToken");
    return provider.credential_label ?? t("settings.apiKey");
  };

  const credentialClearLabel = (env: CredentialEnv) => {
    if (env === "LSE_API_KEY") return t("settings.clearLseApiKey");
    if (env === "TUSHARE_TOKEN") return t("settings.clearTushareToken");
    if (env === "GILDATA_TOKEN") return t("settings.clearGildataToken");
    return t("settings.clearApiKey");
  };

  const providerDescription = (provider: DataSourceProvider) => {
    if (provider.id === "lse") return t("settings.lseApiKeyDesc");
    if (provider.id === "tushare") return t("settings.tushareTokenDesc");
    if (provider.id === "gildata") return t("settings.gildataTokenDesc");
    return provider.description;
  };

  const renderKeyedProvider = (provider: DataSourceProvider) => {
    const env = provider.credential_env as CredentialEnv | undefined;
    const editable = Boolean(env && CREDENTIAL_FIELDS.some((field) => field.env === env));
    return (
      <div key={provider.id} className="px-4 py-4 sm:px-5">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-sm font-medium text-foreground">{provider.label}</span>
              <span className={`inline-flex items-center gap-1.5 text-xs ${STATUS_TEXT[provider.status]}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${STATUS_DOT[provider.status]}`} aria-hidden="true" />
                {statusLabel(provider)}
              </span>
            </div>
            <p className={hintClass}>{providerDescription(provider)}</p>
            {provider.id === "lse" && settings?.lse_sdk_installed === false ? (
              <p className="text-xs text-amber-600 dark:text-amber-400">{t("settings.lseSdkMissing")}</p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <ToggleSwitch
              checked={provider.enabled}
              label={t("settings.dataProviders.toggle", { name: provider.label })}
              disabled={togglingProviderId !== null}
              busy={togglingProviderId === provider.id}
              onChange={(next) => void toggleProvider(provider, next)}
            />
          </div>
        </div>

        {editable && env ? (
          <div className="mt-3 rounded-lg border border-border bg-background/50 p-3">
            <label className="grid gap-1.5" htmlFor={`data-source-${env}`}>
              <span className={labelClass}>{credentialLabel(provider, env)}</span>
              <input
                id={`data-source-${env}`}
                aria-label={credentialLabel(provider, env)}
                type="password"
                autoComplete="off"
                value={credentialDrafts[env] ?? ""}
                disabled={Boolean(credentialClears[env]) || savingCredentials}
                onChange={(event) => setCredentialDrafts((current) => ({ ...current, [env]: event.target.value }))}
                placeholder={provider.credential_configured ? t("settings.configured") : t("settings.apiKey")}
                className={fieldClass}
              />
            </label>
            {provider.credential_configured ? (
              <label className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={Boolean(credentialClears[env])}
                  disabled={savingCredentials}
                  onChange={(event) => setCredentialClears((current) => ({ ...current, [env]: event.target.checked }))}
                  className="h-3.5 w-3.5 accent-primary"
                />
                {credentialClearLabel(env)}
              </label>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const sourceOrders = settings?.source_orders ?? [];
  const priorityOrders = sourceOrders
    .map((entry) => ({
      market: entry.market,
      sources: entry.effective_order.filter((source) => {
        const provider = providerById.get(source);
        if (!provider) return true;
        return (
          provider.enabled
          && provider.status !== "needs_key"
          && provider.status !== "missing_package"
          && provider.status !== "not_configured"
        );
      }),
    }))
    .filter((entry, index, array) => array.findIndex((item) => item.market === entry.market) === index);

  if (loading) {
    return (
      <section className={cardClass}>
        <h2 id="data-source-settings" className={sectionHeadingClass}>{t("settings.dataSourceSettings")}</h2>
        <div className="mt-5 flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          {t("settings.loading")}
        </div>
      </section>
    );
  }

  if (loadError || !settings) {
    return (
      <section className={cardClass}>
        <h2 id="data-source-settings" className={sectionHeadingClass}>{t("settings.dataSourceSettings")}</h2>
        <p role="alert" className="mt-4 text-sm text-danger">
          {loadError
            ? t(loadError.key, {
                message: loadError.message ?? t("settings.unknownError", { defaultValue: "Unknown error" }),
              })
            : t("settings.loadDataSourceSettingsFailed", { message: "" })}
        </p>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <form className="space-y-6" onSubmit={(event) => void submitCredentials(event)}>
      <section className={cardClass}>
        <div className="space-y-1">
          <h2 id="data-source-settings" className={sectionHeadingClass}>{t("settings.dataSourceSettings")}</h2>
          <p className={hintClass}>{t("settings.dataSourceSettingsDesc")}</p>
        </div>

        <div className="mt-6 space-y-3">
          <div className="space-y-1">
            <h3 className="text-sm font-medium text-foreground">{t("settings.dataProviders.title")}</h3>
            <p className={hintClass}>{t("settings.dataProviders.description")}</p>
            <p className={hintClass}>{t("settings.dataProviders.keysHint")}</p>
          </div>

          {keyedProviders.length ? (
            <div className="space-y-2 pt-2">
              <h4 className="text-xs font-medium text-muted-foreground">{t("settings.dataProviders.keyedGroup")}</h4>
              <div className="divide-y divide-border rounded-xl border border-border bg-card">
                {keyedProviders.map(renderKeyedProvider)}
              </div>
            </div>
          ) : null}

          {disabledBuiltins.length ? (
            <div className="space-y-2 pt-3">
              <h4 className="text-xs font-medium text-muted-foreground">{t("settings.dataProviders.disabledBuiltInGroup")}</h4>
              <p className={hintClass}>{t("settings.dataProviders.disabledBuiltInHint")}</p>
              <div className="divide-y divide-border rounded-xl border border-border bg-card">
                {disabledBuiltins.map((provider) => (
                  <div key={provider.id} className="flex items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <div className="truncate text-sm text-foreground">{provider.label}</div>
                      <div className="text-xs text-muted-foreground">{t("settings.off")}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void toggleProvider(provider, true)}
                      disabled={togglingProviderId !== null}
                      className={secondaryButtonClass}
                    >
                      {togglingProviderId === provider.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
                      {t("settings.dataProviders.reenable")}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        <div className="mt-5 flex justify-end border-t border-border pt-5">
          <button type="submit" disabled={savingCredentials} className={primaryButtonClass}>
            {savingCredentials
              ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              : <Save className="h-4 w-4" aria-hidden="true" />}
            {savingCredentials ? t("settings.saving") : t("settings.save")}
          </button>
        </div>
      </section>

      <section className={cardClass}>
        <fieldset className="min-w-0" id="gildata-settings" disabled={savingCredentials}>
          <legend className="text-sm font-medium text-foreground">{t("gildata.features")}</legend>
          <p className={`mt-1 ${hintClass}`}>{t("gildata.optInHelp")}</p>
          <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
            {gildataFeatures.map((feature) => {
              const label = t(`gildata.${feature}`);
              return (
                <label key={feature} className="flex cursor-pointer items-start gap-2.5 text-sm text-foreground">
                  <input
                    type="checkbox"
                    checked={features.includes(feature)}
                    onChange={(event) =>
                      setFeatures((current) =>
                        event.target.checked
                          ? Array.from(new Set([...current, feature]))
                          : current.filter((item) => item !== feature),
                      )
                    }
                    className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                  />
                  <span>{label}</span>
                </label>
              );
            })}
          </div>
          <a
            href="https://www.gildata.com/products/datamap"
            target="_blank"
            rel="noopener noreferrer"
            className="mt-4 inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            {t("gildata.website")}
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </fieldset>

        <div className="mt-5 flex flex-wrap items-center justify-end gap-3 border-t border-border pt-5">
          <button type="submit" disabled={savingCredentials} className={primaryButtonClass}>
            {savingCredentials
              ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              : <Save className="h-4 w-4" aria-hidden="true" />}
            {savingCredentials ? t("settings.saving") : t("settings.saveDataSourceSettings")}
          </button>
        </div>
      </section>
      </form>

      {sourceOrders.length ? (
        <section className={cardClass}>
          <div className="space-y-1">
            <h2 className={sectionHeadingClass}>{t("settings.sourcePriority.title")}</h2>
            <p className={hintClass}>{t("settings.dataProviders.automaticDescription")}</p>
          </div>
          <button
            type="button"
            onClick={() => setShowPriority((current) => !current)}
            aria-expanded={showPriority}
            className="mt-4 text-xs font-medium text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
          >
            {showPriority ? t("settings.dataProviders.hideOrder") : t("settings.dataProviders.showOrder")}
          </button>
          {showPriority ? (
            <div className="mt-4 grid gap-x-8 gap-y-3 sm:grid-cols-2">
              {priorityOrders.map((entry) => (
                <div key={entry.market} className="min-w-0 space-y-0.5">
                  <div className="text-xs text-muted-foreground">{marketLabel(t, entry.market)}</div>
                  <div className="text-sm leading-relaxed text-foreground">
                    {entry.sources.length
                      ? entry.sources.map((source) => providerById.get(source)?.label ?? source).join(" · ")
                      : t("settings.dataProviders.noEnabledProviders")}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
