import { useCallback, useEffect, useRef, useState } from "react";

export type LiveStatus = "loading" | "live" | "partial" | "stale" | "unavailable";

export type LiveResource<T> = {
  status: LiveStatus;
  data: T | null;
  error: string | null;
  updatedAt: number | null;
  retry: () => void;
};

type Options<T> = {
  timeoutMs?: number;
  refreshMs?: number;
  enabled?: boolean;
  isPartial?: (data: T) => boolean;
  getUpdatedAt?: (data: T) => number | null;
};

/**
 * Small read-only resource state machine for the landing page.
 * Keeps the last good payload in memory, pauses refresh while hidden, and
 * never invents a value when the backend is unavailable.
 */
export function useLiveResource<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  options: Options<T> = {},
): LiveResource<T> {
  const {
    timeoutMs = 8000,
    refreshMs = 60000,
    enabled = true,
    isPartial,
    getUpdatedAt,
  } = options;

  const [status, setStatus] = useState<LiveStatus>("loading");
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [nonce, setNonce] = useState(0);

  const lastGood = useRef<{ data: T; updatedAt: number } | null>(null);
  const requestId = useRef(0);
  const active = useRef<{ controller: AbortController; timeout: number } | null>(null);

  const retry = useCallback(() => setNonce((value) => value + 1), []);

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;

    const run = async () => {
      active.current?.controller.abort();
      if (active.current) window.clearTimeout(active.current.timeout);

      const id = ++requestId.current;
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
      active.current = { controller, timeout };

      try {
        const result = await fetcher(controller.signal);
        if (cancelled || id !== requestId.current) return;
        window.clearTimeout(timeout);
        const timestamp = getUpdatedAt?.(result) ?? Date.now();
        lastGood.current = { data: result, updatedAt: timestamp };
        setData(result);
        setUpdatedAt(timestamp);
        setError(null);
        setStatus(isPartial?.(result) ? "partial" : "live");
      } catch (caught) {
        if (cancelled || id !== requestId.current) return;
        window.clearTimeout(timeout);
        const message = caught instanceof Error ? caught.message : "Request failed";
        if (lastGood.current) {
          setData(lastGood.current.data);
          setUpdatedAt(lastGood.current.updatedAt);
          setError(message);
          setStatus("stale");
        } else {
          setError(message);
          setStatus("unavailable");
        }
      }
    };

    void run();

    const interval = refreshMs > 0
      ? window.setInterval(() => {
          if (document.visibilityState === "visible") void run();
        }, refreshMs)
      : undefined;

    const onVisibility = () => {
      if (document.visibilityState === "visible") void run();
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      active.current?.controller.abort();
      if (active.current) window.clearTimeout(active.current.timeout);
      if (interval) window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, fetcher, getUpdatedAt, isPartial, nonce, refreshMs, timeoutMs]);

  return { status, data, error, updatedAt, retry };
}
