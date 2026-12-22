import { useRef } from "react";
import { Link } from "react-router";
import { motion, useReducedMotion, useScroll, useTransform } from "motion/react";
import type { LiveResource } from "@/hooks/useLiveResource";
import type { LandingSummary } from "@/lib/landingApi";
import { AnimatedNumber } from "@/components/common/AnimatedNumber";

function HeroMotionBackground() {
  const reduce = useReducedMotion();

  return (
    <div className="hero-motion-bg" aria-hidden="true">
      <svg className="hero-motion-filter" focusable="false">
        <defs>
          <filter id="hero-wave-tint" colorInterpolationFilters="sRGB">
            <feColorMatrix
              type="matrix"
              values="0.22 0 0 0 0  0.74 0 0 0 0  0.97 0 0 0 0  0 0 0 1 0"
            />
          </filter>
        </defs>
      </svg>
      {reduce ? (
        <img
          className="hero-motion-media"
          src="/landing/hero-motion-bg-poster.jpg"
          alt=""
          draggable="false"
        />
      ) : (
        <video
          className="hero-motion-media"
          src="/landing/hero-motion-bg.mp4"
          poster="/landing/hero-motion-bg-poster.jpg"
          autoPlay
          muted
          loop
          playsInline
          preload="auto"
        />
      )}
      <div className="hero-motion-overlay" />
    </div>
  );
}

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

export function Hero({ summary }: { summary: LiveResource<LandingSummary> }) {
  const counts = summary.data?.counts;
  const version = summary.data?.service.version;
  const reduce = useReducedMotion();
  const heroRef = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({
    target: heroRef,
    offset: ["start start", "end start"],
  });
  const copyY = useTransform(scrollYProgress, [0, 1], [0, 36]);

  return (
    <section className="landing-hero" id="top" aria-labelledby="hero-title" ref={heroRef}>
      <HeroMotionBackground />
      <div className="landing-wrap">
        <div className="hero-grid">
          <motion.div className="hero-copy" style={reduce ? undefined : { y: copyY }}>
            <span className="landing-kicker hero-kicker">Self-hosted research terminal</span>

            <h1 id="hero-title" className="hero-title">
              <span className="hero-title-line">Ask in plain English</span>{" "}
              <span className="hero-title-line hero-title-accent">Backtest the idea</span>
            </h1>

            <p className="hero-lede">
              Kova turns a market question into a backtest, a chart review or a journal diagnosis.
              Every result shows the source, bars, fills and fees behind it.
            </p>

            <div className="hero-flow" aria-hidden="true">
              <span>Ask</span>
              <i />
              <span>Backtest</span>
              <i />
              <span>Review</span>
              <i />
              <span>Journal</span>
            </div>

            <ul className="hero-trust" aria-label="Product facts">
              <li>Open source</li>
              <li>MIT</li>
              <li>Self-hosted</li>
              <li>Paper and shadow first</li>
            </ul>

            <div className="hero-actions">
              <Link to="/app" className="landing-btn landing-btn--primary">
                Launch the agent
              </Link>
              <a href="#evidence" className="landing-btn landing-btn--ghost">
                Browse the library
              </a>
            </div>
          </motion.div>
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
