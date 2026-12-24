import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BarChart3, ChartLine, ChartScatter, Grid3x3, ListOrdered } from "lucide-react";
import { CorrelationMatrix } from "@/components/charts/CorrelationMatrix";
import { CorrelationPairRanking } from "@/components/charts/CorrelationPairRanking";
import { RegimeTimeline } from "@/components/charts/RegimeTimeline";
import { api, type CorrelationAnalysisResponse } from "@/lib/api";
import { useAnalysisState } from "@/hooks/useAnalysisState";
import { shannon } from "@/lib/shannon";
import { ShannonPortfolio } from "@/components/charts/ShannonPortfolio";
import { cn } from "@/lib/utils";
import { DataProvenance } from "@/components/common/DataProvenance";
import { CorrelationPairDetail, FOCUS_RING } from "@/components/correlation/CorrelationPairDetail";
import { strongestPair } from "@/lib/correlation";

const WINDOWS = [30, 60, 90, 180, 365] as const;

const EMPTY_HIGHLIGHTS = [
  { key: "emptyHeatmap", icon: Grid3x3 },
  { key: "emptyRolling", icon: ChartLine },
  { key: "emptyScatter", icon: ChartScatter },
  { key: "emptyRanked", icon: ListOrdered },
] as const;

export function Correlation() {
  const { t } = useTranslation();
  const [tab, setTab] = useState("correlation");
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let controller: AbortController;
    function refresh() {
      controller?.abort();
      const signal = (controller = new AbortController()).signal;
      shannon.status(signal).then(status => update(status.configured)).catch(() => update(false));
      function update(enabled: boolean) {
        if (signal.aborted) return;
        setAvailable(enabled);
        if (!enabled) setTab("correlation");
      }
    }
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refresh);
    };
  }, []);
  return <>
    {available && <div className="mx-auto flex w-full max-w-[1500px] gap-2 px-4 pt-5 sm:px-6 lg:px-8" role="tablist" aria-label={t("correlation.title")}>
      {[["correlation", t("correlation.title")], ["shannon", t("gildata.shannon")]].map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)} className={cn("rounded-lg border px-4 py-2 text-sm transition-colors", FOCUS_RING, tab === key ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted")}>{label}</button>)}
    </div>}
    <div hidden={tab !== "correlation"}><CorrelationAnalysis /></div>
    {tab === "shannon" && <div className="mx-auto max-w-[1500px] p-4 sm:p-6"><ShannonPortfolio /></div>}
  </>;
}

function CorrelationAnalysis() {
  const { t } = useTranslation();
  const [draft, setDraft] = useAnalysisState("correlation", {
    codes: "000001.SZ,600519.SH,000858.SZ,601318.SH", days: 90,
    method: "pearson" as "pearson" | "spearman", showRegime: false,
    result: null as CorrelationAnalysisResponse | null, resultQuery: "", computedAt: "",
  });
  const { codes, days, method, showRegime, result, resultQuery, computedAt } = draft;
  const setCodes = (codes: string) => setDraft((d) => ({ ...d, codes }));
  const setDays = (days: number) => setDraft((d) => ({ ...d, days }));
  const setMethod = (method: "pearson" | "spearman") => setDraft((d) => ({ ...d, method }));
  const setShowRegime = (showRegime: boolean) => setDraft((d) => ({ ...d, showRegime }));
  // Kept out of the persisted draft: a new non-null field would make
  // useAnalysisState reject drafts saved before this release.
  const [rollingWindow, setRollingWindow] = useState(20);
  const [pair, setPair] = useState<[string, string] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const labels = result?.correlation?.labels ?? [];
  const matrix = result?.correlation?.matrix ?? [];
  const resultMethod = result?.correlation?.method ?? method;
  const resultWindow = result?.correlation?.window ?? days;
  const dates = result?.correlation?.dates ?? [];
  const returns = result?.correlation?.returns ?? null;
  const regime = result?.regime ?? null;
  const requestGeneration = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const parsedCodes = codes.split(/[,;\s，；]+/).map((code) => code.trim().toUpperCase()).filter(Boolean);
  const uniqueCodes = new Set(parsedCodes.map((code) => code.replace(/\.US$/, "")));
  const inputValid = parsedCodes.length >= 2 && parsedCodes.length <= 20 && uniqueCodes.size === parsedCodes.length;
  const query = JSON.stringify({ codes: parsedCodes.join(","), days, method, showRegime });
  const fresh = resultQuery === query;
  useEffect(() => () => { requestGeneration.current += 1; controller.current?.abort(); }, []);

  const invalidateResult = () => {
    requestGeneration.current += 1;
    controller.current?.abort();
    setError(null);
    setLoading(false);
  };

  const compute = async () => {
    if (!inputValid) return;
    controller.current?.abort();
    const pending = new AbortController();
    controller.current = pending;
    const generation = ++requestGeneration.current;
    setError(null);
    setLoading(true);
    try {
      const response = await api.getCorrelationAnalysis(parsedCodes.join(","), days, method, showRegime, pending.signal);
      if (requestGeneration.current === generation) {
        setDraft((d) => ({ ...d, result: response, resultQuery: query, computedAt: new Date().toISOString() }));
      }
    } catch (e) {
      if (!pending.signal.aborted && requestGeneration.current === generation) {
        setError(e instanceof Error ? e.message : t("correlation.failedToCompute"));
      }
    } finally {
      if (requestGeneration.current === generation) setLoading(false);
    }
  };

  const fallbackPair = useMemo(() => strongestPair(labels, matrix), [labels, matrix]);
  const activePair = useMemo<[string, string] | null>(() => {
    if (pair && pair[0] !== pair[1] && labels.includes(pair[0]) && labels.includes(pair[1])) return pair;
    return fallbackPair;
  }, [pair, labels, fallbackPair]);
  const selectPair = useCallback((a: string, b: string) => {
    setPair([a, b]);
  }, []);

  const pairI = activePair ? labels.indexOf(activePair[0]) : -1;
  const pairJ = activePair ? labels.indexOf(activePair[1]) : -1;
  const pairR = pairI >= 0 && pairJ >= 0 ? (matrix[pairI]?.[pairJ] ?? null) : null;
  const seriesA = activePair && returns ? returns[activePair[0]] ?? null : null;
  const seriesB = activePair && returns ? returns[activePair[1]] ?? null : null;
  const observations = dates.length || result?.coverage.observations || 0;
  const matrixHeight = Math.max(360, Math.min(820, labels.length * 42 + 140));

  const changePairAsset = (slot: 0 | 1, value: string) => {
    if (!activePair) return;
    if (slot === 0) selectPair(value, value === activePair[1] ? activePair[0] : activePair[1]);
    else selectPair(value === activePair[0] ? activePair[1] : activePair[0], value);
  };

  const segmentClass = (active: boolean) => cn(
    "h-9 rounded-md border px-3 text-sm transition-colors",
    FOCUS_RING,
    active
      ? "border-primary bg-primary font-medium text-primary-foreground"
      : "border-border bg-background text-muted-foreground hover:border-primary/60 hover:text-foreground",
  );

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-primary">
          <BarChart3 className="h-5 w-5" aria-hidden />
        </div>
        <div>
          <h2 className="text-lg font-semibold tracking-tight">{t("correlation.title")}</h2>
          <p className="mt-0.5 max-w-2xl text-[13px] text-muted-foreground">{t("correlation.subtitle")}</p>
        </div>
      </div>

      {/* Controls */}
      <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4 sm:p-5">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="correlation-codes" className="text-sm font-medium">{t("correlation.assetCodes")}</label>
          <input
            id="correlation-codes"
            type="text"
            value={codes}
            onChange={(e) => {
              invalidateResult();
              setCodes(e.target.value);
            }}
            placeholder="000001.SZ,600519.SH,000858.SZ"
            className={cn(
              "w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm text-foreground placeholder:text-muted-foreground/60",
              FOCUS_RING,
            )}
          />
          <p className="text-xs text-muted-foreground">
            {t("correlation.assetCodesHint")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-4">
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">{t("analysis.windowObservations")}</span>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("analysis.windowObservations")}>
              {WINDOWS.map((w) => (
                <button
                  key={w}
                  type="button"
                  aria-pressed={days === w}
                  onClick={() => {
                    invalidateResult();
                    setDays(w);
                  }}
                  className={segmentClass(days === w)}
                >
                  {w} obs
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">{t("correlation.method")}</span>
            <div className="flex gap-1.5" role="group" aria-label={t("correlation.method")}>
              {(["pearson", "spearman"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={method === m}
                  onClick={() => {
                    invalidateResult();
                    setMethod(m);
                  }}
                  className={cn(segmentClass(method === m), "capitalize")}
                >
                  {t(`correlation.method_${m}`)}
                </button>
              ))}
            </div>
          </div>

          <label className="flex h-9 cursor-pointer items-center gap-2 self-end text-sm font-medium">
            <input
              type="checkbox"
              checked={showRegime}
              onChange={(e) => {
                invalidateResult();
                setShowRegime(e.target.checked);
              }}
              className={cn("h-4 w-4 accent-[#38BDF8]", FOCUS_RING)}
            />
            {t("correlation.regimeTimeline")}
          </label>

          <button
            type="button"
            onClick={compute}
            disabled={loading || !inputValid}
            className={cn(
              "inline-flex h-9 items-center self-end rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50 sm:ml-auto",
              FOCUS_RING,
            )}
          >
            {loading ? t("correlation.loading") : t("correlation.compute")}
          </button>
        </div>

        {showRegime && (
          <p className="text-xs text-muted-foreground">
            {t("correlation.regimeTimelineHint")}
          </p>
        )}
        {!inputValid && <p role="alert" className="text-sm text-warning">{t("analysis.assetsValidation")}</p>}
      </section>

      {/* Error */}
      {error && (
        <div role="alert" className="rounded-lg border border-danger/30 bg-danger/5 p-3 text-sm text-danger">
          {error}
        </div>
      )}

      {/* Result meta */}
      {result && <div className="space-y-1.5 rounded-xl border border-border bg-card px-4 py-3 text-sm" role="status">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", fresh ? "text-success" : "text-warning")}>
            <span className={cn("h-1.5 w-1.5 rounded-full", fresh ? "bg-success" : "bg-warning")} aria-hidden />
            {fresh ? t("analysis.updated") : t("analysis.previousResult")}
          </span>
          <span className="text-xs text-muted-foreground">· {t("analysis.lastComputed", { time: new Date(computedAt).toLocaleTimeString() })}</span>
        </div>
        <p className="text-muted-foreground">{t("analysis.coverage", { count: result.coverage.observations, start: result.coverage.first_date ?? "–", end: result.coverage.last_date ?? "–" })}</p>
        <DataProvenance source="Market data gateway" asOf={computedAt} />
        <p className="text-xs">{t("analysis.usedAssets", { assets: labels.join(", ") || "–" })}</p>
        {result.coverage.missing.length > 0 && <p className="text-warning">{t("analysis.missingAssets", { assets: result.coverage.missing.join(", ") })}</p>}
        {result.coverage.missing.map((code) => <p key={code} className="text-xs text-muted-foreground">{code}: {result.coverage.diagnostics[code]?.attempts.map((a) => `${a.source}: ${t(`analysis.${a.reason}` as never)}`).join("; ")}</p>)}
        {Object.entries(result.errors).map(([section, message]) => <p role="alert" key={section} className="text-danger">{t(section === "regime" ? "correlation.regimeTimeline" : "correlation.title")}: {message}</p>)}
        {showRegime && regime && <p className="text-xs text-muted-foreground">{t("analysis.regimeMethod")}</p>}
      </div>}

      {/* Regime timeline (above the matrix when enabled) */}
      {showRegime && regime && (
        <section className="rounded-xl border border-border bg-card p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{t("correlation.regimeTimeline")}</h3>
            <p className="text-xs text-muted-foreground">{t("correlation.regimeTimelineHint")}</p>
          </div>
          <div className="mt-3"><RegimeTimeline data={regime} height={260} /></div>
        </section>
      )}

      {/* Empty state */}
      {!result && (
        <section className="rounded-xl border border-dashed border-border bg-card/60 p-6 sm:p-8">
          <h3 className="text-base font-medium">{t("correlation.emptyTitle")}</h3>
          <p className="mt-1.5 max-w-2xl text-sm text-muted-foreground">{t("correlation.emptyBody")}</p>
          <ul className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {EMPTY_HIGHLIGHTS.map(({ key, icon: Icon }) => (
              <li key={key} className="flex items-center gap-2.5 rounded-lg border border-border/70 bg-background/40 px-3 py-2.5 text-xs text-muted-foreground">
                <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                {t(`correlation.${key}`)}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Results workspace */}
      {result && labels.length > 0 && (
        <div className="flex flex-col gap-5">
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
            <section className="min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold">{t("correlation.heatmapTitle")}</h3>
                  <p className="mt-0.5 max-w-xl text-xs text-muted-foreground">{t("correlation.heatmapHint")}</p>
                </div>
                <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                  {t(`correlation.method_${resultMethod}` as never)} · {resultWindow} obs
                </span>
              </div>
              <div className="mt-3">
                <CorrelationMatrix
                  labels={labels}
                  matrix={matrix}
                  height={matrixHeight}
                  selectedPair={activePair}
                  onSelectPair={selectPair}
                />
              </div>
            </section>

            <section className="min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5">
              <h3 className="text-sm font-semibold">{t("correlation.rankedTitle")}</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">{t("correlation.rankedHint")}</p>
              <div className="mt-3">
                <CorrelationPairRanking
                  labels={labels}
                  matrix={matrix}
                  selectedPair={activePair}
                  onSelectPair={selectPair}
                />
              </div>
            </section>
          </div>

          {labels.length >= 2 && activePair && (
            <CorrelationPairDetail
              labels={labels}
              activePair={activePair}
              pairR={pairR}
              dates={dates}
              seriesA={seriesA}
              seriesB={seriesB}
              observations={observations}
              rollingWindow={rollingWindow}
              onRollingWindowChange={setRollingWindow}
              onChangePairAsset={changePairAsset}
            />
          )}
        </div>
      )}
    </div>
  );
}
