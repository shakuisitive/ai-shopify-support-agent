import { cn } from "cn";
import Link from "next/link";
import type { TicketStatus } from "../../../src/db/schema";
import type { Queue, TicketListRow } from "../../../src/inbox/queries";
import { formatStoreShortTime } from "../format-time";
import { ListKeys } from "./list-keys";
import { emptyListText, listHref, listNeighbours, ROUTE_FILTERS, ROUTE_LABEL, ticketHref, type RouteFilter } from "./queues";
import { ReasonChips } from "./reason-chips";
import { RoutePill } from "./route-pill";
import { WaitTime } from "./wait-time";

const SHOWS_LAST_TIME: readonly TicketStatus[] = ["answered", "executing", "closed"];

/** The Ticket list column: Route filter chips on top, then the queue's Tickets with the picked Route, longest-waiting first. */
export function TicketList({
  queue,
  route,
  tickets,
  selectedTicketId,
  now,
}: {
  queue: Queue;
  route: RouteFilter;
  tickets: TicketListRow[];
  selectedTicketId: string | null;
  now: Date;
}) {
  return (
    <section aria-label="Tickets" className="flex w-80 shrink-0 flex-col border-r border-slate-200 bg-slate-50">
      <nav className="flex h-14 shrink-0 items-center gap-1 border-b border-slate-200 px-3" aria-label="Route">
        {ROUTE_FILTERS.map((filter) => {
          const active = filter === route;
          return (
            <Link
              key={filter}
              href={listHref({ queue, route: filter, ticketId: selectedTicketId })}
              aria-current={active ? "true" : undefined}
              className={cn(
                "rounded-full px-2.5 py-1 text-xs font-medium",
                active ? "bg-indigo-600 text-white" : "text-slate-600 hover:bg-slate-200/70 hover:text-slate-900",
              )}
            >
              {ROUTE_LABEL[filter]}
            </Link>
          );
        })}
      </nav>
      <ul className="scroll-pane flex-1 overflow-y-auto">
        {tickets.map((ticket) => {
          const selected = ticket.id === selectedTicketId;
          // Once the store has answered, is sending, or the Ticket is closed, the row shows the last time instead of a wait.
          const waitingSince = SHOWS_LAST_TIME.includes(ticket.status) ? null : ticket.waitingSince;
          return (
            <li key={ticket.id}>
              <Link
                href={ticketHref(ticket.id, queue, route)}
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
        {tickets.length === 0 ? <li className="p-8 text-center text-sm text-slate-400">{emptyListText(queue, route)}</li> : null}
      </ul>
      <ListKeys {...listNeighbours({ ticketIds: tickets.map((t) => t.id), selectedTicketId, queue, route })} />
    </section>
  );
}
