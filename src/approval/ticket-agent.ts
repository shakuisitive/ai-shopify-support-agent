import { randomUUIDv7 } from "node:crypto";
import type { LanguageModel } from "ai";
import type { AgentResult } from "../agent/result";
import { runAgent, type AgentDeps } from "../agent/run-agent";
import type { TicketInput } from "../agent/ticket-input";
import type { AgentRunOptions } from "./process-ticket";

/**
 * `runAgent` bound for `processTicket`: the given Store and model, the store clock and timezone,
 * `performance.now` to time model calls, UUIDv7 Action ids, and a holding reply drafted on Escalate.
 * With model calls not allowed (the spend cap is reached) the Run Escalates without calling the model.
 * Each Run reads the clock once, as it starts.
 */
export function ticketAgent(deps: {
  store: AgentDeps["store"];
  model: LanguageModel;
  timeZone: string;
  now: () => Date;
}): (ticket: TicketInput, options: AgentRunOptions) => Promise<AgentResult> {
  return (ticket, options) =>
    runAgent(ticket, {
      store: deps.store,
      model: deps.model,
      now: deps.now(),
      timeZone: deps.timeZone,
      monotonicMs: () => performance.now(),
      newActionId: () => randomUUIDv7(),
      draftOnEscalate: true,
      modelCallsAllowed: options.modelCallsAllowed,
    });
}
