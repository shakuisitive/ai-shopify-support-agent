import type { ReactNode } from "react";
import { requireOperator } from "../../src/operators/require-operator";
import { AutoRefreshRoute } from "./_workspace/auto-refresh-route";
import { currentInboxStatus } from "./_workspace/current-inbox-status";
import { DisconnectedBanner } from "./_workspace/disconnected-banner";

/**
 * Refuses signed-out visitors, shows the disconnected-Inbox banner above every signed-in page, and
 * refreshes the page's server data while the tab is visible.
 * Each page draws the workspace itself. A layout isn't re-rendered on client-side navigation, so the
 * banner follows a disconnect on the next full load, server action or auto-refresh.
 */
export default async function SignedInLayout({ children }: { children: ReactNode }) {
  await requireOperator();
  const status = await currentInboxStatus();
  return (
    <div className="flex h-screen flex-col print:block print:h-auto">
      <AutoRefreshRoute />
      {status.kind === "disconnected" ? <DisconnectedBanner neverConnected={status.address === null} /> : null}
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}
