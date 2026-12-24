import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ReturnScatterChart } from "@/components/charts/ReturnScatterChart";
import { RollingCorrelationChart } from "@/components/charts/RollingCorrelationChart";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  CORR_NEGATIVE,
  CORR_POSITIVE,
  linearFit,
  rollingCorrelation,
} from "@/lib/correlation";

export const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

const ROLLING_WINDOWS = [10, 20, 30, 60] as const;

interface Props {
  labels: string[];
  activePair: [string, string];
  pairR: number | null;
  dates: string[];
  seriesA: number[] | null;
  seriesB: number[] | null;
  observations: number;
  rollingWindow: number;
  onRollingWindowChange: (window: number) => void;
  onChangePairAsset: (slot: 0 | 1, value: string) => void;
}

export function CorrelationPairDetail({
  labels,
  activePair,
  pairR,
  dates,
  seriesA,
  seriesB,
  observations,
  rollingWindow,
  onRollingWindowChange,
  onChangePairAsset,
}: Props) {
  const { t } = useTranslation();
  const hasSeries = Boolean(
    seriesA && seriesB && dates.length > 0
    && seriesA.length === dates.length && seriesB.length === dates.length,
  );
  const effectiveRollingWindow = (ROLLING_WINDOWS as readonly number[]).includes(rollingWindow) ? rollingWindow : 20;
  const rollingValues = useMemo(() => {
    if (!hasSeries || !seriesA || !seriesB) return [];
    return rollingCorrelation(seriesA, seriesB, effectiveRollingWindow);
  }, [hasSeries, seriesA, seriesB, effectiveRollingWindow]);
  const rollingReady = hasSeries && observations >= effectiveRollingWindow;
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

  return (
    <section className="rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">{t("correlation.pairDetailTitle")}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("correlation.pairHint")}</p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
            {t("correlation.pairAssetA")}
            <select
              value={activePair[0]}
              onChange={(e) => onChangePairAsset(0, e.target.value)}
              className={cn("h-9 rounded-md border border-border bg-background px-2.5 font-mono text-xs text-foreground", FOCUS_RING)}
            >
              {labels.map((label) => <option key={label} value={label}>{label}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
            {t("correlation.pairAssetB")}
            <select
              value={activePair[1]}
              onChange={(e) => onChangePairAsset(1, e.target.value)}
              className={cn("h-9 rounded-md border border-border bg-background px-2.5 font-mono text-xs text-foreground", FOCUS_RING)}
            >
              {labels.map((label) => <option key={label} value={label}>{label}</option>)}
            </select>
          </label>
          <div className="flex h-9 items-center gap-2 rounded-md border border-border bg-background px-3">
            <span className="text-[11px] text-muted-foreground">{t("correlation.pairCorrelation")}</span>
            <span
              className="font-mono text-sm tabular-nums"
              style={{ color: pairR === null ? undefined : pairR >= 0 ? CORR_POSITIVE : CORR_NEGATIVE }}
            >
              {formatNumber(pairR, { digits: 3, signed: true })}
            </span>
          </div>
        </div>
      </div>

      {pairR === null ? (
        <p className="mt-4 rounded-lg border border-border/70 bg-background/40 p-4 text-sm text-muted-foreground">
          {t("correlation.pairUndefined")}
        </p>
      ) : !hasSeries ? (
        <p className="mt-4 rounded-lg border border-border/70 bg-background/40 p-4 text-sm text-muted-foreground">
          {t("correlation.returnsUnavailable")}
        </p>
      ) : (
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <div className="min-w-0 rounded-lg border border-border/70 bg-background/40 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h4 className="text-sm font-medium">{t("correlation.rollingTitle")}</h4>
                <p className="mt-0.5 text-xs text-muted-foreground">{t("correlation.rollingHint")}</p>
              </div>
              <div className="flex flex-col items-end gap-1">
                <span className="text-[11px] text-muted-foreground">{t("correlation.rollingWindow")}</span>
                <div className="flex gap-1" role="group" aria-label={t("correlation.rollingWindow")}>
                  {ROLLING_WINDOWS.map((w) => (
                    <button
                      key={w}
                      type="button"
                      aria-pressed={effectiveRollingWindow === w}
                      disabled={observations > 0 && w > observations}
                      onClick={() => onRollingWindowChange(w)}
                      className={cn(
                        "h-7 rounded border px-2 font-mono text-[11px] tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                        FOCUS_RING,
                        effectiveRollingWindow === w
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-background text-muted-foreground hover:border-primary/60 hover:text-foreground",
                      )}
                    >
                      {t("correlation.rollingBars", { window: w })}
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
                  staticCorrelation={fit?.r ?? null}
                  labelA={activePair[0]}
                  labelB={activePair[1]}
                  height={260}
                />
              </div>
            ) : (
              <p className="mt-3 rounded-md border border-border/70 bg-card p-3 text-xs text-muted-foreground">
                {t("correlation.rollingInsufficient", { window: effectiveRollingWindow })}
              </p>
            )}
          </div>

          <div className="min-w-0 rounded-lg border border-border/70 bg-background/40 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h4 className="text-sm font-medium">{t("correlation.scatterTitle")}</h4>
                <p className="mt-0.5 text-xs text-muted-foreground">{t("correlation.scatterHint")}</p>
              </div>
              <dl className="flex items-end gap-4 text-right">
                <div>
                  <dt className="text-[11px] text-muted-foreground">{t("correlation.scatterR2")}</dt>
                  <dd className="font-mono text-sm tabular-nums text-foreground">{fit ? fit.r2.toFixed(3) : "—"}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-muted-foreground">{t("correlation.scatterSlope")}</dt>
                  <dd className="font-mono text-sm tabular-nums text-foreground">{fit ? fit.slope.toFixed(2) : "—"}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-muted-foreground">{t("correlation.scatterObservations")}</dt>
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
                {t("correlation.scatterInsufficient")}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
