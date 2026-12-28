import { ROUTES, type Route } from "../../../src/agent/result";
import { QUEUES, type Queue } from "../../../src/inbox/queries";
import type { ListNeighbours } from "../../../src/approval/keyboard-keys";

export const QUEUE_LABEL: Record<Queue, string> = {
  awaiting_approval: "Awaiting approval",
  needs_operator: "Needs you",
  answered: "Answered",
  all: "All tickets",
};

/** The Route filter over the Ticket list: every route, or one Route of the Tickets' latest Runs. */
export type RouteFilter = "all" | Route;
export const ROUTE_FILTERS: readonly RouteFilter[] = ["all", ...ROUTES];

export const ROUTE_LABEL: Record<RouteFilter, string> = {
  all: "Every route",
  auto: "Auto",
  approval: "Approval",
  escalate: "Escalate",
};

/** What an empty queue says. */
export const EMPTY_QUEUE_TEXT: Record<Queue, string> = {
  awaiting_approval: "Nothing is waiting for approval",
  needs_operator: "Nothing needs you right now",
  answered: "No answered Tickets yet",
  all: "No Tickets yet",
};

/** What the list says when nothing is in it: the queue's own text, or that no Ticket here took the picked Route. */
export function emptyListText(queue: Queue, route: RouteFilter): string {
  return route === "all" ? EMPTY_QUEUE_TEXT[queue] : `No ${ROUTE_LABEL[route]} Tickets here`;
}

/** The queue named in the `queue` search param, or the fallback when it's missing or unknown. */
export function queueFromParam(value: string | string[] | undefined, fallback: Queue): Queue {
  return QUEUES.find((queue) => queue === value) ?? fallback;
}

/** The Route filter named in the `route` search param; every route when it's missing or unknown. */
export function routeFilterFromParam(value: string | string[] | undefined): RouteFilter {
  return ROUTE_FILTERS.find((route) => route === value) ?? "all";
}

/**
 * The list of `queue` filtered by `route`, on the home page or with `ticketId` open. Every route
 * leaves the `route` param out.
 */
export function listHref(input: { queue: Queue; route: RouteFilter; ticketId?: string | null }): string {
  const params = new URLSearchParams({ queue: input.queue });
  if (input.route !== "all") params.set("route", input.route);
  return `${input.ticketId ? `/tickets/${input.ticketId}` : "/"}?${params.toString()}`;
}

/** A queue from the sidebar, with every route shown. */
export function queueHref(queue: Queue): string {
  return listHref({ queue, route: "all" });
}

export function ticketHref(ticketId: string, queue: Queue, route: RouteFilter = "all"): string {
  return listHref({ queue, route, ticketId });
}

/**
 * The links J and K follow: the Tickets either side of the open one in the list as shown (its order
 * and Route filter), or the first Ticket when none of the list is open. Null past either end.
 */
export function listNeighbours(input: {
  ticketIds: readonly string[];
  selectedTicketId: string | null;
  queue: Queue;
  route: RouteFilter;
}): ListNeighbours {
  const { ticketIds, queue, route } = input;
  const at = input.selectedTicketId === null ? -1 : ticketIds.indexOf(input.selectedTicketId);
  const link = (index: number) => {
    const id = ticketIds[index];
    return id === undefined ? null : ticketHref(id, queue, route);
  };
  return { previous: at <= 0 ? null : link(at - 1), next: link(at + 1) };
}
