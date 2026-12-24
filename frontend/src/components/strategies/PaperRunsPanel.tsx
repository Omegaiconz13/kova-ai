import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { ArrowUpRight, Layers, Loader2, RefreshCw, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  fetchSpotPrice,
  markPaperRun,
  patchPaperRun,
  removePaperRun,
  usePaperRuns,
  type StrategyPaperRun,
} from "@/lib/strategyRuns";

const inputCls =
  "w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-primary";

function money(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(value);
}

function when(iso: string): string {
  const parsed = new Date(iso);
  return Number.isFinite(parsed.getTime())
    ? parsed.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })
    : iso;
}

function legText(leg: StrategyPaperRun["legs"][number]): string {
  const side = leg.qty > 0 ? `+${leg.qty}` : String(leg.qty);
  return `${side} ${leg.option_type.toUpperCase()} ${leg.strike.toLocaleString()}`;
}

function pnlClass(value: number | undefined | null): string {
  if (value == null) return "text-muted-foreground";
  if (value > 0) return "text-positive";
  if (value < 0) return "text-danger";
  return "text-foreground";
}

export function PaperRunsPanel({ strategyId }: { strategyId?: string }) {
  const { t } = useTranslation();
  const allRuns = usePaperRuns();
  const runs = strategyId ? allRuns.filter((run) => run.strategyId === strategyId) : allRuns;
  const openRuns = runs.filter((run) => run.status === "open");
  const unrealized = openRuns.reduce((sum, run) => sum + (run.mark ? run.mark.pnl : 0), 0);
  const realized = runs
    .filter((run) => run.status === "closed")
    .reduce((sum, run) => sum + (run.realizedPnl ?? 0), 0);

  return (
    <section className="rounded-2xl border border-border bg-card p-4 sm:p-5">
      <header className="flex flex-col gap-4 border-b border-border pb-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-base font-semibold tracking-tight">{t("strategies.paperTitle")}</h2>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted-foreground">
            {t("strategies.paperHint")}
          </p>
        </div>
        {runs.length > 0 ? (
          <dl className="grid shrink-0 grid-cols-3 gap-4">
            <div>
              <dt className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                {t("strategies.open")}
              </dt>
              <dd className="mt-0.5 font-mono text-sm tabular-nums">{openRuns.length}</dd>
            </div>
            <div>
              <dt className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                {t("strategies.unrealizedPnl")}
              </dt>
              <dd className={cn("mt-0.5 font-mono text-sm tabular-nums", pnlClass(unrealized))}>
                {money(unrealized)}
              </dd>
            </div>
            <div>
              <dt className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                {t("strategies.realizedPnl")}
              </dt>
              <dd className={cn("mt-0.5 font-mono text-sm tabular-nums", pnlClass(realized))}>
                {money(realized)}
              </dd>
            </div>
          </dl>
        ) : null}
      </header>

      {runs.length === 0 ? (
        <div className="mt-4 flex flex-col items-center rounded-xl border border-dashed border-border p-10 text-center">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-background">
            <Layers className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          </span>
          <p className="mt-3 text-sm font-medium">{t("strategies.paperEmptyTitle")}</p>
          <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
            {t("strategies.paperEmpty")}
          </p>
          <Link
            to="/strategies"
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-[#38BDF8]/40 bg-[#38BDF8]/10 px-3 py-1.5 text-xs font-medium text-[#38BDF8] transition-colors hover:border-[#38BDF8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            {t("strategies.paperBrowse")}
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      ) : (
        <div className="mt-4 grid gap-3">
          {runs.map((run) => (
            <PaperRunCard key={run.id} run={run} />
          ))}
        </div>
      )}
    </section>
  );
}

function PaperRunCard({ run }: { run: StrategyPaperRun }) {
  const { t } = useTranslation();
  const [spotText, setSpotText] = useState(
    String(run.mark?.spot ?? run.closeSpot ?? run.entrySpot),
  );
  const [busy, setBusy] = useState<"mark" | "quote" | "close" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const spot = Number(spotText);
  const validSpot = Number.isFinite(spot) && spot > 0;
  const open = run.status === "open";

  async function updateMark() {
    if (!validSpot) return;
    setBusy("mark");
    setError(null);
    try {
      const result = await markPaperRun(run, spot);
      patchPaperRun(run.id, {
        mark: {
          spot,
          value: result.value,
          pnl: result.pnl,
          at: new Date().toISOString(),
        },
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("strategies.runError"));
    } finally {
      setBusy(null);
    }
  }

  async function useLivePrice() {
    setBusy("quote");
    setError(null);
    try {
      const price = await fetchSpotPrice(run.symbol);
      if (price == null) {
        setError(t("strategies.quoteError"));
        return;
      }
      setSpotText(String(price));
      const result = await markPaperRun(run, price);
      patchPaperRun(run.id, {
        mark: {
          spot: price,
          value: result.value,
          pnl: result.pnl,
          at: new Date().toISOString(),
        },
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("strategies.quoteError"));
    } finally {
      setBusy(null);
    }
  }

  async function closeRun() {
    if (!validSpot) return;
    setBusy("close");
    setError(null);
    try {
      const result = await markPaperRun(run, spot);
      patchPaperRun(run.id, {
        status: "closed",
        closedAt: new Date().toISOString(),
        closeSpot: spot,
        realizedPnl: result.pnl,
        mark: {
          spot,
          value: result.value,
          pnl: result.pnl,
          at: new Date().toISOString(),
        },
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("strategies.runError"));
    } finally {
      setBusy(null);
    }
  }

  const pnl = open ? run.mark?.pnl : run.realizedPnl;

  return (
    <article className="rounded-xl border border-border bg-background/60 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to={`/strategies/${run.strategyId}`}
              className="truncate text-sm font-medium transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              {run.strategyName}
            </Link>
            <span
              className={cn(
                "rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide",
                open
                  ? "border-[#38BDF8]/40 text-[#38BDF8]"
                  : "border-border text-muted-foreground",
              )}
            >
              {open ? t("strategies.open") : t("strategies.closed")}
            </span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            <span className="font-mono text-foreground">{run.symbol}</span> ·{" "}
            {t("strategies.contractsLabel", { count: run.contracts })} ·{" "}
            {t("strategies.opened")} {when(run.openedAt)} · {t("strategies.expires")}{" "}
            {when(run.expiryAt)}
          </p>
        </div>
        <button
          type="button"
          onClick={() => removePaperRun(run.id)}
          className="rounded-md border border-border p-1.5 text-muted-foreground transition-colors hover:border-danger/50 hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          aria-label={t("strategies.deleteRun")}
          title={t("strategies.deleteRun")}
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <div className="mt-2 flex flex-wrap gap-1.5">
        {run.legs.map((leg, index) => (
          <span
            key={`${leg.option_type}-${leg.strike}-${index}`}
            className="rounded border border-border bg-card px-2 py-0.5 font-mono text-[11px]"
          >
            {legText(leg)}
          </span>
        ))}
      </div>

      <div className="mt-3 grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <div className="text-[11px] text-muted-foreground">{t("strategies.entry")}</div>
          <div className="mt-0.5 font-mono tabular-nums">{run.entrySpot.toLocaleString()}</div>
          <div className="font-mono text-[11px] text-muted-foreground">
            {money(run.entryCost * run.contracts)}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-muted-foreground">{t("strategies.mark")}</div>
          <div className="mt-0.5 font-mono tabular-nums">
            {run.mark ? run.mark.spot.toLocaleString() : "—"}
          </div>
          <div className="font-mono text-[11px] text-muted-foreground">
            {run.mark ? money(run.mark.value) : "—"}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-muted-foreground">
            {open ? t("strategies.unrealizedPnl") : t("strategies.realizedPnl")}
          </div>
          <div className={cn("mt-0.5 font-mono text-sm tabular-nums", pnlClass(pnl))}>
            {pnl == null ? "—" : money(pnl)}
          </div>
          {!open && run.closeSpot != null ? (
            <div className="text-[11px] text-muted-foreground">
              {t("strategies.closedAt", { spot: run.closeSpot.toLocaleString() })}
            </div>
          ) : null}
        </div>
        <div className="text-[11px] text-muted-foreground">
          {run.mark
            ? t("strategies.markedAt", { time: when(run.mark.at) })
            : open
              ? t("strategies.notMarked")
              : ""}
        </div>
      </div>

      {open ? (
        <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-border pt-3">
          <label className="w-32 text-[11px] text-muted-foreground">
            {t("strategies.markSpot")}
            <input
              type="number"
              min={0}
              step="any"
              value={spotText}
              onChange={(event) => setSpotText(event.target.value)}
              className={cn(inputCls, "mt-1")}
            />
          </label>
          <button
            type="button"
            onClick={() => void updateMark()}
            disabled={busy != null || !validSpot}
            className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs transition-colors hover:border-[#38BDF8]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
          >
            {busy === "mark" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {t("strategies.updateMark")}
          </button>
          <button
            type="button"
            onClick={() => void useLivePrice()}
            disabled={busy != null}
            className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs transition-colors hover:border-[#38BDF8]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
          >
            {busy === "quote" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : null}
            {t("strategies.useLivePrice")}
          </button>
          <button
            type="button"
            onClick={() => void closeRun()}
            disabled={busy != null || !validSpot}
            className="ms-auto inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
          >
            {busy === "close" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {t("strategies.closeRun")}
          </button>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="mt-2 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </article>
  );
}
