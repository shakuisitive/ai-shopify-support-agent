import { cn } from "cn";
import Link from "next/link";
import { ROUTES } from "../../../src/agent/result";
import type { TicketStatus } from "../../../src/db/schema";
import type { Queue, TicketListRow } from "../../../src/inbox/queries";
import { formatStoreShortTime } from "../format-time";
import { EMPTY_QUEUE_TEXT, ticketHref } from "./queues";
import { ReasonChips } from "./reason-chips";
import { ROUTE_STYLE, RoutePill } from "./route-pill";
import { WaitTime } from "./wait-time";

const SHOWS_LAST_TIME: readonly TicketStatus[] = ["answered", "executing", "closed"];

/** The Ticket list column: Route chips on top, then the queue's Tickets, longest-waiting first. */
export function TicketList({
  queue,
  tickets,
  selectedTicketId,
  now,
}: {
  queue: Queue;
  tickets: TicketListRow[];
  selectedTicketId: string | null;
  now: Date;
}) {
  return (
    <section aria-label="Tickets" className="flex w-80 shrink-0 flex-col border-r border-slate-200 bg-slate-50">
      <div className="flex h-14 shrink-0 items-center gap-1 border-b border-slate-200 px-3" role="group" aria-label="Route">
        <span className="rounded-full bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white" aria-current="true">
          Every route
        </span>
        {/* Only Every route works until agent runs give Tickets a Route. */}
        {ROUTES.map((route) => (
          <span
            key={route}
            aria-disabled="true"
            title="Arrives with agent runs"
            className="cursor-not-allowed rounded-full px-2.5 py-1 text-xs font-medium text-slate-400"
          >
            {ROUTE_STYLE[route].label}
          </span>
        ))}
      </div>
      <ul className="scroll-pane flex-1 overflow-y-auto">
        {tickets.map((ticket) => {
          const selected = ticket.id === selectedTicketId;
          // Once the store has answered, is sending, or the Ticket is closed, the row shows the last time instead of a wait.
          const waitingSince = SHOWS_LAST_TIME.includes(ticket.status) ? null : ticket.waitingSince;
          return (
            <li key={ticket.id}>
              <Link
                href={ticketHref(ticket.id, queue)}
                aria-current={selected ? "page" : undefined}
                className={cn(
                  "block border-b border-l-4 border-b-slate-200 border-l-transparent px-4 py-3 hover:bg-white",
                  selected && "border-l-indigo-600 bg-white",
                )}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-sm font-semibold">{ticket.customerName ?? ticket.customerEmail}</span>
                  {waitingSince ? (
                    <WaitTime since={waitingSince} now={now} className="shrink-0 text-xs" />
                  ) : (
                    <span className="shrink-0 text-xs text-slate-500 tabular-nums">
                      {formatStoreShortTime(ticket.lastMessageAt, now)}
                    </span>
                  )}
                </div>
                <div className="truncate text-sm text-slate-700">{ticket.subject}</div>
                {/* The Route slot is kept even while empty, so rows don't change height once Runs fill it. */}
                <div className="mt-1.5 flex min-h-5 flex-wrap items-center gap-1.5">
                  <span data-slot="route" className="contents">
                    {ticket.route ? <RoutePill route={ticket.route} /> : null}
                  </span>
                  <ReasonChips codes={ticket.reasonCodes} />
                </div>
              </Link>
            </li>
          );
        })}
        {tickets.length === 0 ? <li className="p-8 text-center text-sm text-slate-400">{EMPTY_QUEUE_TEXT[queue]}</li> : null}
      </ul>
    </section>
  );
}
