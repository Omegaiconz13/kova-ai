import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Activity, BarChart3, Database, Gauge, Loader2, Play, Upload } from "lucide-react";
import { toast } from "sonner";
import { AnimatedNumber } from "@/components/common/AnimatedNumber";
import { api } from "@/lib/api";
import {
  DEFAULT_EDGE_PARAMS,
  EDGE_DISCLAIMER,
  EDGE_QUESTIONS,
  WEEKDAYS,
  buildSampleDataset,
  parseBarsCsv,
  parseGatewayBars,
  runEdgeQuery,
  type Dataset,
  type EdgeQueryParams,
  type EdgeQuestionId,
  type EdgeResult,
} from "@/lib/edgeStats";
import {
  DEFAULT_RULESET,
  DEFAULT_TRADER,
  SIM_DISCLAIMER,
  runLab,
  type DrawdownMode,
  type FirmRuleset,
  type LabResult,
  type TraderStats,
} from "@/lib/propFirmSim";
import type { SimulationResponse } from "@/lib/propFirmWorker";

// The Lab keeps the same fixed palette as the trade journal: pure black canvas,
// carbon cards, Netflix red actions and ice blue highlights. It does not follow
// the app light/dark theme, because statistics must read the same in both.
const CANVAS = "#000000";
const CARD = "#0B0B0D";
const INPUT = "#141418";
const BORDER = "#232329";
const TEXT = "#F5F5F7";
const MUTED = "#8E8E95";
const RED = "#E50914";
const BLUE = "#38BDF8";
const GREEN = "#22C55E";
const MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace";

type TabId = "edge" | "prop";

function pct(value: number | null, digits = 1): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(digits)}%`;
}

function num(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function money(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const sign = value < 0 ? "-" : "";
  return `${sign}$${Math.abs(value).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

/** Keep a finite number inside a range; a cleared field falls back. */
function clampNumber(value: number, min: number, max: number, fallback: number): number {
  const finite = Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, finite));
}

// ── small building blocks ──────────────────────────────────────

function Card({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <section
      style={{
        background: CARD,
        border: `1px solid ${BORDER}`,
        borderRadius: 12,
        padding: 16,
        ...style,
      }}
    >
      {children}
    </section>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return (
    <span style={{ display: "block", fontSize: 11, color: MUTED, letterSpacing: 0.4, textTransform: "uppercase" }}>
      {children}
    </span>
  );
}

function Field({
  label,
  suffix,
  children,
}: {
  label: string;
  suffix?: string;
  children: React.ReactNode;
}) {
  return (
    <label style={{ display: "block" }}>
      <Label>{label}</Label>
      <span style={{ position: "relative", display: "block", marginTop: 6 }}>
        {children}
        {suffix ? (
          <span
            style={{
              position: "absolute",
              right: 10,
              top: "50%",
              transform: "translateY(-50%)",
              color: MUTED,
              fontSize: 12,
              fontFamily: MONO,
              pointerEvents: "none",
            }}
          >
            {suffix}
          </span>
        ) : null}
      </span>
    </label>
  );
}

const inputStyle: React.CSSProperties = {
  width: "100%",
  background: INPUT,
  border: `1px solid ${BORDER}`,
  borderRadius: 8,
  color: TEXT,
  padding: "8px 10px",
  fontSize: 13,
  fontFamily: MONO,
  outline: "none",
};

function NumberInput({
  value,
  onChange,
  step = 1,
  min,
  max,
  suffix,
  label,
}: {
  value: number;
  onChange: (value: number) => void;
  step?: number;
  min?: number;
  max?: number;
  suffix?: string;
  label: string;
}) {
  return (
    <Field label={label} suffix={suffix}>
      <input
        type="number"
        value={Number.isFinite(value) ? value : 0}
        step={step}
        min={min}
        max={max}
        onChange={(event) => {
          const parsed = Number.parseFloat(event.target.value);
          onChange(Number.isFinite(parsed) ? parsed : value);
        }}
        style={{ ...inputStyle, paddingRight: suffix ? 34 : 10 }}
      />
    </Field>
  );
}

function Kpi({ label, value, tone = TEXT, hint }: { label: string; value: React.ReactNode; tone?: string; hint?: string }) {
  return (
    <div style={{ background: INPUT, border: `1px solid ${BORDER}`, borderRadius: 10, padding: "10px 12px" }}>
      <Label>{label}</Label>
      <p style={{ margin: "6px 0 0", fontFamily: MONO, fontSize: 20, color: tone, fontVariantNumeric: "tabular-nums" }}>
        {value}
      </p>
      {hint ? <p style={{ margin: "2px 0 0", fontSize: 11, color: MUTED }}>{hint}</p> : null}
    </div>
  );
}

// ── tab 1: edge stats ──────────────────────────────────────────

function DistributionStrip({ result }: { result: EdgeResult }) {
  const dist = result.distribution;
  if (!dist || dist.count === 0) {
    return <p style={{ color: MUTED, fontSize: 12 }}>Not enough sessions to draw a distribution.</p>;
  }
  const peak = Math.max(...dist.bins, 1);
  return (
    <div>
      <div style={{ display: "flex", alignItems: "flex-end", gap: 3, height: 56 }} aria-hidden="true">
        {dist.bins.map((count, index) => (
          <div
            key={index}
            title={`${count} sessions`}
            style={{
              flex: 1,
              height: `${Math.max(4, (count / peak) * 100)}%`,
              background: count ? BLUE : BORDER,
              opacity: count ? 0.85 : 0.6,
              borderRadius: 2,
            }}
          />
        ))}
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 6, fontFamily: MONO, fontSize: 11, color: MUTED }}>
        <span>{num(dist.min)}</span>
        <span>median {num(dist.median)}</span>
        <span>{num(dist.max)}</span>
      </div>
      <p style={{ margin: "8px 0 0", fontFamily: MONO, fontSize: 12, color: MUTED }}>
        p25 {num(dist.p25)} · p75 {num(dist.p75)} · p90 {num(dist.p90)} {dist.unit} · n={dist.count}
      </p>
    </div>
  );
}

function EdgeStatsTab() {
  const [dataset, setDataset] = useState<Dataset>(() => buildSampleDataset());
  const [params, setParams] = useState<EdgeQueryParams>(DEFAULT_EDGE_PARAMS);
  const [question, setQuestion] = useState<EdgeQuestionId>("gapFill");
  const [symbol, setSymbol] = useState("AAPL.US");
  const [interval, setInterval] = useState("15m");
  const [lookbackDays, setLookbackDays] = useState(30);
  const [loading, setLoading] = useState(false);
  const [dataNote, setDataNote] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const result = useMemo(() => runEdgeQuery(dataset.bars, question, params), [dataset, question, params]);

  function onUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseBarsCsv(String(reader.result ?? ""));
      if (parsed.bars.length === 0) {
        toast.error("No usable rows. The header must name timestamp, open, high, low and close.");
        return;
      }
      setDataset({
        symbol: file.name.replace(/\.csv$/i, "").toUpperCase(),
        bars: parsed.bars,
        source: "upload",
      });
      setDataNote(null);
      toast.success(`Loaded ${parsed.bars.length.toLocaleString()} bars${parsed.skipped ? `, skipped ${parsed.skipped}` : ""}.`);
    };
    reader.readAsText(file);
    event.target.value = "";
  }

  async function loadFromGateway() {
    const code = symbol.trim().toUpperCase();
    if (!code) {
      toast.error("Enter a symbol, for example AAPL.US.");
      return;
    }
    setLoading(true);
    try {
      // Plain stock and FX tickers (NVDA, EURUSD) use the LSE Data bars route.
      // The generic data gateway only keeps recent intraday history for some
      // vendors, so longer lookbacks fail there even when LSE Data has bars.
      if (/^[A-Z]{1,6}$/.test(code)) {
        const lse = await api.marketBars(code, interval, 1000);
        if (lse.ok && lse.bars?.length) {
          const bars = lse.bars
            .filter((bar) => Number.isFinite(bar.time) && [bar.open, bar.high, bar.low, bar.close].every((v) => Number.isFinite(v)))
            .map((bar) => ({
              ts: bar.time * 1000,
              open: bar.open,
              high: bar.high,
              low: bar.low,
              close: bar.close,
              volume: Number.isFinite(bar.volume) ? bar.volume : 0,
            }));
          if (bars.length) {
            const sessions = new Set(bars.map((bar) => new Date(bar.ts).toISOString().slice(0, 10))).size;
            setDataset({ symbol: code, bars, source: "gateway" });
            const note = `Loaded ${bars.length.toLocaleString()} bars · ${sessions.toLocaleString()} sessions from LSE Data.`;
            setDataNote(note);
            toast.success(`Loaded ${bars.length.toLocaleString()} bars for ${code}.`);
            return;
          }
        }
        if (!lse.ok && lse.needsApiKey) {
          toast.error(lse.message ?? "Add your LSE Data API key in Settings → Data Sources to load Stocks & FX.");
          return;
        }
      }
      const end = new Date();
      const start = new Date(end.getTime() - lookbackDays * 86_400_000);
      const isoDate = (date: Date) => date.toISOString().slice(0, 10);
      const payload = await api.gatewayBars({
        codes: [code],
        start_date: isoDate(start),
        end_date: isoDate(end),
        interval,
        max_rows: 1000,
        source: "auto",
      });
      if (!payload.ok) throw new Error(payload.error || "The data gateway returned no bars.");
      const parsed = parseGatewayBars(payload, code);
      if (parsed.bars.length === 0) {
        toast.error(`No usable bars for ${code}. Try another symbol or interval.`);
        return;
      }
      setDataset({ symbol: code, bars: parsed.bars, source: "gateway" });
      const sessions = new Set(
        parsed.bars.map((bar) => bar.sessionDate ?? new Date(bar.ts).toISOString().slice(0, 10)),
      ).size;
      const entry = payload.data?.[code];
      const sampled = !Array.isArray(entry) && entry?.truncated === true;
      setDataNote(
        `Loaded ${parsed.bars.length.toLocaleString()} bars · ${sessions.toLocaleString()} sessions` +
          `${sampled ? " · sampled to the 1,000-row limit" : ""}` +
          `${parsed.skipped ? ` · skipped ${parsed.skipped}` : ""}.`,
      );
      toast.success(`Loaded ${parsed.bars.length.toLocaleString()} bars for ${code}.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load bars from the data gateway.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <Card>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, justifyContent: "space-between" }}>
          <div>
            <Label>Dataset</Label>
            <p style={{ margin: "4px 0 0", fontFamily: MONO, fontSize: 15 }}>
              {dataset.symbol}
              <span style={{ color: MUTED, fontSize: 12 }}>
                {"  "}
                {dataset.bars.length.toLocaleString()} bars ·{" "}
                {dataset.source === "sample" ? "sample" : dataset.source === "gateway" ? "backend" : "upload"}
              </span>
            </p>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              onClick={() => {
                setDataset(buildSampleDataset());
                setDataNote(null);
              }}
              style={{
                background: INPUT,
                color: TEXT,
                border: `1px solid ${BORDER}`,
                borderRadius: 8,
                padding: "8px 12px",
                fontSize: 12,
                cursor: "pointer",
              }}
            >
              Load sample data
            </button>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                background: INPUT,
                color: TEXT,
                border: `1px solid ${BORDER}`,
                borderRadius: 8,
                padding: "8px 12px",
                fontSize: 12,
                cursor: "pointer",
              }}
            >
              <Upload size={14} /> Upload CSV
            </button>
            <input ref={fileRef} type="file" accept=".csv,text/csv" onChange={onUpload} style={{ display: "none" }} />
          </div>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
          <input
            value={symbol}
            onChange={(event) => setSymbol(event.target.value)}
            placeholder="AAPL.US"
            aria-label="Symbol"
            style={{ ...inputStyle, width: 140 }}
          />
          <select
            value={interval}
            onChange={(event) => setInterval(event.target.value)}
            aria-label="Interval"
            style={{ ...inputStyle, width: 110 }}
          >
            <option value="5m">5 min</option>
            <option value="15m">15 min</option>
            <option value="1h">1 hour</option>
            <option value="1D">1 day</option>
          </select>
          <select
            value={lookbackDays}
            onChange={(event) => setLookbackDays(Number(event.target.value))}
            aria-label="Lookback"
            style={{ ...inputStyle, width: 110 }}
          >
            <option value={30}>30 days</option>
            <option value={90}>90 days</option>
            <option value={365}>1 year</option>
          </select>
          <motion.button
            type="button"
            onClick={() => void loadFromGateway()}
            disabled={loading}
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.97 }}
            transition={{ duration: 0.16 }}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              background: RED,
              color: "#FFFFFF",
              border: "none",
              borderRadius: 8,
              padding: "8px 12px",
              fontSize: 12,
              fontWeight: 600,
              cursor: loading ? "wait" : "pointer",
              opacity: loading ? 0.8 : 1,
            }}
          >
            {loading ? <Loader2 size={14} className="animate-spin" /> : <Database size={14} />}
            {loading ? "Loading bars…" : "Load from backend"}
          </motion.button>
        </div>
        {dataNote ? (
          <p style={{ margin: "8px 0 0", fontFamily: MONO, fontSize: 11, color: BLUE }}>{dataNote}</p>
        ) : null}
        <p style={{ margin: "10px 0 0", fontSize: 11, color: MUTED }}>
          Load real bars from the data gateway, or upload a CSV. Bars need a timestamp, open, high, low and close
          column. Intraday bars give the opening range and the time to fill; timestamps without a zone are read as
          UTC.
        </p>
      </Card>

      <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
        {EDGE_QUESTIONS.map((item) => {
          const active = item.id === question;
          return (
            <motion.button
              key={item.id}
              type="button"
              onClick={() => setQuestion(item.id)}
              aria-pressed={active}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.98 }}
              transition={{ duration: 0.16 }}
              style={{
                textAlign: "left",
                background: active ? "#0F1B23" : CARD,
                border: `1px solid ${active ? BLUE : BORDER}`,
                borderRadius: 10,
                padding: "10px 12px",
                cursor: "pointer",
              }}
            >
              <span style={{ display: "block", fontSize: 13, color: active ? TEXT : "#C9C9CF" }}>{item.label}</span>
              <span style={{ display: "block", marginTop: 2, fontFamily: MONO, fontSize: 11, color: active ? BLUE : MUTED }}>
                {item.hint}
              </span>
            </motion.button>
          );
        })}
      </div>

      <Card>
        <div style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))" }}>
          {question === "gapFill" && (
            <>
              <NumberInput
                label="Min gap"
                suffix="%"
                step={0.05}
                value={params.gapMinPct}
                onChange={(value) =>
                  setParams((p) => ({ ...p, gapMinPct: clampNumber(value, 0, 100, p.gapMinPct) }))
                }
              />
              <NumberInput
                label="Max gap"
                suffix="%"
                step={0.05}
                value={params.gapMaxPct}
                onChange={(value) =>
                  setParams((p) => ({ ...p, gapMaxPct: clampNumber(value, 0, 100, p.gapMaxPct) }))
                }
              />
            </>
          )}
          {(question === "orb" || question === "gapFill") && (
            <NumberInput
              label="Opening range"
              suffix="min"
              step={5}
              min={5}
              value={params.orbMinutes}
              onChange={(value) =>
                setParams((p) => ({ ...p, orbMinutes: clampNumber(value, 1, 720, p.orbMinutes) }))
              }
            />
          )}
          {question === "priorSweep" && (
            <Field label="Level">
              <select
                value={params.sweepSide}
                onChange={(event) =>
                  setParams((p) => ({ ...p, sweepSide: event.target.value as "high" | "low" }))
                }
                style={inputStyle}
              >
                <option value="high">Prior day high</option>
                <option value="low">Prior day low</option>
              </select>
            </Field>
          )}
          {question === "seasonality" && (
            <Field label="Weekday">
              <select
                value={params.weekday}
                onChange={(event) => setParams((p) => ({ ...p, weekday: Number(event.target.value) }))}
                style={inputStyle}
              >
                {WEEKDAYS.map((day, index) => (
                  <option key={day} value={index}>
                    {day}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>

        <p style={{ margin: "14px 0 0", fontFamily: MONO, fontSize: 12, color: BLUE, overflowX: "auto" }}>
          {result.expression}
        </p>
      </Card>

      <Card>
        <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
          <Kpi label="Sample size (N)" value={result.n.toLocaleString()} hint={`${dataset.symbol} sessions`} />
          <Kpi
            label="P(outcome | condition)"
            value={result.probability === null ? "—" : pct(result.probability)}
            tone={result.probability === null ? MUTED : result.probability >= 0.5 ? GREEN : BLUE}
            hint={
              result.guards.refused
                ? `no estimate: N < ${result.guards.refuseFloor}`
                : result.ci
                  ? `95% CI ${pct(result.ci.lo)} – ${pct(result.ci.hi)}`
                  : "no estimate"
            }
          />
          <Kpi
            label="Hits"
            value={`${result.hits} / ${result.n}`}
            hint={result.n ? `${pct(result.hits / result.n)} of matching sessions` : "no matching sessions"}
          />
          <Kpi
            label={question === "gapFill" ? "Avg gap size" : "Avg move"}
            value={result.avgMovePct === null ? "—" : `${num(result.avgMovePct)}%`}
          />
        </div>

        <div style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", marginTop: 14 }}>
          <div style={{ background: INPUT, border: `1px solid ${BORDER}`, borderRadius: 10, padding: 12 }}>
            <Label>Condition</Label>
            <p style={{ margin: "4px 0 8px", fontSize: 12 }}>{result.condition}</p>
            <Label>Outcome</Label>
            <p style={{ margin: "4px 0 0", fontSize: 12 }}>{result.outcome}</p>
            <p style={{ margin: "10px 0 0", fontSize: 11, color: MUTED }}>
              {result.guards.refused
                ? `No estimate: fewer than ${result.guards.refuseFloor} sessions.`
                : result.guards.lowSample
                  ? `Low sample: under ${result.guards.warnFloor} sessions. Treat with care.`
                  : "Sample size is above the warning floor."}
            </p>
            {result.n === 0 ? (
              <p style={{ margin: "8px 0 0", fontSize: 12, color: RED }}>
                No sessions match this condition. Widen the range or load more bars.
              </p>
            ) : null}
          </div>

          <div style={{ background: INPUT, border: `1px solid ${BORDER}`, borderRadius: 10, padding: 12 }}>
            <Label>Stability: first half vs second half</Label>
            <p style={{ margin: "6px 0 0", fontFamily: MONO, fontSize: 13 }}>
              {pct(result.stability.firstHalf.estimate)} (n={result.stability.firstHalf.n}) vs{" "}
              {pct(result.stability.secondHalf.estimate)} (n={result.stability.secondHalf.n})
            </p>
            <p style={{ margin: "6px 0 0", fontSize: 12, color: result.stability.agree ? GREEN : RED }}>
              {result.guards.refused
                ? "Not enough sessions to compare halves."
                : result.stability.agree === null
                  ? "Not enough data in one half."
                  : result.stability.agree
                    ? "Halves agree: intervals overlap."
                    : "Halves disagree: intervals do not overlap."}
            </p>
            <div style={{ marginTop: 10, display: "flex", gap: 6, flexWrap: "wrap" }}>
              {result.perYear.map((row) => (
                <span
                  key={row.year}
                  style={{ fontFamily: MONO, fontSize: 11, color: MUTED, border: `1px solid ${BORDER}`, borderRadius: 6, padding: "2px 6px" }}
                >
                  {row.year} {pct(row.estimate)} (n={row.n})
                </span>
              ))}
            </div>
          </div>
        </div>

        <div style={{ marginTop: 14, background: INPUT, border: `1px solid ${BORDER}`, borderRadius: 10, padding: 12 }}>
          <Label>Distribution</Label>
          <div style={{ marginTop: 8 }}>
            <DistributionStrip result={result} />
          </div>
        </div>

        <p style={{ margin: "12px 0 0", fontSize: 11, color: MUTED }}>{EDGE_DISCLAIMER}</p>
      </Card>
    </div>
  );
}

// ── tab 2: prop-firm simulator ─────────────────────────────────

function PropFirmTab() {
  const [rules, setRules] = useState<FirmRuleset>(DEFAULT_RULESET);
  const [trader, setTrader] = useState<TraderStats>(DEFAULT_TRADER);
  const [paths, setPaths] = useState(4_000);
  const [result, setResult] = useState<LabResult | null>(null);
  const [running, setRunning] = useState(false);
  const workerRef = useRef<Worker | null>(null);

  function runSimulation(rulesArg: FirmRuleset, traderArg: TraderStats, pathsArg: number) {
    setRunning(true);
    workerRef.current?.terminate();
    workerRef.current = null;
    const request = { rules: rulesArg, trader: traderArg, paths: pathsArg, seed: 42 };
    const runFallback = () => {
      window.setTimeout(() => {
        try {
          setResult(runLab(rulesArg, traderArg, 42, pathsArg));
        } catch (error) {
          toast.error(error instanceof Error ? error.message : "The simulation failed.");
        } finally {
          setRunning(false);
        }
      }, 30);
    };

    // jsdom and old browsers have no Worker: keep a deferred fallback.
    if (typeof Worker === "undefined") {
      runFallback();
      return;
    }

    let worker: Worker;
    try {
      worker = new Worker(new URL("../lib/propFirmWorker.ts", import.meta.url), { type: "module" });
    } catch {
      runFallback();
      return;
    }
    workerRef.current = worker;
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      worker.terminate();
      if (workerRef.current === worker) workerRef.current = null;
      toast.error("The simulation worker timed out. Try again.");
      setRunning(false);
    }, 30_000);
    worker.onmessage = (event: MessageEvent<SimulationResponse>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      if (workerRef.current === worker) workerRef.current = null;
      if (event.data && event.data.ok) setResult(event.data.result);
      else toast.error(event.data?.error ?? "The simulation failed.");
      setRunning(false);
    };
    const fail = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      if (workerRef.current === worker) workerRef.current = null;
      toast.error("The simulation worker failed. Try again.");
      setRunning(false);
    };
    worker.onerror = fail;
    worker.onmessageerror = fail;
    worker.postMessage(request);
  }

  function run() {
    runSimulation(rules, trader, paths);
  }

  useEffect(() => {
    runSimulation(DEFAULT_RULESET, DEFAULT_TRADER, 4_000);
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
    // The first run is the default result; later runs use the form values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const passTone = result
    ? result.passProbability >= 0.5
      ? GREEN
      : result.passProbability >= 0.25
        ? BLUE
        : RED
    : MUTED;

  return (
    <div style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))" }}>
      <Card>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Gauge size={15} color={BLUE} />
          <p style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>Firm ruleset</p>
        </div>
        <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
          <NumberInput
            label="Account size"
            suffix="$"
            step={1000}
            min={5000}
            value={rules.accountSize}
            onChange={(value) => setRules((r) => ({ ...r, accountSize: Math.max(5000, value || 0) }))}
          />
          <NumberInput
            label="Profit target"
            suffix="%"
            step={0.5}
            min={0.5}
            value={rules.profitTargetPct}
            onChange={(value) => setRules((r) => ({ ...r, profitTargetPct: Math.max(0.5, value || 0) }))}
          />
          <NumberInput
            label="Max daily loss"
            suffix="%"
            step={0.5}
            min={0.5}
            value={rules.maxDailyLossPct}
            onChange={(value) => setRules((r) => ({ ...r, maxDailyLossPct: Math.max(0.5, value || 0) }))}
          />
          <NumberInput
            label="Max drawdown"
            suffix="%"
            step={0.5}
            min={1}
            value={rules.maxDrawdownPct}
            onChange={(value) => setRules((r) => ({ ...r, maxDrawdownPct: Math.max(1, value || 0) }))}
          />
          <Field label="Drawdown type">
            <select
              value={rules.drawdownMode}
              onChange={(event) => setRules((r) => ({ ...r, drawdownMode: event.target.value as DrawdownMode }))}
              style={inputStyle}
            >
              <option value="static-initial">Static from initial balance</option>
              <option value="trailing-realized-eod">Trailing, end of day</option>
              <option value="trailing-intraday-unrealized">Trailing, intraday</option>
            </select>
          </Field>
          <Field label="Evaluation steps">
            <select
              value={rules.steps}
              onChange={(event) => setRules((r) => ({ ...r, steps: Number(event.target.value) === 2 ? 2 : 1 }))}
              style={inputStyle}
            >
              <option value={1}>One step</option>
              <option value={2}>Two steps</option>
            </select>
          </Field>
          <NumberInput
            label="Challenge fee"
            suffix="$"
            step={10}
            min={0}
            value={rules.fee}
            onChange={(value) => setRules((r) => ({ ...r, fee: Math.max(0, value || 0) }))}
          />
          <Field label="Monte Carlo paths">
            <select
              value={paths}
              onChange={(event) => setPaths(Number(event.target.value))}
              style={inputStyle}
            >
              <option value={2000}>2,000</option>
              <option value={4000}>4,000</option>
              <option value={10000}>10,000</option>
            </select>
          </Field>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 18 }}>
          <Activity size={15} color={BLUE} />
          <p style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>Trader stats</p>
        </div>
        <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
          <NumberInput
            label="Win rate"
            suffix="%"
            step={1}
            min={0}
            max={95}
            value={trader.winRatePct}
            onChange={(value) => setTrader((t) => ({ ...t, winRatePct: Math.min(95, Math.max(0, Number.isFinite(value) ? value : 0)) }))}
          />
          <NumberInput
            label="Avg R:R"
            suffix="R"
            step={0.1}
            min={0.2}
            value={trader.avgRr}
            onChange={(value) => setTrader((t) => ({ ...t, avgRr: Math.max(0.2, value || 0.2) }))}
          />
          <NumberInput
            label="Risk per trade"
            suffix="%"
            step={0.05}
            min={0.05}
            value={trader.riskPct}
            onChange={(value) => setTrader((t) => ({ ...t, riskPct: Math.max(0.05, value || 0.05) }))}
          />
          <NumberInput
            label="Trades per day"
            step={0.5}
            min={1}
            value={trader.tradesPerDay}
            onChange={(value) => setTrader((t) => ({ ...t, tradesPerDay: Math.max(1, value || 1) }))}
          />
        </div>

        <motion.button
          type="button"
          onClick={run}
          disabled={running}
          whileHover={{ y: -1 }}
          whileTap={{ scale: 0.97 }}
          transition={{ duration: 0.16 }}
          style={{
            marginTop: 16,
            width: "100%",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            background: RED,
            color: "#FFFFFF",
            border: "none",
            borderRadius: 8,
            padding: "11px 14px",
            fontSize: 13,
            fontWeight: 600,
            cursor: running ? "wait" : "pointer",
            opacity: running ? 0.8 : 1,
          }}
        >
          {running ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}
          {running ? `Simulating ${paths.toLocaleString()} paths…` : "Run Simulation"}
        </motion.button>
        <p style={{ margin: "8px 0 0", fontSize: 11, color: MUTED }}>
          The simulation runs in a background worker, so the page stays responsive.
        </p>
      </Card>

      <Card>
        {!result ? (
          <p style={{ color: MUTED, fontSize: 12 }}>Run a simulation to see your odds.</p>
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
              <Kpi
                label="Pass probability"
                value={<AnimatedNumber value={result.passProbability} format={(value) => pct(value)} />}
                tone={passTone}
                hint={`95% CI ${pct(result.passCi.low)} – ${pct(result.passCi.high)}`}
              />
              <Kpi label="Expected attempts" value={num(result.expectedAttempts)} hint="to get funded" />
              <Kpi label="Expected total cost" value={money(result.expectedCost)} hint="fees until funded" />
              <Kpi
                label="Expected value"
                value={<AnimatedNumber value={result.ev} format={(value) => money(value)} />}
                tone={result.ev >= 0 ? GREEN : RED}
                hint={`P(EV > 0) ${pct(result.evPositive)}`}
              />
            </div>

            <div
              style={{
                background: INPUT,
                border: `1px solid ${BORDER}`,
                borderRadius: 10,
                padding: 12,
              }}
            >
              <Label>Optimal risk per trade</Label>
              <div style={{ display: "grid", gap: 8, gridTemplateColumns: "1fr 1fr", marginTop: 8 }}>
                <div>
                  <p style={{ margin: 0, fontFamily: MONO, fontSize: 18, color: BLUE }}>{num(result.riskBestForPass.risk, 1)}%</p>
                  <p style={{ margin: "2px 0 0", fontSize: 11, color: MUTED }}>
                    best chance to pass ({pct(result.riskBestForPass.pass)})
                  </p>
                </div>
                <div>
                  <p style={{ margin: 0, fontFamily: MONO, fontSize: 18, color: GREEN }}>{num(result.riskBestForEv.risk, 1)}%</p>
                  <p style={{ margin: "2px 0 0", fontSize: 11, color: MUTED }}>
                    best expected value ({money(result.riskBestForEv.ev)})
                  </p>
                </div>
              </div>
              <p style={{ margin: "10px 0 0", fontSize: 11, color: MUTED }}>
                {result.diverges
                  ? "The two peaks differ. Small risk survives the floors; more risk earns more when it does pass."
                  : "Both peaks sit at the same risk in this ruleset."}
              </p>
            </div>

            <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))" }}>
              <Kpi label="Funded" value={pct(result.fundedProbability)} />
              <Kpi label="First payout" value={pct(result.payoutProbability)} hint="if funded" />
              <Kpi label="Blown" value={pct(result.blownProbability)} tone={result.blownProbability > 0.25 ? RED : TEXT} hint="funded, 90 days" />
              <Kpi label="Max drawdown p90" value={`${num(result.maxDrawdownP90, 1)}%`} />
            </div>

            <p style={{ margin: 0, fontSize: 11, color: MUTED }}>
              {result.assumptions} modelled assumptions · engine {result.engineVersion} · seed 42
            </p>
            <p style={{ margin: 0, fontSize: 11, color: MUTED }}>{SIM_DISCLAIMER}</p>
          </div>
        )}
      </Card>
    </div>
  );
}

// ── page ───────────────────────────────────────────────────────

export function EdgeLabPage() {
  const [tab, setTab] = useState<TabId>("edge");

  const tabs: Array<{ id: TabId; label: string; hint: string; icon: typeof BarChart3 }> = [
    { id: "edge", label: "Edge Stats", hint: "Conditional probabilities", icon: BarChart3 },
    { id: "prop", label: "Prop-Firm Simulator", hint: "Monte Carlo challenge odds", icon: Gauge },
  ];

  return (
    <div style={{ background: CANVAS, color: TEXT, padding: "1.5rem", minHeight: "calc(100vh - 3rem)" }}>
      <div style={{ maxWidth: 1180, margin: "0 auto" }}>
        <header style={{ marginBottom: 18 }}>
          <h1 style={{ margin: 0, fontSize: 22, letterSpacing: -0.3 }}>Edge Lab</h1>
          <p style={{ margin: "6px 0 0", color: MUTED, fontSize: 13 }}>
            Test your setup as a probability, then price the challenge fee against it.
          </p>
        </header>

        <div role="tablist" aria-label="Edge Lab tabs" style={{ display: "flex", flexWrap: "wrap", gap: 4, borderBottom: `1px solid ${BORDER}`, marginBottom: 16 }}>
          {tabs.map(({ id, label, hint, icon: Icon }) => {
            const active = tab === id;
            return (
              <motion.button
                key={id}
                role="tab"
                aria-selected={active}
                type="button"
                onClick={() => setTab(id)}
                whileTap={{ scale: 0.98 }}
                transition={{ duration: 0.16 }}
                style={{
                  position: "relative",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                  background: "transparent",
                  border: "none",
                  color: active ? BLUE : MUTED,
                  padding: "10px 12px",
                  fontSize: 13,
                  fontWeight: active ? 600 : 400,
                  cursor: "pointer",
                  marginBottom: -1,
                  whiteSpace: "nowrap",
                }}
              >
                {active ? (
                  <motion.span
                    layoutId="edge-lab-tab-pill"
                    aria-hidden="true"
                    style={{ position: "absolute", inset: 0, borderRadius: 8, background: INPUT }}
                    transition={{ type: "spring", stiffness: 420, damping: 34 }}
                  />
                ) : null}
                <span style={{ position: "relative", zIndex: 1, display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <Icon size={15} />
                  <span>{label}</span>
                  <span className="hidden sm:inline" style={{ fontSize: 11, color: active ? "rgba(56,189,248,0.7)" : MUTED }}>
                    {hint}
                  </span>
                </span>
                {active ? (
                  <motion.span
                    layoutId="edge-lab-tab-underline"
                    aria-hidden="true"
                    style={{ position: "absolute", left: 8, right: 8, bottom: 0, height: 2, background: BLUE }}
                    transition={{ type: "spring", stiffness: 420, damping: 34 }}
                  />
                ) : null}
              </motion.button>
            );
          })}
        </div>

        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={tab}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.18 }}
          >
            {tab === "edge" ? <EdgeStatsTab /> : <PropFirmTab />}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
