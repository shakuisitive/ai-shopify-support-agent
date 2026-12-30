import { cn } from "cn";
import Link from "next/link";
import type { InboxStatus } from "../../../src/inbox/inbox-status";

/** The dot colour and word for each Inbox state, shared by the sidebar footer and the settings page. */
export const INBOX_STATE_LOOK: Record<InboxStatus["kind"], { dot: string; word: string }> = {
  connected: { dot: "bg-emerald-500", word: "Connected" },
  disconnected: { dot: "bg-rose-500", word: "Disconnected" },
  local: { dot: "bg-slate-500", word: "Local test inbox" },
};

export function InboxStateDot({ status }: { status: Pick<InboxStatus, "kind"> }) {
  return <span aria-hidden className={cn("size-2 shrink-0 rounded-full", INBOX_STATE_LOOK[status.kind].dot)} />;
}

/** The sidebar footer's Inbox state: green and the address, red and Disconnected, or the local test inbox. */
export function InboxStatusLink({ status }: { status: InboxStatus }) {
  return (
    <Link
      href="/settings/inbox"
      title="Inbox settings"
      className="flex items-center gap-2 rounded-md text-slate-300 hover:text-white"
    >
      <InboxStateDot status={status} />
      <span className="truncate">{status.kind === "connected" ? status.address : INBOX_STATE_LOOK[status.kind].word}</span>
    </Link>
  );
}
