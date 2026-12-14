import type { LanguageModel } from "ai";
import type { StorePolicy } from "../store/policy/loader";
import { getStorePolicy, policyConfig as defaultPolicyConfig, type PolicyConfig } from "../store/policy";
import { buildCancelOrder, buildSendReply, type ActionPayload } from "../store/actions";
import type { Store } from "../store/snapshot";
import { classify } from "./classify";
import { resolveAgentConfig, type AgentConfigOverrides } from "./config";
import { draft } from "./draft";
import { applyDraftChecks } from "./draft-checks";
import { UNHANDLED_INTENT_CODE, type AgentResult, type ModelCallRecord, type ReasonCode } from "./result";
import { escalated as escalatedRoute, route, type PlannedAction } from "./route";
import { capHistory, readTicketFacts, type TicketInput } from "./ticket-input";
import { verifyOrder } from "./verify";

/** Everything `runAgent` needs from outside. It reads no env, system clock, database or tracing. */
export interface AgentDeps {
  store: Pick<Store, "findOrdersByNumber" | "findOrdersByEmail" | "buildSnapshot">;
  model: LanguageModel;
  /** The one instant this Run treats as now. */
  now: Date;
  timeZone: string;
  /** Ids for the Actions a Run builds (a counter in tests). */
  newActionId: () => string;
  policy?: StorePolicy;
  policyConfig?: PolicyConfig;
  config?: AgentConfigOverrides;
  /** False when the spend cap is reached: the Run Escalates without any model call. */
  modelCallsAllowed?: boolean;
  /** Whether an Escalate still gets a holding reply. */
  draftOnEscalate?: boolean;
}

const EMPTY: AgentResult = {
  intents: [],
  confidence: null,
  extracted: null,
  flags: [],
  route: "escalate",
  reasonCodes: [],
  snapshot: null,
  draft: null,
  toolCalls: [],
  actions: [],
  modelCalls: [],
  retryable: false,
  outcome: "completed",
};

const escalated = (code: ReasonCode, over: Partial<AgentResult>): AgentResult => ({ ...EMPTY, reasonCodes: [code], ...over });

/** The payload of a planned Action, with its id from the caller. */
function buildPlanned(action: PlannedAction, ticketId: string, newActionId: () => string): ActionPayload {
  switch (action.kind) {
    case "cancel_order":
      return buildCancelOrder({ actionId: newActionId(), ticketId, orderId: action.orderId, refund: action.refund });
    case "refund_order":
      // TEMPORARY: a refund request Escalates before any Action is built, until the refund Action is wired.
      throw new Error("A refund Action is not built yet");
  }
}

/**
 * One customer email in, one decision out: Classify, verify the order, route in code, then Draft.
 * Every dependency is an argument, so the same inputs give the same prompts. A store outage, an
 * exhausted budget and a failed Classify or Draft come back as an Escalate result; any other error
 * (network, auth) is thrown for the caller.
 */
export async function runAgent(ticket: TicketInput, deps: AgentDeps): Promise<AgentResult> {
  if (deps.modelCallsAllowed === false) return escalated("budget_exhausted", { outcome: "budget_exhausted" });

  const config = resolveAgentConfig(deps.config);
  const policy = deps.policy ?? getStorePolicy();
  const policyConfig = deps.policyConfig ?? defaultPolicyConfig;
  const sessionId = ticket.ticketId;
  const modelCalls: ModelCallRecord[] = [];

  const classified = await classify(ticket, { model: deps.model, config, sessionId });
  modelCalls.push(...classified.modelCalls);
  if (!classified.ok) return escalated(classified.reasonCode, { outcome: "classify_failed", modelCalls });
  const { classification } = classified;

  const verify = await verifyOrder(
    { senderEmail: ticket.senderEmail, orderNumbers: classification.extracted.orderNumbers, intents: classification.intents },
    { store: deps.store, now: deps.now, timeZone: deps.timeZone, config, policyConfig },
  );

  // The facts come from the full TicketInput, so the history cap cannot hide a repeated contact.
  const facts = { ...readTicketFacts(ticket), historyTruncated: capHistory(ticket.messages, config.historyCap).droppedCount > 0 };
  const routedByRules = route({
    classification,
    mentionedItems: classification.extracted.lineItems,
    facts,
    otherOpenTickets: ticket.otherOpenTickets,
    verify,
    now: deps.now,
    timeZone: deps.timeZone,
    config,
    policyConfig,
  });
  // TEMPORARY: a refund request Escalates with the temporary code until its Action is built here.
  const routed =
    routedByRules.route !== "escalate" && classification.intents.includes("refund_request")
      ? escalatedRoute(verify, [UNHANDLED_INTENT_CODE])
      : routedByRules;

  const snapshot = verify.kind === "verified" ? verify.snapshot : null;
  const base: AgentResult = {
    ...EMPTY,
    intents: classification.intents,
    confidence: classification.confidence,
    extracted: classification.extracted,
    flags: classification.flags,
    route: routed.route,
    reasonCodes: routed.reasonCodes,
    snapshot,
    modelCalls,
    retryable: verify.kind === "store_unavailable",
    outcome: verify.kind === "store_unavailable" ? "store_unavailable" : "completed",
  };

  // An Escalate carries no Actions. The ids are taken in a fixed order: the planned Actions, then the reply.
  const payloads = routed.route === "escalate" ? [] : routed.actions.map((a) => buildPlanned(a, ticket.ticketId, deps.newActionId));

  const drafted = await draft(
    {
      ticket,
      intents: classification.intents,
      route: routed.route,
      reasonCodes: routed.reasonCodes,
      plan: routed.draft,
      actions: routed.actions,
      snapshot,
    },
    { model: deps.model, config, policy, timeZone: deps.timeZone, draftOnEscalate: deps.draftOnEscalate ?? true, sessionId },
  );

  switch (drafted.kind) {
    case "skipped":
      return base;
    case "drafted": {
      // The checks can only keep or tighten the Route.
      const checked = applyDraftChecks({
        route: routed.route,
        reasonCodes: routed.reasonCodes,
        answers: routed.draft?.kind === "answer" ? routed.draft.answers : [],
        reply: drafted.draft,
        toolResults: drafted.toolResults,
        snapshot,
        actions: payloads.map((payload) => ({ kind: payload.kind, payload })),
        floors: facts,
      });
      // The reply travels with the Actions it describes, so both are approved or rejected together.
      const actions =
        payloads.length > 0 && checked.route !== "escalate"
          ? [...payloads, buildSendReply({ actionId: deps.newActionId(), ticketId: ticket.ticketId, text: drafted.draft.reply })]
          : [];
      return {
        ...base,
        route: checked.route,
        reasonCodes: checked.reasonCodes,
        actions,
        draft: drafted.draft,
        toolCalls: drafted.toolCalls,
        modelCalls: [...modelCalls, ...drafted.modelCalls],
      };
    }
    case "failed":
      // The Classify result and the Snapshot stay; the Run goes to a person.
      return {
        ...base,
        route: "escalate",
        reasonCodes: [...new Set([...routed.reasonCodes, drafted.reasonCode])],
        modelCalls: [...modelCalls, ...drafted.modelCalls],
        outcome: "draft_failed",
      };
  }
}
