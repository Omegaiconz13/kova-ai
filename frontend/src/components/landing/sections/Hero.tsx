import { useState } from "react";
import { Link } from "react-router";
import type { LiveResource } from "@/hooks/useLiveResource";
import type { LandingQuote, LandingQuotesResponse, LandingSummary } from "@/lib/landingApi";
import { AnimatedNumber } from "@/components/common/AnimatedNumber";

function ProofItem({
  value,
  label,
  note,
}: {
  value: number | null;
  label: string;
  note?: string;
}) {
  return (
    <div className="hero-proof-item">
      <span className="hero-proof-value">
        {value === null ? (
          "—"
        ) : (
          <>
            <span aria-hidden="true">
              <AnimatedNumber value={value} />
            </span>
            <span className="sr-only">{value.toLocaleString("en-US")}</span>
          </>
        )}
      </span>
      <span className="hero-proof-label">
        {label}
        {note && <span className="hero-proof-note">{note}</span>}
      </span>
    </div>
  );
}

function formatPrice(value: number): string {
  const digits = value >= 10 ? 2 : 4;
  return value.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function formatPct(value: number): string {
  return (value >= 0 ? "+" : "") + value.toFixed(2) + "%";
}

function formatVolume(value?: number): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  if (value >= 1e9) return (value / 1e9).toFixed(2) + "B";
  if (value >= 1e6) return (value / 1e6).toFixed(2) + "M";
  if (value >= 1e3) return (value / 1e3).toFixed(1) + "K";
  return value.toFixed(0);
}

function formatUpdated(quote: LandingQuote): string {
  const ms = quote.updatedAt ?? (quote.updated_at ? quote.updated_at * 1000 : undefined);
  if (!ms) return "";
  return (
    new Date(ms).toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "UTC",
    }) + " UTC"
  );
}

function Sparkline({ points, up, label }: { points: number[]; up: boolean; label: string }) {
  if (points.length < 2) return null;
  const width = 560;
  const height = 180;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const step = width / (points.length - 1);
  const coords = points.map((value, index) => {
    const x = index * step;
    const y = height - ((value - min) / span) * (height - 16) - 8;
    return [x, y] as const;
  });
  const line = coords
    .map(([x, y], index) => (index === 0 ? "M" : "L") + x.toFixed(1) + " " + y.toFixed(1))
    .join(" ");
  const area = line + " L" + width + " " + height + " L0 " + height + " Z";
  const stroke = up ? "var(--gain)" : "var(--loss)";
  const fill = up ? "var(--gain)" : "var(--loss)";
  return (
    <svg
      className="hero-chart"
      viewBox={"0 0 " + width + " " + height}
      role="img"
      aria-label={"Price history for " + label}
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id="hero-chart-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={fill} stopOpacity="0.22" />
          <stop offset="100%" stopColor={fill} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill="url(#hero-chart-fill)" />
      <path d={line} fill="none" stroke={stroke} strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function HeroArtifact({ quotes }: { quotes: LiveResource<LandingQuotesResponse> }) {
  const list = quotes.data?.quotes ?? [];
  const [activeSymbol, setActiveSymbol] = useState<string | null>(null);
  const active = list.find((quote) => quote.symbol === activeSymbol) ?? list[0];

  if (quotes.status === "loading" && list.length === 0) {
    return (
      <div className="hero-artifact" aria-label="Live market chart">
        <div className="hero-artifact-state">Loading live quotes…</div>
      </div>
    );
  }

  if (!active) {
    return (
      <div className="hero-artifact" aria-label="Live market chart">
        <div className="hero-artifact-state">
          <span>Live quotes unavailable.</span>
          <button type="button" className="landing-link-btn" onClick={quotes.retry}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  const updated = formatUpdated(active);
  const up = active.pct >= 0;

  return (
    <div className="hero-artifact" aria-label="Live market chart">
      <div className="hero-artifact-head">
        <div className="hero-symbols" role="group" aria-label="Chart symbol">
          {list.map((quote) => (
            <button
              key={quote.symbol}
              type="button"
              className={"hero-symbol" + (quote.symbol === active.symbol ? " is-active" : "")}
              aria-pressed={quote.symbol === active.symbol}
              onClick={() => setActiveSymbol(quote.symbol)}
            >
              {quote.symbol}
            </button>
          ))}
        </div>
        <span className="hero-artifact-source">{active.source}</span>
      </div>
      <div className="hero-quote">
        <strong className="hero-quote-price">{formatPrice(active.price)}</strong>
        <span className={"hero-quote-change " + (up ? "is-up" : "is-down")}>
          {formatPct(active.pct)}
        </span>
      </div>
      <Sparkline points={active.spark} up={up} label={active.symbol} />
      <dl className="hero-quote-stats">
        <div>
          <dt>Open</dt>
          <dd>{active.open !== undefined ? formatPrice(active.open) : "—"}</dd>
        </div>
        <div>
          <dt>High</dt>
          <dd>{active.high !== undefined ? formatPrice(active.high) : "—"}</dd>
        </div>
        <div>
          <dt>Low</dt>
          <dd>{active.low !== undefined ? formatPrice(active.low) : "—"}</dd>
        </div>
        <div>
          <dt>Volume</dt>
          <dd>{formatVolume(active.volume)}</dd>
        </div>
      </dl>
      <div className="hero-artifact-foot">
        <span>Source: {active.source}</span>
        {updated ? <span>Updated {updated}</span> : null}
      </div>
    </div>
  );
}

export function Hero({
  summary,
  quotes,
}: {
  summary: LiveResource<LandingSummary>;
  quotes: LiveResource<LandingQuotesResponse>;
}) {
  const counts = summary.data?.counts;
  const version = summary.data?.service.version;

  return (
    <section className="landing-hero" id="top" aria-labelledby="hero-title">
      <div className="landing-wrap">
        <div className="hero-grid">
          <div className="hero-copy">
            <h1 id="hero-title" className="hero-title">
              <span className="hero-title-line">Ask in plain English</span>{" "}
              <span className="hero-title-line hero-title-accent">Backtest the idea</span>
            </h1>

            <p className="hero-lede">
              Every backtest, chart and journal entry shows its source, bars, fills and fees.
            </p>

            <div className="hero-actions">
              <Link to="/app" className="landing-btn landing-btn--primary">
                Launch the agent
              </Link>
            </div>
          </div>

          <HeroArtifact quotes={quotes} />
        </div>

        <div className="hero-proof" role="group" aria-label="Live system counts">
          <ProofItem value={counts?.data_sources ?? null} label="Data sources" />
          <ProofItem value={counts?.engines ?? null} label="Backtest engines" note="+ options" />
          <ProofItem value={counts?.alphas ?? null} label="Alphas" />
          <ProofItem value={counts?.desk_templates ?? null} label="Workflows" />
          <ProofItem value={counts?.broker_connectors ?? null} label="Broker connectors" />
          <div className="hero-proof-status">
            {summary.status === "unavailable" ? (
              <>
                <span>Live counts unavailable.</span>
                <button type="button" className="landing-link-btn" onClick={summary.retry}>
                  Retry
                </button>
              </>
            ) : version ? (
              <span className="hero-version">API v{version}</span>
            ) : (
              <span className="hero-version">Reading live counts…</span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
