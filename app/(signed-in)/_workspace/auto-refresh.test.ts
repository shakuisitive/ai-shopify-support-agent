import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startAutoRefresh, type VisibilitySource } from "./auto-refresh";

class FakePage implements VisibilitySource {
  visibilityState: DocumentVisibilityState = "visible";
  private listeners = new Set<() => void>();

  addEventListener(_type: "visibilitychange", listener: () => void) {
    this.listeners.add(listener);
  }

  removeEventListener(_type: "visibilitychange", listener: () => void) {
    this.listeners.delete(listener);
  }

  set(state: DocumentVisibilityState) {
    this.visibilityState = state;
    for (const listener of this.listeners) listener();
  }
}

let page: FakePage;
let refresh: ReturnType<typeof vi.fn<() => void>>;

beforeEach(() => {
  vi.useFakeTimers();
  page = new FakePage();
  refresh = vi.fn<() => void>();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("auto-refresh", () => {
  it("refreshes every interval while the tab is visible", () => {
    startAutoRefresh({ page, refresh, intervalMs: 10_000 });

    vi.advanceTimersByTime(9_999);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(20_000);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it("doesn't refresh while the tab is hidden", () => {
    startAutoRefresh({ page, refresh, intervalMs: 10_000 });

    page.set("hidden");
    vi.advanceTimersByTime(60_000);

    expect(refresh).not.toHaveBeenCalled();
  });

  it("doesn't start counting when it starts in a hidden tab", () => {
    page.visibilityState = "hidden";
    startAutoRefresh({ page, refresh, intervalMs: 10_000 });

    vi.advanceTimersByTime(60_000);

    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes at once when the tab is shown again, then every interval", () => {
    startAutoRefresh({ page, refresh, intervalMs: 10_000 });
    page.set("hidden");
    vi.advanceTimersByTime(60_000);

    page.set("visible");
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("stops refreshing and listening once stopped", () => {
    const stop = startAutoRefresh({ page, refresh, intervalMs: 10_000 });

    stop();
    page.set("hidden");
    page.set("visible");
    vi.advanceTimersByTime(60_000);

    expect(refresh).not.toHaveBeenCalled();
  });
});
