import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowUpRight, Loader2, Play, RefreshCw, Sliders, Wallet } from "lucide-react";
import { cn } from "@/lib/utils";
import { api } from "@/lib/api";
import {
  buildPayoffRequest,
  buildPresetLegs,
  STRATEGY_PRESETS,
  type OptionsLabParams,
  type OptionsPayoffRequest,
  type OptionsPayoffResponse,
} from "@/lib/options";
import {
  getStrategyCatalogItem,
  getStrategyPlatform,
  firstPlatformLabel,
} from "@/lib/strategyCatalog";
import {
  fetchSpotPrice,
  upsertPaperRun,
  type StrategyPaperRun,
} from "@/lib/strategyRuns";
import { OptionsPayoffChart } from "@/components/charts/OptionsPayoffChart";
import { GreeksCards } from "@/components/options/GreeksCards";
import { PaperRunsPanel } from "@/components/strategies/PaperRunsPanel";

const QUICK_SYMBOLS = ["SPY", "QQQ", "IWM", "AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "META", "GOOGL"];
const MULTIPLIER = 100;

const fieldClass =
  "mt-1 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-primary";

function formatNumber(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US", { maximumFractionDigits: digits });
}

function formatMoney(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(value);
}

function MetricCard({
  label,
  value,
  badge,
  tone = "neutral",
}: {
  label: string;
  value: string;
  badge?: string;
  tone?: "positive" | "negative" | "neutral";
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[11px] text-muted-foreground">{label}</div>
        {badge ? (
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            {badge}
          </span>
        ) : null}
      </div>
      <div
        className={cn(
          "mt-1 truncate font-mono text-sm font-semibold tabular-nums",
          tone === "positive" && "text-positive",
          tone === "negative" && "text-danger",
        )}
      >
        {value}
      </div>
    </div>
  );
}

export function StrategyDetailPage() {
  const { t } = useTranslation();
  const { strategyId } = useParams<{ strategyId: string }>();
  const item = getStrategyCatalogItem(strategyId);
  const preset = item ? STRATEGY_PRESETS.find((entry) => entry.id === item.presetId) : undefined;
  const platformId = item ? firstPlatformLabel(item.platforms) : null;
  const platform = platformId ? getStrategyPlatform(platformId) : undefined;

  const [symbol, setSymbol] = useState("SPY");
  const [entrySpotText, setEntrySpotText] = useState("100");
  const [expiryDaysText, setExpiryDaysText] = useState("30");
  const [volatilityText, setVolatilityText] = useState("30");
  const [riskFreeText, setRiskFreeText] = useState("5");
  const [commissionText, setCommissionText] = useState("0.1");
  const [contractsText, setContractsText] = useState("1");

  const [result, setResult] = useState<OptionsPayoffResponse | null>(null);
  const [resultRequest, setResultRequest] = useState<OptionsPayoffRequest | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [priceBusy, setPriceBusy] = useState(false);
  const [priceError, setPriceError] = useState<string | null>(null);
  const [priceNote, setPriceNote] = useState<string | null>(null);

  const [paperBusy, setPaperBusy] = useState(false);
  const [paperMessage, setPaperMessage] = useState<string | null>(null);
  const [paperError, setPaperError] = useState<string | null>(null);

  const entrySpot = Number(entrySpotText);
  const expiryDays = Number(expiryDaysText);
  const volatilityPct = Number(volatilityText);
  const riskFreePct = Number(riskFreeText);
  const commissionPct = Number(commissionText);
  const contracts = Number(contractsText);

  const numericValid =
    Number.isFinite(entrySpot) &&
    entrySpot > 0 &&
    Number.isFinite(expiryDays) &&
    expiryDays >= 0 &&
    Number.isFinite(volatilityPct) &&
    volatilityPct > 0 &&
    Number.isFinite(riskFreePct) &&
    Number.isFinite(commissionPct) &&
    commissionPct >= 0 &&
    commissionPct < 100 &&
    Number.isFinite(contracts) &&
    contracts >= 1;

  const legs = useMemo(() => {
    if (!preset || !Number.isFinite(entrySpot) || entrySpot <= 0) return [];
    return buildPresetLegs(preset.id, entrySpot) ?? [];
  }, [preset, entrySpot]);

  const request = useMemo<OptionsPayoffRequest | null>(() => {
    if (!item || !preset || !numericValid || legs.length === 0) return null;
    const scenarioSpots = [0.8, 0.9, 0.95, 1, 1.05, 1.1, 1.2]
      .map((factor) => Number((entrySpot * factor).toFixed(2)))
      .join(",");
    const params: OptionsLabParams = {
      entry_spot: entrySpot,
      expiry_days: expiryDays,
      volatility_pct: volatilityPct,
      risk_free_rate_pct: riskFreePct,
      multiplier: MULTIPLIER,
      underlying_qty: 0,
      commission_rate_pct: commissionPct,
      expiry_spots_text: scenarioSpots,
    };
    return buildPayoffRequest(legs, params);
  }, [
    item,
    preset,
    numericValid,
    legs,
    entrySpot,
    expiryDays,
    volatilityPct,
    riskFreePct,
    commissionPct,
  ]);

  // Keep the result in step with the inputs. A short debounce avoids a request
  // on every keystroke, and the explicit button below re-runs at once.
  useEffect(() => {
    if (!request) return;
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(null);
      api
        .analyzeOptionsPayoff(request)
        .then((response) => {
          if (!active) return;
          setResult(response);
          setResultRequest(request);
        })
        .catch((cause) => {
          if (active) {
            setError(cause instanceof Error ? cause.message : t("strategies.backtestError"));
          }
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [request, t]);

  async function runBacktest() {
    if (!request || loading) return;
    setLoading(true);
    setError(null);
    try {
      const response = await api.analyzeOptionsPayoff(request);
      setResult(response);
      setResultRequest(request);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("strategies.backtestError"));
    } finally {
      setLoading(false);
    }
  }

  async function loadLatestPrice() {
    if (priceBusy) return;
    setPriceBusy(true);
    setPriceError(null);
    setPriceNote(null);
    try {
      const price = await fetchSpotPrice(symbol);
      if (price == null) {
        setPriceError(t("strategies.priceError"));
        return;
      }
      setEntrySpotText(String(price));
      setPriceNote(t("strategies.priceFetched", { price: formatNumber(price) }));
    } catch {
      setPriceError(t("strategies.priceError"));
    } finally {
      setPriceBusy(false);
    }
  }

  async function startPaperRun() {
    if (!request || !item || paperBusy) return;
    setPaperBusy(true);
    setPaperError(null);
    setPaperMessage(null);
    try {
      const entry = await api.analyzeOptionsPayoff(request);
      const now = new Date();
      const run: StrategyPaperRun = {
        id: crypto.randomUUID(),
        strategyId: item.id,
        strategyName: t(item.nameKey as never),
        symbol: symbol.trim().toUpperCase() || "SPY",
        contracts: Math.max(1, Math.round(contracts)),
        multiplier: MULTIPLIER,
        legs: legs.map((leg) => ({ ...leg })),
        entrySpot,
        entryCost: entry.summary.entry_cost,
        expiryDays,
        expiryAt: new Date(now.getTime() + expiryDays * 86_400_000).toISOString(),
        volatilityPct,
        riskFreeRatePct: riskFreePct,
        commissionRatePct: commissionPct,
        openedAt: now.toISOString(),
        status: "open",
      };
      upsertPaperRun(run);
      setPaperMessage(t("strategies.paperStarted"));
    } catch (cause) {
      setPaperError(cause instanceof Error ? cause.message : t("strategies.paperStartError"));
    } finally {
      setPaperBusy(false);
    }
  }

  const wrapperClass = "dark min-h-[calc(100vh-3rem)] bg-black text-foreground";

  if (!item || !preset) {
    return (
      <div className={wrapperClass}>
        <div className="mx-auto w-full max-w-[1500px] px-4 py-8 sm:px-6 lg:px-8">
          <Link
            to="/strategies"
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {t("strategies.backToLibrary")}
          </Link>
          <section className="mt-6 rounded-xl border border-dashed border-border p-12 text-center">
            <h1 className="text-lg font-semibold">{t("strategies.notFoundTitle")}</h1>
            <p className="mt-1 text-sm text-muted-foreground">{t("strategies.notFoundBody")}</p>
          </section>
        </div>
      </div>
    );
  }

  const summary = result?.summary ?? null;
  const stale = Boolean(
    result &&
      resultRequest &&
      request &&
      JSON.stringify(resultRequest) !== JSON.stringify(request),
  );
  const entrySideLabel = summary
    ? t(`options.metrics.${summary.entry_side}` as never)
    : undefined;
  const breakevensText = summary
    ? summary.breakevens.length > 0
      ? summary.breakevens.map((value) => value.toLocaleString()).join(", ")
      : t("options.metrics.none")
    : "—";
  const maxProfitText = summary
    ? summary.profit_unbounded
      ? t("options.metrics.unlimited")
      : summary.max_profit !== null
        ? formatNumber(summary.max_profit)
        : t("options.metrics.none")
    : "—";
  const maxLossText = summary
    ? summary.loss_unbounded
      ? t("options.metrics.unlimited")
      : summary.max_loss !== null
        ? formatNumber(summary.max_loss)
        : t("options.metrics.none")
    : "—";

  return (
    <div className={wrapperClass}>
      <div className="mx-auto w-full max-w-[1500px] px-4 py-5 sm:px-6 lg:px-8">
        <Link
          to="/strategies"
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          {t("strategies.backToLibrary")}
        </Link>

        <header className="mt-4 border-b border-border pb-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded-full border border-[#38BDF8]/30 bg-[#38BDF8]/10 px-2 py-0.5 text-[10px] font-medium text-[#38BDF8]">
                  {t("strategies.optionsOnly")}
                </span>
                {platform ? (
                  <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
                    {t(platform.labelKey as never)}
                  </span>
                ) : null}
                <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
                  {t(item.riskKey as never)}
                </span>
              </div>
              <h1 className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">
                {t(item.nameKey as never)}
              </h1>
              <p className="mt-1 text-sm text-muted-foreground">
                {t(item.outlookKey as never)} · {t("strategies.legsCount", { count: legs.length })}
              </p>
            </div>
            <Link
              to="/options"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs transition-colors hover:border-[#38BDF8]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              <Sliders className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
              {t("strategies.openInOptionsLab")}
              <ArrowUpRight className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
            </Link>
          </div>
          <p className="mt-3 max-w-3xl text-sm leading-relaxed text-muted-foreground">
            {t(item.descriptionKey as never)}
          </p>
        </header>

        <div className="mt-5 grid gap-4 xl:grid-cols-[minmax(19rem,23rem)_minmax(0,1fr)]">
          <section className="h-fit rounded-xl border border-border bg-card p-4 xl:sticky xl:top-4">
            <h2 className="text-sm font-semibold">{t("strategies.configureTitle")}</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {t("strategies.configureHint")}
            </p>

            <div className="mt-4 space-y-3">
              <label className="block text-xs text-muted-foreground">
                {t("strategies.instrument")}
                <input
                  value={symbol}
                  onChange={(event) => {
                    setSymbol(event.target.value.toUpperCase());
                    setPriceNote(null);
                    setPriceError(null);
                  }}
                  placeholder={t("strategies.instrumentPlaceholder")}
                  className={fieldClass}
                  spellCheck={false}
                />
              </label>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_SYMBOLS.map((ticker) => (
                  <button
                    key={ticker}
                    type="button"
                    onClick={() => {
                      setSymbol(ticker);
                      setPriceNote(null);
                      setPriceError(null);
                    }}
                    aria-pressed={symbol.trim().toUpperCase() === ticker}
                    className={cn(
                      "rounded border px-2 py-1 font-mono text-[11px]",
                      symbol.trim().toUpperCase() === ticker
                        ? "border-[#38BDF8] bg-[#38BDF8]/10 text-foreground"
                        : "border-border text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {ticker}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadLatestPrice()}
                  disabled={priceBusy}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs transition-colors hover:border-[#38BDF8]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
                >
                  {priceBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  {t("strategies.useLatestPrice")}
                </button>
                {priceNote ? (
                  <span className="text-[11px] text-muted-foreground">{priceNote}</span>
                ) : null}
              </div>
              {priceError ? (
                <p role="alert" className="text-[11px] text-danger">
                  {priceError}
                </p>
              ) : null}

              <div className="grid grid-cols-2 gap-3">
                <label className="block text-xs text-muted-foreground">
                  {t("strategies.entrySpot")}
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={entrySpotText}
                    onChange={(event) => setEntrySpotText(event.target.value)}
                    className={fieldClass}
                  />
                </label>
                <label className="block text-xs text-muted-foreground">
                  {t("strategies.expiryDays")}
                  <input
                    type="number"
                    min={0}
                    step={1}
                    value={expiryDaysText}
                    onChange={(event) => setExpiryDaysText(event.target.value)}
                    className={fieldClass}
                  />
                </label>
                <label className="block text-xs text-muted-foreground">
                  {t("strategies.volatility")}
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={volatilityText}
                    onChange={(event) => setVolatilityText(event.target.value)}
                    className={fieldClass}
                  />
                </label>
                <label className="block text-xs text-muted-foreground">
                  {t("strategies.riskFree")}
                  <input
                    type="number"
                    step="any"
                    value={riskFreeText}
                    onChange={(event) => setRiskFreeText(event.target.value)}
                    className={fieldClass}
                  />
                </label>
                <label className="block text-xs text-muted-foreground">
                  {t("strategies.commission")}
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={commissionText}
                    onChange={(event) => setCommissionText(event.target.value)}
                    className={fieldClass}
                  />
                </label>
                <label className="block text-xs text-muted-foreground">
                  {t("strategies.contracts")}
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={contractsText}
                    onChange={(event) => setContractsText(event.target.value)}
                    className={fieldClass}
                  />
                </label>
              </div>
            </div>

            {legs.length > 0 ? (
              <div className="mt-4 border-t border-border pt-4">
                <h3 className="text-xs font-semibold text-muted-foreground">
                  {t("strategies.legsTitle")}
                </h3>
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full text-xs tabular-nums">
                    <thead>
                      <tr className="text-muted-foreground">
                        <th className="pb-1.5 text-start font-medium">{t("options.builder.type")}</th>
                        <th className="pb-1.5 text-end font-medium">{t("options.builder.strike")}</th>
                        <th className="pb-1.5 text-end font-medium">{t("options.builder.qty")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {legs.map((leg, index) => (
                        <tr key={`${leg.option_type}-${leg.strike}-${index}`} className="border-t border-border/60">
                          <td className="py-1.5">
                            {leg.option_type === "call"
                              ? t("options.builder.call")
                              : t("options.builder.put")}
                          </td>
                          <td className="py-1.5 text-end font-mono">{formatNumber(leg.strike)}</td>
                          <td className="py-1.5 text-end font-mono">{leg.qty}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}

            <div className="mt-4 flex flex-col gap-2 border-t border-border pt-4">
              <button
                type="button"
                onClick={() => void runBacktest()}
                disabled={!request || loading}
                className="inline-flex items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
              >
                {loading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
                {loading ? t("strategies.runningBacktest") : t("strategies.runBacktest")}
              </button>
              <button
                type="button"
                onClick={() => void startPaperRun()}
                disabled={!request || paperBusy}
                className="inline-flex items-center justify-center gap-2 rounded-md border border-border px-4 py-2 text-sm transition-colors hover:border-[#38BDF8]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
              >
                {paperBusy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Wallet className="h-4 w-4" />
                )}
                {paperBusy ? t("strategies.startingPaperRun") : t("strategies.startPaperRun")}
              </button>
              {paperMessage ? (
                <p role="status" className="text-xs text-positive">
                  {paperMessage}
                </p>
              ) : null}
              {paperError ? (
                <p role="alert" className="text-xs text-danger">
                  {paperError}
                </p>
              ) : null}
              {!numericValid ? (
                <p className="text-[11px] text-muted-foreground">
                  {t("strategies.invalidInputs")}
                </p>
              ) : null}
            </div>
          </section>

          <div className="min-w-0 space-y-4">
            <section className="rounded-xl border border-border bg-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold">{t("strategies.backtestTitle")}</h2>
                  <p className="mt-1 max-w-2xl text-xs text-muted-foreground">
                    {t("strategies.backtestHint")}
                  </p>
                </div>
                {stale ? (
                  <span className="rounded-full border border-warning/40 px-2 py-0.5 text-[10px] text-warning">
                    {t("strategies.staleBacktest")}
                  </span>
                ) : null}
              </div>

              {error ? (
                <div
                  role="alert"
                  className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-xs text-danger"
                >
                  <span>{error}</span>
                  <button
                    type="button"
                    onClick={() => void runBacktest()}
                    className="rounded border border-danger/40 px-2 py-1"
                  >
                    {t("connection.retry")}
                  </button>
                </div>
              ) : null}

              {loading && !result ? (
                <div className="flex h-48 items-center justify-center text-xs text-muted-foreground">
                  <Loader2 className="me-2 h-4 w-4 animate-spin" />
                  {t("strategies.runningBacktest")}
                </div>
              ) : null}

              {!result && !loading && !error ? (
                <div className="mt-4 rounded-lg border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
                  {t("strategies.backtestEmpty")}
                </div>
              ) : null}

              {result ? (
                <div className={cn("mt-4 space-y-4", stale && "opacity-70")}>
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    <MetricCard
                      label={t("options.metrics.entryCost")}
                      value={formatMoney(summary?.entry_cost)}
                      badge={entrySideLabel}
                    />
                    <MetricCard label={t("options.metrics.breakevens")} value={breakevensText} />
                    <MetricCard
                      label={t("options.metrics.maxProfit")}
                      value={maxProfitText}
                      tone={
                        summary && !summary.profit_unbounded && (summary.max_profit ?? 0) > 0
                          ? "positive"
                          : "neutral"
                      }
                    />
                    <MetricCard
                      label={t("options.metrics.maxLoss")}
                      value={maxLossText}
                      tone={
                        summary && !summary.loss_unbounded && (summary.max_loss ?? 0) < 0
                          ? "negative"
                          : "neutral"
                      }
                    />
                  </div>

                  <div>
                    <h3 className="mb-2 text-xs font-semibold text-muted-foreground">
                      {t("options.payoff.title")}
                    </h3>
                    <OptionsPayoffChart
                      curve={result.expiry_curve}
                      entrySpot={resultRequest?.entry_spot ?? entrySpot}
                      breakevens={summary?.breakevens ?? []}
                      height={320}
                    />
                  </div>

                  {!!result.expiry_scenarios?.length ? (
                    <div className="overflow-x-auto">
                      <h3 className="mb-2 text-xs font-semibold text-muted-foreground">
                        {t("options.expiryScenarios.title")}
                      </h3>
                      <table className="w-full text-xs tabular-nums">
                        <thead>
                          <tr className="text-muted-foreground">
                            <th className="p-1.5 text-start font-medium">
                              {t("options.expiryScenarios.spot")}
                            </th>
                            <th className="p-1.5 text-end font-medium">
                              {t("options.expiryScenarios.pnl")}
                            </th>
                            <th className="p-1.5 text-end font-medium">
                              {t("options.expiryScenarios.return")}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {result.expiry_scenarios.map((row, index) => (
                            <tr key={index} className="border-t border-border/50">
                              <td className="p-1.5">{formatNumber(row.spot)}</td>
                              <td
                                className={cn(
                                  "p-1.5 text-end font-mono",
                                  row.pnl > 0
                                    ? "text-positive"
                                    : row.pnl < 0
                                      ? "text-danger"
                                      : "",
                                )}
                              >
                                {formatNumber(row.pnl)}
                              </td>
                              <td className="p-1.5 text-end font-mono">
                                {row.return_percent == null
                                  ? "—"
                                  : `${row.return_percent.toFixed(2)}%`}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}

                  <GreeksCards greeks={result.greeks} />

                  {result.limitations.length > 0 ? (
                    <ul className="list-disc space-y-1 ps-5 text-[11px] text-muted-foreground">
                      {result.limitations.map((limitation, index) => (
                        <li key={index}>{limitation}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}
            </section>
          </div>
        </div>

        <div className="mt-5">
          <PaperRunsPanel strategyId={item.id} />
        </div>
      </div>
    </div>
  );
}
