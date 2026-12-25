import { cn } from "cn";
import Link from "next/link";
import type { InboxStatus } from "../../../src/inbox/inbox-status";

/** The sidebar footer's Inbox state: green and the address, red and Disconnected, or the local test inbox. */
export function InboxStatusLink({ status }: { status: InboxStatus }) {
  const label = status.kind === "local" ? "Local test inbox" : status.kind === "connected" ? status.address : "Disconnected";
  return (
    <Link
      href="/settings/inbox"
      title="Inbox settings"
      className="flex items-center gap-2 rounded-md text-slate-300 hover:text-white"
    >
      <span
        aria-hidden
        className={cn(
          "size-2 shrink-0 rounded-full",
          status.kind === "connected" ? "bg-emerald-400" : status.kind === "disconnected" ? "bg-rose-500" : "bg-slate-500",
        )}
      />
      <span className="truncate">{label}</span>
    </Link>
  );
}
