import { useCallback, useEffect, useRef, useState } from "react";

interface VaultResourceOptions {
  auto?: boolean;
  errorMessage: string;
}

export function useVaultResource<T>(
  key: string,
  fetcher: (key: string, signal: AbortSignal) => Promise<T>,
  { auto = false, errorMessage }: VaultResourceOptions,
) {
  const [cache, setCache] = useState<Record<string, T>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const errorMessageRef = useRef(errorMessage);
  errorMessageRef.current = errorMessage;

  useEffect(() => {
    setError(null);
  }, [key]);

  useEffect(() => {
    if (!auto || cache[key] !== undefined) return;
    let active = true;
    const controller = new AbortController();
    setError(null);
    fetcherRef.current(key, controller.signal)
      .then((response) => {
        if (!active) return;
        setCache((current) => ({ ...current, [key]: response }));
      })
      .catch((cause) => {
        if (!active || controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : errorMessageRef.current);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [auto, cache, key]);

  const run = useCallback(async () => {
    if (busy) return null;
    setBusy(true);
    setError(null);
    const controller = new AbortController();
    try {
      const response = await fetcherRef.current(key, controller.signal);
      setCache((current) => ({ ...current, [key]: response }));
      return response;
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : errorMessageRef.current);
      }
      return null;
    } finally {
      setBusy(false);
    }
  }, [busy, key]);

  return { data: cache[key], busy, error, run };
}
