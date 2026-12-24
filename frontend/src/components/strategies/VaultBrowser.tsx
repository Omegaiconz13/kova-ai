import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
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
import { api } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import {
  vaultDescriptionPreview,
  vaultLanguageLabel,
  vaultReasonLabel,
  vaultStatusKey,
  VAULT_STATUSES,
  type VaultCoverage,
  type VaultSearchResponse,
  type VaultStrategySummary,
} from "@/lib/vault";
import { VaultStatusBadge } from "./vaultUi";
import { VaultStrategyDetail } from "./VaultStrategyDetail";

const PAGE_SIZE = 25;

const STATUS_DOT: Record<string, string> = {
  translated: "bg-positive",
  unsupported: "bg-warning",
  not_portable: "bg-muted-foreground/60",
  unknown: "bg-border",
};

const STATUS_BAR: Record<string, string> = {
  translated: "bg-positive",
  unsupported: "bg-warning",
  not_portable: "bg-muted-foreground/50",
  unknown: "bg-border",
};

interface FilterOption {
  value: string;
  label: string;
}

export function VaultBrowser() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const searchParamsRef = useRef(searchParams);
  searchParamsRef.current = searchParams;

  const selectedId = searchParams.get("strategy");
  const initialQuery = searchParams.get("q") ?? "";

  const [coverage, setCoverage] = useState<VaultCoverage | null>(null);
  const [coverageFetchedAt, setCoverageFetchedAt] = useState<number | null>(null);
  const [coverageLoading, setCoverageLoading] = useState(true);
  const [coverageError, setCoverageError] = useState<string | null>(null);
  const [coverageNonce, setCoverageNonce] = useState(0);

  const [query, setQuery] = useState(initialQuery);
  const [debouncedQuery, setDebouncedQuery] = useState(initialQuery.trim());
  const [language, setLanguage] = useState("");
  const [status, setStatus] = useState("");
  const [reasonCode, setReasonCode] = useState("");
  const [indicator, setIndicator] = useState("");
  const [author, setAuthor] = useState("");
  const [offset, setOffset] = useState(0);

  const [result, setResult] = useState<VaultSearchResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchNonce, setSearchNonce] = useState(0);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setCoverageLoading(true);
    setCoverageError(null);
    api
      .getVaultCoverage(controller.signal)
      .then((response) => {
        if (!active) return;
        setCoverage(response);
        setCoverageFetchedAt(Date.now());
      })
      .catch((cause) => {
        if (!active || controller.signal.aborted) return;
        setCoverageError(cause instanceof Error ? cause.message : t("strategies.vault.loadError"));
      })
      .finally(() => {
        if (active) setCoverageLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [coverageNonce, t]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    setOffset(0);
    const current = searchParamsRef.current;
    const currentQuery = current.get("q") ?? "";
    if (debouncedQuery === currentQuery) return;
    const next = new URLSearchParams(current);
    if (debouncedQuery) next.set("q", debouncedQuery);
    else next.delete("q");
    setSearchParams(next, { replace: true });
  }, [debouncedQuery, setSearchParams]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    api
      .searchVault(
        {
          q: debouncedQuery || undefined,
          language: language || undefined,
          status: status || undefined,
          reason_code: reasonCode || undefined,
          indicator: indicator || undefined,
          author: author || undefined,
          limit: PAGE_SIZE,
          offset,
        },
        controller.signal,
      )
      .then((response) => {
        if (!active) return;
        setResult(response);
      })
      .catch((cause) => {
        if (!active || controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : t("strategies.vault.loadError"));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [author, debouncedQuery, indicator, language, offset, reasonCode, searchNonce, status, t]);

  function updateParams(patch: Record<string, string | null>) {
    const next = new URLSearchParams(searchParamsRef.current);
    for (const [key, value] of Object.entries(patch)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setSearchParams(next, { replace: true });
  }

  function selectStrategy(id: string) {
    updateParams({ strategy: id });
  }

  function clearSelection() {
    updateParams({ strategy: null });
  }

  function clearFilters() {
    setQuery("");
    setDebouncedQuery("");
    setLanguage("");
    setStatus("");
    setReasonCode("");
    setIndicator("");
    setAuthor("");
    setOffset(0);
    updateParams({ q: null });
  }

  function applyStatus(nextStatus: string) {
    setStatus(nextStatus);
    if (nextStatus === "translated") setReasonCode("");
    setOffset(0);
  }

  function askAi(prompt: string) {
    navigate("/app", { state: { strategyDraft: prompt, strategyAttachments: [] } });
  }

  const hasActiveFilters = Boolean(
    query.trim() || language || status || reasonCode || indicator || author,
  );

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
  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const pages = result ? Math.max(1, Math.ceil(result.total / PAGE_SIZE)) : 1;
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
                  onClick={() => setCoverageNonce((value) => value + 1)}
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
                        className={STATUS_BAR[code] ?? STATUS_BAR.unknown}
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
                          className={cn("h-1.5 w-1.5 rounded-full", STATUS_DOT[code] ?? STATUS_DOT.unknown)}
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
                  onClick={() => setSearchNonce((value) => value + 1)}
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

          {result && result.total > PAGE_SIZE ? (
            <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
              <button
                type="button"
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                disabled={offset === 0 || loading}
                className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 transition-colors hover:border-[#38BDF8]/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
              >
                <ChevronLeft className="h-3 w-3" aria-hidden="true" />
                {t("strategies.vault.prevPage")}
              </button>
              <span>{t("strategies.vault.pageOf", { page, pages })}</span>
              <button
                type="button"
                onClick={() => setOffset(offset + PAGE_SIZE)}
                disabled={offset + PAGE_SIZE >= result.total || loading}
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

function FilterSelect({
  label,
  allLabel,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  allLabel: string;
  value: string;
  options: FilterOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label className="block min-w-0">
      <span className="block text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        className="mt-1 w-full truncate rounded-md border border-border bg-background px-2.5 py-1.5 text-xs focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
      >
        <option value="">{allLabel}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function VaultRow({
  item,
  selected,
  onSelect,
}: {
  item: VaultStrategySummary;
  selected: boolean;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  const preview = vaultDescriptionPreview(item.description);

  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        className={cn(
          "w-full rounded-xl border px-3 py-2.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
          selected
            ? "border-[#38BDF8]/50 bg-[#38BDF8]/[0.07]"
            : "border-transparent hover:border-border hover:bg-muted/30",
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <span className="line-clamp-2 text-[13px] font-medium leading-snug">{item.name}</span>
          <VaultStatusBadge status={item.status} className="shrink-0" />
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
          <span>{item.author || "—"}</span>
          <span aria-hidden="true">·</span>
          <span>{vaultLanguageLabel(item.language)}</span>
          {item.source_lines ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{t("strategies.vault.lines", { count: item.source_lines })}</span>
            </>
          ) : null}
        </div>
        {preview ? (
          <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground/90">
            {preview}
          </p>
        ) : null}
        {item.status !== "translated" && item.reason ? (
          <p className="mt-1.5 line-clamp-1 text-[11px] text-warning/90">{item.reason}</p>
        ) : null}
        {item.indicators?.length ? (
          <div className="mt-2 flex flex-wrap gap-1">
            {item.indicators.slice(0, 4).map((tag) => (
              <span
                key={tag}
                className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
              >
                {tag}
              </span>
            ))}
          </div>
        ) : null}
      </button>
    </li>
  );
}
