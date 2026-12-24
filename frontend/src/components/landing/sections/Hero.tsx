import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { motion, useReducedMotion, useScroll, useTransform } from "motion/react";
import type { LiveResource } from "@/hooks/useLiveResource";
import type { LandingSummary } from "@/lib/landingApi";
import { AnimatedNumber } from "@/components/common/AnimatedNumber";
import { LiveBadge } from "../primitives/LiveBadge";

function HeroMotionBackground({ reduce }: { reduce: boolean }) {
  const bgRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const { scrollYProgress } = useScroll({
    target: bgRef,
    offset: ["start start", "end start"],
  });
  const mediaY = useTransform(scrollYProgress, [0, 1], [0, -28]);
  const mediaScale = useTransform(scrollYProgress, [0, 1], [1, 1.06]);

  useEffect(() => {
    if (reduce) return;
    const video = videoRef.current;
    if (!video) return;
    if (video.readyState >= 3) setReady(true);
    const onReady = () => setReady(true);
    video.addEventListener("canplay", onReady);

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(
        ([entry]) => {
          if (!entry) return;
          if (entry.isIntersecting) {
            if (video.readyState >= 2 && video.paused) {
              try {
                const started = video.play();
                if (started && typeof started.catch === "function") started.catch(() => {});
              } catch {
                /* autoplay can be blocked; the poster frame stays visible */
              }
            }
          } else {
            video.pause();
          }
        },
        { threshold: 0.05 },
      );
      observer.observe(video);
    }

    return () => {
      video.removeEventListener("canplay", onReady);
      observer?.disconnect();
    };
  }, [reduce]);

  return (
    <div className="hero-motion-bg" aria-hidden="true" ref={bgRef}>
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
      <motion.div
        className="hero-motion-plane"
        style={reduce ? undefined : { y: mediaY, scale: mediaScale }}
      >
        {reduce ? (
          <img
            className="hero-motion-media is-ready"
            src="/landing/hero-motion-bg-poster.jpg"
            alt=""
            draggable={false}
          />
        ) : (
          <video
            ref={videoRef}
            className={`hero-motion-media${ready ? " is-ready" : ""}`}
            src="/landing/hero-motion-bg.mp4"
            poster="/landing/hero-motion-bg-poster.jpg"
            autoPlay
            muted
            loop
            playsInline
            preload="auto"
            tabIndex={-1}
            onCanPlay={() => setReady(true)}
            onError={() => setReady(true)}
          />
        )}
      </motion.div>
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
  const copyY = useTransform(scrollYProgress, [0, 1], [0, 32]);

  return (
    <section className="landing-hero" id="top" aria-labelledby="hero-title" ref={heroRef}>
      <HeroMotionBackground reduce={Boolean(reduce)} />
      <div className="landing-wrap">
        <div className="hero-grid">
          <motion.div className="hero-copy" style={reduce ? undefined : { y: copyY }}>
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
              <LiveBadge
                status={summary.status}
                updatedAt={summary.updatedAt}
                source={`API v${version}`}
              />
            ) : (
              <span className="hero-version">Reading live counts…</span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
