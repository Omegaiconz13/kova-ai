import { fetchWithTimeout } from "@/lib/api";
import { authHeaders } from "@/lib/apiAuth";

/**
 * Fetch JSON with a deadline covering both the response headers and the body
 * read. The caller's signal (if any) still cancels the request.
 */
export async function fetchJsonWithTimeout<T>(
  input: string,
  init: RequestInit = {},
  timeoutMs = 12_000,
): Promise<T> {
  return fetchWithTimeout(
    input,
    {
      ...init,
      headers: { ...authHeaders(), ...((init.headers as Record<string, string> | undefined) ?? {}) },
    },
    timeoutMs,
    async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return (await response.json()) as T;
    },
  );
}
