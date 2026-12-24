import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useNavigate } from "react-router";
import { PageHelp } from "@/components/layout/PageHelp";
import {
  ChevronLeft,
  ChevronRight,
  Link2,
  MessageSquare,
  NotebookPen,
  Pencil,
  Plus,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  buildReflectionPrompt,
  buildSampleTrades,
  clearJournalBackup,
  computeEdgeScore,
  computeMetrics,
  createTradeId,
  dayKey,
  isSampleJournal,
  JOURNAL_EVENT,
  JOURNAL_NOTES_KEY,
  JOURNAL_STORAGE_KEY,
  loadJournalBackup,
  loadNotes,
  loadTrades,
  mergeTrades,
  parseTradesCsv,
  round2,
  saveJournalBackup,
  saveNotes,
  saveTrades,
  summarizeByDay,
  tradePnl,
  type EdgeAxis,
  type JournalBackup,
  type JournalMetrics,
  type JournalNotes,
  type TradeExecution,
  type TradeSide,
} from "@/lib/journal";
import { BrokerSyncModal, type BrokerSyncOutcome } from "@/components/journal/BrokerSyncModal";
import { AnimatedNumber } from "@/components/common/AnimatedNumber";
import { loadSavedAccounts, mergeSavedAccounts, saveSavedAccounts } from "@/lib/broker";
import { DataProvenance } from "@/components/common/DataProvenance";
import { formatCurrency } from "@/lib/format";

// The journal keeps its own fixed palette: pure black canvas, carbon cards and
// Netflix red / ice blue accents. It does not follow the app light/dark theme,
// because a P&L surface must read the same in both.
const CANVAS = "#000000";
const CARD = "#0B0B0D";
const INPUT = "#141418";
const BORDER = "#232329";
const TEXT = "#F5F5F7";
const MUTED = "#8E8E95";
const RED = "#F87171";
const BLUE = "#38BDF8";
const GREEN = "#22C55E";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

type SideFilter = "all" | "long" | "short";

function currency(value: number): string {
  return formatCurrency(value, { digits: 2 });
}

function signedCurrency(value: number): string {
  return formatCurrency(value, { digits: 2, signed: true });
}

function pnlColor(value: number): string {
  if (value > 0) return GREEN;
  if (value < 0) return RED;
  return MUTED;
}

function localInputValue(date: Date): string {
  const pad = (value: number) => `${value}`.padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function monthLabel(date: Date): string {
  return date.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

function dayLabel(key: string): string {
  const parsed = new Date(`${key}T12:00:00`);
  if (!Number.isFinite(parsed.getTime())) return key;
  return parsed.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", year: "numeric" });
}

export function JournalPage() {
  const navigate = useNavigate();
  const [trades, setTrades] = useState<TradeExecution[]>(() => loadTrades());
  const [backup, setBackup] = useState<JournalBackup | null>(() => loadJournalBackup());
  const [notes, setNotes] = useState<JournalNotes>(() => loadNotes());
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [month, setMonth] = useState<Date>(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [modalOpen, setModalOpen] = useState(false);
  const [editingTrade, setEditingTrade] = useState<TradeExecution | null>(null);
  const [brokerOpen, setBrokerOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => { saveTrades(trades); }, [trades]);
  useEffect(() => { saveNotes(notes); }, [notes]);

  // Keep the journal in sync with paper fills, other tabs and the Charts
  // Journal drawer, which all read and write the same local store.
  useEffect(() => {
    const reload = () => {
      setTrades(loadTrades());
      setNotes(loadNotes());
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === JOURNAL_STORAGE_KEY || event.key === JOURNAL_NOTES_KEY) reload();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(JOURNAL_EVENT, reload);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(JOURNAL_EVENT, reload);
    };
  }, []);

  const metrics = useMemo(() => computeMetrics(trades), [trades]);
  const edge = useMemo(() => computeEdgeScore(trades, metrics), [trades, metrics]);
  const days = useMemo(() => summarizeByDay(trades), [trades]);

  const visibleTrades = useMemo(() => {
    const rows = selectedDay ? trades.filter((trade) => dayKey(trade.closedAt) === selectedDay) : trades;
    return [...rows].sort((left, right) => Date.parse(right.closedAt) - Date.parse(left.closedAt));
  }, [trades, selectedDay]);

  const selectedSummary = selectedDay ? days.get(selectedDay) : undefined;

  function loadSample() {
    const sample = buildSampleTrades();
    const replaced = trades.length;
    const replacingSample = isSampleJournal(trades);
    const existingBackup = backup;
    const backupIsSample = existingBackup ? isSampleJournal(existingBackup.trades) : false;
    const willSaveBackup = replaced > 0 && !replacingSample && (!existingBackup || backupIsSample);
    if (replaced > 0) {
      const keptBackup = existingBackup
        ? `Your existing backup of ${existingBackup.trades.length} journal trade${existingBackup.trades.length === 1 ? "" : "s"} stays untouched.`
        : "";
      let message: string;
      if (replacingSample) {
        message = existingBackup
          ? `Reload ${sample.length} sample trades? This replaces the current sample journal. Your saved backup of ${existingBackup.trades.length} journal trade${existingBackup.trades.length === 1 ? "" : "s"} stays untouched.`
          : `Reload ${sample.length} sample trades? This replaces the current sample journal.`;
      } else if (willSaveBackup) {
        message = `Load ${sample.length} sample trades? This replaces your ${replaced} saved journal trade${replaced === 1 ? "" : "s"}. A backup of the current journal is saved first.`;
      } else {
        message = `Load ${sample.length} sample trades? This replaces your ${replaced} saved journal trade${replaced === 1 ? "" : "s"}. ${keptBackup}`;
      }
      const confirmed = window.confirm(message);
      if (!confirmed) return;
      if (willSaveBackup) setBackup(saveJournalBackup(trades));
    }
    setTrades(sample);
    setSelectedDay(null);
    const latest = sample[sample.length - 1];
    if (latest) {
      const closed = new Date(latest.closedAt);
      setMonth(new Date(closed.getFullYear(), closed.getMonth(), 1));
    }
    toast.success(
      replaced === 0
        ? `Loaded ${sample.length} sample trades.`
        : willSaveBackup
          ? `Loaded ${sample.length} sample trades. Previous journal backed up.`
          : existingBackup
            ? `Loaded ${sample.length} sample trades. Backup kept.`
            : `Loaded ${sample.length} sample trades.`,
    );
  }

  function restoreBackup() {
    if (!backup) return;
    const confirmed = window.confirm(
      `Restore ${backup.trades.length} backed-up journal trade${backup.trades.length === 1 ? "" : "s"}? This replaces the current ${trades.length} trade${trades.length === 1 ? "" : "s"}.`,
    );
    if (!confirmed) return;
    setTrades(backup.trades);
    setBackup(null);
    clearJournalBackup();
    setSelectedDay(null);
    toast.success(`Restored ${backup.trades.length} journal trades from backup.`);
  }

  function openNewTrade() {
    setEditingTrade(null);
    setModalOpen(true);
  }

  function openEditTrade(trade: TradeExecution) {
    setEditingTrade(trade);
    setModalOpen(true);
  }

  function closeTradeModal() {
    setModalOpen(false);
    setEditingTrade(null);
  }

  function saveTrade(trade: TradeExecution) {
    const exists = trades.some((item) => item.id === trade.id);
    setTrades((current) =>
      current.some((item) => item.id === trade.id)
        ? current.map((item) => (item.id === trade.id ? trade : item))
        : [...current, trade],
    );
    closeTradeModal();
    toast.success(`${trade.symbol} trade ${exists ? "updated" : "logged"}.`);
  }

  function removeTrade(id: string) {
    setTrades((current) => current.filter((trade) => trade.id !== id));
    if (editingTrade?.id === id) closeTradeModal();
  }

  async function importCsv(file: File) {
    const text = await file.text();
    const result = parseTradesCsv(text);
    if (!result.trades.length) {
      toast.error(result.errors[0] ?? "No trades found in this file.");
      return;
    }
    setTrades((current) => [...current, ...result.trades]);
    toast.success(`Imported ${result.trades.length} trades${result.errors.length ? `, skipped ${result.errors.length} rows` : ""}.`);
  }

  function applyBrokerSync(outcome: BrokerSyncOutcome): { added: number; skipped: number } {
    const merged = mergeTrades(trades, outcome.trades);
    setTrades(merged.trades);
    if (merged.added.length) {
      setSelectedDay(null);
      const newest = merged.added[merged.added.length - 1];
      const closed = new Date(newest.closedAt);
      if (Number.isFinite(closed.getTime())) setMonth(new Date(closed.getFullYear(), closed.getMonth(), 1));
    }
    saveSavedAccounts(mergeSavedAccounts(loadSavedAccounts(), outcome.snapshot));

    const name = outcome.snapshot.displayName;
    if (!outcome.trades.length) {
      toast.message(`Connected to ${name}. No closed round trips in the history window.`);
      return { added: 0, skipped: 0 };
    }
    if (!merged.added.length) {
      toast.message(`${name}: all ${outcome.trades.length} trades are already in the journal.`);
      return { added: 0, skipped: merged.skipped };
    }
    toast.success(
      `Synced ${merged.added.length} trades from ${name}${merged.skipped ? `, ${merged.skipped} already here` : ""}.`,
    );
    return { added: merged.added.length, skipped: merged.skipped };
  }

  function askKova() {
    if (!trades.length) return;
    if (!visibleTrades.length) {
      toast.message("No trades closed on this day. Pick a day with trades, or choose All days.");
      return;
    }
    const scopeLabel = selectedDay ? dayLabel(selectedDay) : "All trades";
    const scopedMetrics = computeMetrics(visibleTrades);
    const prompt = buildReflectionPrompt({
      trades: visibleTrades,
      metrics: scopedMetrics,
      edge: computeEdgeScore(visibleTrades, scopedMetrics),
      scopeLabel,
      note: selectedDay ? notes[selectedDay] : undefined,
    });
    navigate(`/agent?prompt=${encodeURIComponent(prompt)}`);
  }

  return (
    <div className="min-h-screen" style={{ backgroundColor: CANVAS, color: TEXT }}>
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 px-4 py-5 sm:px-6 lg:px-8">
        <header className="flex flex-col gap-3 border-b pb-4 lg:flex-row lg:items-end lg:justify-between" style={{ borderColor: BORDER }}>
          <div>
            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium" style={{ color: MUTED }}>
              <NotebookPen className="h-3.5 w-3.5" strokeWidth={1.75} style={{ color: BLUE }} />
              Execution journal
            </div>
            <h1 className="text-2xl font-semibold tracking-tight">Journal</h1>
            <p className="mt-1 max-w-2xl text-[13px]" style={{ color: MUTED }}>
              Log every fill, review the month, and let Kova AI find the habits behind the numbers.
            </p>
            <DataProvenance
              className="mt-1.5"
              source="Local journal"
              asOf={backup?.savedAt ?? trades.reduce<string | null>((latest, trade) => (!latest || trade.closedAt > latest ? trade.closedAt : latest), null)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {backup ? (
              <button
                type="button"
                onClick={restoreBackup}
                className="inline-flex h-9 items-center gap-2 rounded-md border px-3 text-xs font-medium transition-colors hover:bg-white/[0.04]"
                style={{ borderColor: BORDER, backgroundColor: CARD, color: TEXT }}
                title={`Backup saved ${new Date(backup.savedAt).toLocaleString()} with ${backup.trades.length} trade${backup.trades.length === 1 ? "" : "s"}`}
              >
                Restore backup ({backup.trades.length})
              </button>
            ) : null}
            <button
              type="button"
              onClick={loadSample}
              className="inline-flex h-9 items-center gap-2 rounded-md border px-3 text-xs font-medium transition-colors hover:bg-white/[0.04]"
              style={{ borderColor: BORDER, backgroundColor: CARD, color: TEXT }}
            >
              Load sample trades
            </button>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="inline-flex h-9 items-center gap-2 rounded-md border px-3 text-xs font-medium transition-colors hover:bg-white/[0.04]"
              style={{ borderColor: BORDER, backgroundColor: CARD, color: TEXT }}
            >
              <Upload className="h-3.5 w-3.5" strokeWidth={1.75} style={{ color: MUTED }} />
              Import CSV
            </button>
            <button
              type="button"
              onClick={() => setBrokerOpen(true)}
              className="inline-flex h-9 items-center gap-2 rounded-md border px-3 text-xs font-medium transition-colors hover:bg-white/[0.04]"
              style={{ borderColor: BORDER, backgroundColor: CARD, color: TEXT }}
            >
              <Link2 className="h-3.5 w-3.5" strokeWidth={1.75} style={{ color: BLUE }} />
              Sync broker
            </button>
            <button
              type="button"
              onClick={openNewTrade}
              className="inline-flex h-9 items-center gap-2 rounded-md px-3 text-xs font-medium text-black transition-colors hover:bg-[#7DD3FC]"
              style={{ backgroundColor: BLUE }}
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={2} />
              Log trade
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void importCsv(file);
              }}
            />
          </div>
        </header>

        <div className="dark">
          <PageHelp className="rounded-lg border border-border bg-card/40" />
        </div>

        <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label="Net P&L"
            value={signedCurrency(metrics.netPnl)}
            animated={{ value: metrics.netPnl, format: signedCurrency }}
            note={`${metrics.tradeCount} trades · ${metrics.wins}W / ${metrics.losses}L`}
            tone={metrics.netPnl > 0 ? GREEN : metrics.netPnl < 0 ? RED : MUTED}
          />
          <KpiCard
            label="Win Rate"
            value={`${(metrics.winRate * 100).toFixed(1)}%`}
            animated={{ value: metrics.winRate * 100, format: (value) => `${value.toFixed(1)}%` }}
            note={`${metrics.wins} of ${metrics.wins + metrics.losses} closed trades`}
            tone={metrics.winRate >= 0.5 ? GREEN : RED}
          />
          <KpiCard
            label="Profit Factor"
            value={metrics.profitFactor === Number.POSITIVE_INFINITY ? "∞" : metrics.profitFactor.toFixed(2)}
            animated={
              Number.isFinite(metrics.profitFactor)
                ? { value: metrics.profitFactor, format: (value) => value.toFixed(2) }
                : undefined
            }
            note={`Avg win ${currency(metrics.averageWin)} · avg loss ${currency(-metrics.averageLoss)}`}
            tone={metrics.profitFactor >= 1 ? GREEN : RED}
          />
          <KpiCard
            label="Edge Score"
            value={`${edge.total}`}
            animated={{ value: edge.total, format: (value) => `${Math.round(value)}` }}
            suffix="/100"
            note={`Max drawdown ${currency(metrics.maxDrawdown)}`}
            tone={edge.total >= 60 ? BLUE : edge.total >= 40 ? MUTED : RED}
          />
        </section>

        <div className="grid grid-cols-1 gap-4 [&>*]:min-w-0 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <div className="flex flex-col gap-4">
            <PnlCalendar
              month={month}
              days={days}
              selectedDay={selectedDay}
              onMonthChange={setMonth}
              onSelectDay={(key) => setSelectedDay((current) => (current === key ? null : key))}
            />
            <ExecutionLog
              trades={visibleTrades}
              selectedDay={selectedDay}
              onClearDay={() => setSelectedDay(null)}
              onRemove={removeTrade}
              onEdit={openEditTrade}
              onAdd={openNewTrade}
            />
          </div>

          <div className="flex flex-col gap-4">
            <EdgePanel edge={edge} metrics={metrics} />
            <ReflectionPanel
              selectedDay={selectedDay}
              summary={selectedSummary}
              note={selectedDay ? notes[selectedDay] ?? "" : ""}
              onNoteChange={(value) => {
                if (!selectedDay) return;
                setNotes((current) => ({ ...current, [selectedDay]: value }));
              }}
              onAsk={askKova}
              disabled={!trades.length}
            />
          </div>
        </div>
      </div>

      <AnimatePresence>
        {modalOpen ? (
          <TradeModal
            key={editingTrade?.id ?? "trade-modal"}
            initial={editingTrade ?? undefined}
            onClose={closeTradeModal}
            onSave={saveTrade}
          />
        ) : null}
        {brokerOpen ? (
          <BrokerSyncModal key="broker-sync" onClose={() => setBrokerOpen(false)} onSynced={applyBrokerSync} />
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function KpiCard({
  label,
  value,
  suffix,
  note,
  tone,
  animated,
}: {
  label: string;
  value: string;
  suffix?: string;
  note: string;
  tone: string;
  animated?: { value: number; format: (value: number) => string };
}) {
  return (
    <div className="rounded-lg border p-4" style={{ borderColor: BORDER, backgroundColor: CARD }}>
      <div className="text-[11px] font-medium" style={{ color: MUTED }}>{label}</div>
      <div className="mt-2 flex items-baseline gap-1 font-mono text-2xl font-semibold tabular-nums" style={{ color: tone }}>
        {animated ? <AnimatedNumber value={animated.value} format={animated.format} /> : value}
        {suffix ? <span className="text-sm font-normal" style={{ color: MUTED }}>{suffix}</span> : null}
      </div>
      <div className="mt-1 truncate text-[11px]" style={{ color: MUTED }} title={note}>{note}</div>
    </div>
  );
}

function PnlCalendar({
  month, days, selectedDay, onMonthChange, onSelectDay,
}: {
  month: Date;
  days: Map<string, { pnl: number; count: number }>;
  selectedDay: string | null;
  onMonthChange: (next: Date) => void;
  onSelectDay: (key: string) => void;
}) {
  const cells = useMemo(() => {
    const year = month.getFullYear();
    const monthIndex = month.getMonth();
    const firstWeekday = (new Date(year, monthIndex, 1).getDay() + 6) % 7;
    const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
    const slots: Array<{ key: string; day: number } | null> = [];
    for (let index = 0; index < firstWeekday; index += 1) slots.push(null);
    for (let day = 1; day <= daysInMonth; day += 1) {
      slots.push({ key: dayKey(new Date(year, monthIndex, day)), day });
    }
    while (slots.length % 7 !== 0) slots.push(null);
    return slots;
  }, [month]);

  const monthTotals = useMemo(() => {
    let pnl = 0;
    let count = 0;
    for (const cell of cells) {
      if (!cell) continue;
      const summary = days.get(cell.key);
      if (!summary) continue;
      pnl += summary.pnl;
      count += summary.count;
    }
    return { pnl: round2(pnl), count };
  }, [cells, days]);

  return (
    <section className="rounded-lg border" style={{ borderColor: BORDER, backgroundColor: CARD }}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3" style={{ borderColor: BORDER }}>
        <div>
          <h2 className="text-[13px] font-semibold">Monthly P&L</h2>
          <p className="mt-0.5 text-[11px]" style={{ color: MUTED }}>
            {monthTotals.count} trades ·{" "}
            <span style={{ color: pnlColor(monthTotals.pnl) }}>{signedCurrency(monthTotals.pnl)}</span>
          </p>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Previous month"
            onClick={() => onMonthChange(new Date(month.getFullYear(), month.getMonth() - 1, 1))}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border transition-colors hover:bg-white/[0.05]"
            style={{ borderColor: BORDER, color: MUTED }}
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="min-w-[9.5rem] text-center font-mono text-xs tabular-nums" style={{ color: TEXT }}>{monthLabel(month)}</span>
          <button
            type="button"
            aria-label="Next month"
            onClick={() => onMonthChange(new Date(month.getFullYear(), month.getMonth() + 1, 1))}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border transition-colors hover:bg-white/[0.05]"
            style={{ borderColor: BORDER, color: MUTED }}
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="p-3">
        <div className="grid grid-cols-7 gap-1 pb-1">
          {WEEKDAYS.map((label) => (
            <div key={label} className="text-center text-[11px] font-medium" style={{ color: MUTED }}>{label}</div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {cells.map((cell, index) => {
            if (!cell) return <div key={`empty-${index}`} className="h-16 rounded-md" />;
            const summary = days.get(cell.key);
            const selected = selectedDay === cell.key;
            const background = summary
              ? summary.pnl > 0 ? "rgba(34,197,94,0.10)" : summary.pnl < 0 ? "rgba(229,9,20,0.10)" : INPUT
              : INPUT;
            const borderColor = selected ? BLUE : summary
              ? summary.pnl > 0 ? "rgba(34,197,94,0.35)" : summary.pnl < 0 ? "rgba(229,9,20,0.35)" : BORDER
              : BORDER;
            return (
              <button
                key={cell.key}
                type="button"
                onClick={() => onSelectDay(cell.key)}
                aria-pressed={selected}
                aria-label={`${dayLabel(cell.key)}${summary ? `, ${signedCurrency(summary.pnl)}, ${summary.count} trades` : ", no trades"}`}
                className="flex h-16 flex-col justify-between rounded-md border p-1.5 text-left transition-colors hover:border-white/20"
                style={{ backgroundColor: background, borderColor, boxShadow: selected ? `0 0 0 1px ${BLUE}` : undefined }}
              >
                <span className="font-mono text-[11px]" style={{ color: summary ? TEXT : MUTED }}>{cell.day}</span>
                {summary ? (
                  <span className="flex flex-col">
                    <span className="font-mono text-[11px] font-semibold tabular-nums" style={{ color: pnlColor(summary.pnl) }}>
                      {signedCurrency(summary.pnl)}
                    </span>
                    <span className="text-[10px]" style={{ color: MUTED }}>{summary.count} {summary.count === 1 ? "trade" : "trades"}</span>
                  </span>
                ) : (
                  <span className="text-[10px]" style={{ color: MUTED }}>—</span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function EdgePanel({ edge, metrics }: { edge: { total: number; axes: EdgeAxis[] }; metrics: JournalMetrics }) {
  const size = 240;
  const center = size / 2;
  const maxRadius = 74;
  const angle = (index: number) => ((-90 + index * 72) * Math.PI) / 180;
  const point = (index: number, radius: number) => {
    const radians = angle(index);
    return [center + Math.cos(radians) * radius, center + Math.sin(radians) * radius] as const;
  };
  const polygon = (radius: number) => edge.axes.map((_, index) => point(index, radius).join(",")).join(" ");
  const scorePolygon = edge.axes
    .map((axis, index) => point(index, (Math.max(axis.score, 2) / 100) * maxRadius).join(","))
    .join(" ");

  return (
    <section className="rounded-lg border" style={{ borderColor: BORDER, backgroundColor: CARD }}>
      <div className="flex items-center justify-between gap-3 border-b px-4 py-3" style={{ borderColor: BORDER }}>
        <div>
          <h2 className="text-[13px] font-semibold">Edge score</h2>
          <p className="mt-0.5 text-[11px]" style={{ color: MUTED }}>Five axes, equal weight</p>
        </div>
        <div className="text-right">
          <div className="font-mono text-2xl font-semibold tabular-nums" style={{ color: edge.total >= 60 ? BLUE : edge.total >= 40 ? TEXT : RED }}>
            {edge.total}
            <span className="text-xs font-normal" style={{ color: MUTED }}>/100</span>
          </div>
          <div className="text-[11px] font-medium" style={{ color: MUTED }}>
            {metrics.tradeCount ? "Live" : "No data"}
          </div>
        </div>
      </div>

      <div className="flex flex-col items-center gap-2 p-3">
        <svg viewBox={`0 0 ${size} ${size}`} className="h-[240px] w-full max-w-[280px]" role="img" aria-label={`Edge score ${edge.total} out of 100`}>
          {[0.25, 0.5, 0.75, 1].map((ratio) => (
            <polygon
              key={ratio}
              points={polygon(maxRadius * ratio)}
              fill="none"
              stroke={BORDER}
              strokeWidth={1}
            />
          ))}
          {edge.axes.map((axis, index) => {
            const [x, y] = point(index, maxRadius);
            return <line key={axis.key} x1={center} y1={center} x2={x} y2={y} stroke={BORDER} strokeWidth={1} />;
          })}
          <polygon points={scorePolygon} fill="rgba(56,189,248,0.16)" stroke={BLUE} strokeWidth={1.5} />
          {edge.axes.map((axis, index) => {
            const [x, y] = point(index, (Math.max(axis.score, 2) / 100) * maxRadius);
            return <circle key={axis.key} cx={x} cy={y} r={2.5} fill={BLUE} />;
          })}
          {edge.axes.map((axis, index) => {
            const [x, y] = point(index, maxRadius + 22);
            return (
              <text
                key={axis.key}
                x={x}
                y={y}
                textAnchor="middle"
                dominantBaseline="middle"
                fontSize={10.5}
                fill={MUTED}
              >
                {axis.label}
              </text>
            );
          })}
        </svg>

        <div className="w-full space-y-1.5">
          {edge.axes.map((axis) => (
            <div key={axis.key} className="flex items-center gap-2">
              <span className="w-[86px] shrink-0 text-[11px]" style={{ color: MUTED }}>{axis.label}</span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full" style={{ backgroundColor: INPUT }}>
                <div className="h-full rounded-full" style={{ width: `${axis.score}%`, backgroundColor: BLUE }} />
              </div>
              <span className="w-7 shrink-0 text-right font-mono text-[11px] tabular-nums" style={{ color: MUTED }}>{axis.score}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function ReflectionPanel({
  selectedDay, summary, note, onNoteChange, onAsk, disabled,
}: {
  selectedDay: string | null;
  summary?: { pnl: number; count: number; wins: number; losses: number };
  note: string;
  onNoteChange: (value: string) => void;
  onAsk: () => void;
  disabled: boolean;
}) {
  return (
    <section className="flex flex-1 flex-col rounded-lg border" style={{ borderColor: BORDER, backgroundColor: CARD }}>
      <div className="border-b px-4 py-3" style={{ borderColor: BORDER }}>
        <h2 className="text-[13px] font-semibold">Daily reflection</h2>
        <p className="mt-0.5 text-[11px]" style={{ color: MUTED }}>
          {selectedDay ? dayLabel(selectedDay) : "Pick a day in the calendar"}
        </p>
      </div>

      <div className="flex flex-1 flex-col gap-3 p-4">
        {selectedDay && summary ? (
          <div className="flex flex-wrap gap-2 text-[11px]">
            <span className="rounded-md border px-2 py-1 font-mono tabular-nums" style={{ borderColor: BORDER, color: pnlColor(summary.pnl) }}>
              {signedCurrency(summary.pnl)}
            </span>
            <span className="rounded-md border px-2 py-1 font-mono tabular-nums" style={{ borderColor: BORDER, color: MUTED }}>
              {summary.count} trades
            </span>
            <span className="rounded-md border px-2 py-1 font-mono tabular-nums" style={{ borderColor: BORDER, color: GREEN }}>
              {summary.wins}W
            </span>
            <span className="rounded-md border px-2 py-1 font-mono tabular-nums" style={{ borderColor: BORDER, color: RED }}>
              {summary.losses}L
            </span>
          </div>
        ) : null}

        <textarea
          value={note}
          onChange={(event) => onNoteChange(event.target.value)}
          disabled={!selectedDay}
          rows={6}
          placeholder={selectedDay ? "What did you see? What did you break?" : "Select a day to write notes."}
          aria-label="Daily reflection notes"
          className="min-h-[120px] w-full flex-1 resize-none rounded-md border p-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 transition focus:border-[#38BDF8] disabled:cursor-not-allowed disabled:opacity-50"
          style={{ borderColor: BORDER, backgroundColor: INPUT, color: TEXT }}
        />

        <button
          type="button"
          onClick={onAsk}
          disabled={disabled}
          className="inline-flex h-9 items-center justify-center gap-2 rounded-md px-3 text-xs font-medium text-black transition-colors hover:bg-[#7DD3FC] disabled:cursor-not-allowed disabled:opacity-40"
          style={{ backgroundColor: BLUE }}
        >
          <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.75} />
          AI trade reflection
        </button>
        <p className="text-[11px] leading-relaxed" style={{ color: MUTED }}>
          Sends the {selectedDay ? "selected day" : "full log"} to Kova AI as a ready prompt. You press Send in the chat.
        </p>
      </div>
    </section>
  );
}

function ViewTabs({ value, onChange }: { value: SideFilter; onChange: (next: SideFilter) => void }) {
  const tabs: Array<{ id: SideFilter; label: string }> = [
    { id: "all", label: "All" },
    { id: "long", label: "Long" },
    { id: "short", label: "Short" },
  ];

  return (
    <div
      role="tablist"
      aria-label="Journal view"
      className="flex items-center gap-1 rounded-md border p-0.5"
      style={{ borderColor: BORDER, backgroundColor: INPUT }}
    >
      {tabs.map((tab) => {
        const active = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            className="relative h-6 rounded px-2.5 text-[11px] font-medium transition-colors"
            style={{ color: active ? TEXT : MUTED, backgroundColor: active ? BORDER : "transparent" }}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

function ExecutionLog({
  trades, selectedDay, onClearDay, onRemove, onEdit, onAdd,
}: {
  trades: TradeExecution[];
  selectedDay: string | null;
  onClearDay: () => void;
  onRemove: (id: string) => void;
  onEdit: (trade: TradeExecution) => void;
  onAdd: () => void;
}) {
  const [sideFilter, setSideFilter] = useState<SideFilter>("all");
  const shown = sideFilter === "all" ? trades : trades.filter((trade) => trade.side.toLowerCase() === sideFilter);
  return (
    <section className="rounded-lg border" style={{ borderColor: BORDER, backgroundColor: CARD }}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3" style={{ borderColor: BORDER }}>
        <div>
          <h2 className="text-[13px] font-semibold">Execution log</h2>
          <p className="mt-0.5 text-[11px]" style={{ color: MUTED }}>
            {selectedDay ? `${dayLabel(selectedDay)} · ${shown.length} trades` : `${shown.length} trades`}
            {sideFilter !== "all" ? ` of ${trades.length}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <ViewTabs value={sideFilter} onChange={setSideFilter} />
          {selectedDay ? (
            <button
              type="button"
              onClick={onClearDay}
              className="inline-flex h-8 items-center gap-1 rounded-md border px-2.5 text-[11px] transition-colors hover:bg-white/[0.05]"
              style={{ borderColor: BORDER, color: MUTED }}
            >
              <X className="h-3 w-3" />
              All days
            </button>
          ) : null}
          <button
            type="button"
            onClick={onAdd}
            className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-[11px] transition hover:brightness-150"
            style={{ borderColor: BORDER, color: TEXT }}
          >
            <Plus className="h-3 w-3" />
            Log Trade
          </button>
        </div>
      </div>

      {shown.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-4 py-12 text-center">
          <NotebookPen className="h-7 w-7" style={{ color: MUTED }} />
          <p className="text-sm" style={{ color: TEXT }}>
            {trades.length === 0 ? "No trades here yet." : `No ${sideFilter} trades here.`}
          </p>
          <p className="max-w-sm text-[11px]" style={{ color: MUTED }}>
            Load the sample set to see the journal, or log your first fill.
          </p>
          {trades.length > 0 && sideFilter !== "all" ? (
            <button
              type="button"
              onClick={() => setSideFilter("all")}
              className="rounded-md border px-2.5 py-1.5 text-[11px]"
              style={{ borderColor: BORDER, color: TEXT }}
            >
              Show all trades
            </button>
          ) : null}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-sm">
            <thead>
              <tr className="text-left text-[11px]" style={{ color: MUTED }}>
                <th className="px-4 py-2 font-medium">Closed</th>
                <th className="px-3 py-2 font-medium">Symbol</th>
                <th className="px-3 py-2 font-medium">Side</th>
                <th className="px-3 py-2 text-right font-medium">Entry</th>
                <th className="px-3 py-2 text-right font-medium">Exit</th>
                <th className="px-3 py-2 text-right font-medium">Size</th>
                <th className="px-3 py-2 text-right font-medium">P&L</th>
                <th className="px-3 py-2 font-medium">Setup</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {shown.map((trade) => (
                <tr key={trade.id} className="border-t transition hover:bg-white/[0.03]" style={{ borderColor: BORDER }}>
                  <td className="whitespace-nowrap px-4 py-2 font-mono text-[11px]" style={{ color: MUTED }}>
                    {dayKey(trade.closedAt)}
                  </td>
                  <td className="px-3 py-2 font-medium">{trade.symbol}</td>
                  <td className="px-3 py-2">
                    <span
                      className="rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold"
                      style={{
                        color: trade.side === "LONG" ? GREEN : RED,
                        backgroundColor: trade.side === "LONG" ? "rgba(34,197,94,0.12)" : "rgba(229,9,20,0.12)",
                      }}
                    >
                      {trade.side}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: MUTED }}>{trade.entryPrice}</td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: MUTED }}>{trade.exitPrice}</td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: MUTED }}>{trade.size}</td>
                  <td className="px-3 py-2 text-right font-mono text-[12px] font-semibold tabular-nums" style={{ color: pnlColor(trade.pnl) }}>
                    {signedCurrency(trade.pnl)}
                  </td>
                  <td className="px-3 py-2">
                    {trade.setupTag ? (
                      <span className="rounded border px-1.5 py-0.5 text-[10px]" style={{ borderColor: BORDER, color: BLUE }}>{trade.setupTag}</span>
                    ) : (
                      <span className="text-[11px]" style={{ color: MUTED }}>untagged</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onEdit(trade)}
                        aria-label={`Edit ${trade.symbol} trade`}
                        className="rounded p-1 transition hover:bg-white/10"
                        style={{ color: MUTED }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemove(trade.id)}
                        aria-label={`Delete ${trade.symbol} trade`}
                        className="rounded p-1 transition hover:bg-white/10"
                        style={{ color: MUTED }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

interface Draft {
  symbol: string;
  side: TradeSide;
  entryPrice: string;
  exitPrice: string;
  size: string;
  fees: string;
  openedAt: string;
  closedAt: string;
  setupTag: string;
  notes: string;
}

function TradeModal({
  initial,
  onClose,
  onSave,
}: {
  initial?: TradeExecution;
  onClose: () => void;
  onSave: (trade: TradeExecution) => void;
}) {
  const now = new Date();
  const [draft, setDraft] = useState<Draft>(() => (initial ? {
    symbol: initial.symbol,
    side: initial.side,
    entryPrice: String(initial.entryPrice),
    exitPrice: String(initial.exitPrice),
    size: String(initial.size),
    fees: String(initial.fees ?? 0),
    openedAt: localInputValue(new Date(initial.openedAt)),
    closedAt: localInputValue(new Date(initial.closedAt)),
    setupTag: initial.setupTag,
    notes: initial.notes,
  } : {
    symbol: "",
    side: "LONG",
    entryPrice: "",
    exitPrice: "",
    size: "",
    fees: "0",
    openedAt: localInputValue(new Date(now.getTime() - 60 * 60_000)),
    closedAt: localInputValue(now),
    setupTag: "",
    notes: "",
  }));
  const [error, setError] = useState<string | null>(null);

  const set = (key: keyof Draft, value: string) => setDraft((current) => ({ ...current, [key]: value }));

  const preview = useMemo(() => {
    const entryPrice = Number.parseFloat(draft.entryPrice);
    const exitPrice = Number.parseFloat(draft.exitPrice);
    const size = Number.parseFloat(draft.size);
    const fees = Number.parseFloat(draft.fees) || 0;
    if (!Number.isFinite(entryPrice) || !Number.isFinite(exitPrice) || !Number.isFinite(size)) return null;
    return tradePnl({ side: draft.side, entryPrice, exitPrice, size, fees });
  }, [draft]);

  function submit() {
    const symbol = draft.symbol.trim().toUpperCase();
    const entryPrice = Number.parseFloat(draft.entryPrice);
    const exitPrice = Number.parseFloat(draft.exitPrice);
    const size = Number.parseFloat(draft.size);
    const fees = Number.parseFloat(draft.fees) || 0;
    if (!symbol) { setError("Add a symbol."); return; }
    if (!Number.isFinite(entryPrice) || !Number.isFinite(exitPrice) || !Number.isFinite(size)) {
      setError("Entry, exit and size must be numbers.");
      return;
    }
    if (entryPrice <= 0 || exitPrice <= 0 || size <= 0) {
      setError("Entry, exit and size must be greater than zero.");
      return;
    }
    const opened = new Date(draft.openedAt);
    const closed = new Date(draft.closedAt);
    if (!Number.isFinite(opened.getTime()) || !Number.isFinite(closed.getTime())) {
      setError("Check the open and close times.");
      return;
    }
    if (closed.getTime() < opened.getTime()) {
      setError("Close time must be after the open time.");
      return;
    }
    onSave({
      id: initial?.id ?? createTradeId(),
      ...(initial?.externalId ? { externalId: initial.externalId } : {}),
      symbol,
      side: draft.side,
      entryPrice,
      exitPrice,
      size,
      fees,
      pnl: tradePnl({ side: draft.side, entryPrice, exitPrice, size, fees }),
      openedAt: opened.toISOString(),
      closedAt: closed.toISOString(),
      setupTag: draft.setupTag.trim(),
      notes: draft.notes.trim(),
    });
  }

  const field = "w-full rounded-md border px-2.5 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 transition focus:border-[#38BDF8]";
  const fieldStyle = { borderColor: BORDER, backgroundColor: INPUT, color: TEXT };

  return (
    <motion.div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/80 p-4 py-10"
      role="presentation"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
    >
      <motion.div
        className="w-full max-w-xl rounded-lg border"
        role="dialog"
        aria-modal="true"
        aria-label={initial ? "Edit a trade" : "Log a trade"}
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 4 }}
        transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
        style={{ borderColor: BORDER, backgroundColor: CARD }}
      >
        <div className="flex items-center justify-between border-b px-4 py-3" style={{ borderColor: BORDER }}>
          <h2 className="text-[13px] font-semibold">{initial ? "Edit trade" : "Log trade"}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 transition hover:bg-white/10" style={{ color: MUTED }}>
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid gap-3 p-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-[11px]" style={{ color: MUTED }}>
            Symbol
            <input value={draft.symbol} onChange={(event) => set("symbol", event.target.value)} placeholder="BTCUSDT" className={field} style={fieldStyle} />
          </label>
          <label className="flex flex-col gap-1 text-[11px]" style={{ color: MUTED }}>
            Side
            <div className="grid grid-cols-2 gap-2">
              {(["LONG", "SHORT"] as const).map((side) => (
                <button
                  key={side}
                  type="button"
                  onClick={() => set("side", side)}
                  className="rounded-md border py-1.5 font-mono text-xs font-semibold transition"
                  style={{
                    borderColor: draft.side === side ? (side === "LONG" ? GREEN : RED) : BORDER,
                    backgroundColor: draft.side === side ? (side === "LONG" ? "rgba(34,197,94,0.12)" : "rgba(229,9,20,0.12)") : INPUT,
                    color: draft.side === side ? (side === "LONG" ? GREEN : RED) : MUTED,
                  }}
                >
                  {side}
                </button>
              ))}
            </div>
          </label>
          <label className="flex flex-col gap-1 text-[11px]" style={{ color: MUTED }}>
            Entry price
            <input value={draft.entryPrice} onChange={(event) => set("entryPrice", event.target.value)} inputMode="decimal" placeholder="68000" className={`${field} font-mono`} style={fieldStyle} />
          </label>
          <label className="flex flex-col gap-1 text-[11px]" style={{ color: MUTED }}>
            Exit price
            <input value={draft.exitPrice} onChange={(event) => set("exitPrice", event.target.value)} inputMode="decimal" placeholder="68450" className={`${field} font-mono`} style={fieldStyle} />
          </label>
          <label className="flex flex-col gap-1 text-[11px]" style={{ color: MUTED }}>
            Size
            <input value={draft.size} onChange={(event) => set("size", event.target.value)} inputMode="decimal" placeholder="0.5" className={`${field} font-mono`} style={fieldStyle} />
          </label>
          <label className="flex flex-col gap-1 text-[11px]" style={{ color: MUTED }}>
            Fees
            <input value={draft.fees} onChange={(event) => set("fees", event.target.value)} inputMode="decimal" placeholder="0" className={`${field} font-mono`} style={fieldStyle} />
          </label>
          <label className="flex flex-col gap-1 text-[11px]" style={{ color: MUTED }}>
            Opened
            <input type="datetime-local" value={draft.openedAt} onChange={(event) => set("openedAt", event.target.value)} className={`${field} font-mono`} style={fieldStyle} />
          </label>
          <label className="flex flex-col gap-1 text-[11px]" style={{ color: MUTED }}>
            Closed
            <input type="datetime-local" value={draft.closedAt} onChange={(event) => set("closedAt", event.target.value)} className={`${field} font-mono`} style={fieldStyle} />
          </label>
          <label className="flex flex-col gap-1 text-[11px] sm:col-span-2" style={{ color: MUTED }}>
            Setup tag
            <input value={draft.setupTag} onChange={(event) => set("setupTag", event.target.value)} placeholder="Breakout" className={field} style={fieldStyle} />
          </label>
          <label className="flex flex-col gap-1 text-[11px] sm:col-span-2" style={{ color: MUTED }}>
            Notes
            <textarea value={draft.notes} onChange={(event) => set("notes", event.target.value)} rows={3} placeholder="What did you see?" className={`${field} resize-none`} style={fieldStyle} />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3" style={{ borderColor: BORDER }}>
          <div className="text-[11px]" style={{ color: MUTED }}>
            P&L{" "}
            <span className="font-mono font-semibold" style={{ color: preview == null ? MUTED : pnlColor(preview) }}>
              {preview == null ? "—" : signedCurrency(preview)}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {error ? <span className="text-[11px]" style={{ color: RED }}>{error}</span> : null}
            <button type="button" onClick={onClose} className="rounded-md border px-3 py-1.5 text-xs" style={{ borderColor: BORDER, color: MUTED }}>
              Cancel
            </button>
            <button
              type="button"
              onClick={submit}
              className="h-8 rounded-md px-3 text-xs font-medium text-black transition-colors hover:bg-[#7DD3FC]"
              style={{ backgroundColor: BLUE }}
            >
              Save trade
            </button>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}
