import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, type HistoryJob, type HistoryPlan, type HistorySpec, type HistoryStorage, type ScanJob, type GatewayCapabilities } from "@/lib/api";
import {
  fieldClass,
  hintClass,
  labelClass,
  primaryButtonClass,
  secondaryButtonClass,
  sectionHeadingClass,
} from "@/components/settings/settingsUi";
import { marketLabel } from "@/components/settings/marketLabels";

const mib = (bytes: number) => (bytes / 1024 ** 2).toFixed(1);
const numberOrEmpty = (value: string): number | "" => {
  if (value === "") return "";
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : "";
};

export function HistoryStorageSettings() {
  const { t } = useTranslation();
  const [capabilities, setCapabilities] = useState<GatewayCapabilities | null>(null);
  const [source, setSource] = useState("auto");
  const [connectionError, setConnectionError] = useState("");
  const [storage, setStorage] = useState<HistoryStorage | null>(null);
  const [scans, setScans] = useState<ScanJob[]>([]);
  const [jobs, setJobs] = useState<HistoryJob[]>([]);
  const [quota, setQuota] = useState<number | "">(256);
  const [days, setDays] = useState<number | "">(30);
  const [loaded, setLoaded] = useState(false);
  const [codes, setCodes] = useState("601398.SH, 600519.SH");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [interval, setIntervalValue] = useState("5m");
  const [plan, setPlan] = useState<{ result: HistoryPlan; spec: HistorySpec } | null>(null);
  const [pendingJobId, setPendingJobId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const seededRef = useRef(false);
  const refresh = async () => {
    const [nextStorage, nextJobs, nextScans] = await Promise.all([api.historyStorage(), api.historyJobs(), api.dataScans()]);
    setStorage(nextStorage);
    setJobs(nextJobs);
    setScans(nextScans);
  };

  useEffect(() => {
    let alive = true;
    let described = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async (initial = false) => {
      try {
        if (document.hidden && !initial) return;
        const [nextStorage, nextJobs, nextScans] = await Promise.all([api.historyStorage(), api.historyJobs(), api.dataScans()]);
        if (!alive) return;
        setStorage(nextStorage);
        setJobs(nextJobs);
        setScans(nextScans);
        setConnectionError("");
        if (!seededRef.current) {
          seededRef.current = true;
          setQuota(nextStorage.quota_bytes / 1024 ** 2);
          setDays(nextStorage.retention_days);
          setLoaded(true);
        }
        if (!described) { const description = await api.dataCapabilities(); if (alive) { setCapabilities(description); described = true; } }
      } catch (e) { if (alive) setConnectionError(String(e)); }
      finally { if (alive) timer = setTimeout(() => void poll(), 5000); }
    };
    void poll(true);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);

  const act = async (operation: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await operation();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const saveStorage = async () => {
    if (!storage) return;
    const quotaBytes = quota === "" ? storage.quota_bytes : quota * 1024 ** 2;
    const retentionDays = days === "" ? storage.retention_days : days;
    await api.saveHistoryStorage(quotaBytes, retentionDays);
  };
  const downloadPlan = async () => {
    if (!plan) return;
    await act(async () => {
      let jobId = pendingJobId;
      if (!jobId) {
        const job = await api.createHistory(plan.spec);
        jobId = job.id;
        setPendingJobId(jobId);
      }
      await api.historyAction(jobId, "resume");
      setPendingJobId(null);
      setPlan(null);
    });
  };
  const states: Record<string, string> = {
    paused: t("history.paused"),
    waiting: t("history.queued"),
    queued: t("history.queued"),
    running: t("history.running"),
    complete: t("history.complete"),
    downloaded: t("history.downloaded"),
    failed: t("history.failed"),
    partial: t("history.scanPartial"),
    cancelled: t("history.scanCancelled"),
  };

  const change = (set: (value: string) => void, value: string) => { set(value); setPlan(null); setPendingJobId(null); };

  return (
    <section className="scroll-mt-4 space-y-6 rounded-xl border border-border bg-card p-5 sm:p-6" id="history-storage">
      <header className="space-y-1">
        <h2 className={sectionHeadingClass}>{t("history.title")}</h2>
        <p className={hintClass}>{t("history.description")}</p>
      </header>

      {connectionError ? <p role="alert" className="text-sm text-destructive">{connectionError}</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}

      <div className="space-y-4 rounded-xl border border-border bg-background/40 p-4">
        {storage ? (
          <div className="space-y-2">
            <p className="text-sm tabular-nums">
              {t("history.usage", {
                used: mib(storage.used_bytes),
                quota: mib(storage.quota_bytes),
                reserved: mib(storage.reserved_bytes),
              })}
            </p>
            <progress
              className="h-1.5 w-full accent-[#E50914]"
              max={storage.quota_bytes}
              value={storage.used_bytes + storage.reserved_bytes}
              aria-label={t("history.title")}
            />
          </div>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="grid gap-1.5">
            <span className={labelClass}>{t("history.quota")}</span>
            <input
              className={fieldClass}
              type="number"
              min="4"
              max="10240"
              value={quota}
              onChange={(event) => setQuota(numberOrEmpty(event.target.value))}
            />
          </label>
          <label className="grid gap-1.5">
            <span className={labelClass}>{t("history.retention")}</span>
            <input
              className={fieldClass}
              type="number"
              min="1"
              max="365"
              value={days}
              onChange={(event) => setDays(numberOrEmpty(event.target.value))}
            />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            className={secondaryButtonClass}
            disabled={busy || !loaded}
            onClick={() => void act(saveStorage)}
          >
            {t("history.save")}
          </button>
          <button className={secondaryButtonClass} disabled={busy} onClick={() => void act(api.pruneHistory)}>
            {t("history.clean")}
          </button>
        </div>
        <p className={hintClass}>{t("history.cleanup")}</p>
      </div>

      <div className="space-y-4 border-t border-border pt-6">
        <div className="space-y-1">
          <h3 className={sectionHeadingClass}>{t("history.downloadTitle")}</h3>
          <p className={hintClass}>{t("history.support")}</p>
        </div>

        {capabilities ? (
          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground transition-colors hover:text-foreground">
              {t("history.routesAvailable", {
                sources: capabilities.history_datasets.sources.length,
                markets: capabilities.history_datasets.markets.length,
              })}
            </summary>
            <p className="mt-2 text-muted-foreground">
              {capabilities.history_datasets.markets.map((market) => marketLabel(t, market)).join(" · ")}
            </p>
            <p className="mt-2 text-xs text-muted-foreground">{t("history.routeAvailability")}</p>
          </details>
        ) : null}

        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void act(async () => {
              const spec = {
                codes: codes.split(/[\s,]+/).filter(Boolean),
                start_date: start,
                end_date: end,
                interval,
                source,
              };
              setPendingJobId(null);
              setPlan({ spec, result: await api.planHistory(spec) });
            });
          }}
        >
          <label className="grid gap-1.5">
            <span className={labelClass}>{t("history.symbols")}</span>
            <input
              required
              className={fieldClass}
              value={codes}
              onChange={(event) => change(setCodes, event.target.value)}
            />
          </label>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,1.5fr)]">
            <label className="grid gap-1.5">
              <span className={labelClass}>{t("history.start")}</span>
              <input
                required
                type="date"
                className={fieldClass}
                value={start}
                onChange={(event) => change(setStart, event.target.value)}
              />
            </label>
            <label className="grid gap-1.5">
              <span className={labelClass}>{t("history.end")}</span>
              <input
                required
                type="date"
                className={fieldClass}
                value={end}
                onChange={(event) => change(setEnd, event.target.value)}
              />
            </label>
            <label className="grid gap-1.5">
              <span className={labelClass}>{t("history.interval")}</span>
              <select
                className={fieldClass}
                value={interval}
                onChange={(event) => change(setIntervalValue, event.target.value)}
              >
                {(capabilities?.history_datasets.intervals ?? ["1m", "5m", "15m", "30m", "1H", "4H", "1D", "1W", "1M"]).map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-1.5">
              <span className={labelClass}>{t("history.source")}</span>
              <select
                className={fieldClass}
                value={source}
                onChange={(event) => change(setSource, event.target.value)}
              >
                <option value="auto">{t("history.autoSource")}</option>
                {capabilities?.history_datasets.sources.map((row) => (
                  <option key={row.source} value={row.source}>
                    {row.source}{row.requires_auth ? ` · ${t("history.credentialsRequired")}` : ""}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button className={secondaryButtonClass} disabled={busy}>{t("history.estimate")}</button>
        </form>

        {plan ? (
          <div className="space-y-3 rounded-xl border border-border bg-background/40 p-4">
            <p className="text-sm">
              {t("history.plan", {
                chunks: plan.result.chunks,
                rows: plan.result.estimated_max_rows.toLocaleString(),
                size: mib(plan.result.estimated_uncompressed_bytes),
              })}
            </p>
            {Object.entries(plan.result.routes ?? {}).map(([symbol, route]) => (
              <p key={symbol} className="break-words text-xs">
                <span className="font-mono">{symbol}</span>
                {" · "}
                {marketLabel(t, route.market)}
                {": "}
                {route.candidates.join(" → ")}
              </p>
            ))}
            <p className={hintClass}>{t("history.coverageHint")}</p>
            <button
              className={primaryButtonClass}
              disabled={busy}
              onClick={() => void downloadPlan()}
            >
              {t("history.download")}
            </button>
          </div>
        ) : null}
      </div>

      <div className="space-y-3 border-t border-border pt-6">
        <h3 className={sectionHeadingClass}>{t("history.scanTitle")}</h3>
        <p className={hintClass}>{t("history.scanHint")}</p>
        <button
          className={secondaryButtonClass}
          disabled={busy || !start || !end || !codes.trim()}
          onClick={() => void act(() => api.createDataScan({
            codes: codes.split(/[\s,]+/).filter(Boolean),
            start_date: start,
            end_date: end,
            interval: "1D",
          }))}
        >
          {t("history.scanStart")}
        </button>
        {scans.length ? (
          <div className="space-y-2">
            {scans.map((scan) => (
              <div key={scan.id} className="flex flex-wrap items-center gap-3 text-sm">
                <p className="min-w-0 flex-1 tabular-nums">
                  {states[scan.state] ?? scan.state}
                  {" · "}
                  {t("history.scanProgress", {
                    completed: scan.completed,
                    total: scan.total,
                    failed: scan.failed,
                    retries: scan.retries,
                  })}
                </p>
                {["queued", "running"].includes(scan.state) ? (
                  <button className={secondaryButtonClass} disabled={busy} onClick={() => void act(() => api.cancelDataScan(scan.id))}>
                    {t("history.pause")}
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </div>

      {jobs.length ? (
        <div className="space-y-3 border-t border-border pt-6">
          <h3 className={sectionHeadingClass}>{t("history.jobsTitle")}</h3>
          <div className="divide-y divide-border rounded-xl border border-border">
            {jobs.map((job) => (
              <div key={job.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1 space-y-1 text-sm">
                  <div>
                    <span className="font-mono">{job.spec?.codes.join(", ") ?? job.id.slice(0, 8)}</span>
                    {" · "}
                    {job.retry_at
                      ? t("history.retrying", { seconds: Math.max(0, Math.ceil(job.retry_at - Date.now() / 1000)) })
                      : (states[job.state] ?? job.state)}
                    {job.pinned ? ` · ${t("history.pinned")}` : ""}
                  </div>
                  <p className="text-xs tabular-nums text-muted-foreground">
                    {job.spec?.start_date} → {job.spec?.end_date} · {job.spec?.interval} · {job.completed_chunks} / {job.total_chunks}
                    {job.sources?.length ? ` · ${job.sources.join(", ")}` : ""}
                  </p>
                  {job.state === "downloaded" ? (
                    <p className="text-xs text-muted-foreground">{t("history.coverageHint")}</p>
                  ) : null}
                  {job.error ? <p className="break-words text-destructive">{job.error}</p> : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    className={secondaryButtonClass}
                    disabled={busy}
                    onClick={() => void act(() => api.historyAction(
                      job.id,
                      (job.retry_at || ["running", "queued", "waiting"].includes(job.state)) ? "cancel" : "resume",
                    ))}
                  >
                    {(job.retry_at || ["running", "queued", "waiting"].includes(job.state))
                      ? t("history.pause")
                      : t("history.resume")}
                  </button>
                  <button
                    className={secondaryButtonClass}
                    disabled={busy}
                    onClick={() => void act(() => api.pinHistory(job.id, !job.pinned))}
                  >
                    {job.pinned ? t("history.unpin") : t("history.pin")}
                  </button>
                  <button
                    className={secondaryButtonClass}
                    disabled={busy || ["running", "queued", "waiting"].includes(job.state)}
                    onClick={() => void act(() => api.deleteHistory(job.id))}
                  >
                    {t("history.delete")}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
