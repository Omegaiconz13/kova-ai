import { useRef } from "react";
import { Link } from "react-router";
import { ArrowRight, Braces, Cpu, Layers, LineChart, ScanSearch } from "lucide-react";
import { motion, useReducedMotion, useScroll, useTransform } from "motion/react";
import { BrandMark } from "@/components/common/BrandMark";
import SplitText from "@/components/reactbits/SplitText/SplitText";
import DotGrid from "@/components/reactbits/DotGrid/DotGrid";
import Magnet from "@/components/reactbits/Magnet/Magnet";
import SpotlightCard from "@/components/reactbits/SpotlightCard/SpotlightCard";
import { TradingViewTickerTape } from "@/components/tradingview/TradingViewTickerTape";

/* Palette: 60% #000000 · 30% #0B0B0D / #141418 · borders #232329
   text #F5F5F7 · muted #8E8E95 · 10% #E50914 (CTA) and #38BDF8 (micro-accent). */

const CAPABILITIES = [
  {
    icon: Braces,
    title: "Natural-Language Backtesting",
    body:
      "Test equity, crypto and options ideas across 13 market engines without writing boilerplate.",
    accent: "#E50914",
  },
  {
    icon: Layers,
    title: "Multi-Agent Research Swarm",
    body:
      "Macro, quant, risk and catalyst workers collaborate with full tool traces and citations.",
    accent: "#38BDF8",
  },
  {
    icon: ScanSearch,
    title: "Trade Journal Diagnostics",
    body:
      "Import broker history to spot behavioural leaks like premature exits and momentum chasing.",
    accent: "#E50914",
  },
  {
    icon: LineChart,
    title: "Paper & Shadow Accounts",
    body:
      "Forward-test strategies with hard kill-switches and read-only broker guards.",
    accent: "#38BDF8",
  },
];

const TRACE = [
  { step: "Route", detail: "Pick the market engine and data source" },
  { step: "Ground", detail: "Fetch bars, check the dates and the source" },
  { step: "Backtest", detail: "Run the rules with next-bar fills and fees" },
  { step: "Report", detail: "Return, Sharpe and drawdown with every fill" },
];

const fadeUp = {
  initial: { opacity: 0, y: 24 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true, margin: "-80px" },
  transition: { duration: 0.6, ease: [0.16, 1, 0.3, 1] as const },
};

const capabilitiesContainer = {
  hidden: {},
  show: { transition: { staggerChildren: 0.05 } },
};

const capabilityItem = {
  hidden: { opacity: 0, y: 24 },
  show: { opacity: 1, y: 0, transition: { duration: 0.5, ease: [0.16, 1, 0.3, 1] as const } },
};

function LaunchButton({ size = "md" }: { size?: "md" | "lg" }) {
  const pad = size === "lg" ? "px-6 py-3 text-[15px]" : "px-5 py-2.5 text-sm";
  return (
    <motion.span
      className="inline-block"
      whileHover={{ y: -1 }}
      whileTap={{ scale: 0.97 }}
      transition={{ duration: 0.16 }}
    >
      <Link
        to="/app"
        className={`group inline-flex items-center gap-2 rounded-lg bg-[#E50914] font-semibold text-white transition-colors hover:bg-[#FF2230] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914]/60 focus-visible:ring-offset-2 focus-visible:ring-offset-black ${pad}`}
      >
        Launch Terminal
        <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
      </Link>
    </motion.span>
  );
}

export function LandingPage() {
  const heroRef = useRef<HTMLElement>(null);
  const reduceMotion = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: heroRef, offset: ["start start", "end start"] });
  const terminalScale = useTransform(scrollYProgress, [0, 1], reduceMotion ? [1, 1] : [1, 0.94]);
  const terminalY = useTransform(scrollYProgress, [0, 1], reduceMotion ? [0, 0] : [0, 40]);

  return (
      <div className="min-h-screen bg-black text-[#F5F5F7] antialiased">
        {/* Navbar */}
        <header className="sticky top-0 z-40 border-b border-[#232329]/70 bg-black/80 backdrop-blur">
          <nav aria-label="Main" className="mx-auto flex h-16 w-full max-w-6xl items-center gap-4 px-5 sm:px-8">
            <Link to="/" aria-label="Kova AI home" className="flex shrink-0 items-center gap-2.5">
              <BrandMark className="h-7 w-7" />
              <span className="text-[15px] font-semibold tracking-tight">Kova AI</span>
            </Link>

            <div className="ms-auto hidden items-center gap-8 text-sm text-[#8E8E95] md:flex">
              <a href="#capabilities" className="transition-colors hover:text-[#F5F5F7]">Capabilities</a>
              <a href="#architecture" className="transition-colors hover:text-[#F5F5F7]">Architecture</a>
            </div>

            <div className="ms-auto md:ms-0">
              <LaunchButton />
            </div>
          </nav>
        </header>

        {/* Live market strip: free TradingView tape, transparent on black. */}
        <div className="border-b border-[#232329]/70 bg-black">
          <div className="mx-auto w-full max-w-6xl px-5 sm:px-8">
            <TradingViewTickerTape />
          </div>
        </div>

        <main>
          {/* Hero */}
          <section ref={heroRef} className="relative isolate overflow-hidden">
            <div className="absolute inset-0 -z-10" aria-hidden="true">
              <DotGrid
                className="h-full w-full"
                dotSize={2}
                gap={26}
                baseColor="#232329"
                activeColor="#E50914"
                proximity={170}
                strength={0.9}
                opacity={0.75}
                glow={0.35}
              />
              <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_0%,transparent_0%,#000_78%)]" />
            </div>

            <div className="mx-auto grid w-full max-w-6xl gap-14 px-5 pb-20 pt-16 sm:px-8 sm:pt-24 lg:grid-cols-[1.05fr_0.95fr] lg:items-center lg:gap-12">
              <motion.div {...fadeUp}>
                <span className="inline-flex items-center gap-2 rounded-full border border-[#38BDF8]/30 bg-[#38BDF8]/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#38BDF8]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#38BDF8]" aria-hidden="true" />
                  Autonomous Trading Copilot
                </span>

                <SplitText
                  text="Turn market hunches into tested strategies."
                  tag="h1"
                  effect="rise"
                  splitType="words"
                  trigger="load"
                  delay={0.1}
                  duration={0.8}
                  staggerFrom="start"
                  textAlign="start"
                  className="mt-6 max-w-[15ch] text-[40px] font-semibold leading-[1.03] tracking-[-0.035em] sm:text-[64px]"
                />

                <p className="mt-6 max-w-xl text-[17px] leading-relaxed text-[#8E8E95]">
                  Kova AI turns one plain-English question into a backtested strategy with every data
                  source, fill and metric open to inspection.
                </p>

                <div className="mt-9 flex flex-wrap items-center gap-4">
                  <Magnet padding={48} magnetStrength={16} wrapperClassName="inline-block">
                    <LaunchButton size="lg" />
                  </Magnet>
                  <a
                    href="#capabilities"
                    className="inline-flex items-center gap-2 rounded-lg border border-[#232329] px-5 py-3 text-sm font-medium text-[#F5F5F7] transition-colors hover:border-[#38BDF8]/40 hover:bg-[#141418]"
                  >
                    View Capabilities
                  </a>
                </div>

                <p className="mt-8 text-xs text-[#8E8E95]">
                  Research and paper trading only. Live orders stay behind your mandate and kill switch.
                </p>
              </motion.div>

              {/* Terminal preview */}
              <motion.div {...fadeUp} transition={{ ...fadeUp.transition, delay: 0.12 }}>
                <motion.div
                  className="overflow-hidden rounded-2xl border border-[#232329] bg-[#0B0B0D] shadow-[0_30px_80px_-40px_rgba(0,0,0,0.9)]"
                  style={{ scale: terminalScale, y: terminalY, transformOrigin: "center top" }}
                >
                  <div className="flex items-center gap-2 border-b border-[#232329] px-4 py-3">
                    <span className="h-2.5 w-2.5 rounded-full bg-[#232329]" aria-hidden="true" />
                    <span className="h-2.5 w-2.5 rounded-full bg-[#232329]" aria-hidden="true" />
                    <span className="h-2.5 w-2.5 rounded-full bg-[#E50914]" aria-hidden="true" />
                    <span className="ms-2 font-mono text-[11px] text-[#8E8E95]">kova — terminal</span>
                  </div>

                  <div className="space-y-4 p-5 font-mono text-[12.5px] leading-relaxed">
                    <p className="rounded-lg border border-[#232329] bg-[#141418] px-3 py-2 text-[#F5F5F7]">
                      <span className="text-[#E50914]">❯</span> Backtest BTC-USDT 20/50 MA over 2024
                    </p>

                    <ol className="space-y-1.5 text-[#8E8E95]">
                      {TRACE.map((t, i) => (
                        <li key={t.step} className="flex gap-2">
                          <span className="text-[#38BDF8]">{String(i + 1).padStart(2, "0")}</span>
                          <span className="text-[#F5F5F7]">{t.step}</span>
                          <span className="truncate">· {t.detail}</span>
                        </li>
                      ))}
                    </ol>

                    <div className="grid grid-cols-3 gap-2 pt-1">
                      {[
                        { label: "Return", value: "+18.6%", tone: "#22C55E" },
                        { label: "Sharpe", value: "1.94", tone: "#F5F5F7" },
                        { label: "Max DD", value: "-7.4%", tone: "#E50914" },
                      ].map((m) => (
                        <div key={m.label} className="rounded-lg border border-[#232329] bg-black px-3 py-2">
                          <p className="text-[10px] uppercase tracking-wider text-[#8E8E95]">{m.label}</p>
                          <p className="mt-0.5 text-[15px] font-semibold" style={{ color: m.tone }}>
                            {m.value}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                </motion.div>
              </motion.div>
            </div>
          </section>

          {/* Capabilities */}
          <section id="capabilities" className="border-t border-[#232329]/70 py-20">
            <div className="mx-auto w-full max-w-6xl px-5 sm:px-8">
              <motion.div {...fadeUp} className="max-w-2xl">
                <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#E50914]">Capabilities</p>
                <h2 className="mt-3 text-3xl font-semibold tracking-tight sm:text-[40px]">
                  Four tools, one evidence trail
                </h2>
                <p className="mt-4 text-[15px] leading-relaxed text-[#8E8E95]">
                  Every number in a Kova AI report points back to the bars, the run and the rule that
                  produced it.
                </p>
              </motion.div>

              <motion.div
                className="mt-12 grid gap-5 sm:grid-cols-2"
                variants={capabilitiesContainer}
                initial="hidden"
                whileInView="show"
                viewport={{ once: true, amount: 0.2 }}
              >
                {CAPABILITIES.map((item) => {
                  const Icon = item.icon;
                  return (
                    <motion.div key={item.title} variants={capabilityItem}>
                      <SpotlightCard
                        spotlightColor={item.accent}
                        intensity={0.16}
                        spotlightSize={320}
                        borderGlow={0.5}
                        className="h-full p-6"
                        style={{
                          "--spotlight-card-surface": "#0B0B0D",
                          "--spotlight-card-border": "#232329",
                        } as React.CSSProperties}
                      >
                        <span
                          className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#232329] bg-[#141418]"
                          style={{ color: item.accent }}
                        >
                          <Icon className="h-5 w-5" aria-hidden="true" />
                        </span>
                        <h3 className="mt-4 text-[17px] font-semibold tracking-tight">{item.title}</h3>
                        <p className="mt-2 text-sm leading-relaxed text-[#8E8E95]">{item.body}</p>
                      </SpotlightCard>
                    </motion.div>
                  );
                })}
              </motion.div>
            </div>
          </section>

          {/* Architecture */}
          <section id="architecture" className="border-t border-[#232329]/70 py-20">
            <div className="mx-auto w-full max-w-6xl px-5 sm:px-8">
              <motion.div {...fadeUp} className="max-w-2xl">
                <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#38BDF8]">Architecture</p>
                <h2 className="mt-3 text-3xl font-semibold tracking-tight sm:text-[40px]">
                  A pipeline you can audit
                </h2>
                <p className="mt-4 text-[15px] leading-relaxed text-[#8E8E95]">
                  Each question runs the same four stages, so a result can be reproduced later.
                </p>
              </motion.div>

              <ol className="mt-12 grid gap-4 md:grid-cols-4">
                {TRACE.map((t, i) => (
                  <motion.li
                    key={t.step}
                    {...fadeUp}
                    transition={{ ...fadeUp.transition, delay: i * 0.06 }}
                    className="relative rounded-xl border border-[#232329] bg-[#0B0B0D] p-5"
                  >
                    <span className="font-mono text-[11px] text-[#E50914]">{String(i + 1).padStart(2, "0")}</span>
                    <h3 className="mt-2 flex items-center gap-1.5 text-[15px] font-semibold tracking-tight">
                      <Cpu className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
                      {t.step}
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-[#8E8E95]">{t.detail}</p>
                  </motion.li>
                ))}
              </ol>

              <motion.div
                {...fadeUp}
                className="mt-10 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#232329] bg-[#0B0B0D] px-6 py-5"
              >
                <p className="text-sm text-[#F5F5F7]">Start with the BTC-USDT example, or bring your own idea.</p>
                <LaunchButton />
              </motion.div>
            </div>
          </section>
        </main>

        {/* Footer */}
        <footer className="border-t border-[#232329]/70 py-10">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-5 sm:px-8 md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-2.5">
              <BrandMark className="h-6 w-6" />
              <p className="text-sm font-semibold tracking-tight">Kova AI</p>
            </div>

            <nav aria-label="Footer" className="flex flex-wrap items-center gap-6 text-sm text-[#8E8E95]">
              <a href="#capabilities" className="transition-colors hover:text-[#F5F5F7]">Capabilities</a>
              <a href="#architecture" className="transition-colors hover:text-[#F5F5F7]">Architecture</a>
              <Link to="/app" className="transition-colors hover:text-[#F5F5F7]">Launch Terminal</Link>
            </nav>

            <p className="text-xs text-[#8E8E95]">
              © 2026 Kova AI · Open source under the MIT licence ·{" "}
              <a
                href="https://www.tradingview.com/"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2 transition-colors hover:text-[#F5F5F7]"
              >
                Charts powered by TradingView
              </a>
            </p>
          </div>
        </footer>
      </div>
  );
}
