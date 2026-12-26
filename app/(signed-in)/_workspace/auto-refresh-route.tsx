"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { startAutoRefresh } from "./auto-refresh";

/** How often a visible signed-in page fetches its server data again. */
const REFRESH_INTERVAL_MS = 10_000;

/**
 * Re-renders the current page's Server Components about every 10 seconds while the tab is visible,
 * so new Tickets and Messages appear without a reload. `router.refresh()` merges the new payload
 * without losing client state (an expanded bubble, typed form fields) or the scroll position.
 */
export function AutoRefreshRoute() {
  const router = useRouter();
  useEffect(
    () => startAutoRefresh({ page: document, refresh: () => router.refresh(), intervalMs: REFRESH_INTERVAL_MS }),
    [router],
  );
  return null;
}
