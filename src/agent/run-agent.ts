import type { LanguageModel } from "ai";
import type { StorePolicy } from "../store/policy/loader";
import { getStorePolicy, policyConfig as defaultPolicyConfig, type PolicyConfig } from "../store/policy";
import { buildCancelOrder, buildRefundOrder, buildSendReply, buildUpdateShippingAddress, type ActionPayload } from "../store/actions";
import type { Store, SuggestedRefund } from "../store/snapshot";
import { classify } from "./classify";
import { resolveAgentConfig, type AgentConfigOverrides } from "./config";
import { draft } from "./draft";
import { applyDraftChecks } from "./draft-checks";
import type { MonotonicMs } from "./model-calls";
import type { AgentResult, ModelCallRecord, ReasonCode, RouteDecision, ThresholdSides } from "./result";
import { escalated as escalatedRoute, floorCodes, isNotCustomer, notCustomerRoute, route, type FloorFacts, type PlannedAction, type RouteResult } from "./route";
import { capHistory, readTicketFacts, type TicketInput } from "./ticket-input";
import { isStoreOutage, verifyOrder, type VerifyOutcome } from "./verify";

/** Everything `runAgent` needs from outside. It reads no env, system clock, database or tracing. */
export interface AgentDeps {
  store: Pick<Store, "findOrdersByNumber" | "findOrdersByEmail" | "buildSnapshot" | "previewRefund">;
  model: LanguageModel;
  /** The one instant this Run treats as now. */
  now: Date;
  timeZone: string;
  /** A monotonic clock in milliseconds, read around each model call to time it (`performance.now` outside tests). */
  monotonicMs: MonotonicMs;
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
  toolResults: [],
  actions: [],
  modelCalls: [],
  thresholdSides: null,
  retryable: false,
  outcome: "completed",
};

const escalated = (code: ReasonCode, over: Partial<AgentResult>): AgentResult => ({ ...EMPTY, reasonCodes: [code], ...over });

/** The payload of a planned Action, with its id from the caller. A refund is built from the preview it carries. */
function buildPlanned(action: PlannedAction, ticketId: string, newActionId: () => string): ActionPayload {
  switch (action.kind) {
    case "cancel_order":
      return buildCancelOrder({ actionId: newActionId(), ticketId, orderId: action.orderId, refund: action.refund });
    case "refund_order":
      if (action.preview === undefined) throw new Error("A refund Action needs its preview");
      return buildRefundOrder({ actionId: newActionId(), ticketId, orderId: action.orderId, preview: action.preview });
    case "update_shipping_address":
      return buildUpdateShippingAddress({ actionId: newActionId(), ticketId, orderId: action.orderId, address: action.address });
  }
}

/** Whether Shopify's preview leaves anything to refund. */
const hasAmountToRefund = (preview: SuggestedRefund): boolean => Number(preview.amount.amount) > 0;

type Previewed = { kind: "ready"; routed: RouteResult } | { kind: "store_unavailable" };

/**
 * Asks Shopify what a planned refund comes to. A preview with nothing to refund (every named line was
 * already refunded) becomes a reply-only `policy_decline`, so no Action ever refunds nothing. A store
 * outage is reported for the caller to retry.
 */
async function previewPlannedRefunds(routed: RouteResult, store: Pick<Store, "previewRefund">, floors: FloorFacts): Promise<Previewed> {
  const planned: PlannedAction[] = [];
  for (const action of routed.actions) {
    if (action.kind !== "refund_order") {
      planned.push(action);
      continue;
    }
    let preview: SuggestedRefund;
    try {
      preview = await store.previewRefund(action.orderId, action.lines);
    } catch (error) {
      if (isStoreOutage(error)) return { kind: "store_unavailable" };
      throw error;
    }
    if (!hasAmountToRefund(preview)) {
      const tools = routed.draft?.tools ?? [];
      return {
        kind: "ready",
        routed: {
          route: "approval",
          reasonCodes: [...new Set<ReasonCode>(["policy_decline", ...floorCodes(floors)])],
          actions: [],
          draft: { kind: "decline_refund", reason: "already_refunded", tools },
        },
      };
    }
    planned.push({ ...action, preview });
  }
  return { kind: "ready", routed: { ...routed, actions: planned } };
}

/**
 * The Route after Shopify's preview of any refund `route()` planned: a refund with nothing left to pay
 * becomes a reply-only `policy_decline`, and a store outage during the preview Escalates. A refund is
 * only planned by `route()`; its amounts come from the preview.
 */
export async function applyRefundPreview(
  routed: RouteResult,
  verify: VerifyOutcome,
  store: Pick<Store, "previewRefund">,
  floors: FloorFacts,
): Promise<RouteResult> {
  if (routed.route === "escalate") return routed;
  const previewed = await previewPlannedRefunds(routed, store, floors);
  return previewed.kind === "ready" ? previewed.routed : escalatedRoute(verify, ["store_unavailable"]);
}

const LOW_CONFIDENCE: RouteDecision = { route: "approval", reasonCodes: ["low_confidence"] };

/** True when low confidence alone lifted `route()`'s Auto to Approval; an Auto Run carries no codes. */
const liftedByLowConfidence = (routed: RouteDecision): boolean =>
  routed.route === "approval" && routed.reasonCodes.length === 1 && routed.reasonCodes[0] === "low_confidence";

/**
 * One customer email in, one decision out: Classify, verify the order, route in code, then Draft.
 * Mail Classify flags as not from a customer stops after Classify, Escalated as `not_a_customer` plus any risk codes.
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

  const classified = await classify(ticket, { model: deps.model, config, sessionId, monotonicMs: deps.monotonicMs });
  modelCalls.push(...classified.modelCalls);
  if (!classified.ok) return escalated(classified.reasonCode, { outcome: "classify_failed", modelCalls });
  const { classification } = classified;

  // Not a customer: no order lookup and no Draft, so the Run costs only the Classify call.
  if (isNotCustomer(classification.flags)) {
    const notCustomer = notCustomerRoute({
      classification,
      facts: readTicketFacts(ticket),
      otherOpenTickets: ticket.otherOpenTickets,
      now: deps.now,
      timeZone: deps.timeZone,
      config,
    });
    const { intents, confidence, extracted, flags } = classification;
    return { ...EMPTY, intents, confidence, extracted, flags, route: notCustomer.route, reasonCodes: notCustomer.reasonCodes, modelCalls };
  }

  const verify = await verifyOrder(
    { senderEmail: ticket.senderEmail, orderNumbers: classification.extracted.orderNumbers, intents: classification.intents },
    { store: deps.store, now: deps.now, timeZone: deps.timeZone, config, policyConfig },
  );

  // The facts come from the full TicketInput, so the history cap cannot hide a repeated contact.
  const facts = { ...readTicketFacts(ticket), historyTruncated: capHistory(ticket.messages, config.historyCap).droppedCount > 0 };
  const routedByRules = route({
    classification,
    mentionedItems: classification.extracted.lineItems,
    newAddress: classification.extracted.newAddress,
    facts,
    otherOpenTickets: ticket.otherOpenTickets,
    verify,
    now: deps.now,
    timeZone: deps.timeZone,
    config,
    policyConfig,
  });
  const routed = await applyRefundPreview(routedByRules, verify, deps.store, facts);
  const storeUnavailable = routed.reasonCodes.includes("store_unavailable");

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
    retryable: storeUnavailable,
    outcome: storeUnavailable ? "store_unavailable" : "completed",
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
    {
      model: deps.model,
      config,
      policy,
      timeZone: deps.timeZone,
      draftOnEscalate: deps.draftOnEscalate ?? true,
      sessionId,
      monotonicMs: deps.monotonicMs,
    },
  );

  switch (drafted.kind) {
    case "skipped":
      return base;
    case "drafted": {
      // The checks can only keep or tighten the Route.
      const checkDraft = ({ route, reasonCodes }: RouteDecision) =>
        applyDraftChecks({
          route,
          reasonCodes,
          answers: routed.draft?.kind === "answer" ? routed.draft.answers : [],
          reply: drafted.draft,
          toolResults: drafted.toolResults,
          snapshot,
          actions: payloads.map((payload) => ({ kind: payload.kind, payload })),
          floors: facts,
        });
      const checked = checkDraft(routed);
      // Kept so a confidence threshold can be swept without re-running the Draft; never acted on.
      let thresholdSides: ThresholdSides | null = null;
      if (routed.route === "auto") thresholdSides = { confident: checked, unsure: LOW_CONFIDENCE };
      else if (liftedByLowConfidence(routed)) thresholdSides = { confident: checkDraft({ route: "auto", reasonCodes: [] }), unsure: checked };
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
        toolResults: drafted.toolResults,
        thresholdSides,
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
