import { useCallback } from "react";
import {
  LANDING_SYMBOLS,
  fetchLandingQuotes,
  type LandingQuotesResponse,
} from "@/lib/landingApi";
import { useLiveResource } from "./useLiveResource";

const isPartial = (response: LandingQuotesResponse) =>
  !response.ok || Object.keys(response.errors).length > 0;

const getUpdatedAt = (response: LandingQuotesResponse) => {
  const latest = response.quotes.reduce(
    (max, quote) => Math.max(max, quote.updatedAt ?? (quote.updated_at ? quote.updated_at * 1000 : 0)),
    0,
  );
  return latest > 0 ? latest : Date.now();
};

export function useMarketQuotes() {
  const fetcher = useCallback(
    (signal: AbortSignal) => fetchLandingQuotes(LANDING_SYMBOLS, signal),
    [],
  );
  return useLiveResource<LandingQuotesResponse>(fetcher, {
    timeoutMs: 60000,
    refreshMs: 300000,
    isPartial,
    getUpdatedAt,
  });
}
