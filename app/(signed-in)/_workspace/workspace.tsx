import { cn } from "cn";
import Link from "next/link";
import type { ReactNode } from "react";
import { loadEnv } from "../../../src/config/env";
import { appDb } from "../../../src/db/app-db";
import { devToolsRefusal } from "../../../src/inbox/dev-tools";
import { listTickets, QUEUES, queueCounts, type Queue } from "../../../src/inbox/queries";
import { signOutAction } from "../actions";
import { currentInboxStatus } from "./current-inbox-status";
import { InboxStatusLink } from "./inbox-status-link";
import { QUEUE_LABEL, queueHref, type RouteFilter } from "./queues";
import { TicketList } from "./ticket-list";

const COUNT_TONE: Record<Queue, string> = {
  awaiting_approval: "bg-amber-400 text-slate-900",
  needs_operator: "bg-rose-500 text-white",
  answered: "bg-white/10 text-white/70",
  all: "bg-white/10 text-white/70",
};

/** The report pages linked below the queues, in the order they're shown. */
const REPORTS = [
  { key: "dashboard", label: "Dashboard", href: "/dashboard" },
  { key: "daily_report", label: "Daily report", href: "/reports/daily" },
] as const;
export type ReportPage = (typeof REPORTS)[number]["key"];

/**
 * The signed-in workspace: the dark sidebar of queues with counts and the report links, the Ticket
 * list column for the active queue filtered by `route` (left out when `queue` is null), and the page
 * itself on the right. Rendered by each page rather than the layout, so the counts and the list are
 * read fresh on every navigation.
 */
export async function Workspace({
  operatorName,
  queue,
  report = null,
  route = "all",
  selectedTicketId = null,
  now,
  children,
}: {
  operatorName: string;
  queue: Queue | null;
  /** The report page being shown, marked as current in the sidebar. */
  report?: ReportPage | null;
  /** The Route filter over the list; every route by default. */
  route?: RouteFilter;
  selectedTicketId?: string | null;
  now: Date;
  children: ReactNode;
}) {
  const db = appDb();
  const env = loadEnv();
  const [counts, tickets, status] = await Promise.all([
    queueCounts({ db }),
    queue === null ? Promise.resolve([]) : listTickets({ db, queue, routeFilter: route }),
    currentInboxStatus(),
  ]);
  const simulateAvailable = devToolsRefusal(env, { needsLocalAdapter: true }) === null;

  return (
    <div className="flex h-full overflow-hidden bg-white text-slate-900 print:block print:h-auto print:overflow-visible">
      <aside className="flex w-52 shrink-0 flex-col bg-slate-900 text-slate-300 print:hidden">
        <Link href="/" className="flex h-14 items-center gap-2 px-4 font-semibold text-white">
          <span className="flex size-7 items-center justify-center rounded-md bg-indigo-500 text-sm">S</span>
          Support inbox
        </Link>
        <nav aria-label="Queues" className="mt-2 space-y-0.5 px-2 text-sm">
          {QUEUES.map((q) => (
            <Link
              key={q}
              href={queueHref(q)}
              aria-current={q === queue ? "page" : undefined}
              className={cn(
                "flex items-center justify-between rounded-md px-3 py-2",
                q === queue ? "bg-white/10 text-white" : "hover:bg-white/5 hover:text-white",
              )}
            >
              {QUEUE_LABEL[q]}
              <span className={cn("rounded-full px-2 text-xs font-semibold tabular-nums", COUNT_TONE[q])}>
                {counts[q]}
              </span>
            </Link>
          ))}
        </nav>
        <nav aria-label="Reports" className="mt-4 space-y-0.5 border-t border-white/10 px-2 pt-4 text-sm">
          {REPORTS.map((r) => (
            <Link
              key={r.key}
              href={r.href}
              aria-current={r.key === report ? "page" : undefined}
              className={cn(
                "flex items-center rounded-md px-3 py-2",
                r.key === report ? "bg-white/10 text-white" : "hover:bg-white/5 hover:text-white",
              )}
            >
              {r.label}
            </Link>
          ))}
        </nav>
        {simulateAvailable ? (
          <Link
            href="/dev/simulate"
            className="mx-2 mt-4 block rounded-md px-3 py-1.5 text-xs text-slate-400 hover:bg-white/10 hover:text-white"
          >
            Simulate an email
          </Link>
        ) : null}
        <div className="mt-auto space-y-3 border-t border-white/10 p-4 text-xs">
          <InboxStatusLink status={status} />
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-white" title={operatorName}>
              {operatorName}
            </span>
            <form action={signOutAction}>
              <button type="submit" className="shrink-0 cursor-pointer text-slate-400 hover:text-white">
                Sign out
              </button>
            </form>
          </div>
        </div>
      </aside>
      {queue === null ? null : (
        <TicketList queue={queue} route={route} tickets={tickets} selectedTicketId={selectedTicketId} now={now} />
      )}
      <main className="scroll-pane relative flex min-w-0 flex-1 flex-col overflow-y-auto print:block print:overflow-visible">{children}</main>
    </div>
  );
}
