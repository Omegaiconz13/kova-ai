// Trade journal domain logic: types, local storage, CSV import, metrics and
// the Edge Score. Everything here is pure except the load/save helpers, so the
// page stays a thin view and a future Supabase sync only has to replace the
// storage layer.

import { safeGet, safeRemove, safeSet } from "./storage";

export type TradeSide = "LONG" | "SHORT";

export interface TradeExecution {
  id: string;
  symbol: string;
  side: TradeSide;
  entryPrice: number;
  exitPrice: number;
  size: number;
  fees: number;
  pnl: number;
  /** ISO timestamp. */
  openedAt: string;
  /** ISO timestamp. */
  closedAt: string;
  setupTag: string;
  notes: string;
  /**
   * Stable key for a row that came from a broker sync. Re-syncing the same
   * history produces the same key, so the row is never added twice.
   */
  externalId?: string;
}

export const JOURNAL_STORAGE_KEY = "kova_journal_trades";
export const JOURNAL_NOTES_KEY = "kova_journal_notes";
export const JOURNAL_EVENT = "kova:journal-changed";

// ── storage ────────────────────────────────────────────────────

function toNumber(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

function toIso(value: unknown, fallback: string): string {
  const parsed = new Date(String(value ?? ""));
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : fallback;
}

/** Coerce one stored row into a trade, or null when it cannot be a trade. */
export function normalizeTrade(raw: unknown): TradeExecution | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const symbol = String(row.symbol ?? "").trim().toUpperCase();
  if (!symbol) return null;
  const side: TradeSide = String(row.side ?? "").trim().toUpperCase() === "SHORT" ? "SHORT" : "LONG";
  const now = new Date().toISOString();
  const openedAt = toIso(row.openedAt ?? row.closedAt, now);
  const closedAt = toIso(row.closedAt ?? row.openedAt, openedAt);
  const entryPrice = toNumber(row.entryPrice);
  const exitPrice = toNumber(row.exitPrice);
  const size = toNumber(row.size);
  const fees = toNumber(row.fees);
  const pnl = row.pnl == null ? tradePnl({ side, entryPrice, exitPrice, size, fees }) : toNumber(row.pnl);
  const externalId = String(row.externalId ?? "").trim();
  return {
    id: String(row.id ?? "").trim() || createTradeId(),
    symbol,
    side,
    entryPrice,
    exitPrice,
    size,
    fees,
    pnl,
    openedAt,
    closedAt,
    setupTag: String(row.setupTag ?? "").trim(),
    notes: String(row.notes ?? ""),
    ...(externalId ? { externalId } : {}),
  };
}

export function loadTrades(): TradeExecution[] {
  const raw = safeGet(JOURNAL_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeTrade).filter((trade): trade is TradeExecution => trade !== null);
  } catch {
    return [];
  }
}

export function saveTrades(trades: TradeExecution[]): void {
  safeSet(JOURNAL_STORAGE_KEY, JSON.stringify(trades));
}

export const JOURNAL_BACKUP_KEY = "kova_journal_trades_backup";

export interface JournalBackup {
  savedAt: string;
  trades: TradeExecution[];
}

export function saveJournalBackup(trades: TradeExecution[]): JournalBackup {
  const backup: JournalBackup = { savedAt: new Date().toISOString(), trades };
  safeSet(JOURNAL_BACKUP_KEY, JSON.stringify(backup));
  return backup;
}

export function clearJournalBackup(): void {
  safeRemove(JOURNAL_BACKUP_KEY);
}

export function loadJournalBackup(): JournalBackup | null {
  const raw = safeGet(JOURNAL_BACKUP_KEY);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const row = parsed as { savedAt?: unknown; trades?: unknown };
    if (!Array.isArray(row.trades)) return null;
    const trades = row.trades
      .map(normalizeTrade)
      .filter((trade): trade is TradeExecution => trade !== null);
    if (!trades.length) return null;
    return {
      savedAt: typeof row.savedAt === "string" ? row.savedAt : new Date().toISOString(),
      trades,
    };
  } catch {
    return null;
  }
}

/**
 * Add trades that are not in the journal yet.
 *
 * A row with an `externalId` (broker sync) is matched on that key. A row
 * without one is always appended, because a hand-logged trade has no stable
 * identity to match on.
 */
export function mergeTrades(
  existing: TradeExecution[],
  incoming: TradeExecution[],
): { trades: TradeExecution[]; added: TradeExecution[]; skipped: number } {
  const seen = new Set(
    existing.map((trade) => trade.externalId).filter((id): id is string => Boolean(id)),
  );
  const added: TradeExecution[] = [];
  let skipped = 0;
  for (const trade of incoming) {
    if (trade.externalId && seen.has(trade.externalId)) {
      skipped += 1;
      continue;
    }
    if (trade.externalId) seen.add(trade.externalId);
    added.push(trade);
  }
  return { trades: [...existing, ...added], added, skipped };
}

export type JournalNotes = Record<string, string>;

export function loadNotes(): JournalNotes {
  const raw = safeGet(JOURNAL_NOTES_KEY);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const notes: JournalNotes = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string") notes[key] = value;
    }
    return notes;
  } catch {
    return {};
  }
}

export function saveNotes(notes: JournalNotes): void {
  safeSet(JOURNAL_NOTES_KEY, JSON.stringify(notes));
}

// ── helpers ────────────────────────────────────────────────────

export function createTradeId(): string {
  return `trade-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Signed P&L from the fill prices, before fees are subtracted. */
export function tradePnl(input: {
  side: TradeSide;
  entryPrice: number;
  exitPrice: number;
  size: number;
  fees: number;
}): number {
  const direction = input.side === "SHORT" ? -1 : 1;
  return round2((input.exitPrice - input.entryPrice) * input.size * direction - input.fees);
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Local calendar day key, `YYYY-MM-DD`. */
export function dayKey(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function monthKey(value: string | Date): string {
  return dayKey(value).slice(0, 7);
}

export interface DaySummary {
  key: string;
  pnl: number;
  count: number;
  wins: number;
  losses: number;
}

export function summarizeByDay(trades: TradeExecution[]): Map<string, DaySummary> {
  const days = new Map<string, DaySummary>();
  for (const trade of trades) {
    const key = dayKey(trade.closedAt);
    if (!key) continue;
    const entry = days.get(key) ?? { key, pnl: 0, count: 0, wins: 0, losses: 0 };
    entry.pnl = round2(entry.pnl + trade.pnl);
    entry.count += 1;
    if (trade.pnl > 0) entry.wins += 1;
    else if (trade.pnl < 0) entry.losses += 1;
    days.set(key, entry);
  }
  return days;
}

// ── metrics ────────────────────────────────────────────────────

export interface JournalMetrics {
  tradeCount: number;
  netPnl: number;
  winRate: number;
  profitFactor: number;
  averageWin: number;
  averageLoss: number;
  maxDrawdown: number;
  wins: number;
  losses: number;
  grossProfit: number;
  grossLoss: number;
}

export const EMPTY_METRICS: JournalMetrics = {
  tradeCount: 0,
  netPnl: 0,
  winRate: 0,
  profitFactor: 0,
  averageWin: 0,
  averageLoss: 0,
  maxDrawdown: 0,
  wins: 0,
  losses: 0,
  grossProfit: 0,
  grossLoss: 0,
};

/**
 * Profit factor is gross profit over gross loss. With no losing trade it is
 * infinite in theory; the page shows "∞" for that case, so the value here is
 * `Number.POSITIVE_INFINITY` rather than a made-up cap.
 */
export function computeMetrics(trades: TradeExecution[]): JournalMetrics {
  if (!trades.length) return { ...EMPTY_METRICS };
  const ordered = [...trades].sort((left, right) => Date.parse(left.closedAt) - Date.parse(right.closedAt));
  let grossProfit = 0;
  let grossLoss = 0;
  let wins = 0;
  let losses = 0;
  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const trade of ordered) {
    if (trade.pnl > 0) {
      grossProfit += trade.pnl;
      wins += 1;
    } else if (trade.pnl < 0) {
      grossLoss += Math.abs(trade.pnl);
      losses += 1;
    }
    equity += trade.pnl;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }
  const decided = wins + losses;
  return {
    tradeCount: trades.length,
    netPnl: round2(grossProfit - grossLoss),
    winRate: decided ? wins / decided : 0,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Number.POSITIVE_INFINITY : 0,
    averageWin: wins ? round2(grossProfit / wins) : 0,
    averageLoss: losses ? round2(grossLoss / losses) : 0,
    maxDrawdown: round2(maxDrawdown),
    wins,
    losses,
    grossProfit: round2(grossProfit),
    grossLoss: round2(grossLoss),
  };
}

// ── edge score ─────────────────────────────────────────────────

export type EdgeAxisKey = "winRate" | "profitFactor" | "riskReward" | "consistency" | "discipline";

export interface EdgeAxis {
  key: EdgeAxisKey;
  label: string;
  score: number;
  detail: string;
}

export interface EdgeScore {
  total: number;
  axes: EdgeAxis[];
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** Map a value from [low, high] onto 0-100. */
function scale(value: number, low: number, high: number): number {
  return Math.round(clamp01((value - low) / (high - low)) * 100);
}

/**
 * Five 0-100 axes, each with a fixed, documented scale so the number means the
 * same thing every month:
 *  - Win rate: 25% scores 0, 70% scores 100.
 *  - Profit factor: 0.8 scores 0, 2.5 scores 100.
 *  - Risk/reward: average win ÷ average loss, 0.5 scores 0, 2.5 scores 100.
 *  - Consistency: profitable-day share (60%) plus low day-to-day dispersion (40%).
 *  - Discipline: tagged trades (50%), notes written (30%), no oversized trades (20%).
 */
export function computeEdgeScore(trades: TradeExecution[], metrics: JournalMetrics): EdgeScore {
  const winRateScore = scale(metrics.winRate, 0.25, 0.7);
  const profitFactorScore = metrics.profitFactor === Number.POSITIVE_INFINITY
    ? 100
    : scale(metrics.profitFactor, 0.8, 2.5);
  const riskReward = metrics.averageLoss > 0 ? metrics.averageWin / metrics.averageLoss : metrics.averageWin > 0 ? 3 : 0;
  const riskRewardScore = scale(riskReward, 0.5, 2.5);

  const days = [...summarizeByDay(trades).values()];
  const profitableDays = days.filter((day) => day.pnl > 0).length;
  const dayShare = days.length ? profitableDays / days.length : 0;
  const meanAbs = days.length ? days.reduce((sum, day) => sum + Math.abs(day.pnl), 0) / days.length : 0;
  const variance = days.length
    ? days.reduce((sum, day) => sum + (Math.abs(day.pnl) - meanAbs) ** 2, 0) / days.length
    : 0;
  const dispersion = meanAbs > 0 ? Math.sqrt(variance) / meanAbs : 0;
  const consistencyScore = days.length
    ? Math.round(clamp01(0.6 * dayShare + 0.4 * (1 - clamp01(dispersion / 2))) * 100)
    : 0;

  const tagged = trades.filter((trade) => trade.setupTag.trim().length > 0).length;
  const noted = trades.filter((trade) => trade.notes.trim().length > 0).length;
  const averageAbs = trades.length ? trades.reduce((sum, trade) => sum + Math.abs(trade.pnl), 0) / trades.length : 0;
  const oversized = averageAbs > 0
    ? trades.filter((trade) => Math.abs(trade.pnl) > averageAbs * 3).length
    : 0;
  const disciplineScore = trades.length
    ? Math.round(clamp01(
      0.5 * (tagged / trades.length)
      + 0.3 * (noted / trades.length)
      + 0.2 * (1 - oversized / trades.length),
    ) * 100)
    : 0;

  const axes: EdgeAxis[] = [
    { key: "winRate", label: "Win rate", score: winRateScore, detail: `${(metrics.winRate * 100).toFixed(1)}% of trades closed green` },
    { key: "profitFactor", label: "Profit factor", score: profitFactorScore, detail: metrics.profitFactor === Number.POSITIVE_INFINITY ? "No losing trades" : `${metrics.profitFactor.toFixed(2)}× gross profit to gross loss` },
    { key: "riskReward", label: "Risk / reward", score: riskRewardScore, detail: `Average win ${riskReward.toFixed(2)}× average loss` },
    { key: "consistency", label: "Consistency", score: consistencyScore, detail: `${profitableDays} of ${days.length} trading days green` },
    { key: "discipline", label: "Discipline", score: disciplineScore, detail: `${tagged}/${trades.length} tagged · ${noted}/${trades.length} with notes` },
  ];

  const total = trades.length
    ? Math.round(axes.reduce((sum, axis) => sum + axis.score, 0) / axes.length)
    : 0;

  return { total, axes };
}

// ── CSV import ─────────────────────────────────────────────────

export interface CsvImportResult {
  trades: TradeExecution[];
  errors: string[];
}

const COLUMN_ALIASES: Record<string, string[]> = {
  symbol: ["symbol", "ticker", "instrument", "pair"],
  side: ["side", "direction", "type"],
  entry: ["entry", "entryprice", "entry_price", "open", "openprice", "open_price"],
  exit: ["exit", "exitprice", "exit_price", "close", "closeprice", "close_price"],
  size: ["size", "qty", "quantity", "units", "amount"],
  fees: ["fees", "fee", "commission", "commissions"],
  date: ["date", "closedat", "closed_at", "closed", "exitdate", "exit_date", "openedat", "opened_at"],
  pnl: ["pnl", "profit", "netpnl", "net_pnl", "result"],
  setup: ["setup", "setuptag", "setup_tag", "strategy", "tag"],
  notes: ["notes", "note", "comment", "comments"],
};

/**
 * Pick the delimiter used by the file (comma, semicolon or tab) from its first
 * line, so a note that contains a semicolon is not split in half.
 */
function detectDelimiter(text: string): "," | ";" | "\t" {
  let commas = 0;
  let semicolons = 0;
  let tabs = 0;
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') quoted = !quoted;
    else if (!quoted) {
      if (char === "\n" || char === "\r") break;
      if (char === ",") commas += 1;
      else if (char === ";") semicolons += 1;
      else if (char === "\t") tabs += 1;
    }
  }
  if (semicolons > commas && semicolons >= tabs) return ";";
  if (tabs > commas && tabs > semicolons) return "\t";
  return ",";
}

interface CsvRow {
  cells: string[];
  /** 1-based line where the row starts (for error messages). */
  line: number;
}

/**
 * Split CSV text into rows. Handles quoted fields (delimiters and newlines
 * inside quotes), doubled quotes and a leading UTF-8 BOM. Blank rows are
 * dropped.
 */
function parseCsvRows(text: string): CsvRow[] {
  const clean = text.replace(/^\uFEFF/, "");
  const delimiter = detectDelimiter(clean);
  const rows: CsvRow[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let rowLine = 1;

  const endCell = () => {
    cells.push(cell.trim());
    cell = "";
  };
  const endRow = () => {
    endCell();
    if (cells.some((value) => value.length > 0)) rows.push({ cells, line: rowLine });
    cells = [];
  };

  for (let index = 0; index < clean.length; index += 1) {
    const char = clean[index];
    if (quoted) {
      if (char === '"' && clean[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        if (char === "\n") line += 1;
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      endCell();
    } else if (char === "\n") {
      endRow();
      line += 1;
      rowLine = line;
    } else if (char === "\r") {
      if (clean[index + 1] === "\n") index += 1;
      endRow();
      line += 1;
      rowLine = line;
    } else {
      cell += char;
    }
  }
  if (cell.length > 0 || cells.length > 0) endRow();
  return rows;
}

const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/;

/**
 * Parse a CSV date cell. A bare date (`2026-12-14`) or a date-time without a
 * zone (`2026-12-14T09:30`) is read as LOCAL time, so the trade lands on the
 * calendar day the trader saw. A value with `Z` or an offset keeps its instant.
 */
export function parseCsvDate(value: string): Date | null {
  const text = value.trim();
  if (!text) return null;
  const local = LOCAL_DATE.exec(text);
  if (local) {
    const year = Number(local[1]);
    const month = Number(local[2]);
    const day = Number(local[3]);
    const hours = Number(local[4] ?? 0);
    const minutes = Number(local[5] ?? 0);
    const seconds = Number(local[6] ?? 0);
    const millis = Number((local[7] ?? "0").padEnd(3, "0"));
    const date = new Date(year, month - 1, day, hours, minutes, seconds, millis);
    // Reject rolled-over values such as 2026-02-30 or 25:00.
    if (
      date.getFullYear() !== year
      || date.getMonth() !== month - 1
      || date.getDate() !== day
      || date.getHours() !== hours
      || date.getMinutes() !== minutes
      || date.getSeconds() !== seconds
    ) {
      return null;
    }
    return date;
  }
  const parsed = new Date(text);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function parseSide(value: string): TradeSide | null {
  const normalized = value.trim().toUpperCase();
  if (normalized === "LONG" || normalized === "BUY" || normalized === "B") return "LONG";
  if (normalized === "SHORT" || normalized === "SELL" || normalized === "S") return "SHORT";
  return null;
}

/**
 * Parse a CSV export. The header is optional: without one the columns are read
 * as `symbol,side,entry,exit,size,date`. Rows that cannot be read are reported
 * in `errors` and skipped, so one bad line never blocks the whole import.
 * An explicit P&L column is taken as the net result (fees are not taken off
 * twice); otherwise P&L is computed from the fills and fees are subtracted.
 */
export function parseTradesCsv(text: string): CsvImportResult {
  const rows = parseCsvRows(text);
  if (!rows.length) return { trades: [], errors: ["The file is empty."] };

  const first = rows[0].cells.map((cell) => cell.toLowerCase().replace(/[\s_-]/g, ""));
  const hasHeader = first.some((cell) => COLUMN_ALIASES.symbol.includes(cell));
  const indexOf = (field: keyof typeof COLUMN_ALIASES) => {
    if (!hasHeader) return -1;
    const aliases = COLUMN_ALIASES[field];
    return first.findIndex((cell) => aliases.includes(cell));
  };

  const columns = hasHeader
    ? {
      symbol: indexOf("symbol"),
      side: indexOf("side"),
      entry: indexOf("entry"),
      exit: indexOf("exit"),
      size: indexOf("size"),
      fees: indexOf("fees"),
      date: indexOf("date"),
      pnl: indexOf("pnl"),
      setup: indexOf("setup"),
      notes: indexOf("notes"),
    }
    : { symbol: 0, side: 1, entry: 2, exit: 3, size: 4, fees: -1, date: 5, pnl: -1, setup: -1, notes: -1 };

  const trades: TradeExecution[] = [];
  const errors: string[] = [];
  const dataRows = hasHeader ? rows.slice(1) : rows;

  dataRows.forEach(({ cells, line: lineNumber }) => {
    const cell = (index: number) => (index >= 0 ? cells[index] ?? "" : "");
    const symbol = cell(columns.symbol).toUpperCase();
    if (!symbol) {
      errors.push(`Line ${lineNumber}: no symbol.`);
      return;
    }
    const sideText = cell(columns.side).trim();
    const parsedSide = parseSide(sideText);
    if (sideText && !parsedSide) {
      errors.push(`Line ${lineNumber}: side "${sideText}" must be LONG or SHORT.`);
      return;
    }
    const side: TradeSide = parsedSide ?? "LONG";
    const entryPrice = Number.parseFloat(cell(columns.entry));
    const exitPrice = Number.parseFloat(cell(columns.exit));
    const size = Number.parseFloat(cell(columns.size));
    if (!Number.isFinite(entryPrice) || !Number.isFinite(exitPrice) || !Number.isFinite(size)) {
      errors.push(`Line ${lineNumber}: entry, exit and size must be numbers.`);
      return;
    }
    if (entryPrice <= 0 || exitPrice <= 0 || size <= 0) {
      errors.push(`Line ${lineNumber}: entry, exit and size must be greater than zero.`);
      return;
    }
    const dateText = cell(columns.date);
    const closed = parseCsvDate(dateText);
    if (!closed) {
      errors.push(`Line ${lineNumber}: date "${dateText}" is not a valid date.`);
      return;
    }
    const fees = Number.parseFloat(cell(columns.fees));
    const explicitPnl = Number.parseFloat(cell(columns.pnl));
    const fee = Number.isFinite(fees) ? fees : 0;
    const trade: TradeExecution = {
      id: createTradeId(),
      symbol,
      side,
      entryPrice,
      exitPrice,
      size,
      fees: fee,
      pnl: Number.isFinite(explicitPnl)
        ? round2(explicitPnl)
        : tradePnl({ side, entryPrice, exitPrice, size, fees: fee }),
      openedAt: closed.toISOString(),
      closedAt: closed.toISOString(),
      setupTag: cell(columns.setup),
      notes: cell(columns.notes),
    };
    trades.push(trade);
  });

  return { trades, errors };
}

// ── sample data ────────────────────────────────────────────────

const SAMPLE_SYMBOLS = [
  { symbol: "BTCUSDT", price: 68000, size: 0.35 },
  { symbol: "ETHUSDT", price: 3400, size: 4 },
  { symbol: "SOLUSDT", price: 165, size: 60 },
  { symbol: "NVDA", price: 128, size: 90 },
  { symbol: "AAPL", price: 224, size: 55 },
  { symbol: "ES", price: 5600, size: 2 },
];

const SAMPLE_SETUPS = ["Breakout", "Pullback", "Reversal", "Trend follow", "Range fade"];

const SAMPLE_NOTES = [
  "Entered on the retest, size was right.",
  "Chased the move after the first candle closed.",
  "Cut the winner early — target was still open.",
  "Held past the plan, gave back most of the move.",
  "Clean setup, no hesitation.",
  "",
];

/**
 * Deterministic sample history for the last ~10 weeks. A fixed seed keeps the
 * numbers identical on every load, so screenshots and manual checks compare.
 */
export function buildSampleTrades(now: Date = new Date()): TradeExecution[] {
  let seed = 20261214;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const trades: TradeExecution[] = [];

  for (let dayOffset = 68; dayOffset >= 0; dayOffset -= 1) {
    const day = new Date(now);
    day.setDate(day.getDate() - dayOffset);
    const weekday = day.getDay();
    if ((weekday === 0 || weekday === 6) && random() > 0.3) continue;
    const roll = random();
    const perDay = roll < 0.4 ? 0 : roll < 0.75 ? 1 : roll < 0.92 ? 2 : 3;
    for (let index = 0; index < perDay; index += 1) {
      const instrument = SAMPLE_SYMBOLS[Math.floor(random() * SAMPLE_SYMBOLS.length)];
      const side: TradeSide = random() < 0.62 ? "LONG" : "SHORT";
      const direction = side === "SHORT" ? -1 : 1;
      const win = random() < 0.56;
      const riskMultiple = win ? 0.6 + random() * 1.7 : -(0.4 + random() * 1.1);
      const entryPrice = round2(instrument.price * (0.94 + random() * 0.12));
      const size = round2(instrument.size * (0.6 + random() * 0.9));
      const move = entryPrice * 0.012 * riskMultiple * direction;
      const exitPrice = round2(entryPrice + move);
      const fees = round2(entryPrice * size * 0.0004);
      const opened = new Date(day);
      opened.setHours(9 + index * 2, 30 + Math.floor(random() * 25), 0, 0);
      const closed = new Date(opened.getTime() + (45 + Math.floor(random() * 200)) * 60_000);
      trades.push({
        id: `sample-${dayOffset}-${index}`,
        symbol: instrument.symbol,
        side,
        entryPrice,
        exitPrice,
        size,
        fees,
        pnl: tradePnl({ side, entryPrice, exitPrice, size, fees }),
        openedAt: opened.toISOString(),
        closedAt: closed.toISOString(),
        setupTag: SAMPLE_SETUPS[Math.floor(random() * SAMPLE_SETUPS.length)],
        notes: SAMPLE_NOTES[Math.floor(random() * SAMPLE_NOTES.length)],
      });
    }
  }

  return trades.sort((left, right) => Date.parse(left.closedAt) - Date.parse(right.closedAt));
}

export function isSampleTrade(trade: TradeExecution): boolean {
  return trade.id.startsWith("sample-");
}

export function isSampleJournal(trades: TradeExecution[]): boolean {
  return trades.length > 0 && trades.every(isSampleTrade);
}

// ── AI reflection prompt ───────────────────────────────────────

function money(value: number): string {
  const sign = value < 0 ? "-" : "";
  return `${sign}$${Math.abs(value).toFixed(2)}`;
}

/**
 * Build the prompt the chat assistant receives. It carries the numbers and the
 * trades themselves, so the agent diagnoses behaviour instead of asking for
 * data it cannot see.
 */
export function buildReflectionPrompt(input: {
  trades: TradeExecution[];
  metrics: JournalMetrics;
  edge: EdgeScore;
  scopeLabel: string;
  note?: string;
}): string {
  const { trades, metrics, edge, scopeLabel, note } = input;
  const lines: string[] = [];
  lines.push("Review my trade journal and diagnose my behavioural leaks.");
  lines.push("");
  lines.push(`Scope: ${scopeLabel}`);
  lines.push(`Trades: ${metrics.tradeCount} · Wins: ${metrics.wins} · Losses: ${metrics.losses}`);
  lines.push(`Net P&L: ${money(metrics.netPnl)}`);
  lines.push(`Win rate: ${(metrics.winRate * 100).toFixed(1)}%`);
  lines.push(`Profit factor: ${metrics.profitFactor === Number.POSITIVE_INFINITY ? "no losing trades" : metrics.profitFactor.toFixed(2)}`);
  lines.push(`Average win: ${money(metrics.averageWin)} · Average loss: ${money(metrics.averageLoss)}`);
  lines.push(`Max drawdown: ${money(metrics.maxDrawdown)}`);
  lines.push(`Edge score: ${edge.total}/100 (${edge.axes.map((axis) => `${axis.label} ${axis.score}`).join(", ")})`);
  if (note?.trim()) {
    lines.push("");
    lines.push("My own notes for this period:");
    lines.push(note.trim());
  }
  lines.push("");
  lines.push("Trades (closed date, symbol, side, entry, exit, size, fees, P&L, setup, note):");
  const ordered = [...trades].sort((left, right) => Date.parse(left.closedAt) - Date.parse(right.closedAt));
  for (const trade of ordered.slice(-40)) {
    const closed = dayKey(trade.closedAt);
    const noteText = trade.notes.trim() ? ` | ${trade.notes.trim()}` : "";
    lines.push(`${closed} ${trade.symbol} ${trade.side} ${trade.entryPrice} -> ${trade.exitPrice} size ${trade.size} fees ${trade.fees} P&L ${money(trade.pnl)} ${trade.setupTag || "untagged"}${noteText}`);
  }
  lines.push("");
  lines.push("Check for: cutting winners early, letting losers run, overtrading, revenge trades, size creep and missing setups. Give me three concrete changes for the next week, with the numbers that support each one.");
  return lines.join("\n");
}
