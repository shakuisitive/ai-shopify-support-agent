import type { ReactNode } from "react";
import { loadEnv } from "../../src/config/env";
import { appDb } from "../../src/db/app-db";
import { inboxStatus } from "../../src/inbox/inbox-status";
import { requireOperator } from "../../src/operators/require-operator";
import { DisconnectedBanner } from "./_workspace/disconnected-banner";

/**
 * Refuses signed-out visitors and shows the disconnected-Inbox banner above every signed-in page.
 * Each page draws the workspace itself. A layout isn't re-rendered on client-side navigation, so the
 * banner follows a disconnect on the next full load or server action.
 */
export default async function SignedInLayout({ children }: { children: ReactNode }) {
  await requireOperator();
  const status = await inboxStatus({ db: appDb(), settings: loadEnv() });
  return (
    <div className="flex h-screen flex-col">
      {status.kind === "disconnected" ? <DisconnectedBanner neverConnected={status.address === null} /> : null}
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}
