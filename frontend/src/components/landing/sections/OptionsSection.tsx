import { useEffect, useMemo, useRef, useState } from "react";
import {
  fetchOptionsPayoff,
  type OptionsPayoffRequest,
  type OptionsPayoffResponse,
} from "@/lib/landingApi";
import { ScrollReveal } from "../primitives/ScrollReveal";

type Preset = {
  id: string;
  label: string;
  description: string;
  request: OptionsPayoffRequest;
};

const PRESETS: Preset[] = [
  {
    id: "long_call",
    label: "Long Call",
    description: "Buy one 100-strike call, 30 days, 30% IV.",
    request: {
      legs: [{ option_type: "call", strike: 100, qty: 1 }],
      entry_spot: 100,
      expiry_days: 30,
      risk_free_rate: 0.05,
      volatility: 0.3,
      multiplier: 100,
      spot_points: 61,
      scenario_iv_values: [0.2, 0.3, 0.4],
    },
  },
  {
    id: "iron_condor",
    label: "Iron Condor",
    description: "Sell 95/105, buy 90/110 wings, 30 days, 25% IV.",
    request: {
      legs: [
        { option_type: "put", strike: 95, qty: -1 },
        { option_type: "put", strike: 90, qty: 1 },
        { option_type: "call", strike: 105, qty: -1 },
        { option_type: "call", strike: 110, qty: 1 },
      ],
      entry_spot: 100,
      expiry_days: 30,
      risk_free_rate: 0.05,
      volatility: 0.25,
      multiplier: 100,
      spot_points: 61,
      scenario_iv_values: [0.15, 0.25, 0.35],
    },
  },
  {
    id: "long_straddle",
    label: "Long Straddle",
    description: "Buy the 100 call and 100 put, 30 days, 30% IV.",
    request: {
      legs: [
        { option_type: "call", strike: 100, qty: 1 },
        { option_type: "put", strike: 100, qty: 1 },
      ],
      entry_spot: 100,
      expiry_days: 30,
      risk_free_rate: 0.05,
      volatility: 0.3,
      multiplier: 100,
      spot_points: 61,
      scenario_iv_values: [0.2, 0.3, 0.4],
    },
  },
];

function formatMoney(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  });
}

function formatSigned(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return `${value >= 0 ? "+" : ""}${value.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

function formatGreek(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatSide(side: string): string {
  return side.charAt(0).toUpperCase() + side.slice(1);
}

export function OptionsSection() {
  const sectionRef = useRef<HTMLElement>(null);
  const [inView, setInView] = useState(false);
  const [presetId, setPresetId] = useState(PRESETS[0].id);
  const [result, setResult] = useState<OptionsPayoffResponse | null>(null);
  const [status, setStatus] = useState<"loading" | "live" | "unavailable">("loading");
  const [nonce, setNonce] = useState(0);

  const preset = PRESETS.find((item) => item.id === presetId) ?? PRESETS[0];

  useEffect(() => {
    const element = sectionRef.current;
    if (!element || inView) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: "0px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [inView]);

  useEffect(() => {
    if (!inView) return;
    const controller = new AbortController();
    setStatus("loading");
    setResult(null);
    void fetchOptionsPayoff(preset.request, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        setResult(response);
        setStatus("live");
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setStatus("unavailable");
      });
    return () => controller.abort();
  }, [preset, nonce, inView]);

  const chart = useMemo(() => {
    const curve = result?.expiry_curve;
    if (!curve || curve.spot.length === 0 || curve.pnl.length === 0) return null;
    const width = 640;
    const height = 280;
    const pad = 34;
    const minSpot = Math.min(...curve.spot);
    const maxSpot = Math.max(...curve.spot);
    const minPnl = Math.min(...curve.pnl, 0);
    const maxPnl = Math.max(...curve.pnl, 0);
    const spanPnl = maxPnl - minPnl || 1;
    const x = (spot: number) => pad + ((spot - minSpot) / (maxSpot - minSpot || 1)) * (width - pad * 2);
    const y = (pnl: number) => height - pad - ((pnl - minPnl) / spanPnl) * (height - pad * 2);
    const points = curve.spot
      .map((spot, index) => `${x(spot).toFixed(1)},${y(curve.pnl[index]).toFixed(1)}`)
      .join(" ");
    const zeroY = y(0);
    const area = `${points} ${x(maxSpot).toFixed(1)},${zeroY.toFixed(1)} ${x(minSpot).toFixed(1)},${zeroY.toFixed(1)}`;
    return { width, height, pad, points, area, zeroY, minSpot, maxSpot, x, y };
  }, [result]);

  const summary = result?.summary;
  const greeks = result?.greeks;
  const grid = result?.scenario_grid;

  const matrix = useMemo(() => {
    if (!grid || grid.iv_values.length === 0 || grid.spot.length === 0) return null;
    const step = Math.max(1, Math.ceil(grid.spot.length / 6));
    const columns = grid.spot
      .map((spot, index) => ({ spot, index }))
      .filter(({ index }) => index % step === 0 || index === grid.spot.length - 1);
    const maxAbs = Math.max(...grid.pnl.flat().map((value) => Math.abs(value)), 1);
    return { columns, maxAbs };
  }, [grid]);

  return (
    <section className="landing-section" id="options" aria-labelledby="options-title" ref={sectionRef}>
      <div className="landing-wrap">
        <ScrollReveal className="section-head">
          <span className="landing-kicker">Options Lab</span>
          <h2 id="options-title" className="landing-h2">
            Options payoff and Greeks
          </h2>
          <p className="landing-lede">
            Pick a preset to see the Black-Scholes expiry payoff, portfolio Greeks and Spot × IV
            grid computed by the backend.
          </p>
        </ScrollReveal>

        <ScrollReveal className="opt-presets" role="group" aria-label="Options strategy presets" delay={0.05}>
          {PRESETS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="opt-preset"
              aria-pressed={item.id === presetId}
              onClick={() => setPresetId(item.id)}
            >
              <span className="opt-preset-label">{item.label}</span>
              <span className="opt-preset-desc">{item.description}</span>
            </button>
          ))}
        </ScrollReveal>

        {status === "loading" && (
          <div className="opt-state" role="status" aria-busy="true">
            Computing payoff…
          </div>
        )}

        {status === "unavailable" && (
          <div className="opt-state" role="status">
            <span>Options engine unavailable.</span>
            <button type="button" className="landing-link-btn" onClick={() => setNonce((value) => value + 1)}>
              Retry
            </button>
          </div>
        )}

        {status === "live" && result && summary && greeks && chart && (
          <ScrollReveal className="opt-grid">
            <div className="opt-panel opt-chart-panel">
              <div className="opt-panel-head">
                <h3 className="opt-panel-title">{preset.label} expiry payoff</h3>
                <span className="opt-panel-note">
                  {formatSide(summary.entry_side)} · {formatMoney(summary.entry_cost)}
                </span>
              </div>
              <svg
                className="opt-chart"
                viewBox={`0 0 ${chart.width} ${chart.height}`}
                role="img"
                aria-labelledby="opt-chart-title"
              >
                <title id="opt-chart-title">
                  {preset.label} expiry payoff from {formatMoney(summary.max_loss)} to{" "}
                  {summary.profit_unbounded ? "unlimited" : formatMoney(summary.max_profit)}
                </title>
                {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
                  const y = chart.pad + ratio * (chart.height - chart.pad * 2);
                  return (
                    <line
                      key={ratio}
                      x1={chart.pad}
                      y1={y}
                      x2={chart.width - chart.pad}
                      y2={y}
                      stroke="#232329"
                      strokeWidth="1"
                    />
                  );
                })}
                <line
                  x1={chart.pad}
                  y1={chart.zeroY}
                  x2={chart.width - chart.pad}
                  y2={chart.zeroY}
                  stroke="#2E2E36"
                  strokeWidth="1"
                />
                <polygon points={chart.area} fill="rgba(56, 189, 248, 0.08)" />
                <polyline
                  points={chart.points}
                  fill="none"
                  stroke="#38BDF8"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                <text x={chart.pad} y={chart.height - 10} fontSize="10" fill="#8E8E95">
                  {chart.minSpot.toFixed(0)}
                </text>
                <text x={chart.width - chart.pad} y={chart.height - 10} fontSize="10" fill="#8E8E95" textAnchor="end">
                  {chart.maxSpot.toFixed(0)}
                </text>
                <text x={chart.pad} y={chart.zeroY - 6} fontSize="10" fill="#8E8E95">
                  0
                </text>
              </svg>
              <div className="opt-summary">
                <div>
                  <span>Entry cost</span>
                  <b>{formatMoney(summary.entry_cost)}</b>
                </div>
                <div>
                  <span>Max loss</span>
                  <b className="is-down">
                    {summary.loss_unbounded ? "Unlimited" : formatMoney(summary.max_loss)}
                  </b>
                </div>
                <div>
                  <span>Max profit</span>
                  <b className="is-up">
                    {summary.profit_unbounded ? "Unlimited" : formatMoney(summary.max_profit)}
                  </b>
                </div>
                <div>
                  <span>Breakeven</span>
                  <b>
                    {summary.breakevens.length > 0
                      ? summary.breakevens.map((value) => value.toFixed(2)).join(" / ")
                      : "—"}
                  </b>
                </div>
              </div>
            </div>

            <div className="opt-side">
              <div className="opt-panel">
                <div className="opt-panel-head">
                  <h3 className="opt-panel-title">Portfolio Greeks</h3>
                  <span className="opt-panel-note">At entry</span>
                </div>
                <dl className="opt-greeks">
                  <div>
                    <dt>Delta</dt>
                    <dd>{formatGreek(greeks.delta)}</dd>
                  </div>
                  <div>
                    <dt>Gamma</dt>
                    <dd>{formatGreek(greeks.gamma)}</dd>
                  </div>
                  <div>
                    <dt>Theta</dt>
                    <dd>{formatGreek(greeks.theta)}</dd>
                  </div>
                  <div>
                    <dt>Vega</dt>
                    <dd>{formatGreek(greeks.vega)}</dd>
                  </div>
                  <div>
                    <dt>Rho</dt>
                    <dd>{formatGreek(greeks.rho)}</dd>
                  </div>
                </dl>
                {result.limitations && result.limitations.length > 0 && (
                  <p className="opt-note">{result.limitations[0]}</p>
                )}
              </div>

              {grid && matrix && (
                <div className="opt-panel">
                  <div className="opt-panel-head">
                    <h3 className="opt-panel-title">Spot × IV scenario P&amp;L</h3>
                    <span className="opt-panel-note">Mark-to-market</span>
                  </div>
                  <div className="opt-matrix-scroll" role="region" aria-label="Spot by implied volatility scenario P&L" tabIndex={0}>
                    <table className="opt-matrix">
                      <caption className="sr-only">Spot by implied volatility scenario P&amp;L</caption>
                      <thead>
                        <tr>
                          <th scope="col">IV</th>
                          {matrix.columns.map(({ spot, index }) => (
                            <th key={index} scope="col">
                              {spot.toFixed(0)}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {grid.iv_values.map((iv, rowIndex) => (
                          <tr key={iv}>
                            <th scope="row">{(iv * 100).toFixed(0)}%</th>
                            {matrix.columns.map(({ index }) => {
                              const value = grid.pnl[rowIndex]?.[index] ?? 0;
                              const intensity = Math.min(1, Math.abs(value) / matrix.maxAbs);
                              const background =
                                value >= 0
                                  ? `rgba(56, 189, 248, ${0.08 + intensity * 0.32})`
                                  : `rgba(229, 9, 20, ${0.08 + intensity * 0.32})`;
                              return (
                                <td key={index} style={{ background }}>
                                  {formatSigned(value)}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </ScrollReveal>
        )}
      </div>
    </section>
  );
}
