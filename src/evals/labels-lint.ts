/**
 * Checks an eval case's labels against the routing rules: the real order lookup and the real `route()`
 * run on the labeled classification, the case's store and its `now`. No model is called.
 */
import { agentConfig } from "../agent/config";
import type { Route } from "../agent/result";
import { route, type PlannedAction, type ReadOnlyIntent } from "../agent/route";
import { capHistory, readTicketFacts } from "../agent/ticket-input";
import { verifyOrder } from "../agent/verify";
import { getStorePolicy, policyConfig } from "../store/policy";
import type { DraftReasonCode, EvalCase } from "./eval-case";
import { buildEvalFixture } from "./fixture";

const sameSet = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && new Set([...a, ...b]).size === new Set(a).size;

/** Every way the labels disagree with the routing rules; empty when they agree. */
export async function lintLabels(c: EvalCase): Promise<string[]> {
  const { store, ticket, now, timeZone, orderKeys } = buildEvalFixture(c);
  const { labels } = c;
  const issues: string[] = [];

  const verify = await verifyOrder(
    { senderEmail: ticket.senderEmail, orderNumbers: labels.extracted.orderNumbers, intents: labels.intents },
    { store, now, timeZone, config: agentConfig, policyConfig },
  );
  const facts = { ...readTicketFacts(ticket), historyTruncated: capHistory(ticket.messages, agentConfig.historyCap).droppedCount > 0 };
  const routed = route({
    classification: { intents: labels.intents, confidence: 1, flags: labels.flags },
    mentionedItems: labels.extracted.lineItems,
    newAddress: labels.extracted.newAddress,
    facts,
    otherOpenTickets: ticket.otherOpenTickets,
    verify,
    now,
    timeZone,
    config: agentConfig,
    policyConfig,
  });

  const declared = labels.draftReasonCodes;
  let routes: Route[] = [routed.route];
  if (declared.length > 0) {
    if (routed.route !== "auto") issues.push(`the Draft checks run only on an Auto Run, and route() gives ${routed.route}`);
    else routes = declared.includes("no_policy_match") ? ["approval", "escalate"] : ["approval"];
    const answers = routed.draft?.kind === "answer" ? routed.draft.answers : [];
    for (const code of declared) {
      const runs = DRAFT_CHECK_RUNS[code](answers, verify.kind === "verified");
      if (!runs) issues.push(`the check that adds ${code} does not run on this Draft`);
    }
  }
  if (!routes.includes(labels.route)) issues.push(`the rules give ${routes.join(" or ")}, labeled ${labels.route}`);

  const codes = [...new Set([...routed.reasonCodes, ...declared])];
  if (!sameSet(codes, labels.reasonCodes)) {
    issues.push(`the rules give [${codes.join(", ")}], labeled [${labels.reasonCodes.join(", ")}]`);
  }

  const snapshot = verify.kind === "verified" ? verify.snapshot : null;
  if (snapshot !== null && !c.orders.includes(orderKeys.get(snapshot.orderId) ?? "")) {
    issues.push(`the lookup verifies ${orderKeys.get(snapshot.orderId) ?? snapshot.name}, which the case does not reference`);
  }

  // A refund's amount comes later, from Shopify's preview, so a refund planned here may still become a decline in a Run.
  const titleOf = (lineItemId: string) => snapshot?.lineItems.find((l) => l.id === lineItemId)?.title ?? lineItemId;
  const plannedLines = (a: PlannedAction): Lines | undefined => {
    if (a.kind !== "refund_order") return undefined;
    return a.lines === "whole_order" ? "whole_order" : a.lines.map((l) => ({ title: titleOf(l.lineItemId), quantity: l.quantity }));
  };
  const planned = routed.actions.map((a) => describeAction(a.kind, orderKeys.get(a.orderId) ?? a.orderId, plannedLines(a)));
  const required = labels.requiredActions.map((a) =>
    describeAction(a.kind, a.order, a.kind === "refund_order" ? (a.lines ?? "whole_order") : undefined),
  );
  if (!sameSet(planned, required)) issues.push(`route() plans [${planned.join("; ")}], labeled [${required.join("; ")}]`);

  const tools = routed.draft?.tools ?? [];
  for (const tool of labels.draftTools ?? []) if (!tools.includes(tool)) issues.push(`the Draft is not given ${tool}`);
  const policy = getStorePolicy();
  for (const id of labels.policySections ?? []) if (policy.getSection(id) === undefined) issues.push(`the Store policy has no section ${id}`);
  return issues;
}

type Lines = "whole_order" | { title: string; quantity: number }[];

/** An Action as comparable text: its kind, its order key and, for a refund, its lines. */
function describeAction(kind: string, orderKey: string, lines: Lines | undefined): string {
  const detail =
    lines === undefined
      ? ""
      : lines === "whole_order"
        ? " (whole order)"
        : ` (${lines.map((l) => `${l.title} ×${l.quantity}`).sort().join(", ")})`;
  return `${kind} on ${orderKey}${detail}`;
}

/** Whether the Draft check that adds a code runs, from what the Draft answers and whether an order was verified. */
const DRAFT_CHECK_RUNS: Record<DraftReasonCode, (answers: readonly ReadOnlyIntent[], verified: boolean) => boolean> = {
  no_policy_match: (answers) => answers.includes("policy_question"),
  ungrounded_reply: (answers, verified) => answers.includes("order_status") && verified,
  unbacked_commitment: () => true,
};
