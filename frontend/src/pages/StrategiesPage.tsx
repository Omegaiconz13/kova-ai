import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import {
  Activity,
  AlignJustify,
  ArrowLeftRight,
  ArrowUpRight,
  Code2,
  Database,
  FileText,
  FlaskConical,
  Layers,
  Search,
  ShieldCheck,
  Sliders,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { api } from "@/lib/api";
import { WorkspaceShell, type WorkspaceTab } from "@/components/layout/WorkspaceShell";
import { PaperRunsPanel } from "@/components/strategies/PaperRunsPanel";
import { VaultBrowser } from "@/components/strategies/VaultBrowser";
import {
  StrategyComposer,
  type StrategyComposerHandle,
  type StrategyComposerSubmission,
} from "@/components/strategies/StrategyComposer";
import {
  STRATEGY_CATALOG,
  STRATEGY_OUTLOOK_GROUPS,
  STRATEGY_PLATFORMS,
  firstPlatformLabel,
  getStrategyPlatform,
  strategyCountByOutlook,
  strategyCountByPlatform,
  type StrategyCatalogItem,
  type StrategyOutlookGroup,
  type StrategyPlatformId,
} from "@/lib/strategyCatalog";
import { buildPresetLegs } from "@/lib/options";
import { formatNumber } from "@/lib/format";
import type { VaultCoverage } from "@/lib/vault";
import { DataProvenance } from "@/components/common/DataProvenance";

type StrategiesTab = "studio" | "vault" | "paper";
type PlatformFilter = "all" | StrategyPlatformId;
type OutlookFilter = "all" | StrategyOutlookGroup;

const QUICK_QUESTIONS = [
  "strategies.quickQuestion1",
  "strategies.quickQuestion2",
  "strategies.quickQuestion3",
] as const;

const OUTLOOK_TONE: Record<StrategyOutlookGroup, string> = {
  bullish: "border-positive/30 bg-positive/10 text-positive",
  bearish: "border-danger/30 bg-danger/10 text-danger",
  neutral: "border-[#38BDF8]/30 bg-[#38BDF8]/10 text-[#38BDF8]",
  volatility: "border-warning/30 bg-warning/10 text-warning",
  range: "border-border bg-muted/50 text-foreground/80",
};

const OUTLOOK_ICON: Record<StrategyOutlookGroup, typeof TrendingUp> = {
  bullish: TrendingUp,
  bearish: TrendingDown,
  neutral: ArrowLeftRight,
  volatility: Activity,
  range: AlignJustify,
};

function parseTab(value: string | null): StrategiesTab {
  if (value === "vault") return "vault";
  if (value === "paper") return "paper";
  return "studio";
}

export function StrategiesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = parseTab(searchParams.get("tab"));
  const [query, setQuery] = useState("");
  const [platform, setPlatform] = useState<PlatformFilter>("all");
  const [outlook, setOutlook] = useState<OutlookFilter>("all");
  const [factorCount, setFactorCount] = useState<number | null>(null);
  const [factorFetchedAt, setFactorFetchedAt] = useState<number | null>(null);
  const [vaultCoverage, setVaultCoverage] = useState<VaultCoverage | null>(null);
  const [vaultCoverageFetchedAt, setVaultCoverageFetchedAt] = useState<number | null>(null);
  const [vaultCoverageLoading, setVaultCoverageLoading] = useState(true);
  const [vaultCoverageError, setVaultCoverageError] = useState<string | null>(null);
  const [vaultCoverageNonce, setVaultCoverageNonce] = useState(0);
  const composerRef = useRef<StrategyComposerHandle>(null);
  const libraryRef = useRef<HTMLElement>(null);

  useEffect(() => {
    let active = true;
    api
      .listAlphas({ limit: 1 })
      .then((response) => {
        if (active) {
          setFactorCount(response.total);
          setFactorFetchedAt(Date.now());
        }
      })
      .catch(() => {
        /* the factor link still works when the count is unavailable */
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setVaultCoverageLoading(true);
    setVaultCoverageError(null);
    api
      .getVaultCoverage(controller.signal)
      .then((response) => {
        if (!active) return;
        setVaultCoverage(response);
        setVaultCoverageFetchedAt(Date.now());
      })
      .catch((cause) => {
        if (!active || controller.signal.aborted) return;
        setVaultCoverageError(cause instanceof Error ? cause.message : t("strategies.vault.loadError"));
      })
      .finally(() => {
        if (active) setVaultCoverageLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [vaultCoverageNonce, t]);

  const sourcesFetchedAt = Math.max(vaultCoverageFetchedAt ?? 0, factorFetchedAt ?? 0) || null;

  const tabs: readonly WorkspaceTab<StrategiesTab>[] = [
    { id: "studio", label: t("strategies.tabStudio") },
    { id: "vault", label: t("strategies.tabVault") },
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
      if (outlook !== "all" && item.outlookGroup !== outlook) return false;
      if (!needle) return true;
      const platformLabels = item.platforms
        .map((id) => {
          const entry = getStrategyPlatform(id);
          return entry ? t(entry.labelKey as never) : "";
        })
        .join(" ");
      const haystack = [
        t(item.nameKey as never),
        t(item.descriptionKey as never),
        t(item.outlookKey as never),
        t(item.riskKey as never),
        platformLabels,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [outlook, platform, query, t]);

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

  function openVaultInChat() {
    navigate("/app", {
      state: {
        strategyDraft: t("strategies.vault.aiBrowsePrompt"),
        strategyAttachments: [],
      },
    });
  }

  const steps = [
    { label: t("strategies.stepDescribe"), icon: FileText },
    { label: t("strategies.stepAi"), icon: Code2 },
    { label: t("strategies.stepBacktest"), icon: Layers },
    { label: t("strategies.stepPaper"), icon: Wallet },
  ];

  const vaultMeta = vaultCoverage
    ? t("strategies.sourcesVaultMeta", {
        total: formatNumber(vaultCoverage.total, { digits: 0 }),
        translated: formatNumber(vaultCoverage.status_counts.translated ?? 0, { digits: 0 }),
      })
    : undefined;

  return (
    <WorkspaceShell
      title={t("layout.strategies")}
      subtitle={t("workspaces.strategiesSubtitle")}
      tabs={tabs}
      active={activeTab}
      onChange={changeTab}
    >
      {activeTab === "vault" ? (
        <VaultBrowser
          coverage={vaultCoverage}
          coverageFetchedAt={vaultCoverageFetchedAt}
          coverageLoading={vaultCoverageLoading}
          coverageError={vaultCoverageError}
          onRetryCoverage={() => setVaultCoverageNonce((value) => value + 1)}
        />
      ) : null}
      {activeTab === "paper" ? <PaperRunsPanel /> : null}
      {activeTab === "studio" ? (
        <div className="space-y-5">
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <section className="relative overflow-hidden rounded-2xl border border-border bg-card p-5 sm:p-6">
              <div
                className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#38BDF8]/70 to-transparent"
                aria-hidden="true"
              />
              <div className="flex items-center gap-2">
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#38BDF8]/30 bg-[#38BDF8]/10">
                  <Sparkles className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
                </span>
                <span className="text-[11px] font-medium uppercase tracking-[0.14em] text-[#38BDF8]">
                  {t("strategies.newStrategy")}
                </span>
              </div>
              <h2 className="mt-3 text-xl font-semibold tracking-tight sm:text-2xl">
                {t("strategies.heroTitle")}
              </h2>
              <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-muted-foreground">
                {t("strategies.studioSubtitle")}
              </p>

              <StrategyComposer ref={composerRef} onSubmit={submitPrompt} />

              <div className="mt-4">
                <div className="text-[11px] text-muted-foreground">
                  {t("strategies.quickPromptsLabel")}
                </div>
                <div className="mt-1.5 divide-y divide-border/70 overflow-hidden rounded-xl border border-border bg-background/40">
                  {QUICK_QUESTIONS.map((key) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => fillQuickQuestion(key)}
                      title={t(key as never)}
                      className="flex w-full items-center justify-between gap-3 px-3 py-2 text-start text-[11px] leading-relaxed text-muted-foreground transition-colors hover:bg-muted/30 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                    >
                      <span className="line-clamp-1">{t(key as never)}</span>
                      <ArrowUpRight className="h-3 w-3 shrink-0" aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </div>

              <ol className="mt-5 grid grid-cols-2 gap-2 border-t border-border pt-4 sm:grid-cols-4">
                {steps.map((step, index) => {
                  const Icon = step.icon;
                  return (
                    <li
                      key={step.label}
                      className="flex items-center gap-2 text-[11px] text-muted-foreground"
                    >
                      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border font-mono text-[10px] text-[#38BDF8]">
                        {index + 1}
                      </span>
                      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">{step.label}</span>
                    </li>
                  );
                })}
              </ol>

              <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
                <ShieldCheck className="mt-px h-3.5 w-3.5 shrink-0 text-positive" aria-hidden="true" />
                <span>
                  <span className="font-medium text-foreground">{t("strategies.trustTitle")}.</span>{" "}
                  {t("strategies.trustBody")}
                </span>
              </p>
            </section>

            <aside className="flex flex-col gap-3">
              <section className="flex flex-1 flex-col rounded-2xl border border-border bg-card p-4">
                <h2 className="text-sm font-semibold">{t("strategies.sourcesTitle")}</h2>
                {sourcesFetchedAt ? <DataProvenance className="mt-1" source="Strategy catalog" asOf={sourcesFetchedAt} /> : null}
                <div className="mt-3 space-y-2">
                  <SourceRow
                    to="/strategies?tab=vault"
                    icon={Database}
                    title={t("strategies.sourcesVaultTitle")}
                    body={t("strategies.sourcesVaultBody")}
                    meta={vaultMeta}
                    accent
                  />
                  <SourceRow
                    onClick={browseLibrary}
                    icon={Layers}
                    title={t("strategies.sourcesPresetsTitle")}
                    body={t("strategies.sourcesPresetsBody")}
                    meta={t("strategies.sourcesPresetsMeta", { count: STRATEGY_CATALOG.length })}
                  />
                  <SourceRow
                    to="/options"
                    icon={Sliders}
                    title={t("strategies.sourcesOptionsLabTitle")}
                    body={t("strategies.sourcesOptionsLabBody")}
                    meta={t("strategies.sourcesOptionsLabMeta")}
                  />
                  <SourceRow
                    to="/quant-lab?tab=factors"
                    icon={FlaskConical}
                    title={t("strategies.factorLibrary")}
                    body={t("strategies.sourcesFactorsBody")}
                    meta={
                      factorCount != null
                        ? t("strategies.sourcesFactorsMeta", { count: formatNumber(factorCount, { digits: 0 }) })
                        : undefined
                    }
                  />
                </div>
              </section>

              <section className="rounded-2xl border border-[#38BDF8]/25 bg-gradient-to-br from-[#38BDF8]/[0.08] via-card to-card p-4">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#38BDF8]/30 bg-[#38BDF8]/10">
                    <Sparkles className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
                  </span>
                  <h2 className="text-sm font-semibold">{t("strategies.vault.askAi")}</h2>
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                  {t("strategies.vault.aiHint")}
                </p>
                <button
                  type="button"
                  onClick={openVaultInChat}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-[#38BDF8]/40 bg-background px-3 py-1.5 text-xs font-medium transition-colors hover:border-[#38BDF8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  <Sparkles className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
                  {t("strategies.vault.openInChat")}
                  <ArrowUpRight className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
                </button>
              </section>
            </aside>
          </div>

          <section
            ref={libraryRef}
            id="strategy-library"
            className="scroll-mt-4 rounded-2xl border border-border bg-card/60 p-4 sm:p-5"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h2 className="text-base font-semibold tracking-tight">
                  {t("strategies.templatesTitle")}
                </h2>
                <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted-foreground">
                  {t("strategies.templatesSubtitle")}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-border bg-background px-2.5 py-1 font-mono text-[11px] text-muted-foreground">
                  {t("strategies.strategiesCount", { count: filtered.length })}
                </span>
                <Link
                  to="/options"
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs transition-colors hover:border-[#38BDF8]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  <Sliders className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
                  {t("strategies.openInOptionsLab")}
                  <ArrowUpRight className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
                </Link>
              </div>
            </div>

            <div className="mt-4 flex flex-col gap-3 border-t border-border/70 pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <label className="relative min-w-[200px] flex-1 sm:max-w-xs">
                  <Search
                    className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t("strategies.searchPlaceholder")}
                    aria-label={t("strategies.searchLabel")}
                    className="w-full rounded-lg border border-border bg-background py-1.5 pe-2.5 ps-8 text-xs focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  />
                </label>
                <div
                  role="group"
                  aria-label={t("strategies.outlookFilterLabel")}
                  className="flex flex-wrap items-center gap-1"
                >
                  <FilterChip
                    active={outlook === "all"}
                    onClick={() => setOutlook("all")}
                    label={t("strategies.allOutlooks")}
                    count={STRATEGY_CATALOG.length}
                  />
                  {STRATEGY_OUTLOOK_GROUPS.map((group) => (
                    <FilterChip
                      key={group.id}
                      active={outlook === group.id}
                      onClick={() => setOutlook(group.id)}
                      label={t(group.labelKey as never)}
                      count={strategyCountByOutlook(group.id)}
                    />
                  ))}
                </div>
                <label className="ms-auto inline-flex items-center gap-2">
                  <span className="sr-only">{t("strategies.platformLabel")}</span>
                  <select
                    value={platform}
                    onChange={(event) => setPlatform(event.target.value as PlatformFilter)}
                    aria-label={t("strategies.platformLabel")}
                    className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  >
                    <option value="all">
                      {t("strategies.allPlatforms")} ({STRATEGY_CATALOG.length})
                    </option>
                    {STRATEGY_PLATFORMS.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {t(entry.labelKey as never)} (
                        {entry.status === "coming_soon"
                          ? t("strategies.soonShort")
                          : strategyCountByPlatform(entry.id)}
                        )
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            {filtered.length === 0 ? (
              <div className="mt-4 rounded-xl border border-dashed border-border p-10 text-center">
                <Layers className="mx-auto h-6 w-6 text-muted-foreground" aria-hidden="true" />
                <h3 className="mt-2 text-sm font-medium">{t("strategies.noStrategiesTitle")}</h3>
                <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
                  {t("strategies.noStrategiesBody")}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setPlatform("all");
                    setOutlook("all");
                    setQuery("");
                  }}
                  className="mt-4 rounded-md border border-border px-3 py-1.5 text-xs transition-colors hover:border-[#38BDF8]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  {t("strategies.showAll")}
                </button>
              </div>
            ) : (
              <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {filtered.map((item) => (
                  <PresetCard key={item.id} item={item} />
                ))}
              </div>
            )}

            <p className="mt-4 text-[11px] leading-relaxed text-muted-foreground">
              {t("strategies.platformNote")}
            </p>
          </section>
        </div>
      ) : null}
    </WorkspaceShell>
  );
}

function FilterChip({
  active,
  onClick,
  label,
  count,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
        active
          ? "border-[#38BDF8]/60 bg-[#38BDF8]/10 text-foreground"
          : "border-border text-muted-foreground hover:border-[#38BDF8]/40 hover:text-foreground",
      )}
    >
      {label}
      <span className="font-mono text-[10px] text-muted-foreground">{count}</span>
    </button>
  );
}

function PresetCard({ item }: { item: StrategyCatalogItem }) {
  const { t } = useTranslation();
  const platformId = firstPlatformLabel(item.platforms);
  const platform = platformId ? getStrategyPlatform(platformId) : undefined;
  const legs = buildPresetLegs(item.presetId, 100) ?? [];
  const Icon = OUTLOOK_ICON[item.outlookGroup];

  return (
    <Link
      to={`/strategies/${item.id}`}
      className="group relative flex flex-col rounded-xl border border-border bg-card p-4 transition-all duration-200 hover:-translate-y-0.5 hover:border-[#38BDF8]/50 hover:shadow-[0_10px_30px_-14px_rgba(56,189,248,0.35)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
    >
      <div className="flex items-start justify-between gap-2">
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium",
            OUTLOOK_TONE[item.outlookGroup],
          )}
        >
          <Icon className="h-3 w-3" aria-hidden="true" />
          {t(item.outlookKey as never)}
        </span>
        <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
          {t(item.riskKey as never)}
        </span>
      </div>
      <h3 className="mt-3 text-[15px] font-semibold tracking-tight">
        {t(item.nameKey as never)}
      </h3>
      <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
        {t(item.descriptionKey as never)}
      </p>
      <div className="mt-auto pt-4">
        <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-3 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <Layers className="h-3 w-3" aria-hidden="true" />
              {t("strategies.legsLabel")} {legs.length}
            </span>
            <span>{platform ? t(platform.labelKey as never) : "—"}</span>
          </span>
          <span className="inline-flex items-center gap-1 font-medium text-foreground/80 transition-colors group-hover:text-[#38BDF8]">
            {t("strategies.openDetail")}
            <ArrowUpRight
              className="h-3.5 w-3.5 transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </span>
        </div>
      </div>
    </Link>
  );
}

function SourceRow({
  to,
  onClick,
  icon: Icon,
  title,
  body,
  meta,
  accent,
}: {
  to?: string;
  onClick?: () => void;
  icon: typeof Database;
  title: string;
  body: string;
  meta?: string;
  accent?: boolean;
}) {
  const className = cn(
    "group flex w-full items-start gap-3 rounded-xl border px-3 py-2.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
    accent
      ? "border-[#38BDF8]/30 bg-[#38BDF8]/[0.06] hover:border-[#38BDF8]/60"
      : "border-border bg-background/40 hover:border-[#38BDF8]/40",
  );
  const content = (
    <>
      <span
        className={cn(
          "mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border",
          accent
            ? "border-[#38BDF8]/30 bg-[#38BDF8]/10 text-[#38BDF8]"
            : "border-border bg-background text-muted-foreground group-hover:text-[#38BDF8]",
        )}
      >
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-medium">{title}</span>
          <ArrowUpRight
            className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
            aria-hidden="true"
          />
        </span>
        <span className="mt-0.5 block text-[11px] leading-relaxed text-muted-foreground">
          {body}
        </span>
        {meta ? (
          <span className="mt-1 block font-mono text-[10px] text-muted-foreground/80">{meta}</span>
        ) : null}
      </span>
    </>
  );

  if (to) {
    return (
      <Link to={to} className={className}>
        {content}
      </Link>
    );
  }
  return (
    <button type="button" onClick={onClick} className={className}>
      {content}
    </button>
  );
}
