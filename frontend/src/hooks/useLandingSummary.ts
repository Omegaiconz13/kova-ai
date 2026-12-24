import { useCallback } from "react";
import { fetchLandingSummary, type LandingSummary } from "@/lib/landingApi";
import { useLiveResource } from "./useLiveResource";

const isPartial = (summary: LandingSummary) => summary.degraded.length > 0;

const getUpdatedAt = (summary: LandingSummary) => {
  const parsed = Date.parse(summary.generated_at);
  return Number.isFinite(parsed) ? parsed : Date.now();
};

export function useLandingSummary() {
  const fetcher = useCallback((signal: AbortSignal) => fetchLandingSummary(signal), []);
  return useLiveResource<LandingSummary>(fetcher, {
    timeoutMs: 20000,
    refreshMs: 60000,
    isPartial,
    getUpdatedAt,
  });
}
