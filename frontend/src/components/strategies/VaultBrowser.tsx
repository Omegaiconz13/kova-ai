import { useMemo } from "react";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Database,
  FileCode2,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { DataProvenance } from "@/components/common/DataProvenance";
import { formatNumber } from "@/lib/format";
import {
  vaultLanguageLabel,
  vaultReasonLabel,
  vaultStatusKey,
  VAULT_STATUSES,
  type VaultCoverage,
} from "@/lib/vault";
import { FilterSelect, VaultRow, type FilterOption } from "./vaultUi";
import { VaultStrategyDetail } from "./VaultStrategyDetail";
import { useVaultSearch, VAULT_PAGE_SIZE } from "./useVaultSearch";

const STATUS_CLASS: Record<string, { dot: string; bar: string }> = {
  translated: { dot: "bg-positive", bar: "bg-positive" },
  unsupported: { dot: "bg-warning", bar: "bg-warning" },
  not_portable: { dot: "bg-muted-foreground/60", bar: "bg-muted-foreground/50" },
  unknown: { dot: "bg-border", bar: "bg-border" },
};

interface Props {
  coverage: VaultCoverage | null;
  coverageFetchedAt: number | null;
  coverageLoading: boolean;
  coverageError: string | null;
  onRetryCoverage: () => void;
}

export function VaultBrowser({
  coverage,
  coverageFetchedAt,
  coverageLoading,
  coverageError,
  onRetryCoverage,
}: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const {
    selectedId,
    query,
    setQuery,
    language,
    setLanguage,
    status,
    setStatus,
    reasonCode,
    setReasonCode,
    indicator,
    setIndicator,
    author,
    setAuthor,
    offset,
    setOffset,
    result,
    loading,
    error,
    retry,
    clearFilters,
    applyStatus,
    hasActiveFilters,
    selectStrategy,
    clearSelection,
  } = useVaultSearch();

  function askAi(prompt: string) {
    navigate("/app", { state: { strategyDraft: prompt, strategyAttachments: [] } });
  }

  const languageOptions = useMemo<FilterOption[]>(() => {
    if (!coverage) return [];
    const languageStatus = coverage.summary.language_status ?? {};
    return coverage.languages.map((code) => {
      const counts = languageStatus[code];
      const total = counts ? Object.values(counts).reduce((sum, value) => sum + value, 0) : null;
      return {
        value: code,
        label: total != null ? `${vaultLanguageLabel(code)} (${formatNumber(total, { digits: 0 })})` : vaultLanguageLabel(code),
      };
    });
  }, [coverage]);

  const statusOptions = useMemo<FilterOption[]>(() => {
    const counts = coverage?.status_counts ?? {};
    const statuses = [...VAULT_STATUSES];
    if (counts.unknown) statuses.push("unknown");
    return statuses.map((code) => ({
      value: code,
      label: `${t(vaultStatusKey(code) as never)}${counts[code] != null ? ` (${formatNumber(counts[code], { digits: 0 })})` : ""}`,
    }));
  }, [coverage, t]);

  const reasonOptions = useMemo<FilterOption[]>(() => {
    if (!coverage) return [];
    return Object.entries(coverage.reason_counts).map(([code, count]) => ({
      value: code,
      label: `${vaultReasonLabel(code)} (${formatNumber(count, { digits: 0 })})`,
    }));
  }, [coverage]);

  const indicatorOptions = useMemo<FilterOption[]>(
    () =>
      (coverage?.top_indicators ?? []).map((entry) => ({
        value: entry.indicator,
        label: `${entry.indicator} (${formatNumber(entry.count, { digits: 0 })})`,
      })),
    [coverage],
  );

  const authorOptions = useMemo<FilterOption[]>(
    () =>
      (coverage?.top_authors ?? []).map((entry) => ({
        value: entry.author,
        label: `${entry.author} (${formatNumber(entry.count, { digits: 0 })})`,
      })),
    [coverage],
  );

  const statusCounts = coverage?.status_counts ?? {};
  const coverageTotal = coverage?.total ?? 0;
  const coverageStatuses = [...VAULT_STATUSES, ...(statusCounts.unknown ? ["unknown"] : [])];
  const page = Math.floor(offset / VAULT_PAGE_SIZE) + 1;
  const pages = result ? Math.max(1, Math.ceil(result.total / VAULT_PAGE_SIZE)) : 1;
  const aiPrompt = query.trim()
    ? t("strategies.vault.aiSearchPrompt", { query: query.trim() })
    : t("strategies.vault.aiBrowsePrompt");

  return (
    <div className="space-y-4">
      <section className="overflow-hidden rounded-2xl border border-border bg-card">
        <div className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#38BDF8]/30 bg-[#38BDF8]/10">
                <Database className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
              </span>
              <span className="text-[11px] font-medium uppercase tracking-[0.14em] text-[#38BDF8]">
                {t("strategies.vault.coverageTitle")}
              </span>
            </div>
            <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-muted-foreground">
              {coverage
                ? t("strategies.vault.intro", {
                    total: formatNumber(coverage.total, { digits: 0 }),
                    translated: formatNumber(statusCounts.translated ?? 0, { digits: 0 }),
                  })
                : coverageLoading
                  ? t("strategies.vault.loading")
                  : t("strategies.vault.loadError")}
            </p>
            {coverage?.vault?.commit ? (
              <p className="mt-1 font-mono text-[10px] text-muted-foreground/80">
                {t("strategies.vault.pinned", { commit: coverage.vault.commit.slice(0, 10) })}
              </p>
            ) : null}
            {coverage ? (
              <DataProvenance
                className="mt-1"
                source={`Quant Vault${coverage.vault?.commit ? ` @ ${coverage.vault.commit.slice(0, 10)}` : ""}`}
                asOf={coverageFetchedAt}
              />
            ) : null}
            {coverageError && !coverage ? (
              <div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-xs text-danger">
                <span>{coverageError}</span>
                <button
                  type="button"
                  onClick={onRetryCoverage}
                  className="inline-flex items-center gap-1 rounded-md border border-danger/40 px-2 py-1 text-[11px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  {t("connection.retry")}
                </button>
              </div>
            ) : null}
          </div>

          <div className="w-full shrink-0 lg:max-w-md">
            {coverage ? (
              <>
                <div className="flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                  {coverageStatuses.map((code) => {
                    const count = statusCounts[code] ?? 0;
                    if (!count || !coverageTotal) return null;
                    return (
                      <span
                        key={code}
                        className={(STATUS_CLASS[code] ?? STATUS_CLASS.unknown).bar}
                        style={{ width: `${(count / coverageTotal) * 100}%` }}
                      />
                    );
                  })}
                </div>
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {coverageStatuses.map((code) => {
                    const count = statusCounts[code] ?? 0;
                    const active = status === code;
                    return (
                      <button
                        key={code}
                        type="button"
                        onClick={() => applyStatus(active ? "" : code)}
                        aria-pressed={active}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                          active
                            ? "border-[#38BDF8]/60 bg-[#38BDF8]/10 text-foreground"
                            : "border-border text-muted-foreground hover:border-[#38BDF8]/40 hover:text-foreground",
                        )}
                      >
                        <span
                          className={cn("h-1.5 w-1.5 rounded-full", (STATUS_CLASS[code] ?? STATUS_CLASS.unknown).dot)}
                          aria-hidden="true"
                        />
                        {t(vaultStatusKey(code) as never)}
                        <span className="font-mono text-[10px] text-muted-foreground">
                          {formatNumber(count, { digits: 0 })}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            ) : (
              <div className="animate-pulse space-y-2">
                <div className="h-2 rounded-full bg-muted" />
                <div className="flex gap-2">
                  <div className="h-6 w-24 rounded-full bg-muted" />
                  <div className="h-6 w-24 rounded-full bg-muted" />
                  <div className="h-6 w-24 rounded-full bg-muted" />
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="rounded-2xl border border-border bg-card/60 p-4">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative min-w-[220px] flex-1">
              <Search
                className="pointer-events-none absolute start-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("strategies.vault.searchPlaceholder")}
                aria-label={t("strategies.vault.searchLabel")}
                className="w-full rounded-lg border border-border bg-background py-2 pe-9 ps-9 text-sm focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label={t("strategies.vault.clearFilters")}
                  className="absolute end-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : null}
            </label>
            <button
              type="button"
              onClick={() => askAi(aiPrompt)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#38BDF8]/40 bg-[#38BDF8]/10 px-3 py-2 text-xs font-medium text-[#38BDF8] transition-colors hover:border-[#38BDF8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              {t("strategies.vault.askAi")}
            </button>
          </div>

          <div
            role="group"
            aria-label={t("strategies.vault.filtersLabel")}
            className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5"
          >
            <FilterSelect
              label={t("strategies.vault.language")}
              allLabel={t("strategies.vault.allLanguages")}
              value={language}
              options={languageOptions}
              onChange={(value) => {
                setLanguage(value);
                setOffset(0);
              }}
            />
            <FilterSelect
              label={t("strategies.vault.statusLabel")}
              allLabel={t("strategies.vault.allStatuses")}
              value={status}
              options={statusOptions}
              onChange={applyStatus}
            />
            <FilterSelect
              label={t("strategies.vault.reason")}
              allLabel={t("strategies.vault.allReasons")}
              value={reasonCode}
              options={reasonOptions}
              disabled={status === "translated"}
              onChange={(value) => {
                setReasonCode(value);
                setOffset(0);
              }}
            />
            <FilterSelect
              label={t("strategies.vault.indicator")}
              allLabel={t("strategies.vault.allIndicators")}
              value={indicator}
              options={indicatorOptions}
              onChange={(value) => {
                setIndicator(value);
                setOffset(0);
              }}
            />
            <FilterSelect
              label={t("strategies.vault.author")}
              allLabel={t("strategies.vault.allAuthors")}
              value={author}
              options={authorOptions}
              onChange={(value) => {
                setAuthor(value);
                setOffset(0);
              }}
            />
          </div>
        </div>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span>
          {result
            ? t("strategies.vault.resultsCount", {
                shown: formatNumber(result.count, { digits: 0 }),
                total: formatNumber(result.total, { digits: 0 }),
              })
            : t("strategies.vault.loading")}
        </span>
        <div className="flex items-center gap-2">
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
          {hasActiveFilters ? (
            <button
              type="button"
              onClick={clearFilters}
              className="rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:border-[#38BDF8]/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              {t("strategies.vault.clearFilters")}
            </button>
          ) : null}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,25rem)_minmax(0,1fr)] xl:grid-cols-[minmax(0,28rem)_minmax(0,1fr)]">
        <section
          className={cn(
            "flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-card",
            selectedId && "hidden lg:flex",
          )}
        >
          <div className="max-h-[640px] flex-1 overflow-y-auto p-2 lg:max-h-[calc(100vh-19rem)]">
            {error ? (
              <div className="flex flex-col items-center justify-center gap-2 p-8 text-center">
                <AlertTriangle className="h-5 w-5 text-danger" aria-hidden="true" />
                <p role="alert" className="text-xs text-danger">
                  {error}
                </p>
                <button
                  type="button"
                  onClick={retry}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-[11px] hover:border-[#38BDF8]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  {t("connection.retry")}
                </button>
              </div>
            ) : loading && !result ? (
              <div className="animate-pulse space-y-2 p-1">
                {Array.from({ length: 7 }).map((_, index) => (
                  <div key={index} className="rounded-xl border border-border/60 p-3">
                    <div className="h-3.5 w-3/4 rounded bg-muted" />
                    <div className="mt-2 h-2.5 w-1/2 rounded bg-muted/70" />
                    <div className="mt-2 h-2.5 w-full rounded bg-muted/50" />
                  </div>
                ))}
              </div>
            ) : result && result.items.length === 0 ? (
              <div className="flex flex-col items-center justify-center p-8 text-center">
                <FileCode2 className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
                <h3 className="mt-2 text-sm font-medium">{t("strategies.vault.noResultsTitle")}</h3>
                <p className="mt-1 max-w-xs text-xs text-muted-foreground">
                  {t("strategies.vault.noResultsBody")}
                </p>
                {hasActiveFilters ? (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="mt-3 rounded-md border border-border px-3 py-1.5 text-xs transition-colors hover:border-[#38BDF8]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  >
                    {t("strategies.vault.clearFilters")}
                  </button>
                ) : null}
              </div>
            ) : (
              <ul className="space-y-1">
                {result?.items.map((item) => (
                  <VaultRow
                    key={item.id}
                    item={item}
                    selected={item.id === selectedId}
                    onSelect={() => selectStrategy(item.id)}
                  />
                ))}
              </ul>
            )}
          </div>

          {result && result.total > VAULT_PAGE_SIZE ? (
            <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
              <button
                type="button"
                onClick={() => setOffset(Math.max(0, offset - VAULT_PAGE_SIZE))}
                disabled={offset === 0 || loading}
                className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 transition-colors hover:border-[#38BDF8]/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
              >
                <ChevronLeft className="h-3 w-3" aria-hidden="true" />
                {t("strategies.vault.prevPage")}
              </button>
              <span>{t("strategies.vault.pageOf", { page, pages })}</span>
              <button
                type="button"
                onClick={() => setOffset(offset + VAULT_PAGE_SIZE)}
                disabled={offset + VAULT_PAGE_SIZE >= result.total || loading}
                className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 transition-colors hover:border-[#38BDF8]/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
              >
                {t("strategies.vault.nextPage")}
                <ChevronRight className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </section>

        <section className={cn("min-w-0", !selectedId && "hidden lg:block")}>
          {selectedId ? (
            <VaultStrategyDetail
              strategyId={selectedId}
              onBack={clearSelection}
              onAskAi={(strategy) =>
                askAi(t("strategies.vault.aiPrompt", { name: strategy.name, id: strategy.id }))
              }
            />
          ) : (
            <div className="flex h-full min-h-[420px] flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-card/40 p-8 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-background">
                <FileCode2 className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
              </div>
              <h2 className="mt-3 text-sm font-semibold">{t("strategies.vault.selectPromptTitle")}</h2>
              <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
                {t("strategies.vault.selectPromptBody")}
              </p>
              <div className="mt-4 flex max-w-md items-start gap-2 rounded-lg border border-border bg-background/60 px-3 py-2 text-start text-[11px] leading-relaxed text-muted-foreground">
                <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#38BDF8]" aria-hidden="true" />
                <span>{t("strategies.vault.aiHint")}</span>
              </div>
              <button
                type="button"
                onClick={() => askAi(aiPrompt)}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-[#38BDF8]/40 bg-[#38BDF8]/10 px-3 py-1.5 text-xs font-medium text-[#38BDF8] transition-colors hover:border-[#38BDF8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                {t("strategies.vault.openInChat")}
              </button>
            </div>
          )}
        </section>
      </div>

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {t("strategies.vault.coverageNote")}
      </p>
    </div>
  );
}
