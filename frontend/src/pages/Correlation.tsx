import i18n from '@/i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, ChartLine, ChartScatter, Grid3x3, ListOrdered } from "lucide-react";
import { CorrelationMatrix } from "@/components/charts/CorrelationMatrix";
import { CorrelationPairRanking } from "@/components/charts/CorrelationPairRanking";
import { RegimeTimeline } from "@/components/charts/RegimeTimeline";
import { ReturnScatterChart } from "@/components/charts/ReturnScatterChart";
import { RollingCorrelationChart } from "@/components/charts/RollingCorrelationChart";
import { api, type CorrelationAnalysisResponse } from "@/lib/api";
import { useAnalysisState } from "@/hooks/useAnalysisState";
import { shannon } from "@/lib/shannon";
import { ShannonPortfolio } from "@/components/charts/ShannonPortfolio";
import { cn } from "@/lib/utils";
import { DataProvenance } from "@/components/common/DataProvenance";
import {
  CORR_NEGATIVE,
  CORR_POSITIVE,
  formatCorrelation,
  linearFit,
  pearson,
  rollingCorrelation,
  strongestPair,
} from "@/lib/correlation";

const WINDOWS = [30, 60, 90, 180, 365] as const;
const ROLLING_WINDOWS = [10, 20, 30, 60] as const;

const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

const EMPTY_HIGHLIGHTS = [
  { key: "emptyHeatmap", icon: Grid3x3 },
  { key: "emptyRolling", icon: ChartLine },
  { key: "emptyScatter", icon: ChartScatter },
  { key: "emptyRanked", icon: ListOrdered },
] as const;

export function Correlation() {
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
    {available && <div className="mx-auto flex w-full max-w-[1500px] gap-2 px-4 pt-5 sm:px-6 lg:px-8" role="tablist" aria-label={i18n.t("correlation.title")}>
      {[["correlation", i18n.t("correlation.title")], ["shannon", i18n.t("gildata.shannon")]].map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)} className={cn("rounded-lg border px-4 py-2 text-sm transition-colors", FOCUS_RING, tab === key ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted")}>{label}</button>)}
    </div>}
    <div hidden={tab !== "correlation"}><CorrelationAnalysis /></div>
    {tab === "shannon" && <div className="mx-auto max-w-[1500px] p-4 sm:p-6"><ShannonPortfolio /></div>}
  </>;
}

function CorrelationAnalysis() {
  const [draft, setDraft] = useAnalysisState("correlation", {
    codes: "000001.SZ,600519.SH,000858.SZ,601318.SH", days: 90,
    method: "pearson" as "pearson" | "spearman", showRegime: false,
    result: null as CorrelationAnalysisResponse | null, resultQuery: "", computedAt: "",
    pair: null as [string, string] | null,
  });
  const { codes, days, method, showRegime, result, resultQuery, computedAt, pair } = draft;
  const setCodes = (codes: string) => setDraft((d) => ({ ...d, codes }));
  const setDays = (days: number) => setDraft((d) => ({ ...d, days }));
  const setMethod = (method: "pearson" | "spearman") => setDraft((d) => ({ ...d, method }));
  const setShowRegime = (showRegime: boolean) => setDraft((d) => ({ ...d, showRegime }));
  // Kept out of the persisted draft: a new non-null field would make
  // useAnalysisState reject drafts saved before this release.
  const [rollingWindow, setRollingWindow] = useState(20);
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
        setError(e instanceof Error ? e.message : i18n.t("correlation.failedToCompute"));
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
    setDraft((d) => ({ ...d, pair: [a, b] }));
  }, [setDraft]);

  const pairI = activePair ? labels.indexOf(activePair[0]) : -1;
  const pairJ = activePair ? labels.indexOf(activePair[1]) : -1;
  const pairR = pairI >= 0 && pairJ >= 0 ? (matrix[pairI]?.[pairJ] ?? null) : null;
  const seriesA = activePair && returns ? returns[activePair[0]] ?? null : null;
  const seriesB = activePair && returns ? returns[activePair[1]] ?? null : null;
  const hasSeries = Boolean(
    activePair && seriesA && seriesB && dates.length > 0
    && seriesA.length === dates.length && seriesB.length === dates.length,
  );
  const observations = dates.length || result?.coverage.observations || 0;
  const effectiveRollingWindow = (ROLLING_WINDOWS as readonly number[]).includes(rollingWindow) ? rollingWindow : 20;
  const rollingValues = useMemo(() => {
    if (!hasSeries || !seriesA || !seriesB) return [];
    return rollingCorrelation(seriesA, seriesB, effectiveRollingWindow);
  }, [hasSeries, seriesA, seriesB, effectiveRollingWindow]);
  const rollingReady = hasSeries && observations >= effectiveRollingWindow;
  // The rolling series is Pearson, so its full-window reference must be
  // Pearson too — the matrix cell may be Spearman.
  const windowPearson = useMemo(() => {
    if (!hasSeries || !seriesA || !seriesB) return null;
    return pearson(seriesA, seriesB);
  }, [hasSeries, seriesA, seriesB]);
  const scatterPoints = useMemo(() => {
    if (!hasSeries || !seriesA || !seriesB) return [];
    const points: { date: string; x: number; y: number }[] = [];
    for (let i = 0; i < dates.length; i++) {
      const x = seriesA[i];
      const y = seriesB[i];
      if (Number.isFinite(x) && Number.isFinite(y)) points.push({ date: dates[i], x, y });
    }
    return points;
  }, [hasSeries, seriesA, seriesB, dates]);
  const fit = useMemo(
    () => linearFit(scatterPoints.map((p) => p.x), scatterPoints.map((p) => p.y)),
    [scatterPoints],
  );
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
          <h2 className="text-lg font-semibold tracking-tight">{i18n.t("correlation.title")}</h2>
          <p className="mt-0.5 max-w-2xl text-[13px] text-muted-foreground">{i18n.t("correlation.subtitle")}</p>
        </div>
      </div>

      {/* Controls */}
      <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4 sm:p-5">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="correlation-codes" className="text-sm font-medium">{i18n.t("correlation.assetCodes")}</label>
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
            {i18n.t("correlation.assetCodesHint")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-4">
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">{i18n.t("analysis.windowObservations")}</span>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={i18n.t("analysis.windowObservations")}>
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
            <span className="text-sm font-medium">{i18n.t("correlation.method")}</span>
            <div className="flex gap-1.5" role="group" aria-label={i18n.t("correlation.method")}>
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
                  {i18n.t(`correlation.method_${m}`)}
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
            {i18n.t("correlation.regimeTimeline")}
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
            {loading ? i18n.t("correlation.loading") : i18n.t("correlation.compute")}
          </button>
        </div>

        {showRegime && (
          <p className="text-xs text-muted-foreground">
            {i18n.t("correlation.regimeTimelineHint")}
          </p>
        )}
        {!inputValid && <p role="alert" className="text-sm text-warning">{i18n.t("analysis.assetsValidation")}</p>}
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
            {fresh ? i18n.t("analysis.updated") : i18n.t("analysis.previousResult")}
          </span>
          <span className="text-xs text-muted-foreground">· {i18n.t("analysis.lastComputed", { time: new Date(computedAt).toLocaleTimeString() })}</span>
        </div>
        <p className="text-muted-foreground">{i18n.t("analysis.coverage", { count: result.coverage.observations, start: result.coverage.first_date ?? "–", end: result.coverage.last_date ?? "–" })}</p>
        <DataProvenance source="Market data gateway" asOf={computedAt} />
        <p className="text-xs">{i18n.t("analysis.usedAssets", { assets: labels.join(", ") || "–" })}</p>
        {result.coverage.missing.length > 0 && <p className="text-warning">{i18n.t("analysis.missingAssets", { assets: result.coverage.missing.join(", ") })}</p>}
        {result.coverage.missing.map((code) => <p key={code} className="text-xs text-muted-foreground">{code}: {result.coverage.diagnostics[code]?.attempts.map((a) => `${a.source}: ${i18n.t(`analysis.${a.reason}`)}`).join("; ")}</p>)}
        {Object.entries(result.errors).map(([section, message]) => <p role="alert" key={section} className="text-danger">{i18n.t(section === "regime" ? "correlation.regimeTimeline" : "correlation.title")}: {message}</p>)}
        {showRegime && regime && <p className="text-xs text-muted-foreground">{i18n.t("analysis.regimeMethod")}</p>}
      </div>}

      {/* Regime timeline (above the matrix when enabled) */}
      {showRegime && regime && (
        <section className="rounded-xl border border-border bg-card p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{i18n.t("correlation.regimeTimeline")}</h3>
            <p className="text-xs text-muted-foreground">{i18n.t("correlation.regimeTimelineHint")}</p>
          </div>
          <div className="mt-3"><RegimeTimeline data={regime} height={260} /></div>
        </section>
      )}

      {/* Empty state */}
      {!result && (
        <section className="rounded-xl border border-dashed border-border bg-card/60 p-6 sm:p-8">
          <h3 className="text-base font-medium">{i18n.t("correlation.emptyTitle")}</h3>
          <p className="mt-1.5 max-w-2xl text-sm text-muted-foreground">{i18n.t("correlation.emptyBody")}</p>
          <ul className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {EMPTY_HIGHLIGHTS.map(({ key, icon: Icon }) => (
              <li key={key} className="flex items-center gap-2.5 rounded-lg border border-border/70 bg-background/40 px-3 py-2.5 text-xs text-muted-foreground">
                <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                {i18n.t(`correlation.${key}`)}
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
                  <h3 className="text-sm font-semibold">{i18n.t("correlation.heatmapTitle")}</h3>
                  <p className="mt-0.5 max-w-xl text-xs text-muted-foreground">{i18n.t("correlation.heatmapHint")}</p>
                </div>
                <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                  {i18n.t(`correlation.method_${resultMethod}`)} · {resultWindow} obs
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
              <h3 className="text-sm font-semibold">{i18n.t("correlation.rankedTitle")}</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">{i18n.t("correlation.rankedHint")}</p>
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
            <section className="rounded-xl border border-border bg-card p-4 sm:p-5">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold">{i18n.t("correlation.pairDetailTitle")}</h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">{i18n.t("correlation.pairHint")}</p>
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                    {i18n.t("correlation.pairAssetA")}
                    <select
                      value={activePair[0]}
                      onChange={(e) => changePairAsset(0, e.target.value)}
                      className={cn("h-9 rounded-md border border-border bg-background px-2.5 font-mono text-xs text-foreground", FOCUS_RING)}
                    >
                      {labels.map((label) => <option key={label} value={label}>{label}</option>)}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                    {i18n.t("correlation.pairAssetB")}
                    <select
                      value={activePair[1]}
                      onChange={(e) => changePairAsset(1, e.target.value)}
                      className={cn("h-9 rounded-md border border-border bg-background px-2.5 font-mono text-xs text-foreground", FOCUS_RING)}
                    >
                      {labels.map((label) => <option key={label} value={label}>{label}</option>)}
                    </select>
                  </label>
                  <div className="flex h-9 items-center gap-2 rounded-md border border-border bg-background px-3">
                    <span className="text-[11px] text-muted-foreground">{i18n.t("correlation.pairCorrelation")}</span>
                    <span
                      className="font-mono text-sm tabular-nums"
                      style={{ color: pairR === null ? undefined : pairR >= 0 ? CORR_POSITIVE : CORR_NEGATIVE }}
                    >
                      {formatCorrelation(pairR, 3, true)}
                    </span>
                  </div>
                </div>
              </div>

              {pairR === null ? (
                <p className="mt-4 rounded-lg border border-border/70 bg-background/40 p-4 text-sm text-muted-foreground">
                  {i18n.t("correlation.pairUndefined")}
                </p>
              ) : !hasSeries ? (
                <p className="mt-4 rounded-lg border border-border/70 bg-background/40 p-4 text-sm text-muted-foreground">
                  {i18n.t("correlation.returnsUnavailable")}
                </p>
              ) : (
                <div className="mt-4 grid gap-4 lg:grid-cols-2">
                  <div className="min-w-0 rounded-lg border border-border/70 bg-background/40 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h4 className="text-sm font-medium">{i18n.t("correlation.rollingTitle")}</h4>
                        <p className="mt-0.5 text-xs text-muted-foreground">{i18n.t("correlation.rollingHint")}</p>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <span className="text-[11px] text-muted-foreground">{i18n.t("correlation.rollingWindow")}</span>
                        <div className="flex gap-1" role="group" aria-label={i18n.t("correlation.rollingWindow")}>
                          {ROLLING_WINDOWS.map((w) => (
                            <button
                              key={w}
                              type="button"
                              aria-pressed={effectiveRollingWindow === w}
                              disabled={observations > 0 && w > observations}
                              onClick={() => setRollingWindow(w)}
                              className={cn(
                                "h-7 rounded border px-2 font-mono text-[11px] tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                                FOCUS_RING,
                                effectiveRollingWindow === w
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-border bg-background text-muted-foreground hover:border-primary/60 hover:text-foreground",
                              )}
                            >
                              {i18n.t("correlation.rollingBars", { window: w })}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                    {rollingReady ? (
                      <div className="mt-3">
                        <RollingCorrelationChart
                          dates={dates}
                          values={rollingValues}
                          window={effectiveRollingWindow}
                          staticCorrelation={windowPearson}
                          labelA={activePair[0]}
                          labelB={activePair[1]}
                          height={260}
                        />
                      </div>
                    ) : (
                      <p className="mt-3 rounded-md border border-border/70 bg-card p-3 text-xs text-muted-foreground">
                        {i18n.t("correlation.rollingInsufficient", { window: effectiveRollingWindow })}
                      </p>
                    )}
                  </div>

                  <div className="min-w-0 rounded-lg border border-border/70 bg-background/40 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h4 className="text-sm font-medium">{i18n.t("correlation.scatterTitle")}</h4>
                        <p className="mt-0.5 text-xs text-muted-foreground">{i18n.t("correlation.scatterHint")}</p>
                      </div>
                      <dl className="flex items-end gap-4 text-right">
                        <div>
                          <dt className="text-[11px] text-muted-foreground">{i18n.t("correlation.scatterR2")}</dt>
                          <dd className="font-mono text-sm tabular-nums text-foreground">{fit ? fit.r2.toFixed(3) : "—"}</dd>
                        </div>
                        <div>
                          <dt className="text-[11px] text-muted-foreground">{i18n.t("correlation.scatterSlope")}</dt>
                          <dd className="font-mono text-sm tabular-nums text-foreground">{fit ? fit.slope.toFixed(2) : "—"}</dd>
                        </div>
                        <div>
                          <dt className="text-[11px] text-muted-foreground">{i18n.t("correlation.scatterObservations")}</dt>
                          <dd className="font-mono text-sm tabular-nums text-foreground">{scatterPoints.length}</dd>
                        </div>
                      </dl>
                    </div>
                    {fit ? (
                      <div className="mt-3">
                        <ReturnScatterChart
                          points={scatterPoints}
                          fit={fit}
                          labelA={activePair[0]}
                          labelB={activePair[1]}
                          height={260}
                        />
                      </div>
                    ) : (
                      <p className="mt-3 rounded-md border border-border/70 bg-card p-3 text-xs text-muted-foreground">
                        {i18n.t("correlation.scatterInsufficient")}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
