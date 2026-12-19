/** What an eval case runs against: its fake store, its TicketInput and its clock. */
import type { TicketInput } from "../agent/ticket-input";
import { DEFAULT_STORE_TIMEZONE } from "../config/env";
import { createFakeStore } from "../store/fake";
import { instantDaysAgo } from "../store/fake-dates";
import type { EvalCase } from "./eval-case";
import { demoStore, evalEmailForTag } from "./orders";

export interface EvalFixture {
  store: ReturnType<typeof createFakeStore>;
  ticket: TicketInput;
  now: Date;
  timeZone: string;
  /** Order id to order key, for the demo store and the case's extra orders. */
  orderKeys: Map<string, string>;
}

export function buildEvalFixture(c: EvalCase): EvalFixture {
  const now = new Date(c.now);
  const timeZone = DEFAULT_STORE_TIMEZONE;
  const unreachable = Object.fromEntries((c.storeFault?.unreachable ?? []).map((op) => [op, true]));
  const store = createFakeStore({ now, timeZone, extraOrders: c.extraOrders, unreachable });
  const ticket: TicketInput = {
    ticketId: c.id,
    senderEmail: "customer" in c.sender ? evalEmailForTag(c.sender.customer) : c.sender.address,
    messages: c.messages.map((m) => ({ ...m })),
    otherOpenTickets: c.otherOpenTickets.map((offset) => ({ createdAt: new Date(instantDaysAgo(now, timeZone, offset)) })),
  };
  return { store, ticket, now, timeZone, orderKeys: orderKeysFor(c) };
}

/** Order id to order key, for the demo store and the case's extra orders. */
export function orderKeysFor(c: EvalCase): Map<string, string> {
  return new Map([...demoStore.orders, ...c.extraOrders].map((o) => [o.id, o.key!]));
}
