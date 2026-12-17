import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Link } from "react-router";
import { motion, useScroll, useSpring } from "motion/react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  Check,
  LineChart,
  Menu,
  Pause,
  Play,
  RotateCcw,
  Scale,
  ShieldCheck,
  X,
  type LucideIcon,
} from "lucide-react";
import { BrandMark } from "@/components/common/BrandMark";
import CountUp from "@/components/landing/CountUp";
import CursorSwarm from "@/components/landing/CursorSwarm";
import RotatingText from "@/components/landing/RotatingText";
import ScrollVelocity from "@/components/landing/ScrollVelocity";
import "./LandingPage.css";

// React Bits WebGL field for the closing red spread. It loads in its own chunk.
const PatternWaves = lazy(() => import("@/components/landing/PatternWaves"));

const GITHUB_URL = "https://github.com/Omegaiconz13/kova-ai";

const NAV_LINKS = [
  { label: "The desk", href: "#product" },
  { label: "Try it", href: "#lab" },
  { label: "Method", href: "#why" },
  { label: "Questions", href: "#faq" },
];

/* ------------------------------------------------------------------ */
/* Small hooks                                                         */
/* ------------------------------------------------------------------ */

function useReducedMotionFlag() {
  const [reduced, setReduced] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(query.matches);
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  return reduced;
}

function useUtcClock() {
  const [time, setTime] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setTime(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return time.toLocaleTimeString("en-GB", { timeZone: "UTC", hour12: false });
}

function supportsWebGl2() {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

const EASE_OUT = [0.16, 1, 0.3, 1] as const;
const STAGE_RISE = {
  hidden: { opacity: 0, y: 30, filter: "blur(18px)" },
  show: { opacity: 1, y: 0, filter: "blur(0px)" },
};
/* ms from hero mount until the night stage turns into cream paper. */
const STAGE_FLIP_MS = 5200;

function ScrollProgress() {
  const reduce = useReducedMotionFlag();
  const { scrollYProgress } = useScroll();
  const smoothed = useSpring(scrollYProgress, { stiffness: 160, damping: 32, mass: 0.3 });
  return (
    <motion.div
      className="kv-progress"
      aria-hidden="true"
      style={{ scaleX: reduce ? scrollYProgress : smoothed }}
    />
  );
}

/* ------------------------------------------------------------------ */
/* Masthead                                                            */
/* ------------------------------------------------------------------ */

function Masthead() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const clock = useUtcClock();
  const headerRef = useRef<HTMLElement>(null);
  const burgerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        burgerRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    const focusTimer = window.setTimeout(() => {
      menuRef.current?.querySelector<HTMLElement>("a, button")?.focus();
    }, 40);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
      window.clearTimeout(focusTimer);
    };
  }, [open]);

  useEffect(() => {
    const query = window.matchMedia("(min-width: 981px)");
    const onChange = (event: MediaQueryListEvent) => {
      if (event.matches) setOpen(false);
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const trapFocus = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (!open || event.key !== "Tab") return;
    const nodes = headerRef.current?.querySelectorAll<HTMLElement>("a[href], button:not([disabled])");
    if (!nodes || nodes.length === 0) return;
    const list = Array.from(nodes).filter((node) => node.offsetParent !== null || node === burgerRef.current);
    const first = list[0];
    const last = list[list.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const close = () => setOpen(false);

  return (
    <header
      ref={headerRef}
      className={`kv-mast ${scrolled ? "is-scrolled" : ""} ${open ? "is-open" : ""}`}
      onKeyDown={trapFocus}
    >
      <div className="kv-mast-meta">
        <div className="kv-wrap kv-mast-meta-in">
          <span>Vol. 01 — A self-hosted research desk</span>
          <span className="kv-mast-meta-mid">Research &amp; paper trading only</span>
          <span>{clock} UTC</span>
        </div>
      </div>

      <div className="kv-wrap kv-mast-main">
        <Link aria-label="Kova AI home" className="kv-brand" to="/" onClick={close}>
          <BrandMark className="kv-mark" />
          <span className="kv-brand-word">
            Kova<span> AI</span>
          </span>
        </Link>

        <nav className="kv-nav" aria-label="Primary">
          {NAV_LINKS.map((link) => (
            <a key={link.href} href={link.href}>
              {link.label}
            </a>
          ))}
        </nav>

        <div className="kv-mast-actions">
          <Link className="kv-open" to="/app">
            Open Kova
            <ArrowUpRight size={15} aria-hidden="true" />
          </Link>
          <button
            ref={burgerRef}
            type="button"
            className="kv-burger"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            aria-controls="kv-menu"
            onClick={() => setOpen((value) => !value)}
          >
            {open ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {open && (
        <div ref={menuRef} id="kv-menu" className="kv-menu" role="dialog" aria-modal="true" aria-label="Site menu">
          <nav className="kv-menu-links" aria-label="Mobile">
            {NAV_LINKS.map((link, index) => (
              <a key={link.href} href={link.href} onClick={close}>
                <span className="kv-menu-no">0{index + 1}</span>
                {link.label}
                <ArrowUpRight size={22} aria-hidden="true" />
              </a>
            ))}
          </nav>
          <div className="kv-menu-foot">
            <Link className="kv-btn kv-btn--ink" to="/app" onClick={close}>
              Open Kova
              <ArrowUpRight size={16} aria-hidden="true" />
            </Link>
            <p>Self-hosted AI research desk. Research and paper trading only.</p>
          </div>
        </div>
      )}
    </header>
  );
}

/* ------------------------------------------------------------------ */
/* Hero                                                                */
/* ------------------------------------------------------------------ */

function Hero() {
  const handRef = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotionFlag();
  const [entered, setEntered] = useState(false);
  const [paper, setPaper] = useState(false);

  // One frame after mount, start the CSS entrances (hand slides in, copy rises).
  useEffect(() => {
    const raf = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  // After the flock settles, the night stage turns into a sheet of paper.
  useEffect(() => {
    if (reduce) {
      setPaper(true);
      return;
    }
    const flip = window.setTimeout(() => setPaper(true), STAGE_FLIP_MS);
    return () => window.clearTimeout(flip);
  }, [reduce]);

  return (
    <section
      className={`kv-hero kv-stage ${entered ? "is-in" : ""} ${paper ? "is-paper" : ""}`}
      id="top"
      aria-labelledby="kv-hero-title"
    >
      <motion.h1
        id="kv-hero-title"
        className="kv-stage-title"
        initial={reduce ? false : "hidden"}
        animate="show"
        transition={{ staggerChildren: 0.12, delayChildren: 0.1 }}
      >
        <motion.span
          className="kv-stage-line"
          variants={STAGE_RISE}
          transition={{ duration: 1.05, ease: EASE_OUT }}
        >
          Human, meet
        </motion.span>
        <motion.span
          className="kv-stage-line"
          variants={STAGE_RISE}
          transition={{ duration: 1.05, ease: EASE_OUT, delay: 0.1 }}
        >
          Kova<span className="kv-stage-dot">.</span>
        </motion.span>
      </motion.h1>

      <div ref={handRef} className="kv-stage-hand" aria-hidden="true">
        <div className="kv-stage-hand-in">
          <img
            className="kv-stage-hand-img kv-stage-hand-dark"
            src="/landing/hand-dark.webp"
            width={954}
            height={416}
            alt=""
            fetchPriority="high"
            decoding="async"
          />
          <img
            className="kv-stage-hand-img kv-stage-hand-paper"
            src="/landing/hand-paper.webp"
            width={954}
            height={416}
            alt=""
            decoding="async"
          />
        </div>
      </div>

      <CursorSwarm className="kv-swarm" paper={paper} reduce={reduce} anchorRef={handRef} startDelay={1000} />

      <div className="kv-stage-copy">
        <div className="kv-stage-copy-in">
          <div className="kv-kicker kv-kicker--rot kv-stage-kicker">
            <span className="kv-kicker-label">Show the work on</span>
            <RotatingText
              texts={["market research", "risk checks", "backtests", "paper trading"]}
              rotationInterval={2800}
              transition={{ type: "spring", damping: 28, stiffness: 340 }}
              initial={{ y: "45%", opacity: 1 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: "-45%", opacity: 0, transition: { duration: 0.05, ease: "easeOut" } }}
              mainClassName="kv-rotator"
              splitLevelClassName="kv-rotator-word"
              elementLevelClassName="kv-rotator-char"
              staggerDuration={0.008}
              staggerFrom="first"
              loop
              auto={!reduce}
              pauseOnHover
            />
          </div>

          <p className="kv-stage-deck">
            Kova is a self-hosted research desk. Ask a market question in plain English, and Kova pulls
            the data, runs the numbers, checks the risk and keeps the receipts.
          </p>

          <div className="kv-stage-actions">
            <Link className="kv-btn kv-stage-btn" to="/app">
              Open Kova
              <ArrowUpRight size={17} aria-hidden="true" />
            </Link>
            <a className="kv-link kv-stage-link" href="#lab">
              Try the desk on paper
              <ArrowDown size={15} aria-hidden="true" />
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Ticker strip                                                        */
/* ------------------------------------------------------------------ */

const TICKER_WORDS = ["Read the filing", "Form a hunch", "Size the risk", "Write it down", "Paper it"];

const TICKER_COPY = (
  <span className="kv-ticker-copy">
    {TICKER_WORDS.map((word) => (
      <span className="kv-ticker-item" key={word}>
        <em>{word}</em>
        <i aria-hidden="true">✦</i>
      </span>
    ))}
  </span>
);

function TickerStrip() {
  return (
    <div
      className="kv-ticker"
      role="marquee"
      aria-label="The desk loop: read the filing, form a hunch, size the risk, write it down, paper it."
    >
      <ScrollVelocity
        texts={[TICKER_COPY]}
        velocity={90}
        numCopies={4}
        damping={40}
        stiffness={320}
        gap={26}
        pauseOnHover
        className="kv-ticker-text"
        parallaxClassName="kv-ticker-track"
        scrollerClassName="kv-ticker-scroller"
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Spec strip                                                          */
/* ------------------------------------------------------------------ */

type SpecItem = { value: string; label: string; count?: number; suffix?: string };

const SPEC_ITEMS: SpecItem[] = [
  { value: "26", label: "market data sources", count: 26 },
  { value: "3", label: "specialist agents on every call", count: 3 },
  { value: "v6", label: "Pine Script editor beside the chart" },
  { value: "100%", label: "paper orders kept local", count: 100, suffix: "%" },
  { value: "MIT", label: "self-hosted and open source" },
];

function SpecStrip() {
  const reduce = useReducedMotionFlag();
  return (
    <section className="kv-spec" aria-label="Kova at a glance">
      <div className="kv-wrap kv-spec-grid">
        {SPEC_ITEMS.map((item) => (
          <div className="kv-spec-cell" key={item.label}>
            <strong>
              {item.count !== undefined && !reduce ? (
                <CountUp to={item.count} from={0} duration={1.5} suffix={item.suffix} delay={0.05} />
              ) : (
                item.value
              )}
            </strong>
            <span>{item.label}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Thesis                                                              */
/* ------------------------------------------------------------------ */

const RULES = [
  {
    n: "01",
    title: "Ask in plain English.",
    text: "Charts, filings, scripts and your own fills are fair game.",
  },
  {
    n: "02",
    title: "Watch three agents disagree.",
    text: "Quant finds the signal. Risk tries to break it. The Chair writes the call.",
  },
  {
    n: "03",
    title: "Check before you bet.",
    text: "Backtests report sample size and confidence — not just a pretty curve.",
  },
  {
    n: "04",
    title: "Keep the receipt.",
    text: "Paper fills and journal notes stay on your machine.",
  },
];

function Thesis() {
  return (
    <section className="kv-why" id="why" aria-labelledby="kv-why-title">
      <div className="kv-wrap">
        <div className="kv-sec-rail">
          <span className="kv-sec-no">00</span>
          <span className="kv-sec-label">The thesis</span>
          <span className="kv-sec-line" aria-hidden="true" />
        </div>

        <div className="kv-why-grid">
          <div className="kv-why-copy">
            <h2 id="kv-why-title" className="kv-h2">
              A hunch is just a question.
              <br />
              Kova helps you <em>prove</em> the answer.
            </h2>
            <div className="kv-why-cols">
              <p className="kv-drop">
                Most tools hand you a signal and ask for trust. Kova shows the work: the bars, the
                backtest, the risk, and the reasoning that ties them together.
              </p>
              <div className="kv-why-side">
                <p>
                  Ask in plain English. Challenge the answer. Run it again. When the evidence holds up,
                  you can act on it — and when it doesn&rsquo;t, you find out before the market teaches
                  you.
                </p>
                <a className="kv-link" href="#lab">
                  See it on a live hunch
                  <ArrowDown size={15} aria-hidden="true" />
                </a>
              </div>
            </div>
          </div>

          <aside className="kv-why-aside" aria-label="How a call is made">
            <div className="kv-why-aside-head">
              <span className="kv-mini">How a call is made</span>
              <span className="kv-stamp" aria-hidden="true">
                Show
                <br />
                your work
              </span>
            </div>
            <ol className="kv-rules">
              {RULES.map((rule) => (
                <li key={rule.n}>
                  <span className="kv-rule-no">{rule.n}</span>
                  <div>
                    <strong>{rule.title}</strong>
                    <p>{rule.text}</p>
                  </div>
                </li>
              ))}
            </ol>
          </aside>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Workbench — drag a hunch into a tested thesis                       */
/* ------------------------------------------------------------------ */

type WorkbenchNote = {
  id: string;
  step: number;
  who: string;
  verb: string;
  text: string;
  tone: "blue" | "red" | "ink";
  icon: LucideIcon;
};

const WB_NOTES: WorkbenchNote[] = [
  {
    id: "quant",
    step: 1,
    who: "Quant",
    verb: "reads the tape",
    tone: "blue",
    icon: LineChart,
    text: "4H trend is up, 1H RSI cooled from 74 to 58, and price is 1.2 ATR above the 20 EMA. The easy entry has passed.",
  },
  {
    id: "risk",
    step: 2,
    who: "Risk",
    verb: "sizes the bet",
    tone: "red",
    icon: ShieldCheck,
    text: "A 67,200 entry with a 66,400 stop risks 0.5% of the paper book at the right size. Target 68,800 for 2R.",
  },
  {
    id: "chair",
    step: 3,
    who: "Chair",
    verb: "makes the call",
    tone: "ink",
    icon: Scale,
    text: "Wait for the 67,200 retest. Invalidate below 66,400. Target 68,800. Conviction 6/10.",
  },
];

const WB_STOPS = [
  { label: "Hunch", value: 0, no: "01" },
  { label: "Signal", value: 33, no: "02" },
  { label: "Risk", value: 66, no: "03" },
  { label: "Thesis", value: 100, no: "04" },
];

const WB_STATUS = ["Hunch", "Signal checked", "Risk sized", "Thesis ready"];

const WB_VERDICTS = [
  {
    title: "Listening to the hunch…",
    sub: "No levels. No sources. Just a feeling that BTC looks strong.",
  },
  {
    title: "Reading the tape…",
    sub: "Momentum is positive, but price is stretched. Chasing here is late.",
  },
  {
    title: "Sizing the risk…",
    sub: "A stop and a position size turn an opinion into a bounded bet.",
  },
  {
    title: "Wait for the retest.",
    sub: "Buy the 67,200 retest. Stop 66,400. Target 68,800. 2R, conviction 6/10.",
  },
];

const WB_CONVICTION = [0, 2, 4, 6];

const WB_EVIDENCE = [
  { label: "5 sources", step: 1 },
  { label: "3 tools", step: 2 },
  { label: "2 agent memos", step: 3 },
];

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

function Workbench() {
  const [progress, setProgress] = useState(0);
  const [playing, setPlaying] = useState(false);
  const rafRef = useRef<number | null>(null);
  const reduce = useReducedMotionFlag();

  const stage = progress >= 85 ? 3 : progress >= 55 ? 2 : progress >= 25 ? 1 : 0;
  const verdict = WB_VERDICTS[stage];
  const draw = clamp01(progress / 62);
  const levels = clamp01((progress - 22) / 26);
  const scenario = clamp01((progress - 55) / 35);
  const dot = clamp01((progress - 38) / 20);

  const stopRun = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setPlaying(false);
  };

  useEffect(
    () => () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  const runDesk = () => {
    if (playing) {
      stopRun();
      return;
    }
    if (reduce) {
      setProgress(100);
      return;
    }
    const from = progress >= 100 ? 0 : progress;
    setProgress(from);
    setPlaying(true);
    const started = performance.now();
    const duration = 2600;
    const tick = (now: number) => {
      const t = Math.min(1, (now - started) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setProgress(Math.round(from + (100 - from) * eased));
      if (t < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        rafRef.current = null;
        setPlaying(false);
      }
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const scrubTo = (value: number) => {
    stopRun();
    setProgress(value);
  };

  const onScrub = (value: number) => {
    stopRun();
    setProgress(Math.round(value));
  };

  const runLabel = playing ? "Stop" : progress >= 100 ? "Replay" : "Run the desk";

  return (
    <section className="kv-lab" id="lab" aria-labelledby="kv-lab-title">
      <div className="kv-wrap">
        <div className="kv-sec-rail">
          <span className="kv-sec-no">01</span>
          <span className="kv-sec-label">Try it yourself</span>
          <span className="kv-sec-line" aria-hidden="true" />
        </div>

        <div className="kv-lab-intro">
          <h2 id="kv-lab-title" className="kv-h2">
            Drag a hunch into a <em>tested thesis.</em>
          </h2>
          <p className="kv-lede">
            Scrub the ruler, or press Run, and watch the desk turn a vague feeling into a bounded,
            sourced plan.
          </p>
        </div>

        <div className="kv-sheet">
          <div className="kv-sheet-top">
            <span className="kv-sheet-meta">Kova Research Desk · BTCUSDT · 4H</span>
            <span className="kv-sheet-status" key={stage}>
              0{stage + 1} / 04 — {WB_STATUS[stage]}
            </span>
            <span className="kv-sheet-tag">Sample memo · not live data</span>
          </div>

          <div className="kv-sheet-grid">
            <div className="kv-sheet-left">
              <div className="kv-hunch-card">
                <span className="kv-mini">The hunch · 09:41</span>
                <p className="kv-hunch-text">
                  &ldquo;BTC looks <em>strong</em> here.&rdquo;
                </p>
                <span className="kv-hunch-by">— a gut feeling, five words</span>
              </div>

              <div className="kv-notes">
                {WB_NOTES.map((note) => {
                  const Icon = note.icon;
                  const active = stage >= note.step;
                  return (
                    <div key={note.id} className={`kv-note ${active ? "is-active" : ""}`} data-tone={note.tone}>
                      <span className="kv-note-mark" aria-hidden="true">
                        {active ? <Check size={13} /> : <Icon size={14} />}
                      </span>
                      <div className="kv-note-body">
                        <h3>
                          <em>{note.who}</em> {note.verb}
                        </h3>
                        <p>{note.text}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="kv-sheet-right">
              <article className={`kv-memo ${stage === 3 ? "is-tested" : ""}`}>
                <header className="kv-memo-head">
                  <div>
                    <span className="kv-mini">Kova AI · Desk note</span>
                    <strong>Research memo</strong>
                  </div>
                  <div className="kv-memo-meta">
                    <span>BTCUSDT · 4H</span>
                    <span>
                      Conviction <b key={stage}>{WB_CONVICTION[stage]}/10</b>
                    </span>
                  </div>
                </header>
                <div className="kv-memo-rule" aria-hidden="true" />

                <h3 className="kv-memo-verdict" key={`v-${stage}`}>
                  {verdict.title}
                </h3>
                <p className="kv-memo-sub" key={`s-${stage}`}>
                  {verdict.sub}
                </p>

                <div className="kv-sketch-wrap">
                  <svg className="kv-sketch" viewBox="0 0 520 184" aria-hidden="true" focusable="false">
                    <defs>
                      <pattern
                        id="kv-sketch-hatch"
                        width="6"
                        height="6"
                        patternUnits="userSpaceOnUse"
                        patternTransform="rotate(45)"
                      >
                        <line x1="0" y1="0" x2="0" y2="6" stroke="#0f6d95" strokeWidth="1" strokeOpacity="0.4" />
                      </pattern>
                    </defs>

                    <g opacity={levels}>
                      <line
                        x1="14"
                        y1="44"
                        x2="506"
                        y2="44"
                        stroke="#0f6d95"
                        strokeWidth="1.2"
                        strokeDasharray="5 5"
                      />
                      <rect
                        x="302"
                        y="100"
                        width="204"
                        height="26"
                        fill="url(#kv-sketch-hatch)"
                        stroke="#161614"
                        strokeOpacity="0.55"
                        strokeWidth="1"
                        strokeDasharray="4 4"
                      />
                      <line
                        x1="14"
                        y1="113"
                        x2="506"
                        y2="113"
                        stroke="#161614"
                        strokeOpacity="0.55"
                        strokeWidth="1"
                        strokeDasharray="4 5"
                      />
                      <line
                        x1="14"
                        y1="152"
                        x2="506"
                        y2="152"
                        stroke="#e50914"
                        strokeWidth="1.3"
                        strokeDasharray="6 4"
                      />
                    </g>

                    <path
                      d="M22 150 C 58 144, 80 116, 114 120 C 148 124, 166 78, 200 78 C 234 78, 244 100, 272 104 C 290 106, 298 111, 304 113 L 304 168 L 22 168 Z"
                      fill="url(#kv-sketch-hatch)"
                      opacity={draw * 0.9}
                    />
                    <path
                      d="M22 150 C 58 144, 80 116, 114 120 C 148 124, 166 78, 200 78 C 234 78, 244 100, 272 104 C 290 106, 298 111, 304 113"
                      fill="none"
                      stroke="#161614"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      pathLength={1}
                      strokeDasharray={1}
                      strokeDashoffset={1 - draw}
                    />
                    <path
                      d="M304 113 C 324 128, 344 133, 366 125 C 396 114, 410 68, 446 58 C 468 52, 488 46, 504 42"
                      fill="none"
                      stroke="#0f6d95"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeDasharray="5 5"
                      opacity={scenario}
                    />
                    <g opacity={dot}>
                      <circle cx="304" cy="113" r="8" fill="none" stroke="#e50914" strokeWidth="1.3" />
                      <circle cx="304" cy="113" r="3.4" fill="#e50914" />
                    </g>
                  </svg>
                  <span className="kv-sketch-hint" style={{ opacity: 1 - draw }}>
                    Waiting for the desk…
                  </span>
                  <span className="kv-stamp-test" aria-hidden="true">
                    Tested
                  </span>
                </div>

                <div className="kv-levels" style={{ opacity: 0.38 + stage * 0.2067 }}>
                  <div>
                    <span>Entry zone</span>
                    <strong>67,200</strong>
                  </div>
                  <div>
                    <span>Invalidation</span>
                    <strong>66,400</strong>
                  </div>
                  <div>
                    <span>Target</span>
                    <strong>68,800</strong>
                  </div>
                  <div>
                    <span>Reward / risk</span>
                    <strong>2.0R</strong>
                  </div>
                </div>

                <footer className="kv-memo-foot">
                  <span className="kv-mini">Attached</span>
                  {WB_EVIDENCE.map((item) => (
                    <span key={item.label} className={`kv-foot-chip ${stage >= item.step ? "is-active" : ""}`}>
                      {item.label}
                    </span>
                  ))}
                </footer>
              </article>
            </div>
          </div>

          <div className="kv-controls">
            <div className="kv-ruler">
              <input
                className="kv-range"
                type="range"
                min={0}
                max={100}
                step={1}
                value={progress}
                onChange={(event) => onScrub(Number(event.target.value))}
                aria-label="Turn the hunch into a tested thesis"
                aria-valuetext={`${WB_STATUS[stage]}, ${progress}%`}
                style={{ "--kv-progress": `${progress}%` } as CSSProperties}
              />
              <div className="kv-stops" role="group" aria-label="Jump to a stage">
                {WB_STOPS.map((item, index) => (
                  <button
                    key={item.label}
                    type="button"
                    className={`kv-stop ${stage >= index ? "is-reached" : ""} ${
                      stage === index ? "is-current" : ""
                    }`}
                    onClick={() => scrubTo(item.value)}
                    aria-current={stage === index ? "step" : undefined}
                  >
                    <span className="kv-stop-no">{item.no}</span>
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              className="kv-run"
              onClick={runDesk}
              aria-label={playing ? "Stop the desk run" : progress >= 100 ? "Replay the desk run" : "Run the desk"}
            >
              {playing ? (
                <Pause size={15} aria-hidden="true" />
              ) : progress >= 100 ? (
                <RotateCcw size={15} aria-hidden="true" />
              ) : (
                <Play size={15} fill="currentColor" aria-hidden="true" />
              )}
              {runLabel}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Product index — the desk                                           */
/* ------------------------------------------------------------------ */

type DeskRow = {
  id: string;
  title: string;
  blurb: string;
  tags: string[];
  to: string;
  image?: string;
  caption: string;
};

const DESK_ROWS: DeskRow[] = [
  {
    id: "charts",
    title: "Vela Charts",
    blurb:
      "Multi-tab chart workspace with indicators, watchlist, alerts and a local paper order panel. Pine Script v6 sits beside the chart.",
    tags: ["Charts", "Indicators", "Pine v6"],
    to: "/charts",
    image: "/landing/chart-workspace.png",
    caption: "Vela Charts — real workspace",
  },
  {
    id: "chat",
    title: "Research chat",
    blurb:
      "Ask in plain English. Kova pulls charts, filings, scripts and your own fills — with tool calls, sources and costs left in view.",
    tags: ["Plain English", "Sources", "Tools"],
    to: "/app",
    image: "/landing/research-chat.jpg",
    caption: "Research chat — /app",
  },
  {
    id: "desk",
    title: "Multi-agent Desk",
    blurb:
      "Quant finds the signal. Risk tries to break it. The Chair writes the call, with every memo and source attached.",
    tags: ["Quant", "Risk", "Chair"],
    to: "/desk",
    image: "/landing/multi-agent-desk.jpg",
    caption: "Multi-agent Desk — /desk",
  },
  {
    id: "quant",
    title: "Quant Lab",
    blurb:
      "Edge stats, robustness checks, factor libraries and prop-firm odds — with sample sizes and confidence intervals in plain sight.",
    tags: ["Backtests", "Edge stats", "478 factors"],
    to: "/quant-lab",
    image: "/landing/quant-lab.png",
    caption: "Quant Lab — demo futures dataset",
  },
  {
    id: "studio",
    title: "Strategy Studio & Pine v6",
    blurb:
      "Describe an idea, or write it yourself in Pine Script v6. Backtest it, then send it to a paper run.",
    tags: ["Pine Script v6", "Backtest", "Paper run"],
    to: "/strategies",
    image: "/landing/strategy-studio.jpg",
    caption: "Strategy Studio — /strategies",
  },
  {
    id: "paper",
    title: "Paper trading & journal",
    blurb:
      "Orders go to your local paper account and your journal. Log fills, review P&L, find the habit behind the number.",
    tags: ["Local paper book", "Journal", "Edge score"],
    to: "/journal",
    caption: "Sample receipt — paper account stays local",
  },
];

function ProductIndex() {
  const [active, setActive] = useState(0);

  return (
    <section className="kv-desk" id="product" aria-labelledby="kv-desk-title">
      <div className="kv-wrap">
        <div className="kv-sec-rail kv-sec-rail--dark">
          <span className="kv-sec-no">02</span>
          <span className="kv-sec-label">The desk</span>
          <span className="kv-sec-line" aria-hidden="true" />
        </div>

        <div className="kv-desk-intro">
          <h2 id="kv-desk-title" className="kv-h2 kv-h2--light">
            Six rooms. <em>One</em> desk.
          </h2>
          <p className="kv-lede kv-lede--light">
            Charts, research, agents, backtests, strategies and the books that keep you honest.{" "}
            <span className="kv-hover-note">Hover a row to see the real screen.</span>
          </p>
        </div>

        <div className="kv-index" onMouseLeave={() => setActive(0)}>
          <div className="kv-index-list">
            {DESK_ROWS.map((row, index) => (
              <Link
                key={row.id}
                to={row.to}
                className={`kv-row ${active === index ? "is-active" : ""}`}
                onMouseEnter={() => setActive(index)}
                onFocus={() => setActive(index)}
              >
                <span className="kv-row-no">0{index + 1}</span>
                <div className="kv-row-copy">
                  <h3>{row.title}</h3>
                  <p>{row.blurb}</p>
                  <div className="kv-row-tags">
                    {row.tags.map((tag) => (
                      <span key={tag}>{tag}</span>
                    ))}
                  </div>
                </div>
                {row.image && (
                  <img
                    className="kv-row-thumb"
                    src={row.image}
                    alt=""
                    loading="lazy"
                    decoding="async"
                  />
                )}
                <ArrowUpRight className="kv-row-arrow" size={22} aria-hidden="true" />
              </Link>
            ))}
          </div>

          <div className="kv-preview" aria-hidden="true">
            <div className="kv-preview-window">
              {DESK_ROWS.map((row, index) => (
                <div key={row.id} className={`kv-plate ${active === index ? "is-active" : ""}`}>
                  {row.image ? (
                    <img src={row.image} alt="" loading="lazy" decoding="async" />
                  ) : (
                    <div className="kv-ledger">
                      <div className="kv-ledger-top">
                        <span className="kv-mini">Kova AI · Paper book</span>
                        <span className="kv-mini">Sample receipt</span>
                      </div>
                      <div className="kv-ledger-main">
                        <strong>+1.82R</strong>
                        <span>BTCUSDT · Long · closed</span>
                      </div>
                      <div className="kv-ledger-grid">
                        <div>
                          <span>Entry</span>
                          <b>67,240.00</b>
                        </div>
                        <div>
                          <span>Exit</span>
                          <b>68,910.00</b>
                        </div>
                        <div>
                          <span>Size</span>
                          <b>0.015 BTC</b>
                        </div>
                        <div>
                          <span>Risk</span>
                          <b>0.50%</b>
                        </div>
                      </div>
                      <p className="kv-ledger-note">
                        &ldquo;Waited for the retest. Followed the plan. No heroics.&rdquo;
                      </p>
                      <div className="kv-ledger-foot">
                        <span>Paper account · local only</span>
                        <span>Journal note attached</span>
                      </div>
                      <span className="kv-ledger-stamp">Sample</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div className="kv-preview-cap">
              <span>0{active + 1} / 06</span>
              <span>{DESK_ROWS[active].caption}</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Evidence                                                            */
/* ------------------------------------------------------------------ */

const CHECKS = [
  "Self-hosted on your own machine",
  "Tool calls, sources and costs stay visible",
  "Paper orders keep 100% local",
  "Live orders only behind your mandate and kill switch",
  "Broker keys are never written to disk or logged",
];

const GETS = [
  "Plain-English research with sources attached",
  "Three specialist agents and a written call",
  "Real bars from 26 market data sources",
  "A local paper book and a journal that remembers",
];

const DONTS = [
  "No return promises",
  "No live order routing by default",
  "No data locked behind our login",
  "No financial advice",
];

function Evidence() {
  return (
    <section className="kv-proof-sec" id="evidence" aria-labelledby="kv-evidence-title">
      <div className="kv-wrap">
        <div className="kv-sec-rail">
          <span className="kv-sec-no">03</span>
          <span className="kv-sec-label">The proof</span>
          <span className="kv-sec-line" aria-hidden="true" />
        </div>

        <div className="kv-proof-grid">
          <div className="kv-proof-copy">
            <h2 id="kv-evidence-title" className="kv-h2">
              No black boxes.
              <br />
              <em>Check everything.</em>
            </h2>
            <p className="kv-lede">
              Kova is self-hosted and MIT-licensed. Every data source, bar, fill and metric stays open to
              inspection, and paper orders never leave your machine.
            </p>

            <ul className="kv-checks">
              {CHECKS.map((item) => (
                <li key={item}>
                  <Check size={14} aria-hidden="true" />
                  {item}
                </li>
              ))}
            </ul>

            <div className="kv-deal">
              <div>
                <h3>What you get</h3>
                <ul>
                  {GETS.map((item) => (
                    <li key={item}>
                      <span aria-hidden="true">+</span>
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h3>What you don&rsquo;t</h3>
                <ul>
                  {DONTS.map((item) => (
                    <li key={item}>
                      <span aria-hidden="true">–</span>
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <Link className="kv-link" to="/about">
              About Kova
              <ArrowRight size={15} aria-hidden="true" />
            </Link>
          </div>

          <aside className="kv-terminal" aria-label="Run Kova yourself">
            <div className="kv-term-top">
              <span>Run it yourself</span>
              <span>2 commands</span>
            </div>
            <pre className="kv-term-code">
              <code>
                <span className="kv-term-prompt">$</span> git clone https://github.com/Omegaiconz13/kova-ai.git
                {"\n"}
                <span className="kv-term-prompt">$</span> cd kova-ai &amp;&amp; ./scripts/dev up
              </code>
            </pre>
            <div className="kv-term-meta">
              <div>
                <span>Web UI</span>
                <b>:5899</b>
              </div>
              <div>
                <span>API</span>
                <b>:8899</b>
              </div>
              <div>
                <span>License</span>
                <b>MIT</b>
              </div>
            </div>
            <p className="kv-term-note">
              Needs Python 3.11+, Node 22.22+ and a model provider key (Gemini, OpenAI, Anthropic and
              others). Runs on your machine; nothing is sent to us.
            </p>
            <a className="kv-btn kv-btn--outline-light" href={GITHUB_URL} target="_blank" rel="noreferrer">
              Read the README
              <ArrowUpRight size={15} aria-hidden="true" />
            </a>
          </aside>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* FAQ                                                                 */
/* ------------------------------------------------------------------ */

const FAQS = [
  {
    q: "Is Kova financial advice?",
    a: "No. Kova is a research and paper-trading tool. It can be wrong, so check the evidence, question the assumptions and size your own risk.",
  },
  {
    q: "Does it place live trades?",
    a: "No. Orders go to your local paper account. Live trading stays behind an explicit mandate and kill switch, and you control the broker bridge.",
  },
  {
    q: "What markets can I research?",
    a: "Crypto, US stocks, FX and gold, with 26 market-data sources. Crypto bars stream from Binance; stock, FX and commodity data load through your backend when an LSE data key is set.",
  },
  {
    q: "Do I need to write code?",
    a: "No. Ask in plain English and let the desk do the work. If you want to go deeper, write or edit Pine Script v6 indicators right beside the chart.",
  },
  {
    q: "Where does my data live?",
    a: "In your own Kova instance. Kova is self-hosted, and broker keys are never written to disk or logged.",
  },
];

function Faq() {
  const [open, setOpen] = useState(0);

  return (
    <section className="kv-faq" id="faq" aria-labelledby="kv-faq-title">
      <div className="kv-wrap">
        <div className="kv-sec-rail">
          <span className="kv-sec-no">04</span>
          <span className="kv-sec-label">Questions</span>
          <span className="kv-sec-line" aria-hidden="true" />
        </div>

        <div className="kv-faq-grid">
          <div className="kv-faq-intro">
            <h2 id="kv-faq-title" className="kv-h2">
              Fair questions.
              <br />
              <em>Straight answers.</em>
            </h2>
            <p>The repository covers every module, route and setting.</p>
            <a className="kv-link" href={GITHUB_URL} target="_blank" rel="noreferrer">
              View on GitHub
              <ArrowUpRight size={15} aria-hidden="true" />
            </a>
          </div>

          <div className="kv-faq-list">
            {FAQS.map((item, index) => {
              const expanded = open === index;
              return (
                <div key={item.q} className={`kv-faq-item ${expanded ? "is-open" : ""}`}>
                  <h3>
                    <button
                      type="button"
                      className="kv-faq-q"
                      id={`kv-faq-q-${index}`}
                      aria-expanded={expanded}
                      aria-controls={`kv-faq-a-${index}`}
                      onClick={() => setOpen(expanded ? -1 : index)}
                    >
                      <span className="kv-faq-no">0{index + 1}</span>
                      <span className="kv-faq-qtext">{item.q}</span>
                      <span className="kv-faq-sign" aria-hidden="true" />
                    </button>
                  </h3>
                  <div
                    className="kv-faq-a"
                    id={`kv-faq-a-${index}`}
                    role="region"
                    aria-labelledby={`kv-faq-q-${index}`}
                  >
                    <div>
                      <p>{item.a}</p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Final CTA                                                           */
/* ------------------------------------------------------------------ */

function FinalCta() {
  const sectionRef = useRef<HTMLElement>(null);
  const [showBg, setShowBg] = useState(false);

  useEffect(() => {
    if (showBg) return;
    const el = sectionRef.current;
    if (!el || !supportsWebGl2()) return;
    if (typeof IntersectionObserver === "undefined") {
      setShowBg(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShowBg(true);
          observer.disconnect();
        }
      },
      { rootMargin: "480px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [showBg]);

  return (
    <section ref={sectionRef} className="kv-cta" aria-labelledby="kv-cta-title">
      {showBg ? (
        <div className="kv-cta-bg" aria-hidden="true">
          <Suspense fallback={null}>
            <PatternWaves
              preset="silk"
              pattern="dot"
              color="#fff7ec"
              backgroundColor="#e50914"
              spacing={12}
              markSize={0.9}
              depth={0.9}
              shine={0.7}
              contrast={1.1}
              speed={0.34}
              scale={1.05}
              fade="edges"
              fadeSize={0.55}
              opacity={0.4}
              interactive
              cursorSize={50}
              cursorStrength={0.6}
              intro
            />
          </Suspense>
        </div>
      ) : null}
      <div className="kv-wrap kv-cta-grid">
        <div>
          <p className="kv-kicker kv-kicker--light">Your next idea is already on the chart</p>
          <h2 id="kv-cta-title" className="kv-cta-title">
            Stop guessing.
            <br />
            <em>Start testing.</em>
          </h2>
        </div>
        <div className="kv-cta-side">
          <p>
            Open the desk with one question. Kova does the reading, the testing and the paperwork — and
            shows you how it got there.
          </p>
          <div className="kv-cta-actions">
            <Link className="kv-btn kv-btn--cream" to="/app">
              Open Kova
              <ArrowUpRight size={17} aria-hidden="true" />
            </Link>
            <Link className="kv-cta-link" to="/charts">
              Explore the charts
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </div>
          <span className="kv-cta-note">
            Open source · MIT · Self-hosted. Research and paper trading only. Not financial advice.
          </span>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Footer                                                              */
/* ------------------------------------------------------------------ */

function Footer() {
  return (
    <footer className="kv-footer">
      <div className="kv-wrap kv-footer-top">
        <div className="kv-footer-brand">
          <Link aria-label="Kova AI home" className="kv-brand kv-brand--light" to="/">
            <BrandMark className="kv-mark" />
            <span className="kv-brand-word">
              Kova<span> AI</span>
            </span>
          </Link>
          <p className="kv-footer-tag">Turn market hunches into tested strategies.</p>
          <span className="kv-footer-fine">
            A self-hosted research desk. Fork of Vibe-Trading by HKUDS.
          </span>
        </div>

        <div className="kv-footer-cols">
          <div>
            <span className="kv-foot-h">Desk</span>
            <Link to="/charts">Vela Charts</Link>
            <Link to="/app">Research chat</Link>
            <Link to="/desk">Multi-agent Desk</Link>
            <Link to="/quant-lab">Quant Lab</Link>
            <Link to="/strategies">Strategy Studio</Link>
          </div>
          <div>
            <span className="kv-foot-h">Books</span>
            <Link to="/accounts?tab=paper">Paper trading</Link>
            <Link to="/journal">Trade journal</Link>
            <Link to="/scheduled">Automations</Link>
            <Link to="/about">About</Link>
            <Link to="/settings">Settings</Link>
          </div>
          <div>
            <span className="kv-foot-h">Elsewhere</span>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer">
              GitHub <ArrowUpRight size={13} aria-hidden="true" />
            </a>
            <span className="kv-foot-static">MIT License</span>
            <span className="kv-foot-static">Open source</span>
          </div>
        </div>
      </div>
      <div className="kv-wrap kv-footer-bottom">
        <span>© {new Date().getFullYear()} Kova AI</span>
        <span>Research and paper trading only. No live orders. Not financial advice.</span>
      </div>
    </footer>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export function LandingPage() {
  useEffect(() => {
    const html = document.documentElement;
    const hadDark = html.classList.contains("dark");
    const previousScroll = html.style.scrollBehavior;
    // The landing page is dark by design. Keep the html dark flag on while it
    // is mounted so scrollbars and native controls match the page.
    html.classList.add("dark");
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      html.style.scrollBehavior = "smooth";
    }
    return () => {
      if (!hadDark) html.classList.remove("dark");
      html.style.scrollBehavior = previousScroll;
    };
  }, []);

  return (
    <div className="kv-root">
      <ScrollProgress />
      <a className="kv-skip" href="#kv-main">
        Skip to content
      </a>
      <Masthead />
      <main id="kv-main">
        <Hero />
        <TickerStrip />
        <SpecStrip />
        <Thesis />
        <Workbench />
        <ProductIndex />
        <Evidence />
        <Faq />
        <FinalCta />
      </main>
      <Footer />
    </div>
  );
}

export default LandingPage;
