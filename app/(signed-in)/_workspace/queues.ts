import { QUEUES, type Queue } from "../../../src/inbox/queries";

export const QUEUE_LABEL: Record<Queue, string> = {
  awaiting_approval: "Awaiting approval",
  needs_operator: "Needs you",
  answered: "Answered",
  all: "All tickets",
};

/** What an empty queue says. */
export const EMPTY_QUEUE_TEXT: Record<Queue, string> = {
  awaiting_approval: "Nothing is waiting for approval",
  needs_operator: "Nothing needs you right now",
  answered: "No answered Tickets yet",
  all: "No Tickets yet",
};

/** The queue named in the `queue` search param, or the fallback when it's missing or unknown. */
export function queueFromParam(value: string | string[] | undefined, fallback: Queue): Queue {
  return QUEUES.find((queue) => queue === value) ?? fallback;
}

export function queueHref(queue: Queue): string {
  return `/?queue=${queue}`;
}

export function ticketHref(ticketId: string, queue: Queue): string {
  return `/tickets/${ticketId}?queue=${queue}`;
}
