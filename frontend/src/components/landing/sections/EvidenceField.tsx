import { useEffect, useMemo, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import type { LiveResource } from "@/hooks/useLiveResource";
import type {
  AlphaListResponse,
  AlphaReadiness,
  AlphaRecord,
} from "@/lib/landingApi";
import { DataState } from "../primitives/DataState";
import { ScrollReveal } from "../primitives/ScrollReveal";
import { TiltPanel } from "../primitives/TiltPanel";

type EvidenceFieldProps = {
  alphas: LiveResource<AlphaListResponse>;
  readiness: LiveResource<AlphaReadiness>;
  templates: string[];
};

const ZOOS = ["gtja191", "qlib158", "alpha101", "fundamental", "academic"] as const;
const ZOO_LABELS: Record<string, string> = {
  gtja191: "GTJA 191",
  qlib158: "Qlib 158",
  alpha101: "Alpha101",
  fundamental: "Fundamental",
  academic: "Academic",
};

const UNIVERSE_LABELS: Record<string, string> = {
  sp500: "S&P 500",
  nifty100: "NIFTY 100",
  csi300: "CSI 300",
  "btc-usdt": "BTC-USDT",
  equity_us: "US equities",
  equity_cn: "A-shares",
  equity_hk: "HK equities",
  equity_in: "India equities",
  equity_kr: "Korea equities",
  crypto: "Crypto",
};

const THEME_KEYS = ["momentum", "volume", "other"] as const;
type ThemeKey = (typeof THEME_KEYS)[number];
const THEME_LABELS: Record<ThemeKey, string> = {
  momentum: "Momentum",
  volume: "Volume",
  other: "Other",
};

const MAX_DECAY = 252;
const MAX_WARMUP = 253;
const AXIS_TICKS = [1, 5, 12, 30, 60, 120, 252] as const;
const RIDGE_BINS = 28;
const RIDGE_WIDTH = 600;
const RIDGE_HEIGHT = 64;
const RIDGE_BASE = 58;
const RIDGE_TOP = 12;

type RidgePoint = { x: number; y: number };

type Lane = {
  zoo: string;
  label: string;
  count: number;
  theme: ThemeKey;
  minDecay: number | null;
  maxDecay: number | null;
  line: string;
  area: string;
  bins: number[];
  peak: number;
};

function countLabel(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function toStrings(value: string | string[] | undefined): string[] {
  if (Array.isArray(value)) return value.filter(Boolean).map(String);
  return value ? [value] : [];
}

function formatZoo(zoo: string): string {
  return ZOO_LABELS[zoo] ?? zoo;
}

function formatThemes(value: string | string[] | undefined): string {
  const themes = toStrings(value).map((theme) => theme.charAt(0).toUpperCase() + theme.slice(1));
  return themes.length > 0 ? themes.join(", ") : "—";
}

function formatUniverse(value: string | string[] | undefined): string {
  const universes = toStrings(value).map(
    (universe) => UNIVERSE_LABELS[universe] ?? universe.replace(/_/g, " "),
  );
  return universes.length > 0 ? universes.join(", ") : "—";
}

function themeOf(alpha: AlphaRecord): ThemeKey {
  const themes = toStrings(alpha.theme);
  if (themes.includes("momentum")) return "momentum";
  if (themes.includes("volume")) return "volume";
  return "other";
}

function logNorm(value: number, max: number): number {
  const clamped = Math.min(max, Math.max(1, value));
  return Math.log10(clamped) / Math.log10(max);
}

function rangeLabel(min: number | null, max: number | null): string {
  if (min === null || max === null) return "—";
  return min === max ? String(min) : `${min}–${max}`;
}

function smoothPath(points: RidgePoint[]): string {
  if (points.length === 0) return "";
  let path = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const previous = points[Math.max(0, index - 1)];
    const current = points[index];
    const next = points[index + 1];
    const after = points[Math.min(points.length - 1, index + 2)];
    const c1x = current.x + (next.x - previous.x) / 6;
    const c1y = current.y + (next.y - previous.y) / 6;
    const c2x = next.x - (after.x - current.x) / 6;
    const c2y = next.y - (after.y - current.y) / 6;
    path += ` C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${next.x.toFixed(2)} ${next.y.toFixed(2)}`;
  }
  return path;
}

function ridgeY(lane: Lane, decay: number): number {
  const bin = Math.min(
    RIDGE_BINS - 1,
    Math.max(0, Math.floor(logNorm(decay, MAX_DECAY) * RIDGE_BINS)),
  );
  return RIDGE_BASE - (lane.bins[bin] / lane.peak) * (RIDGE_BASE - RIDGE_TOP);
}

function buildLanes(alphas: AlphaRecord[]): Lane[] {
  return ZOOS.map((zoo) => {
    const members = alphas.filter((alpha) => alpha.zoo === zoo);
    const bins = new Array<number>(RIDGE_BINS).fill(0);
    const themeCounts: Record<ThemeKey, number> = { momentum: 0, volume: 0, other: 0 };
    let minDecay: number | null = null;
    let maxDecay: number | null = null;
    for (const alpha of members) {
      themeCounts[themeOf(alpha)] += 1;
      const decay = alpha.decay_horizon;
      if (typeof decay === "number" && Number.isFinite(decay)) {
        minDecay = minDecay === null ? decay : Math.min(minDecay, decay);
        maxDecay = maxDecay === null ? decay : Math.max(maxDecay, decay);
        const bin = Math.min(
          RIDGE_BINS - 1,
          Math.max(0, Math.floor(logNorm(decay, MAX_DECAY) * RIDGE_BINS)),
        );
        bins[bin] += 1;
      }
    }
    const peak = Math.max(1, ...bins);
    const points: RidgePoint[] = bins.map((count, index) => ({
      x: ((index + 0.5) / RIDGE_BINS) * RIDGE_WIDTH,
      y: RIDGE_BASE - (count / peak) * (RIDGE_BASE - RIDGE_TOP),
    }));
    const line = smoothPath(points);
    const first = points[0];
    const body = line.slice(line.indexOf("C"));
    const area = `M 0 ${RIDGE_BASE} L ${first.x.toFixed(2)} ${first.y.toFixed(2)} ${body} L ${RIDGE_WIDTH} ${RIDGE_BASE} Z`;
    const theme: ThemeKey =
      members.length === 0
        ? "other"
        : themeCounts.momentum >= themeCounts.volume && themeCounts.momentum >= themeCounts.other
          ? "momentum"
          : themeCounts.volume >= themeCounts.other
            ? "volume"
            : "other";
    return {
      zoo,
      label: formatZoo(zoo),
      count: members.length,
      theme,
      minDecay,
      maxDecay,
      line,
      area,
      bins,
      peak,
    };
  });
}

export function EvidenceField({ alphas, readiness, templates }: EvidenceFieldProps) {
  const reduce = useReducedMotion();
  const [selected, setSelected] = useState<AlphaRecord | null>(null);
  const [zooFilter, setZooFilter] = useState<string | null>(null);

  const alphaList = useMemo(() => alphas.data?.alphas ?? [], [alphas.data]);
  const lanes = useMemo(() => buildLanes(alphaList), [alphaList]);

  useEffect(() => {
    if (alphaList.length === 0) {
      setSelected(null);
      return;
    }
    setSelected((current) => {
      if (current && alphaList.some((alpha) => alpha.id === current.id)) return current;
      return alphaList.find((alpha) => alpha.zoo === "alpha101") ?? alphaList[0];
    });
  }, [alphaList]);

  const readinessZooCounts = readiness.data?.zoo_counts;
  const zooRows = useMemo(
    () =>
      Object.entries(readinessZooCounts ?? {})
        .map(([zoo, count]) => ({ zoo, count: Number(count) }))
        .filter((row) => Number.isFinite(row.count) && row.count > 0)
        .sort((a, b) => b.count - a.count),
    [readinessZooCounts],
  );

  const listZooCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const alpha of alphaList) counts.set(alpha.zoo, (counts.get(alpha.zoo) ?? 0) + 1);
    return counts;
  }, [alphaList]);

  const zooCount = zooRows.length > 0 ? zooRows.length : listZooCounts.size;
  const totalAlphas = alphas.data?.total ?? alphaList.length;

  const themeCounts: Record<ThemeKey, number> = { momentum: 0, volume: 0, other: 0 };
  for (const alpha of alphaList) themeCounts[themeOf(alpha)] += 1;
  const themeTotal = Math.max(1, alphaList.length);

  const decayValues = alphaList
    .map((alpha) => alpha.decay_horizon)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const warmupValues = alphaList
    .map((alpha) => alpha.min_warmup_bars)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const decayRange =
    decayValues.length > 0 ? rangeLabel(Math.min(...decayValues), Math.max(...decayValues)) : "—";
  const warmupRange =
    warmupValues.length > 0 ? rangeLabel(Math.min(...warmupValues), Math.max(...warmupValues)) : "—";

  const universeRows = useMemo(() => {
    const universes = readiness.data?.universes ?? {};
    return Object.entries(universes)
      .map(([universe, entry]) => ({
        universe,
        ready: Boolean(entry?.ready),
        reason: String(entry?.reason ?? ""),
        count: alphaList.filter((alpha) => toStrings(alpha.universe).includes(universe)).length,
      }))
      .sort(
        (a, b) =>
          Number(b.ready) - Number(a.ready) ||
          b.count - a.count ||
          a.universe.localeCompare(b.universe),
      );
  }, [readiness.data, alphaList]);

  const filteredAlphas = zooFilter
    ? alphaList.filter((alpha) => alpha.zoo === zooFilter)
    : alphaList;

  const toggleZoo = (zoo: string) => {
    const next = zooFilter === zoo ? null : zoo;
    setZooFilter(next);
    if (next) {
      const first = alphaList.find((alpha) => alpha.zoo === next);
      if (first) setSelected(first);
    }
  };

  const selectedLane = selected ? lanes.find((lane) => lane.zoo === selected.zoo) ?? null : null;
  const selectedDecay = selected?.decay_horizon;
  const markerPct =
    selected && typeof selectedDecay === "number" && Number.isFinite(selectedDecay)
      ? logNorm(selectedDecay, MAX_DECAY) * 100
      : null;
  const markerY =
    selected && selectedLane && markerPct !== null && typeof selectedDecay === "number"
      ? (ridgeY(selectedLane, selectedDecay) / RIDGE_HEIGHT) * 100
      : null;

  return (
    <section className="landing-section" id="evidence" aria-labelledby="evidence-title">
      <div className="landing-wrap">
        <ScrollReveal className="section-head">
          <span className="landing-kicker">The library</span>
          <h2 id="evidence-title" className="landing-h2">
            Every alpha has a horizon
          </h2>
          <p className="landing-lede">
            Each alpha is a rule with a clock: a decay horizon that says how long its signal stays
            live, and a warm-up that says how much history it needs before the first bar counts.
            The ridges map every alpha in view across five zoo families on a log scale, from one
            bar to a year.
          </p>
        </ScrollReveal>

        <ScrollReveal className="ev-stats" delay={0.05}>
          <div className="ev-stat">
            <span className="ev-stat-value">{totalAlphas > 0 ? totalAlphas : "—"}</span>
            <span className="ev-stat-label">alphas in the library</span>
          </div>
          <div className="ev-stat">
            <span className="ev-stat-value">{zooCount > 0 ? zooCount : "—"}</span>
            <span className="ev-stat-label">zoo families</span>
          </div>
          <div className="ev-stat">
            <span className="ev-stat-value">{templates.length > 0 ? templates.length : "—"}</span>
            <span className="ev-stat-label">workflow templates</span>
          </div>
          <div className="ev-stat">
            <span className="ev-stat-value">{decayRange}</span>
            <span className="ev-stat-label">decay horizon · bars</span>
          </div>
          <div className="ev-stat">
            <span className="ev-stat-value">{warmupRange}</span>
            <span className="ev-stat-label">warm-up · bars</span>
          </div>
        </ScrollReveal>

        <div className="ev-spread">
          <ScrollReveal className="ev-chart" delay={0.08}>
            <div className="ev-chart-head">
              <div>
                <h3 className="ev-card-title">Decay horizon by zoo</h3>
                <p className="ev-card-sub">Each ridge is one zoo, scaled to its own peak.</p>
              </div>
              <div className="ev-chart-meta">
                <span className="ev-chart-legend">
                  <i aria-hidden="true" />
                  Selected alpha
                </span>
                <span className="ev-chart-scale">bars · log scale</span>
              </div>
            </div>

            <DataState
              status={alphas.status}
              onRetry={alphas.retry}
              loadingLabel="Loading decay horizons…"
              unavailableLabel="Decay chart unavailable"
            >
              {alphaList.length > 0 ? (
                <div className="ev-lanes">
                  {lanes.map((lane, index) => {
                    const isSelectedLane = selectedLane?.zoo === lane.zoo;
                    const laneRange = rangeLabel(lane.minDecay, lane.maxDecay);
                    return (
                      <div
                        key={lane.zoo}
                        className={`ev-lane${zooFilter === lane.zoo ? " is-active" : ""}${lane.count === 0 ? " is-empty" : ""}`}
                      >
                        <button
                          type="button"
                          className="ev-lane-label"
                          aria-pressed={zooFilter === lane.zoo}
                          disabled={lane.count === 0}
                          aria-label={`${lane.label}: ${countLabel(lane.count, "alpha")}${
                            lane.count > 0 ? `, decay ${laneRange} bars` : ", no alphas in view"
                          }. ${zooFilter === lane.zoo ? "Clear filter" : "Filter the ledger to this zoo"}.`}
                          onClick={() => toggleZoo(lane.zoo)}
                        >
                          <i className={`ev-swatch is-${lane.theme}`} aria-hidden="true" />
                          <span className="ev-lane-name">{lane.label}</span>
                          <span className="ev-lane-count">{lane.count}</span>
                        </button>
                        <div className="ev-lane-plot">
                          <svg
                            className="ev-ridge"
                            viewBox={`0 0 ${RIDGE_WIDTH} ${RIDGE_HEIGHT}`}
                            preserveAspectRatio="none"
                            aria-hidden="true"
                            focusable="false"
                          >
                            <defs>
                              <linearGradient
                                id={`ev-ridge-fill-${lane.zoo}`}
                                x1="0"
                                y1="0"
                                x2="0"
                                y2="1"
                              >
                                <stop offset="0%" className="ev-ridge-stop-top" />
                                <stop offset="100%" className="ev-ridge-stop-bottom" />
                              </linearGradient>
                            </defs>
                            {AXIS_TICKS.map((tick) => (
                              <line
                                key={tick}
                                x1={logNorm(tick, MAX_DECAY) * RIDGE_WIDTH}
                                x2={logNorm(tick, MAX_DECAY) * RIDGE_WIDTH}
                                y1={0}
                                y2={RIDGE_HEIGHT}
                                className="ev-ridge-grid"
                                vectorEffect="non-scaling-stroke"
                              />
                            ))}
                            <line
                              x1={0}
                              x2={RIDGE_WIDTH}
                              y1={RIDGE_BASE}
                              y2={RIDGE_BASE}
                              className="ev-ridge-base"
                              vectorEffect="non-scaling-stroke"
                            />
                            {lane.count > 0 ? (
                              <>
                                <motion.path
                                  d={lane.area}
                                  fill={`url(#ev-ridge-fill-${lane.zoo})`}
                                  initial={reduce ? false : { opacity: 0 }}
                                  whileInView={reduce ? undefined : { opacity: 1 }}
                                  viewport={reduce ? undefined : { once: true, amount: 0.3 }}
                                  transition={
                                    reduce
                                      ? undefined
                                      : {
                                          duration: 0.7,
                                          delay: 0.04 * index,
                                          ease: [0.22, 1, 0.36, 1],
                                        }
                                  }
                                />
                                <motion.path
                                  d={lane.line}
                                  className="ev-ridge-line"
                                  fill="none"
                                  vectorEffect="non-scaling-stroke"
                                  initial={reduce ? false : { pathLength: 0, opacity: 0 }}
                                  whileInView={reduce ? undefined : { pathLength: 1, opacity: 1 }}
                                  viewport={reduce ? undefined : { once: true, amount: 0.3 }}
                                  transition={
                                    reduce
                                      ? undefined
                                      : {
                                          duration: 0.9,
                                          delay: 0.04 * index,
                                          ease: [0.22, 1, 0.36, 1],
                                        }
                                  }
                                />
                              </>
                            ) : null}
                          </svg>
                          {isSelectedLane && markerPct !== null && markerY !== null ? (
                            <span
                              className="ev-lane-marker"
                              style={{ left: `${markerPct}%` }}
                              aria-hidden="true"
                            >
                              <i style={{ top: `${markerY}%` }} />
                            </span>
                          ) : null}
                        </div>
                        <span className="ev-lane-range">{laneRange}</span>
                      </div>
                    );
                  })}
                  <div className="ev-axis-row" aria-hidden="true">
                    <span />
                    <div className="ev-axis">
                      {AXIS_TICKS.map((tick) => {
                        const pct = logNorm(tick, MAX_DECAY) * 100;
                        return (
                          <span
                            key={tick}
                            style={{
                              left: `${pct}%`,
                              transform:
                                pct === 0
                                  ? "none"
                                  : pct === 100
                                    ? "translateX(-100%)"
                                    : "translateX(-50%)",
                            }}
                          >
                            {tick}
                          </span>
                        );
                      })}
                    </div>
                    <span className="ev-axis-unit">bars</span>
                  </div>
                </div>
              ) : (
                <p className="ev-empty">No alphas in view to chart.</p>
              )}
            </DataState>
          </ScrollReveal>

          <TiltPanel className="ev-inspector" aria-live="polite" tilt={3} delay={0.1}>
            {selected ? (
              <>
                <div className="ev-inspector-top">
                  <span className="ev-inspector-kicker">
                    {formatZoo(selected.zoo)}
                    <span>{formatThemes(selected.theme)}</span>
                  </span>
                  <span className="ev-inspector-universe">{formatUniverse(selected.universe)}</span>
                </div>
                <strong className="ev-inspector-name">
                  {selected.nickname || selected.id}
                  {selected.nickname && selected.nickname !== selected.id ? (
                    <>
                      <span className="ev-inspector-sep" aria-hidden="true">
                        {" · "}
                      </span>
                      <code className="ev-inspector-id">{selected.id}</code>
                    </>
                  ) : null}
                </strong>
                <dl className="ev-inspector-facts">
                  <div>
                    <dt>Decay horizon</dt>
                    <dd>
                      <span>{selected.decay_horizon ?? "—"}</span>
                      <span className="ev-meter" aria-hidden="true">
                        <i
                          style={{
                            width: `${
                              typeof selected.decay_horizon === "number"
                                ? logNorm(selected.decay_horizon, MAX_DECAY) * 100
                                : 0
                            }%`,
                          }}
                        />
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt>Min warm-up</dt>
                    <dd>
                      <span>{selected.min_warmup_bars ?? "—"}</span>
                      <span className="ev-meter" aria-hidden="true">
                        <i
                          style={{
                            width: `${
                              typeof selected.min_warmup_bars === "number"
                                ? logNorm(selected.min_warmup_bars, MAX_WARMUP) * 100
                                : 0
                            }%`,
                          }}
                        />
                      </span>
                    </dd>
                  </div>
                </dl>
                <div className="ev-inspector-axis" aria-hidden="true">
                  <div className="ev-inspector-axis-head">
                    <span>Decay axis</span>
                    <span>{selected.decay_horizon ?? "—"} bars</span>
                  </div>
                  <div className="ev-inspector-axis-track">
                    {AXIS_TICKS.map((tick) => (
                      <i
                        key={tick}
                        className="ev-inspector-axis-tick"
                        style={{ left: `${logNorm(tick, MAX_DECAY) * 100}%` }}
                      />
                    ))}
                    {markerPct !== null ? (
                      <b className="ev-inspector-axis-marker" style={{ left: `${markerPct}%` }} />
                    ) : null}
                  </div>
                  <div className="ev-inspector-axis-scale">
                    <span>1 bar</span>
                    <span>252 bars</span>
                  </div>
                </div>
                <p className="ev-inspector-note">
                  Decay horizon is how many bars a signal stays live; warm-up is the history the
                  zoo needs before its first valid bar.
                </p>
              </>
            ) : (
              <div className="ev-inspector-empty">
                <strong>Select an alpha</strong>
                <p>Pick a zoo lane or open the ledger below.</p>
              </div>
            )}
          </TiltPanel>
        </div>

        <TiltPanel className="ev-composition" delay={0.12} tilt={2}>
          <div className="ev-comp-col">
            <div className="ev-card-head">
              <h3 className="ev-card-title">Zoo ledger</h3>
              <span className="ev-card-meta">{zooCount > 0 ? countLabel(zooCount, "zoo") : "—"}</span>
            </div>
            <DataState
              status={readiness.status}
              onRetry={readiness.retry}
              loadingLabel="Loading zoo counts…"
              unavailableLabel="Zoo counts unavailable"
            >
              {zooRows.length > 0 ? (
                <ul className="ev-zoo-list">
                  {zooRows.map(({ zoo, count }) => (
                    <li key={zoo}>
                      <div className="ev-zoo-row">
                        <span className="ev-zoo-name">{formatZoo(zoo)}</span>
                        <span className="ev-zoo-count">{count}</span>
                        <span className="ev-zoo-share">
                          {totalAlphas > 0 ? `${Math.round((count / totalAlphas) * 100)}%` : "—"}
                        </span>
                      </div>
                      <span className="ev-zoo-bar" aria-hidden="true">
                        <i
                          style={{
                            width: `${
                              totalAlphas > 0 ? Math.min(100, (count / totalAlphas) * 100) : 0
                            }%`,
                          }}
                        />
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="ev-empty">No zoo counts returned.</p>
              )}
            </DataState>
          </div>

          <div className="ev-comp-col">
            <div className="ev-card-head">
              <h3 className="ev-card-title">Theme split</h3>
              <span className="ev-card-meta">
                {totalAlphas > 0 ? countLabel(totalAlphas, "alpha") : "—"}
              </span>
            </div>
            {alphaList.length > 0 ? (
              <>
                <div className="ev-split-bar" aria-hidden="true">
                  {THEME_KEYS.map((key) => (
                    <i
                      key={key}
                      className={`ev-split-seg is-${key}`}
                      style={{ width: `${(themeCounts[key] / themeTotal) * 100}%` }}
                    />
                  ))}
                </div>
                <ul className="ev-split-legend">
                  {THEME_KEYS.map((key) => (
                    <li key={key}>
                      <i className={`ev-swatch is-${key}`} aria-hidden="true" />
                      <span>{THEME_LABELS[key]}</span>
                      <strong>{themeCounts[key]}</strong>
                      <span className="ev-split-share">
                        {totalAlphas > 0
                          ? `${Math.round((themeCounts[key] / themeTotal) * 100)}%`
                          : "—"}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="ev-empty">No theme data in view.</p>
            )}
          </div>

          <div className="ev-comp-col">
            <div className="ev-card-head">
              <h3 className="ev-card-title">Universe readiness</h3>
              <span className="ev-card-meta">
                {universeRows.length > 0 ? countLabel(universeRows.length, "universe") : "—"}
              </span>
            </div>
            <DataState
              status={readiness.status}
              onRetry={readiness.retry}
              loadingLabel="Loading universe readiness…"
              unavailableLabel="Universe readiness unavailable"
            >
              {universeRows.length > 0 ? (
                <ul className="ev-universe-list">
                  {universeRows.map((row) => (
                    <li key={row.universe}>
                      <span
                        className={`ev-ready-dot${row.ready ? " is-ready" : " is-blocked"}`}
                        aria-hidden="true"
                      />
                      <span className="ev-universe-name">
                        {UNIVERSE_LABELS[row.universe] ?? row.universe.replace(/_/g, " ")}
                      </span>
                      <span className={`ev-universe-state${row.ready ? " is-ready" : " is-blocked"}`}>
                        {row.ready ? "Ready" : "Blocked"}
                      </span>
                      {row.reason ? <span className="ev-universe-reason">{row.reason}</span> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="ev-empty">No universe readiness returned.</p>
              )}
            </DataState>
          </div>
        </TiltPanel>

        <details className="ev-browse">
          <summary>
            <span className="ev-browse-title">
              Browse all {totalAlphas > 0 ? countLabel(totalAlphas, "alpha") : "alphas"}
            </span>
            <span className="ev-browse-hint">Filter by zoo and inspect any alpha</span>
          </summary>
          {alphas.status === "loading" ? (
            <p className="ev-browse-state">Loading alphas…</p>
          ) : alphas.status === "unavailable" ? (
            <div className="ev-browse-state">
              <span>Alpha catalog unavailable.</span>
              <button type="button" className="landing-link-btn" onClick={alphas.retry}>
                Retry
              </button>
            </div>
          ) : (
            <>
              <div className="ev-filters" role="group" aria-label="Filter alphas by zoo">
                <button
                  type="button"
                  className="ev-chip"
                  aria-pressed={zooFilter === null}
                  onClick={() => setZooFilter(null)}
                >
                  All <span>{alphaList.length}</span>
                </button>
                {ZOOS.filter((zoo) => (listZooCounts.get(zoo) ?? 0) > 0).map((zoo) => (
                  <button
                    key={zoo}
                    type="button"
                    className="ev-chip"
                    aria-pressed={zooFilter === zoo}
                    onClick={() => toggleZoo(zoo)}
                  >
                    {formatZoo(zoo)} <span>{listZooCounts.get(zoo)}</span>
                  </button>
                ))}
              </div>
              <div className="ev-list-head" aria-hidden="true">
                <span>Alpha</span>
                <span>Zoo</span>
                <span>Theme</span>
                <span>Decay</span>
              </div>
              <ul className="ev-list">
                {filteredAlphas.map((alpha) => (
                  <li key={alpha.id}>
                    <button
                      type="button"
                      className="ev-list-btn"
                      aria-pressed={selected?.id === alpha.id}
                      onClick={() => setSelected(alpha)}
                    >
                      <span className="ev-list-name">{alpha.nickname || alpha.id}</span>
                      <span className="ev-list-zoo">{formatZoo(alpha.zoo)}</span>
                      <span className="ev-list-theme">{formatThemes(alpha.theme)}</span>
                      <span className="ev-list-decay">{alpha.decay_horizon ?? "—"}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {filteredAlphas.length === 0 ? (
                <p className="ev-browse-state">No alphas in this zoo.</p>
              ) : null}
            </>
          )}
        </details>
      </div>
    </section>
  );
}
