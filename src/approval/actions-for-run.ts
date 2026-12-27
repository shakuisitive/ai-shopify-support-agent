import type { AgentResult } from "../agent/result";
import { buildSendReply, serialisePayload, type ActionPayload } from "../store/actions";
import type { NewAction } from "./actions";

/**
 * The Actions a Run stores, in execution order. An Escalate Run has none: its Draft stays on the Run
 * as a suggestion. An Auto or Approval Run keeps the payloads the agent built, a change before its
 * reply; a reply-only one gets a `send_reply` built from its Draft, with an id from `newActionId`.
 * A Run with no Draft gets none (the caller treats it as a failed Draft). Each payload is stored
 * as the exact `serialisePayload` text, so what runs is what was approved.
 */
export function actionsForRun(result: AgentResult, ids: { ticketId: string; newActionId: () => string }): NewAction[] {
  if (result.route === "escalate" || result.draft === null) return [];
  const payloads: ActionPayload[] =
    result.actions.length > 0
      ? result.actions
      : [buildSendReply({ actionId: ids.newActionId(), ticketId: ids.ticketId, text: result.draft.reply })];
  return payloads.map((payload, i) => ({
    id: payload.actionId,
    ticketId: payload.ticketId,
    kind: payload.kind,
    seq: i + 1,
    payload: serialisePayload(payload),
  }));
}
