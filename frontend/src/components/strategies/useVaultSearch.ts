import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import type { VaultSearchResponse } from "@/lib/vault";

export const VAULT_PAGE_SIZE = 25;

export function useVaultSearch() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedId = searchParams.get("strategy");
  const initialQuery = searchParams.get("q") ?? "";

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
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    setOffset(0);
    setSearchParams((current) => {
      const currentQuery = current.get("q") ?? "";
      if (debouncedQuery === currentQuery) return current;
      const next = new URLSearchParams(current);
      if (debouncedQuery) next.set("q", debouncedQuery);
      else next.delete("q");
      return next;
    }, { replace: true });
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
          limit: VAULT_PAGE_SIZE,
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
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(patch)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    }, { replace: true });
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

  const hasActiveFilters = Boolean(
    query.trim() || language || status || reasonCode || indicator || author,
  );

  return {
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
    retry: () => setSearchNonce((value) => value + 1),
    clearFilters,
    applyStatus,
    hasActiveFilters,
    selectStrategy,
    clearSelection,
  };
}
