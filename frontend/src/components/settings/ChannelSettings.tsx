import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronRight,
  Loader2,
  MessageSquareMore,
  Play,
  RefreshCw,
  Search,
  Square,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { ChannelConfigPanel } from "@/components/settings/ChannelConfigPanel";
import {
  api,
  type ChannelsConfigResponse,
  type ChannelRuntimeStatus,
} from "@/lib/api";

/**
 * IM channel card: runtime status table with Start/Stop/Refresh, and one
 * expandable configuration panel per channel (credentials, connection test,
 * non-destructive enable toggle) backed by GET /channels/config.
 */
export function ChannelSettings() {
  const { t } = useTranslation();
  const [channelStatus, setChannelStatus] = useState<ChannelRuntimeStatus | null>(null);
  const [channelsConfig, setChannelsConfig] = useState<ChannelsConfigResponse | null>(null);
  const [configFailed, setConfigFailed] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [channelRefreshing, setChannelRefreshing] = useState(false);
  const [channelAction, setChannelAction] = useState<"start" | "stop" | null>(null);
  const [query, setQuery] = useState("");
  const [onlyActive, setOnlyActive] = useState(false);

  useEffect(() => {
    let alive = true;

    Promise.allSettled([api.getChannelStatus(), api.getChannelsConfig()])
      .then(([statusResult, configResult]) => {
        if (!alive) return;
        if (statusResult.status === "fulfilled") {
          setChannelStatus(statusResult.value);
        } else {
          const message = statusResult.reason instanceof Error
            ? statusResult.reason.message
            : t("settings.unknownError", { defaultValue: "Unknown error" });
          toast.error(`${t("settings.channels.refreshFailed")}: ${message}`);
          setChannelStatus(null);
        }
        if (configResult.status === "fulfilled") {
          setChannelsConfig(configResult.value);
          setConfigFailed(false);
        } else {
          setChannelsConfig(null);
          setConfigFailed(true);
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [t]);

  const reloadConfig = useCallback(async () => {
    try {
      setChannelsConfig(await api.getChannelsConfig());
      setConfigFailed(false);
    } catch {
      setChannelsConfig(null);
      setConfigFailed(true);
    }
  }, []);

  /** Re-read runtime status + config after a panel save/toggle (hot-applied). */
  const refreshAfterChange = useCallback(async () => {
    const [statusResult, configResult] = await Promise.allSettled([
      api.getChannelStatus(),
      api.getChannelsConfig(),
    ]);
    if (statusResult.status === "fulfilled") setChannelStatus(statusResult.value);
    if (configResult.status === "fulfilled") {
      setChannelsConfig(configResult.value);
      setConfigFailed(false);
    } else {
      setConfigFailed(true);
    }
  }, []);

  const refreshChannelStatus = async () => {
    setChannelRefreshing(true);
    try {
      const [statusResult] = await Promise.allSettled([
        api.getChannelStatus(),
        reloadConfig(),
      ]);
      if (statusResult.status === "fulfilled") {
        setChannelStatus(statusResult.value);
      } else {
        throw statusResult.reason;
      }
    } catch (error) {
      toast.error(`${t("settings.channels.refreshFailed")}: ${error instanceof Error ? error.message : t("settings.unknownError", { defaultValue: "Unknown error" })}`);
    } finally {
      setChannelRefreshing(false);
    }
  };

  const setChannelsRunning = async (action: "start" | "stop") => {
    setChannelAction(action);
    try {
      const updated = action === "start" ? await api.startChannels() : await api.stopChannels();
      setChannelStatus(updated);
      toast.success(action === "start" ? t("settings.channels.started") : t("settings.channels.stoppedToast"));
    } catch (error) {
      toast.error(`${action === "start" ? t("settings.channels.startFailed") : t("settings.channels.stopFailed")}: ${error instanceof Error ? error.message : t("settings.unknownError", { defaultValue: "Unknown error" })}`);
    } finally {
      setChannelAction(null);
    }
  };

  const rows = useMemo(() => {
    const statusChannels = channelStatus?.channels ?? {};
    const configChannels = channelsConfig?.channels ?? {};
    const names = Array.from(new Set([
      ...Object.keys(statusChannels),
      ...Object.keys(configChannels),
    ])).sort((a, b) => a.localeCompare(b));
    return names.map((name) => ({
      name,
      status: statusChannels[name],
      entry: configChannels[name],
    }));
  }, [channelStatus, channelsConfig]);

  const visibleRows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return rows.filter(({ name, status: item, entry }) => {
      if (onlyActive) {
        const enabled = item?.enabled ?? Boolean(entry?.values.enabled);
        const loaded = item?.loaded ?? entry?.loaded ?? false;
        const running = item?.running ?? false;
        if (!(enabled || loaded || running)) return false;
      }
      if (!needle) return true;
      const haystack = [
        name,
        item?.display_name,
        entry?.display_name,
        item?.install_hint,
        item?.error,
        entry?.install_hint,
        entry?.error,
      ].filter(Boolean).join(" ").toLowerCase();
      return haystack.includes(needle);
    });
  }, [onlyActive, query, rows]);

  const statusChannels = Object.values(channelStatus?.channels ?? {});
  const channelEnabledCount = statusChannels.filter((item) => item.enabled).length;
  const channelLoadedCount = statusChannels.filter((item) => item.loaded).length;
  const channelUnavailableCount = statusChannels.filter((item) => item.available === false).length;
  const channelBusy = channelRefreshing || channelAction !== null;
  const writable = channelsConfig?.writable ?? false;

  const toggleExpanded = (name: string) => {
    setExpanded((current) => ({ ...current, [name]: !current[name] }));
  };

  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <div className="mb-5 flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <MessageSquareMore className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            <h2 className="text-base font-medium">{t("settings.channels.title")}</h2>
            {channelsConfig && !channelsConfig.writable ? (
              <span className="rounded-full bg-warning/10 px-2 py-0.5 text-xs text-warning-foreground">
                {t("settings.channels.config.notWritableChip")}
              </span>
            ) : null}
            {configFailed ? (
              <span className="rounded-full bg-warning/10 px-2 py-0.5 text-xs text-warning-foreground">
                {t("settings.channels.config.loadFailed")}
              </span>
            ) : null}
          </div>
          <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">{t("settings.channels.description")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void refreshChannelStatus()}
            disabled={channelBusy}
            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border px-3 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
          >
            {channelRefreshing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
            {t("settings.channels.refresh")}
          </button>
          <button
            type="button"
            onClick={() => void setChannelsRunning("start")}
            disabled={channelBusy || !channelStatus}
            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-[#c90812] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {channelAction === "start" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
            {t("settings.channels.start")}
          </button>
          <button
            type="button"
            onClick={() => void setChannelsRunning("stop")}
            disabled={channelBusy || !channelStatus}
            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border px-3 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
          >
            {channelAction === "stop" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Square className="h-4 w-4" aria-hidden="true" />}
            {t("settings.channels.stop")}
          </button>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t("settings.loading")}
        </div>
      ) : channelStatus ? (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-lg border border-border bg-background/40 px-4 py-3">
              <div className="text-xs text-muted-foreground">{t("settings.channels.runtime")}</div>
              <div className="mt-1 flex items-center gap-2 text-lg font-medium tabular-nums">
                <span className={cn("h-1.5 w-1.5 rounded-full", channelStatus.running ? "bg-success" : "bg-muted-foreground")} aria-hidden="true" />
                {channelStatus.running ? t("settings.channels.running") : t("settings.channels.stopped")}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-background/40 px-4 py-3">
              <div className="text-xs text-muted-foreground">{t("settings.channels.enabled")}</div>
              <div className="mt-1 text-lg font-medium tabular-nums">{channelEnabledCount}</div>
            </div>
            <div className="rounded-lg border border-border bg-background/40 px-4 py-3">
              <div className="text-xs text-muted-foreground">{t("settings.channels.loaded")}</div>
              <div className="mt-1 text-lg font-medium tabular-nums">{channelLoadedCount}</div>
            </div>
            <div className="rounded-lg border border-border bg-background/40 px-4 py-3">
              <div className="text-xs text-muted-foreground">{t("settings.channels.unavailable")}</div>
              <div className="mt-1 text-lg font-medium tabular-nums">{channelUnavailableCount}</div>
            </div>
          </div>

          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative w-full sm:max-w-xs">
              <Search className="pointer-events-none absolute start-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label={t("settings.channels.searchPlaceholder")}
                placeholder={t("settings.channels.searchPlaceholder")}
                className="h-9 w-full rounded-lg border border-border bg-background ps-9 pe-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-primary focus:ring-2 focus:ring-primary/15"
              />
            </div>
            <div className="flex items-center justify-between gap-3 sm:justify-end">
              <span className="text-xs tabular-nums text-muted-foreground">
                {t("settings.channels.visibleCount", { visible: visibleRows.length, total: rows.length })}
              </span>
              <button
                type="button"
                onClick={() => setOnlyActive((value) => !value)}
                aria-pressed={onlyActive}
                title={t("settings.channels.activeOnly")}
                className={cn(
                  "inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-xs transition-colors",
                  onlyActive
                    ? "border-primary/40 bg-primary/10 text-foreground"
                    : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <span className={cn("h-1.5 w-1.5 rounded-full", onlyActive ? "bg-primary" : "bg-muted-foreground")} aria-hidden="true" />
                {t("settings.channels.activeOnly")}
              </button>
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="border-b border-border bg-muted/30 text-xs text-muted-foreground">
                <tr>
                  <th className="px-4 py-2.5 text-start font-medium">{t("settings.channels.channel")}</th>
                  <th className="px-4 py-2.5 text-start font-medium">{t("settings.channels.state")}</th>
                  <th className="px-4 py-2.5 text-start font-medium">{t("settings.channels.recovery")}</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.length === 0 && (
                  <tr>
                    <td colSpan={3} className="px-4 py-10 text-center text-sm text-muted-foreground">
                      {t("settings.channels.noMatches")}
                    </td>
                  </tr>
                )}
                {visibleRows.map(({ name, status: item, entry }) => {
                  const displayName = item?.display_name || entry?.display_name || name;
                  const isExpanded = Boolean(expanded[name]);
                  const enabled = item?.enabled ?? Boolean(entry?.values.enabled);
                  const loaded = item?.loaded ?? entry?.loaded ?? false;
                  const running = item?.running ?? false;
                  const recovery =
                    item?.install_hint || item?.error
                    || entry?.install_hint || entry?.error
                    || t("settings.channels.noRecovery");
                  return (
                    <Fragment key={name}>
                      <tr className="border-t border-border transition-colors hover:bg-muted/20">
                        <td className="px-4 py-3 align-top">
                          <button
                            type="button"
                            onClick={() => toggleExpanded(name)}
                            aria-expanded={isExpanded}
                            aria-label={t("settings.channels.config.toggleConfig", { name: displayName })}
                            className="flex items-start gap-2 text-start"
                          >
                            <ChevronRight
                              className={`mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform ${isExpanded ? "rotate-90" : ""}`}
                              aria-hidden="true"
                            />
                            <span>
                              <span className="block font-medium">{displayName}</span>
                              <span className="block text-xs text-muted-foreground">{name}</span>
                            </span>
                          </button>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="flex flex-wrap gap-1.5">
                            <span className={`rounded-md border px-1.5 py-0.5 text-[11px] ${enabled ? "border-border bg-muted/50 text-foreground" : "border-transparent bg-muted/30 text-muted-foreground"}`}>
                              {enabled ? t("settings.channels.enabled") : t("settings.channels.disabled")}
                            </span>
                            <span className={`inline-flex items-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-[11px] ${loaded ? "text-success" : "text-muted-foreground"}`}>
                              <span className={`h-1.5 w-1.5 rounded-full ${loaded ? "bg-success" : "bg-muted-foreground/50"}`} aria-hidden="true" />
                              {loaded ? t("settings.channels.loaded") : t("settings.channels.notLoaded")}
                            </span>
                            <span className={`inline-flex items-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-[11px] ${running ? "text-success" : "text-muted-foreground"}`}>
                              <span className={`h-1.5 w-1.5 rounded-full ${running ? "bg-success" : "bg-muted-foreground/50"}`} aria-hidden="true" />
                              {running ? t("settings.channels.running") : t("settings.channels.stopped")}
                            </span>
                          </div>
                        </td>
                        <td className="max-w-md px-4 py-3 align-top text-xs leading-relaxed text-muted-foreground">
                          {recovery}
                        </td>
                      </tr>
                      {isExpanded ? (
                        <tr className="border-t border-border bg-muted/10">
                          <td colSpan={3} className="px-4 py-4">
                            {entry ? (
                              <ChannelConfigPanel
                                name={name}
                                entry={entry}
                                writable={writable}
                                configPath={channelsConfig?.config_path}
                                onChanged={refreshAfterChange}
                              />
                            ) : (
                              <p className="text-sm text-muted-foreground">
                                {t("settings.channels.config.loadFailed")}
                              </p>
                            )}
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <div className="rounded-md border bg-muted/20 px-4 py-6 text-center text-sm text-muted-foreground">
          {t("settings.channels.refreshFailed")}
        </div>
      )}
    </section>
  );
}
