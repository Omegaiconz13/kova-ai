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
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  const external = init.signal;
  const onAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener("abort", onAbort, { once: true });
  }
  try {
    const response = await fetch(input, {
      ...init,
      headers: { ...authHeaders(), ...((init.headers as Record<string, string> | undefined) ?? {}) },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as T;
  } catch (error) {
    if (controller.signal.aborted && !external?.aborted) {
      throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s.`);
    }
    throw error;
  } finally {
    globalThis.clearTimeout(timer);
    external?.removeEventListener("abort", onAbort);
  }
}
