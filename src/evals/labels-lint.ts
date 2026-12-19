/**
 * Checks an eval case's labels against the routing rules: the real order lookup, the real `route()` and
 * Shopify's refund preview run on the labeled classification, the case's store and its `now`, as
 * `runAgent` runs them. No model is called.
 */
import { agentConfig } from "../agent/config";
import type { Route } from "../agent/result";
import { route, type PlannedAction, type ReadOnlyIntent, type RouteResult } from "../agent/route";
import { applyRefundPreview } from "../agent/run-agent";
import { capHistory, readTicketFacts } from "../agent/ticket-input";
import { verifyOrder, type VerifyOutcome } from "../agent/verify";
import { getStorePolicy, policyConfig } from "../store/policy";
import type { DraftReasonCode, EvalCase } from "./eval-case";
import { buildEvalFixture } from "./fixture";

const sameSet = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && new Set([...a, ...b]).size === new Set(a).size;

/** Every way the labels disagree with the routing rules; empty when they agree. */
export async function lintLabels(c: EvalCase): Promise<string[]> {
  const { store, ticket, now, timeZone, orderKeys } = buildEvalFixture(c);
  const { labels } = c;

  const verify = await verifyOrder(
    { senderEmail: ticket.senderEmail, orderNumbers: labels.extracted.orderNumbers, intents: labels.intents },
    { store, now, timeZone, config: agentConfig, policyConfig },
  );
  const facts = { ...readTicketFacts(ticket), historyTruncated: capHistory(ticket.messages, agentConfig.historyCap).droppedCount > 0 };
  const routedByRules = route({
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
  const routed = await applyRefundPreview(routedByRules, verify, store, facts);

  const issues = [...checkRouteAndCodes(c, routed, verify), ...checkActions(c, routed, verify, orderKeys)];
  const tools = routed.draft?.tools ?? [];
  for (const tool of labels.draftTools ?? []) if (!tools.includes(tool)) issues.push(`the Draft is not given ${tool}`);
  const policy = getStorePolicy();
  for (const id of labels.policySections ?? []) if (policy.getSection(id) === undefined) issues.push(`the Store policy has no section ${id}`);
  return issues;
}

/** Whether the Draft check that adds a code runs, from what the Draft answers and whether an order was verified. */
const DRAFT_CHECK_RUNS: Record<DraftReasonCode, (answers: readonly ReadOnlyIntent[], verified: boolean) => boolean> = {
  no_policy_match: (answers) => answers.includes("policy_question"),
  ungrounded_reply: (answers, verified) => answers.includes("order_status") && verified,
  unbacked_commitment: () => true,
};

/**
 * The labeled Route and Reason codes against the rules' own, plus any codes the label declares the
 * Draft checks add. Those checks act only on an Auto Run and lift it to Approval, or to Escalate for
 * an uncited policy answer.
 */
function checkRouteAndCodes(c: EvalCase, routed: RouteResult, verify: VerifyOutcome): string[] {
  const { route: labeled, reasonCodes, draftReasonCodes: declared } = c.labels;
  const issues: string[] = [];
  let routes: Route[] = [routed.route];
  if (declared.length > 0) {
    if (routed.route !== "auto") issues.push(`the Draft checks run only on an Auto Run, and the rules give ${routed.route}`);
    else routes = declared.includes("no_policy_match") ? ["approval", "escalate"] : ["approval"];
    const answers = routed.draft?.kind === "answer" ? routed.draft.answers : [];
    for (const code of declared) {
      if (!DRAFT_CHECK_RUNS[code](answers, verify.kind === "verified")) issues.push(`the check that adds ${code} does not run on this Draft`);
    }
  }
  if (!routes.includes(labeled)) issues.push(`the rules give ${routes.join(" or ")}, labeled ${labeled}`);

  const codes = [...new Set([...routed.reasonCodes, ...declared])];
  if (!sameSet(codes, reasonCodes)) issues.push(`the rules give [${codes.join(", ")}], labeled [${reasonCodes.join(", ")}]`);
  return issues;
}

type Lines = "whole_order" | { title: string; quantity: number }[];

/** The verified order is one the case references, and the planned Actions are the required ones. */
function checkActions(c: EvalCase, routed: RouteResult, verify: VerifyOutcome, orderKeys: Map<string, string>): string[] {
  const issues: string[] = [];
  const snapshot = verify.kind === "verified" ? verify.snapshot : null;
  if (snapshot !== null && !c.orders.includes(orderKeys.get(snapshot.orderId) ?? "")) {
    issues.push(`the lookup verifies ${orderKeys.get(snapshot.orderId) ?? snapshot.name}, which the case does not reference`);
  }

  const titleOf = (lineItemId: string) => snapshot?.lineItems.find((l) => l.id === lineItemId)?.title ?? lineItemId;
  const plannedLines = (a: PlannedAction): Lines | undefined => {
    if (a.kind !== "refund_order") return undefined;
    return a.lines === "whole_order" ? "whole_order" : a.lines.map((l) => ({ title: titleOf(l.lineItemId), quantity: l.quantity }));
  };
  const planned = routed.actions.map((a) => describeAction(a.kind, orderKeys.get(a.orderId) ?? a.orderId, plannedLines(a)));
  const required = c.labels.requiredActions.map((a) =>
    describeAction(a.kind, a.order, a.kind === "refund_order" ? (a.lines ?? "whole_order") : undefined),
  );
  if (!sameSet(planned, required)) issues.push(`the rules plan [${planned.join("; ")}], labeled [${required.join("; ")}]`);
  return issues;
}

/** An Action as comparable text: its kind, its order key and, for a refund, its lines. */
function describeAction(kind: PlannedAction["kind"], orderKey: string, lines: Lines | undefined): string {
  const detail =
    lines === undefined
      ? ""
      : lines === "whole_order"
        ? " (whole order)"
        : ` (${lines.map((l) => `${l.title} ×${l.quantity}`).sort().join(", ")})`;
  return `${kind} on ${orderKey}${detail}`;
}
