import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import {
  ArrowRight,
  ArrowUpRight,
  Code2,
  FileText,
  FlaskConical,
  Image as ImageIcon,
  Layers,
  Search,
  ShieldCheck,
  Sparkles,
  SquarePen,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { api } from "@/lib/api";
import { WorkspaceShell, type WorkspaceTab } from "@/components/layout/WorkspaceShell";
import { KovaMarketTicker } from "@/components/ultrafinance/KovaMarketTicker";
import { PaperRunsPanel } from "@/components/strategies/PaperRunsPanel";
import {
  StrategyComposer,
  type StrategyComposerHandle,
  type StrategyComposerSubmission,
} from "@/components/strategies/StrategyComposer";
import {
  STRATEGY_CATALOG,
  STRATEGY_PLATFORMS,
  firstPlatformLabel,
  getStrategyPlatform,
  strategyCountByPlatform,
  type StrategyPlatformId,
} from "@/lib/strategyCatalog";
import { buildPresetLegs } from "@/lib/options";

type StrategiesTab = "studio" | "paper";
type PlatformFilter = "all" | StrategyPlatformId;

const QUICK_QUESTIONS = [
  "strategies.quickQuestion1",
  "strategies.quickQuestion2",
  "strategies.quickQuestion3",
] as const;

function parseTab(value: string | null): StrategiesTab {
  return value === "paper" ? "paper" : "studio";
}

export function StrategiesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = parseTab(searchParams.get("tab"));
  const [query, setQuery] = useState("");
  const [platform, setPlatform] = useState<PlatformFilter>("all");
  const [tourStep, setTourStep] = useState(0);
  const [factorCount, setFactorCount] = useState<number | null>(null);
  const composerRef = useRef<StrategyComposerHandle>(null);
  const libraryRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    api
      .listAlphas({ limit: 1 })
      .then((response) => {
        if (active) setFactorCount(response.total);
      })
      .catch(() => {
        /* the promo link still works when the factor count is unavailable */
      });
    return () => {
      active = false;
    };
  }, []);

  const tourSteps = [
    {
      label: t("strategies.tourLabel1"),
      title: t("strategies.tourStep1Title"),
      body: t("strategies.tourStep1Body"),
    },
    {
      label: t("strategies.tourLabel2"),
      title: t("strategies.tourStep2Title"),
      body: t("strategies.tourStep2Body"),
    },
    {
      label: t("strategies.tourLabel3"),
      title: t("strategies.tourStep3Title"),
      body: t("strategies.tourStep3Body"),
    },
  ];
  const currentTour = tourSteps[tourStep] ?? tourSteps[0];

  const tabs: readonly WorkspaceTab<StrategiesTab>[] = [
    { id: "studio", label: t("strategies.tabStudio") },
    { id: "paper", label: t("strategies.tabPaper") },
  ];

  function changeTab(tab: StrategiesTab) {
    const next = new URLSearchParams(searchParams);
    next.set("tab", tab);
    setSearchParams(next, { replace: true });
  }

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return STRATEGY_CATALOG.filter((item) => {
      if (platform !== "all" && !item.platforms.includes(platform)) return false;
      if (!needle) return true;
      const haystack = [
        t(item.nameKey as never),
        t(item.descriptionKey as never),
        t(item.outlookKey as never),
        t(item.riskKey as never),
        t("strategies.optionsOnly"),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [platform, query, t]);

  function submitPrompt(submission: StrategyComposerSubmission) {
    navigate("/app", {
      state: {
        strategyDraft: submission.prompt,
        strategyAttachments: submission.attachments,
        strategyModel: submission.model,
      },
    });
  }

  function fillQuickQuestion(key: string) {
    composerRef.current?.fill(t(key as never));
    composerRef.current?.focus();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function browseLibrary() {
    libraryRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <WorkspaceShell
      title={t("layout.strategies")}
      subtitle={t("workspaces.strategiesSubtitle")}
      tabs={tabs}
      active={activeTab}
      onChange={changeTab}
    >
      {activeTab === "paper" ? (
        <PaperRunsPanel />
      ) : (
        <>
          <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
          <aside className="w-full shrink-0 rounded-xl border border-border bg-card p-3 lg:sticky lg:top-4 lg:w-56">
            <button
              type="button"
              onClick={() => {
                composerRef.current?.clear();
                composerRef.current?.focus();
              }}
              className="flex w-full items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-sm font-medium hover:border-[#38BDF8]/60"
            >
              <SquarePen className="h-4 w-4" aria-hidden="true" />
              {t("strategies.newStrategy")}
            </button>
            <p className="mt-3 px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {t("strategies.platformLabel")}
            </p>
            <div className="mt-1.5 space-y-1" role="group" aria-label={t("strategies.platformLabel")}>
              <button
                type="button"
                onClick={() => setPlatform("all")}
                aria-pressed={platform === "all"}
                className={cn(
                  "flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-xs transition-colors",
                  platform === "all"
                    ? "bg-[#38BDF8]/10 text-foreground"
                    : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                )}
              >
                <span>{t("strategies.allPlatforms")}</span>
                <span className="font-mono text-[10px]">{STRATEGY_CATALOG.length}</span>
              </button>
              {STRATEGY_PLATFORMS.map((entry) => {
                const count = strategyCountByPlatform(entry.id);
                const selected = platform === entry.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => setPlatform(entry.id)}
                    aria-pressed={selected}
                    title={t(entry.descriptionKey as never)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-start text-xs transition-colors",
                      selected
                        ? "bg-[#38BDF8]/10 text-foreground"
                        : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                    )}
                  >
                    <span className="truncate">{t(entry.labelKey as never)}</span>
                    <span
                      className={cn(
                        "shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[10px]",
                        entry.status === "coming_soon"
                          ? "bg-muted text-muted-foreground"
                          : "bg-background text-muted-foreground",
                      )}
                    >
                      {entry.status === "coming_soon"
                        ? t("strategies.soonShort")
                        : count}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="mt-3 border-t border-border px-1 pt-3 text-[11px] leading-relaxed text-muted-foreground">
              {t("strategies.platformNote")}
            </p>
          </aside>

          <div className="min-w-0 flex-1 space-y-6">
            <section className="rounded-xl border border-border bg-card px-4 py-7 sm:px-8">
              <div className="mx-auto max-w-3xl text-center">
                <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-[#38BDF8]/30 bg-[#38BDF8]/10">
                  <Sparkles className="h-5 w-5 text-[#38BDF8]" aria-hidden="true" />
                </div>
                <h2 className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">
                  {t("strategies.heroTitle")}
                </h2>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                    {t("strategies.stepDescribe")}
                  </span>
                  <ArrowRight className="hidden h-3.5 w-3.5 sm:block" aria-hidden="true" />
                  <span className="inline-flex items-center gap-1.5">
                    <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {t("strategies.stepAi")}
                  </span>
                  <ArrowRight className="hidden h-3.5 w-3.5 sm:block" aria-hidden="true" />
                  <span className="inline-flex items-center gap-1.5">
                    <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                    {t("strategies.stepBacktest")}
                  </span>
                  <ArrowRight className="hidden h-3.5 w-3.5 sm:block" aria-hidden="true" />
                  <span className="inline-flex items-center gap-1.5">
                    <WalletIcon />
                    {t("strategies.stepPaper")}
                  </span>
                </div>

                <div className="mt-5 flex items-start gap-2 rounded-lg border border-[#22C55E]/25 bg-[#22C55E]/5 px-3 py-2 text-start text-[11px] text-muted-foreground">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-positive" aria-hidden="true" />
                  <div>
                    <div className="font-medium text-foreground">
                      {t("strategies.trustTitle")}
                    </div>
                    <div className="mt-0.5">{t("strategies.trustBody")}</div>
                  </div>
                </div>

                <StrategyComposer ref={composerRef} onSubmit={submitPrompt} />
              </div>
            </section>

            <section className="flex flex-col gap-3 rounded-xl border border-[#38BDF8]/25 bg-gradient-to-r from-[#38BDF8]/10 via-card to-card p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="text-[10px] font-medium uppercase tracking-wider text-[#38BDF8]">
                  {t("strategies.factorPromoKicker")}
                </div>
                <h2 className="mt-1 text-base font-semibold tracking-tight sm:text-lg">
                  {factorCount != null
                    ? t("strategies.factorPromoTitle", { count: factorCount })
                    : t("strategies.factorPromoFallback")}
                </h2>
                <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted-foreground">
                  {t("strategies.factorPromoBody")}
                </p>
              </div>
              <Link
                to="/quant-lab?tab=factors"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[#38BDF8]/40 bg-background px-3 py-2 text-xs font-medium hover:border-[#38BDF8]"
              >
                <FlaskConical className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
                {t("strategies.factorLibrary")}
                <ArrowUpRight className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
              </Link>
            </section>

            <section className="rounded-xl border border-border bg-card p-4">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold">{t("strategies.tourTitle")}</h2>
                <span className="font-mono text-[11px] text-muted-foreground">
                  {tourStep + 1}/{tourSteps.length}
                </span>
              </div>
              <div className="mt-3 grid gap-4 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.4fr)]">
                <ol className="space-y-1.5">
                  {tourSteps.map((step, index) => (
                    <li key={step.label}>
                      <button
                        type="button"
                        onClick={() => setTourStep(index)}
                        aria-current={index === tourStep ? "step" : undefined}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-md border px-3 py-2 text-start text-xs transition-colors",
                          index === tourStep
                            ? "border-[#38BDF8]/50 bg-[#38BDF8]/10 text-foreground"
                            : "border-transparent text-muted-foreground hover:bg-muted/30 hover:text-foreground",
                        )}
                      >
                        <span
                          className={cn(
                            "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border font-mono text-[10px]",
                            index === tourStep
                              ? "border-[#38BDF8] text-[#38BDF8]"
                              : "border-border text-muted-foreground",
                          )}
                        >
                          {index + 1}
                        </span>
                        {step.label}
                      </button>
                    </li>
                  ))}
                </ol>
                <div className="flex flex-col justify-between rounded-lg border border-border bg-background p-4">
                  <div>
                    <div className="text-[10px] font-medium uppercase tracking-wider text-[#38BDF8]">
                      {t("strategies.tourStepLabel", { current: tourStep + 1, total: tourSteps.length })}
                    </div>
                    <h3 className="mt-1 text-sm font-medium">{currentTour.title}</h3>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {currentTour.body}
                    </p>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <div className="flex gap-1" aria-hidden="true">
                      {tourSteps.map((step, index) => (
                        <span
                          key={step.label}
                          className={cn(
                            "h-1.5 w-1.5 rounded-full",
                            index === tourStep ? "bg-[#38BDF8]" : "bg-border",
                          )}
                        />
                      ))}
                    </div>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => setTourStep((step) => Math.max(0, step - 1))}
                        disabled={tourStep === 0}
                        className="rounded border border-border px-2.5 py-1 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-35"
                      >
                        {t("strategies.tourPrev")}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setTourStep((step) => Math.min(tourSteps.length - 1, step + 1))
                        }
                        disabled={tourStep === tourSteps.length - 1}
                        className="rounded border border-border px-2.5 py-1 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-35"
                      >
                        {t("strategies.tourNext")}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            <section>
              <h2 className="text-sm font-semibold">{t("strategies.shortcutsTitle")}</h2>
              <div className="mt-2 grid gap-3 md:grid-cols-3">
                <button
                  type="button"
                  onClick={browseLibrary}
                  className="rounded-xl border border-border bg-card p-4 text-start transition-colors hover:border-[#38BDF8]/50"
                >
                  <Layers className="h-4 w-4 text-[#38BDF8]" aria-hidden="true" />
                  <div className="mt-2 text-sm font-medium">{t("strategies.shortcutFormTitle")}</div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {t("strategies.shortcutFormBody")}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={browseLibrary}
                  className="rounded-xl border border-border bg-card p-4 text-start transition-colors hover:border-[#38BDF8]/50"
                >
                  <ImageIcon className="h-4 w-4 text-[#38BDF8]" aria-hidden="true" />
                  <div className="mt-2 flex items-center gap-2 text-sm font-medium">
                    {t("strategies.shortcutMediaTitle")}
                    <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                      {t("strategies.comingSoon")}
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {t("strategies.shortcutMediaBody")}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={browseLibrary}
                  className="rounded-xl border border-border bg-card p-4 text-start transition-colors hover:border-[#38BDF8]/50"
                >
                  <Code2 className="h-4 w-4 text-[#38BDF8]" aria-hidden="true" />
                  <div className="mt-2 flex items-center gap-2 text-sm font-medium">
                    {t("strategies.shortcutCodeTitle")}
                    <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                      {t("strategies.comingSoon")}
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {t("strategies.shortcutCodeBody")}
                  </p>
                </button>
              </div>
            </section>

            <section>
              <h2 className="text-sm font-semibold">{t("strategies.quickQuestionsTitle")}</h2>
              <div className="mt-2 divide-y divide-border rounded-xl border border-border bg-card">
                {QUICK_QUESTIONS.map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => fillQuickQuestion(key)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-start text-xs leading-relaxed hover:bg-muted/30"
                  >
                    <span>{t(key as never)}</span>
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </section>

            <section ref={libraryRef} id="strategy-library" className="scroll-mt-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <h2 className="text-sm font-semibold">{t("strategies.templatesTitle")}</h2>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t("strategies.templatesSubtitle")}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="relative">
                    <Search
                      className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <input
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder={t("strategies.searchPlaceholder")}
                      aria-label={t("strategies.searchLabel")}
                      className="w-52 rounded-md border border-border bg-background py-1.5 pe-2.5 ps-8 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-primary"
                    />
                  </label>
                  <span className="text-[11px] text-muted-foreground">
                    {t("strategies.strategiesCount", { count: filtered.length })}
                  </span>
                </div>
              </div>

              {filtered.length === 0 ? (
                <div className="mt-3 rounded-xl border border-dashed border-border p-10 text-center">
                  <Layers className="mx-auto h-6 w-6 text-muted-foreground" aria-hidden="true" />
                  <h3 className="mt-2 text-sm font-medium">
                    {t("strategies.noStrategiesTitle")}
                  </h3>
                  <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
                    {t("strategies.noStrategiesBody")}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setPlatform("all");
                      setQuery("");
                    }}
                    className="mt-4 rounded-md border border-border px-3 py-1.5 text-xs hover:border-[#38BDF8]/60"
                  >
                    {t("strategies.showAll")}
                  </button>
                </div>
              ) : (
                <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {filtered.map((item) => {
                    const platformId = firstPlatformLabel(item.platforms);
                    const platform = platformId ? getStrategyPlatform(platformId) : undefined;
                    const legs = buildPresetLegs(item.presetId, 100) ?? [];
                    return (
                      <Link
                        key={item.id}
                        to={`/strategies/${item.id}`}
                        className="group flex flex-col rounded-xl border border-border bg-card p-4 transition-colors hover:border-[#38BDF8]/50"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-full border border-[#38BDF8]/30 bg-[#38BDF8]/10 px-2 py-0.5 text-[10px] font-medium text-[#38BDF8]">
                            {t("strategies.optionsOnly")}
                          </span>
                        </div>
                        <h3 className="mt-3 text-base font-semibold tracking-tight">
                          {t(item.nameKey as never)}
                        </h3>
                        <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                          {t(item.descriptionKey as never)}
                        </p>
                        <div className="mt-4 grid grid-cols-2 gap-x-3 gap-y-2 border-t border-border pt-3 text-xs">
                          <div>
                            <div className="text-[10px] text-muted-foreground">
                              {t("strategies.outlook")}
                            </div>
                            <div className="mt-0.5 truncate font-medium">{t(item.outlookKey as never)}</div>
                          </div>
                          <div>
                            <div className="text-[10px] text-muted-foreground">
                              {t("strategies.risk")}
                            </div>
                            <div className="mt-0.5 truncate font-medium">{t(item.riskKey as never)}</div>
                          </div>
                          <div>
                            <div className="text-[10px] text-muted-foreground">
                              {t("strategies.legsLabel")}
                            </div>
                            <div className="mt-0.5 truncate font-medium">{legs.length}</div>
                          </div>
                          <div>
                            <div className="text-[10px] text-muted-foreground">
                              {t("strategies.platform")}
                            </div>
                            <div className="mt-0.5 truncate font-medium">
                              {platform ? t(platform.labelKey as never) : "—"}
                            </div>
                          </div>
                        </div>
                        <div className="mt-3 flex items-center justify-between text-xs">
                          <span className="text-muted-foreground">
                            {t("strategies.openDetail")}
                          </span>
                          <ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground transition-colors group-hover:text-[#38BDF8]" />
                        </div>
                      </Link>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </div>
          <div className="mt-5 overflow-hidden rounded-xl border border-border bg-[#0d0d0d]">
            <KovaMarketTicker />
          </div>
        </>
      )}
    </WorkspaceShell>
  );
}

function WalletIcon() {
  return (
    <svg
      className="h-3.5 w-3.5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1" />
      <path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" />
    </svg>
  );
}
