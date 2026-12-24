// Edge Stats: conditional probabilities P(outcome | condition) over intraday
// bars, grouped into sessions.
//
// This is a browser port of the statistics layer of LuxAlgo/edge-stats (MIT,
// https://github.com/LuxAlgo/edge-stats). The upstream engine stores bars in
// DuckDB and derives session features in SQL; a browser cannot carry that
// dependency, so this module derives the same session features in TypeScript
// and keeps the same honesty rules:
//   - a Wilson 95% confidence interval on every proportion,
//   - minimum-sample guards (a warning under 30 sessions, no estimate under 10),
//   - a first-half / second-half stability split,
//   - per-year counts and the outcome distribution.
// No percentage leaves this module without its sample size.

export interface IntradayBar {
  /** Epoch milliseconds. */
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Exchange-local calendar date (YYYY-MM-DD) when the source states a zone. */
  sessionDate?: string;
}

export interface SessionRow {
  /** YYYY-MM-DD, in UTC. */
  date: string;
  year: number;
  /** 0 = Monday. */
  weekday: number;
  open: number;
  high: number;
  low: number;
  close: number;
  prevClose: number | null;
  prevHigh: number | null;
  prevLow: number | null;
  gapPct: number | null;
  orHigh: number | null;
  orLow: number | null;
  /** Minutes from the session open until the gap closed, when it closed. */
  gapFillMinutes: number | null;
  /** First opening-range break of the session: 1 up, -1 down, 0 none. */
  firstBreak: 0 | 1 | -1;
  /** Extension beyond a prior level, in percent of the level. */
  sweepHighPct: number | null;
  sweepLowPct: number | null;
  changePct: number;
}

export type EdgeQuestionId = "gapFill" | "orb" | "priorSweep" | "seasonality";

export interface EdgeQueryParams {
  /** Gap bucket lower bound, in percent (absolute value). */
  gapMinPct: number;
  /** Gap bucket upper bound, in percent (absolute value). */
  gapMaxPct: number;
  /** Length of the opening range, in minutes. */
  orbMinutes: number;
  /** Which prior level the sweep question asks about. */
  sweepSide: "high" | "low";
  /** 0 = Monday .. 4 = Friday. */
  weekday: number;
}

export const DEFAULT_EDGE_PARAMS: EdgeQueryParams = {
  gapMinPct: 0.15,
  gapMaxPct: 0.75,
  orbMinutes: 15,
  sweepSide: "high",
  weekday: 1,
};

export interface Wilson {
  estimate: number;
  lo: number;
  hi: number;
}

export interface GuardResult {
  lowSample: boolean;
  refused: boolean;
  warnFloor: number;
  refuseFloor: number;
}

export interface Distribution {
  count: number;
  mean: number;
  min: number;
  p25: number;
  median: number;
  p75: number;
  p90: number;
  max: number;
  unit: string;
  /** 10 equal-width bins over [min, max] for the bar strip. */
  bins: number[];
}

export interface HalfStats {
  n: number;
  hits: number;
  estimate: number | null;
  ci: [number, number] | null;
}

export interface YearRow {
  year: number;
  n: number;
  hits: number;
  estimate: number | null;
}

export interface EdgeResult {
  question: EdgeQuestionId;
  /** The query, echoed back in one line. */
  expression: string;
  condition: string;
  outcome: string;
  n: number;
  hits: number;
  probability: number | null;
  ci: Wilson | null;
  guards: GuardResult;
  stability: { firstHalf: HalfStats; secondHalf: HalfStats; agree: boolean | null };
  perYear: YearRow[];
  /** Mean of the continuous outcome measure, in percent, when the question has one. */
  avgMovePct: number | null;
  distribution: Distribution | null;
}

export const GUARD_FLOORS = { warn: 30, refuse: 10 };

// ── statistics ─────────────────────────────────────────────────

/** Wilson score interval for a binomial proportion (default 95%). */
export function wilson(hits: number, n: number, z = 1.959963984540054): Wilson | null {
  if (n <= 0) return null;
  if (hits < 0 || hits > n) throw new Error(`impossible counts: hits=${hits} n=${n}`);
  const p = hits / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { estimate: p, lo: Math.max(0, center - half), hi: Math.min(1, center + half) };
}

export function applyGuards(n: number): GuardResult {
  return {
    lowSample: n < GUARD_FLOORS.warn,
    refused: n < GUARD_FLOORS.refuse,
    warnFloor: GUARD_FLOORS.warn,
    refuseFloor: GUARD_FLOORS.refuse,
  };
}

function halfStats(n: number, hits: number): HalfStats {
  const w = wilson(hits, n);
  return { n, hits, estimate: w?.estimate ?? null, ci: w ? [w.lo, w.hi] : null };
}

export function stabilitySplit(n1: number, k1: number, n2: number, k2: number) {
  const firstHalf = halfStats(n1, k1);
  const secondHalf = halfStats(n2, k2);
  let agree: boolean | null = null;
  if (firstHalf.ci && secondHalf.ci) {
    agree = firstHalf.ci[0] <= secondHalf.ci[1] && secondHalf.ci[0] <= firstHalf.ci[1];
  }
  return { firstHalf, secondHalf, agree };
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function summarize(values: number[], unit: string): Distribution | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  const bins = new Array(10).fill(0) as number[];
  const width = max - min;
  for (const value of sorted) {
    const index = width === 0 ? 0 : Math.min(9, Math.floor(((value - min) / width) * 10));
    bins[index] += 1;
  }
  return {
    count: sorted.length,
    mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
    min,
    p25: quantile(sorted, 0.25),
    median: quantile(sorted, 0.5),
    p75: quantile(sorted, 0.75),
    p90: quantile(sorted, 0.9),
    max,
    unit,
    bins,
  };
}

// ── bars → sessions ────────────────────────────────────────────

function dayKey(bar: IntradayBar): string {
  return bar.sessionDate ?? new Date(bar.ts).toISOString().slice(0, 10);
}

/** Group bars by UTC calendar day, oldest session first. */
export function groupBySession(bars: IntradayBar[]): Map<string, IntradayBar[]> {
  const sessions = new Map<string, IntradayBar[]>();
  for (const bar of bars) {
    const key = dayKey(bar);
    const list = sessions.get(key);
    if (list) list.push(bar);
    else sessions.set(key, [bar]);
  }
  for (const list of sessions.values()) list.sort((a, b) => a.ts - b.ts);
  return new Map([...sessions.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** One row per session with the features every question needs. */
export function deriveSessions(bars: IntradayBar[], orbMinutes: number): SessionRow[] {
  const grouped = groupBySession(bars);
  const rows: SessionRow[] = [];
  let prev: { close: number; high: number; low: number } | null = null;
  const orbMs = Math.max(1, orbMinutes) * 60_000;

  for (const [date, list] of grouped) {
    const first = list[0];
    const last = list[list.length - 1];
    const high = Math.max(...list.map((bar) => bar.high));
    const low = Math.min(...list.map((bar) => bar.low));
    const open = first.open;
    const close = last.close;
    const parsed = new Date(`${date}T00:00:00Z`);
    const weekday = (parsed.getUTCDay() + 6) % 7;

    // Opening range: the bars inside the first N minutes from the session open.
    const orbBars = list.filter((bar) => bar.ts < first.ts + orbMs);
    const orHigh = orbBars.length ? Math.max(...orbBars.map((bar) => bar.high)) : null;
    const orLow = orbBars.length ? Math.min(...orbBars.map((bar) => bar.low)) : null;

    let firstBreak: 0 | 1 | -1 = 0;
    if (orHigh !== null && orLow !== null) {
      for (const bar of list) {
        if (bar.ts < first.ts + orbMs) continue;
        if (bar.high > orHigh) {
          firstBreak = 1;
          break;
        }
        if (bar.low < orLow) {
          firstBreak = -1;
          break;
        }
      }
    }

    const prevClose = prev?.close ?? null;
    const gapPct = prevClose && prevClose > 0 ? ((open - prevClose) / prevClose) * 100 : null;

    let gapFillMinutes: number | null = null;
    if (gapPct !== null && prevClose !== null) {
      const up = gapPct > 0;
      for (const bar of list) {
        const touched = up ? bar.low <= prevClose : bar.high >= prevClose;
        if (touched) {
          gapFillMinutes = Math.max(0, Math.round((bar.ts - first.ts) / 60_000));
          break;
        }
      }
    }

    rows.push({
      date,
      year: parsed.getUTCFullYear(),
      weekday,
      open,
      high,
      low,
      close,
      prevClose,
      prevHigh: prev?.high ?? null,
      prevLow: prev?.low ?? null,
      gapPct,
      orHigh,
      orLow,
      gapFillMinutes,
      firstBreak,
      sweepHighPct:
        prev && prev.high > 0 && high > prev.high ? ((high - prev.high) / prev.high) * 100 : null,
      sweepLowPct:
        prev && prev.low > 0 && low < prev.low ? ((prev.low - low) / prev.low) * 100 : null,
      changePct: open > 0 ? ((close - open) / open) * 100 : 0,
    });
    prev = { close, high, low };
  }
  return rows;
}

// ── questions ──────────────────────────────────────────────────

const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function build(
  question: EdgeQuestionId,
  rows: SessionRow[],
  params: EdgeQueryParams,
): EdgeResult {
  let expression = "";
  let condition = "";
  let outcome = "";
  let hits = 0;
  let avgMovePct: number | null = null;
  const measures: number[] = [];

  switch (question) {
    case "gapFill": {
      expression = `gapFill WHERE ${params.gapMinPct}% <= |gapPct| <= ${params.gapMaxPct}%`;
      condition = `Session opens with a gap of ${params.gapMinPct}% to ${params.gapMaxPct}%`;
      outcome = "Gap fills during the session";
      for (const row of rows) {
        if (row.gapPct === null) continue;
        const size = Math.abs(row.gapPct);
        if (size < params.gapMinPct || size > params.gapMaxPct) continue;
        if (row.gapFillMinutes !== null) {
          hits += 1;
          measures.push(row.gapFillMinutes);
        }
      }
      break;
    }
    case "orb": {
      expression = `orbContinuation WHERE orbMinutes = ${params.orbMinutes}`;
      condition = `Opening range of ${params.orbMinutes} min is broken during the session`;
      outcome = "Break holds: the session closes on the break side";
      for (const row of rows) {
        if (row.firstBreak === 0 || row.orHigh === null || row.orLow === null) continue;
        const held =
          row.firstBreak === 1 ? row.close > row.orHigh : row.close < row.orLow;
        if (held) hits += 1;
      }
      break;
    }
    case "priorSweep": {
      const side = params.sweepSide;
      expression = `prior${side === "high" ? "High" : "Low"}Sweep`;
      condition = `Session trades beyond the prior day ${side}`;
      outcome = `Session closes back inside the prior day ${side}`;
      for (const row of rows) {
        const level = side === "high" ? row.prevHigh : row.prevLow;
        const sweep = side === "high" ? row.sweepHighPct : row.sweepLowPct;
        if (level === null || sweep === null) continue;
        const inside = side === "high" ? row.close <= level : row.close >= level;
        if (inside) hits += 1;
        measures.push(sweep);
      }
      break;
    }
    case "seasonality": {
      expression = `sessionUp WHERE dayOfWeek = ${WEEKDAY_NAMES[params.weekday]}`;
      condition = `Every ${WEEKDAY_NAMES[params.weekday]} session`;
      outcome = "Session closes above its open";
      for (const row of rows) {
        if (row.weekday !== params.weekday) continue;
        if (row.close > row.open) hits += 1;
        measures.push(row.changePct);
      }
      break;
    }
  }

  const selected = selectRows(rows, question, params);
  const n = selected.length;
  const ci = wilson(hits, n);
  const guards = applyGuards(n);
  // The module contract: no estimate below the refusal floor. The counts stay
  // visible so the reader can see why there is no estimate.
  const estimate = guards.refused ? null : ci;

  const middle = Math.floor(selected.length / 2);
  const first = selected.slice(0, middle);
  const second = selected.slice(middle);
  const countIn = (list: SessionRow[]) => countHits(list, question, params);
  // The refusal floor applies to every proportion this result shows, including
  // the stability halves and the per-year rows. Their counts stay visible.
  const stability = guards.refused
    ? {
        firstHalf: { n: first.length, hits: countIn(first), estimate: null, ci: null },
        secondHalf: { n: second.length, hits: countIn(second), estimate: null, ci: null },
        agree: null,
      }
    : stabilitySplit(
        first.length,
        countIn(first),
        second.length,
        countIn(second),
      );

  const years = [...new Set(selected.map((row) => row.year))].sort((a, b) => a - b);
  const perYear: YearRow[] = years.map((year) => {
    const list = selected.filter((row) => row.year === year);
    const yearHits = countIn(list);
    return {
      year,
      n: list.length,
      hits: yearHits,
      estimate: list.length >= GUARD_FLOORS.refuse ? yearHits / list.length : null,
    };
  });

  const mean = (values: number[]) =>
    values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  if (question === "gapFill") {
    avgMovePct = mean(selected.map((row) => Math.abs(row.gapPct ?? 0)));
  } else if (question === "orb") {
    avgMovePct = mean(selected.map((row) => Math.abs(row.changePct)));
  } else {
    avgMovePct = mean(measures);
  }

  return {
    question,
    expression,
    condition,
    outcome,
    n,
    hits,
    probability: estimate ? estimate.estimate : null,
    ci: estimate,
    guards,
    stability,
    perYear,
    avgMovePct,
    distribution:
      question === "gapFill"
        ? summarize(measures, "min")
        : question === "orb"
          ? summarize(selected.map((row) => row.changePct), "%")
          : summarize(measures, "%"),
  };
}

function conditionMatches(row: SessionRow, question: EdgeQuestionId, params: EdgeQueryParams): boolean {
  if (question === "gapFill") {
    if (row.gapPct === null) return false;
    const size = Math.abs(row.gapPct);
    return size >= params.gapMinPct && size <= params.gapMaxPct;
  }
  if (question === "orb") return row.firstBreak !== 0;
  if (question === "priorSweep")
    return params.sweepSide === "high" ? row.sweepHighPct !== null : row.sweepLowPct !== null;
  return row.weekday === params.weekday;
}

function isHit(row: SessionRow, question: EdgeQuestionId, params: EdgeQueryParams): boolean {
  if (question === "gapFill") return row.gapFillMinutes !== null;
  if (question === "orb") {
    if (row.orHigh === null || row.orLow === null) return false;
    return row.firstBreak === 1 ? row.close > row.orHigh : row.close < row.orLow;
  }
  if (question === "priorSweep") {
    const level = params.sweepSide === "high" ? row.prevHigh : row.prevLow;
    if (level === null) return false;
    return params.sweepSide === "high" ? row.close <= level : row.close >= level;
  }
  return row.close > row.open;
}

function selectRows(rows: SessionRow[], question: EdgeQuestionId, params: EdgeQueryParams): SessionRow[] {
  return rows.filter((row) => conditionMatches(row, question, params));
}

function countHits(rows: SessionRow[], question: EdgeQuestionId, params: EdgeQueryParams): number {
  return rows.reduce((sum, row) => sum + (isHit(row, question, params) ? 1 : 0), 0);
}

/** Run one conditional-probability question over the bars. */
export function runEdgeQuery(
  bars: IntradayBar[],
  question: EdgeQuestionId,
  params: EdgeQueryParams = DEFAULT_EDGE_PARAMS,
): EdgeResult {
  const sessions = deriveSessions(bars, params.orbMinutes);
  return build(question, sessions, params);
}

// ── data: CSV import and the deterministic sample ──────────────

export interface Dataset {
  symbol: string;
  bars: IntradayBar[];
  source: "sample" | "upload" | "gateway";
}

interface ParsedTimestamp {
  ts: number;
  sessionDate: string;
}

function utcDate(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

/**
 * Read one timestamp cell. A stated zone decides the exchange-local session
 * date, so a Sydney or Tokyo session is not split across two UTC days. Epoch
 * seconds and milliseconds are accepted; a zone-less value is read as UTC.
 */
function parseTimestamp(raw: string): ParsedTimestamp | null {
  const text = raw.trim().replace(/^"|"$/g, "").replace(/^\uFEFF/, "");
  if (!text) return null;
  if (/^\d{10,13}$/.test(text)) {
    const value = Number(text);
    const ts = text.length <= 10 ? value * 1000 : value;
    return Number.isFinite(ts) ? { ts, sessionDate: utcDate(ts) } : null;
  }
  const iso = text.includes("T") ? text : text.replace(" ", "T");
  const zone = /([+-])(\d{2}):?(\d{2})$/.exec(iso);
  const hasZone = Boolean(zone) || /Z$/i.test(iso);
  const parsed = Date.parse(hasZone ? iso : `${iso}Z`);
  if (!Number.isFinite(parsed)) {
    const fallback = Date.parse(text);
    return Number.isFinite(fallback) ? { ts: fallback, sessionDate: utcDate(fallback) } : null;
  }
  if (!zone) return { ts: parsed, sessionDate: utcDate(parsed) };
  const offsetMinutes = (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3]));
  return { ts: parsed, sessionDate: utcDate(parsed + offsetMinutes * 60_000) };
}

/** Split one CSV line, honouring quoted cells and doubled quotes. */
function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      cells.push(cell);
      cell = "";
    } else {
      cell += char;
    }
  }
  cells.push(cell);
  return cells;
}

/**
 * Parse intraday OHLCV rows. The header must name the columns; the order is
 * free. Timestamps without a zone are read as UTC.
 */
export function parseBarsCsv(raw: string): { bars: IntradayBar[]; skipped: number } {
  const text = raw.replace(/^\uFEFF/, "");
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length < 2) return { bars: [], skipped: 0 };
  const header = splitCsvLine(lines[0]).map((cell) => cell.trim().toLowerCase().replace(/^"|"$/g, ""));
  const index = (names: string[]) => header.findIndex((cell) => names.includes(cell));
  const stampAt = index(["timestamp", "datetime"]);
  const dateAt = index(["date"]);
  const timeAt = index(["time"]);
  const tsAt = stampAt >= 0 ? stampAt : dateAt >= 0 ? dateAt : timeAt;
  const openAt = index(["open", "o"]);
  const highAt = index(["high", "h"]);
  const lowAt = index(["low", "l"]);
  const closeAt = index(["close", "c"]);
  const volumeAt = index(["volume", "vol", "v"]);
  if (tsAt < 0 || openAt < 0 || highAt < 0 || lowAt < 0 || closeAt < 0) {
    return { bars: [], skipped: lines.length - 1 };
  }

  const bars: IntradayBar[] = [];
  let skipped = 0;
  const num = (cells: string[], at: number) => {
    if (at < 0) return 0;
    const value = Number.parseFloat(String(cells[at] ?? "").replace(/[",]/g, ""));
    return Number.isFinite(value) ? value : NaN;
  };

  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const stamp =
      tsAt === dateAt && timeAt >= 0 && timeAt !== dateAt
        ? `${cells[dateAt] ?? ""} ${cells[timeAt] ?? ""}`
        : cells[tsAt] ?? "";
    const parsed = parseTimestamp(stamp);
    const open = num(cells, openAt);
    const high = num(cells, highAt);
    const low = num(cells, lowAt);
    const close = num(cells, closeAt);
    if (parsed === null || [open, high, low, close].some((value) => !Number.isFinite(value))) {
      skipped += 1;
      continue;
    }
    bars.push({
      ts: parsed.ts,
      open,
      high,
      low,
      close,
      volume: num(cells, volumeAt) || 0,
      sessionDate: parsed.sessionDate,
    });
  }
  bars.sort((a, b) => a.ts - b.ts);
  return { bars, skipped };
}

/** One row from the data gateway's `/data/bars` response. */
export interface GatewayBarRow {
  trade_date?: string;
  timestamp?: string;
  time?: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface GatewayBarsPayload {
  data?: Record<string, GatewayBarRow[] | { data?: GatewayBarRow[] }>;
  error?: string;
}

/**
 * Read real bars from the data gateway. The gateway returns either a bare row
 * array or a sampling wrapper with `data`, depending on whether the response
 * was truncated, so both shapes are accepted.
 */
export function parseGatewayBars(
  payload: GatewayBarsPayload,
  symbol?: string,
): { bars: IntradayBar[]; skipped: number } {
  const entries = Object.entries(payload.data ?? {});
  const entry = (symbol ? payload.data?.[symbol] : undefined) ?? entries[0]?.[1];
  const rows = Array.isArray(entry) ? entry : entry?.data ?? [];
  const bars: IntradayBar[] = [];
  let skipped = 0;
  for (const row of rows) {
    const parsed = parseTimestamp(String(row.trade_date ?? row.timestamp ?? row.time ?? ""));
    const open = Number(row.open);
    const high = Number(row.high);
    const low = Number(row.low);
    const close = Number(row.close);
    if (parsed === null || [open, high, low, close].some((value) => !Number.isFinite(value))) {
      skipped += 1;
      continue;
    }
    bars.push({
      ts: parsed.ts,
      open,
      high,
      low,
      close,
      volume: Number(row.volume) || 0,
      sessionDate: parsed.sessionDate,
    });
  }
  bars.sort((a, b) => a.ts - b.ts);
  return { bars, skipped };
}

/** Deterministic 32-bit generator, so the sample never changes between loads. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Synthetic 5-minute bars for a demo symbol: 520 sessions, 78 bars per session,
 * with drift, volatility clustering, overnight gaps and a mild gap-fill and
 * day-of-week structure so every question has something to say.
 */
export function buildSampleDataset(symbol = "DEMO_FUT", seed = 20261214): Dataset {
  const random = mulberry32(seed);
  const bars: IntradayBar[] = [];
  const price = 18500;
  let level = price;
  let volatility = 0.0009;
  const start = Date.UTC(2024, 8, 2); // Monday 2 Sep 2024
  const sessionMs = 86_400_000;
  const barsPerSession = 78;
  let dayIndex = 0;
  let sessions = 0;
  let prevClose = price;

  while (sessions < 520) {
    const dayStart = start + dayIndex * sessionMs;
    const weekday = (new Date(dayStart).getUTCDay() + 6) % 7;
    dayIndex += 1;
    if (weekday > 4) continue;
    sessions += 1;

    // Overnight gap, slightly larger on Mondays, filled often when small.
    const gapSize = (random() - 0.5) * volatility * (weekday === 0 ? 30 : 22);
    level = prevClose * (1 + gapSize);
    const drift = (weekday === 2 ? 0.00022 : -0.00005) + (random() - 0.5) * 0.0003;
    const gapLikelyFills = Math.abs(gapSize) < 0.004;

    for (let i = 0; i < barsPerSession; i += 1) {
      volatility = Math.max(0.0004, Math.min(0.004, volatility * (0.94 + random() * 0.12)));
      const pull = gapLikelyFills ? (prevClose - level) * 0.04 : 0;
      const step = level * ((random() - 0.5) * volatility * 2 + drift) + pull;
      const barOpen = level;
      const barClose = Math.max(1, barOpen + step);
      const high = Math.max(barOpen, barClose) * (1 + random() * volatility * 0.5);
      const low = Math.min(barOpen, barClose) * (1 - random() * volatility * 0.5);
      bars.push({
        ts: dayStart + (9 * 60 + 30 + i * 5) * 60_000,
        open: barOpen,
        high,
        low,
        close: barClose,
        volume: Math.round(400 + random() * 1800),
      });
      level = barClose;
    }
    prevClose = level;
  }
  return { symbol, bars, source: "sample" };
}

export const EDGE_QUESTIONS: Array<{ id: EdgeQuestionId; label: string; hint: string }> = [
  { id: "gapFill", label: "Gap Fill Probability", hint: "P(fill | gap size)" },
  { id: "orb", label: "Opening Range Breakout", hint: "P(break holds | ORB)" },
  { id: "priorSweep", label: "Prior Day High/Low Sweep", hint: "P(close back inside | sweep)" },
  { id: "seasonality", label: "Day-of-Week Seasonality", hint: "P(up close | weekday)" },
];

export const WEEKDAYS = WEEKDAY_NAMES;

export const EDGE_DISCLAIMER =
  "Historical conditional frequencies with sample sizes. Not predictions, not advice.";
