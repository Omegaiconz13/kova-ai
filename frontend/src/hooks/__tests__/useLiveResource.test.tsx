import { act, renderHook, waitFor } from "@testing-library/react";
import { useLiveResource } from "../useLiveResource";

describe("useLiveResource", () => {
  it("starts loading and resolves to live with data and timestamp", async () => {
    const fetcher = vi.fn().mockResolvedValue({ value: 1 });
    const { result } = renderHook(() =>
      useLiveResource(fetcher, { refreshMs: 0, getUpdatedAt: () => 1234 }),
    );

    expect(result.current.status).toBe("loading");
    expect(result.current.data).toBeNull();

    await waitFor(() => expect(result.current.status).toBe("live"));
    expect(result.current.data).toEqual({ value: 1 });
    expect(result.current.updatedAt).toBe(1234);
    expect(result.current.error).toBeNull();
  });

  it("reports partial when the payload is incomplete", async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: false });
    const { result } = renderHook(() =>
      useLiveResource(fetcher, { refreshMs: 0, isPartial: () => true }),
    );

    await waitFor(() => expect(result.current.status).toBe("partial"));
    expect(result.current.data).toEqual({ ok: false });
  });

  it("reports unavailable on first failure and recovers on retry", async () => {
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ value: 2 });
    const { result } = renderHook(() => useLiveResource(fetcher, { refreshMs: 0 }));

    await waitFor(() => expect(result.current.status).toBe("unavailable"));
    expect(result.current.data).toBeNull();
    expect(result.current.error).toBe("offline");

    act(() => result.current.retry());

    await waitFor(() => expect(result.current.status).toBe("live"));
    expect(result.current.data).toEqual({ value: 2 });
    expect(result.current.error).toBeNull();
  });

  it("keeps the last good payload and reports stale when a refresh fails", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({ value: 1 })
      .mockRejectedValueOnce(new Error("timeout"));
    const { result } = renderHook(() => useLiveResource(fetcher, { refreshMs: 0 }));

    await waitFor(() => expect(result.current.status).toBe("live"));
    expect(result.current.data).toEqual({ value: 1 });

    act(() => result.current.retry());

    await waitFor(() => expect(result.current.status).toBe("stale"));
    expect(result.current.data).toEqual({ value: 1 });
    expect(result.current.error).toBe("timeout");
  });

  it("aborts the in-flight request on unmount", async () => {
    let captured: AbortSignal | null = null;
    const fetcher = vi.fn((signal: AbortSignal) => {
      captured = signal;
      return new Promise<never>(() => {});
    });
    const { unmount } = renderHook(() => useLiveResource(fetcher, { refreshMs: 0 }));

    await waitFor(() => expect(captured).not.toBeNull());
    unmount();
    expect(captured?.aborted).toBe(true);
  });

  it("does not fetch when disabled", async () => {
    const fetcher = vi.fn().mockResolvedValue({ value: 1 });
    const { result } = renderHook(() =>
      useLiveResource(fetcher, { refreshMs: 0, enabled: false }),
    );

    expect(result.current.status).toBe("loading");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
