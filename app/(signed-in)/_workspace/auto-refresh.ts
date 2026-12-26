/** The part of `document` auto-refresh reads: whether the tab is visible, and when that changes. */
export interface VisibilitySource {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

/**
 * Calls `refresh` every `intervalMs` while the tab is visible. Hiding the tab pauses it; showing it
 * again refreshes at once and starts counting afresh. Returns a function that stops it.
 */
export function startAutoRefresh(input: { page: VisibilitySource; refresh: () => void; intervalMs: number }): () => void {
  const { page, refresh, intervalMs } = input;
  let timer: ReturnType<typeof setInterval> | null = null;

  const pause = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  const resume = () => {
    pause();
    timer = setInterval(refresh, intervalMs);
  };
  const onVisibilityChange = () => {
    if (page.visibilityState === "visible") {
      refresh();
      resume();
    } else {
      pause();
    }
  };

  if (page.visibilityState === "visible") resume();
  page.addEventListener("visibilitychange", onVisibilityChange);

  return () => {
    pause();
    page.removeEventListener("visibilitychange", onVisibilityChange);
  };
}
