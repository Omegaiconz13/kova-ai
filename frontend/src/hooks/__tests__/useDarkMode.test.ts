import { act, renderHook } from "@testing-library/react";
import { useDarkMode } from "../useDarkMode";

function mockMatchMedia(matches: boolean) {
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const mediaQuery = {
    matches,
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn((_type: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.add(listener);
    }),
    removeEventListener: vi.fn((_type: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.delete(listener);
    }),
    dispatchEvent: vi.fn(),
  } as unknown as MediaQueryList;

  vi.spyOn(window, "matchMedia").mockReturnValue(mediaQuery);
  return {
    emit(nextMatches: boolean) {
      listeners.forEach((listener) => listener({ matches: nextMatches } as MediaQueryListEvent));
    },
  };
}

describe("useDarkMode", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.classList.remove("dark");
    document.documentElement.style.colorScheme = "";
    mockMatchMedia(false);
  });

  it("defaults to dark when no preference is stored", () => {
    const { result } = renderHook(() => useDarkMode());

    expect(result.current.dark).toBe(true);
    expect(localStorage.getItem("qa-theme")).toBeNull();
  });

  it("stays dark when the system asks for light", () => {
    mockMatchMedia(false);

    const { result } = renderHook(() => useDarkMode());

    expect(result.current.dark).toBe(true);
    expect(localStorage.getItem("qa-theme")).toBeNull();
  });

  it("uses a stored preference over the default", () => {
    localStorage.setItem("qa-theme", "light");

    const { result } = renderHook(() => useDarkMode());

    expect(result.current.dark).toBe(false);
  });

  it("persists a preference only when toggled", () => {
    const { result } = renderHook(() => useDarkMode());
    expect(localStorage.getItem("qa-theme")).toBeNull();

    act(() => result.current.toggle());
    expect(localStorage.getItem("qa-theme")).toBe("light");

    act(() => result.current.toggle());
    expect(localStorage.getItem("qa-theme")).toBe("dark");
  });

  it("keeps the root class and color scheme in sync", () => {
    const { result } = renderHook(() => useDarkMode());
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("dark");

    act(() => result.current.toggle());
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe("light");
  });

  it("re-reads the stored preference after a cross-tab storage event", () => {
    const { result } = renderHook(() => useDarkMode());
    localStorage.setItem("qa-theme", "dark");

    act(() => window.dispatchEvent(new StorageEvent("storage", { key: "qa-theme" })));

    expect(result.current.dark).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("dark");
  });

  it("keeps every hook instance in sync within the same tab", () => {
    const first = renderHook(() => useDarkMode());
    const second = renderHook(() => useDarkMode());

    act(() => first.result.current.toggle());

    expect(second.result.current.dark).toBe(false);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("keeps an unpersisted toggle when another subscriber mounts", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Blocked", "SecurityError");
    });
    const first = renderHook(() => useDarkMode());
    act(() => first.result.current.toggle());
    expect(first.result.current.dark).toBe(false);

    const second = renderHook(() => useDarkMode());

    expect(second.result.current.dark).toBe(false);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    setItem.mockRestore();
  });

  it("returns to the dark default when the stored preference is removed", () => {
    localStorage.setItem("qa-theme", "light");
    const system = mockMatchMedia(false);
    const { result } = renderHook(() => useDarkMode());
    localStorage.removeItem("qa-theme");

    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "qa-theme" }));
      system.emit(true);
    });

    expect(result.current.dark).toBe(true);
    expect(localStorage.getItem("qa-theme")).toBeNull();
  });
});
