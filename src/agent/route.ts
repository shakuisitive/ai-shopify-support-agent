import type { AgentConfig } from "./config";
import type { Classification } from "./classify";
import { isTrackingStale, isWithinRepeatedContactWindow } from "./dates";
import type { ActionKind } from "../store/actions";
import type { Snapshot, SnapshotFulfillment } from "../store/snapshot";
import { MUTATING_INTENTS, UNHANDLED_INTENT_CODE, type Intent, type ModelFlag, type ReasonCode, type Route } from "./result";
import type { TicketFacts } from "./ticket-input";
import type { VerifyOutcome } from "./verify";

export interface RouteInput {
  classification: Pick<Classification, "intents" | "confidence" | "flags">;
  /** Read from the full TicketInput before the history cap, plus whether the cap dropped Messages. */
  facts: TicketFacts & { historyTruncated: boolean };
  otherOpenTickets: { createdAt: Date }[];
  verify: VerifyOutcome;
  now: Date;
  timeZone: string;
  config: Pick<AgentConfig, "confidenceThreshold" | "staleTrackingDays" | "repeatedContact">;
}

/** An Action the Run proposes. Empty until the mutating Intents are routed. */
export interface PlannedAction {
  kind: ActionKind;
}

/** The Intents a Draft answers from read-only data. */
export type ReadOnlyIntent = "order_status" | "policy_question";

export type DraftToolName = "getOrderDetails" | "getTrackingHistory" | "getPolicySection";

/**
 * What the Draft is for and which read-only tools it may use. `answers` names the read-only Intents the
 * one reply covers.
 */
export type DraftPlan =
  | { kind: "answer"; answers: ReadOnlyIntent[]; tools: DraftToolName[] }
  | { kind: "ask_order_number"; tools: DraftToolName[] }
  | { kind: "ask_which_order"; tools: DraftToolName[] }
  /** An Escalate: an optional holding reply while the Operator takes over. */
  | { kind: "hand_off"; tools: DraftToolName[] };

export interface RouteResult {
  route: Route;
  reasonCodes: ReasonCode[];
  actions: PlannedAction[];
  /** Null when no Draft may be written: a suspected injection or abuse, or a store outage. */
  draft: DraftPlan | null;
}

/**
 * Tracking states a person should look at, matched against both the latest event's status and the
 * fulfillment's display status (Shopify's `FulfillmentDisplayStatus`, which also has states no event
 * carries). `CANCELED` and `LABEL_VOIDED` are included: the parcel will not move as the customer
 * expects, so an automatic "in transit" reply would mislead. Every other undelivered state counts as in transit.
 */
export const DELIVERY_EXCEPTION_EVENT_STATUSES = ["FAILURE", "ATTEMPTED_DELIVERY", "DELAYED", "READY_FOR_PICKUP"] as const;
export const DELIVERY_EXCEPTION_DISPLAY_STATUSES = [
  ...DELIVERY_EXCEPTION_EVENT_STATUSES,
  "NOT_DELIVERED",
  "CANCELED",
  "LABEL_VOIDED",
] as const;

const latestEventStatus = (f: SnapshotFulfillment): string | null =>
  f.events.reduce<SnapshotFulfillment["events"][number] | null>(
    (latest, e) => (latest === null || Date.parse(e.happenedAt) > Date.parse(latest.happenedAt) ? e : latest),
    null,
  )?.status ?? null;

const isDelivered = (f: SnapshotFulfillment): boolean =>
  f.deliveredAt !== null || f.displayStatus === "DELIVERED" || f.displayStatus === "PICKED_UP" || latestEventStatus(f) === "DELIVERED";

/** Codes one fulfillment earns for an order-status reply; none means it is moving normally. */
function trackingCodes(f: SnapshotFulfillment, input: RouteInput): ReasonCode[] {
  if (isDelivered(f)) return ["delivered_status"];
  const codes: ReasonCode[] = [];
  const eventStatus = latestEventStatus(f);
  const eventIsException = eventStatus !== null && (DELIVERY_EXCEPTION_EVENT_STATUSES as readonly string[]).includes(eventStatus);
  const displayIsException =
    f.displayStatus !== null && (DELIVERY_EXCEPTION_DISPLAY_STATUSES as readonly string[]).includes(f.displayStatus);
  if (eventIsException || displayIsException) codes.push("delivery_exception");
  if (isTrackingStale(f, input.now, input.timeZone, input.config.staleTrackingDays)) codes.push("tracking_stale");
  return codes;
}

/** Order-status codes across every fulfillment: any code makes the Run Approval, each code once. */
function orderStatusCodes(snapshot: Snapshot, input: RouteInput): ReasonCode[] {
  if (snapshot.cancelledAt !== null) return ["order_cancelled"];
  return snapshot.fulfillments.flatMap((f) => trackingCodes(f, input));
}

const unique = <T>(items: readonly T[]): T[] => [...new Set(items)];

const FLAG_CODES: Record<ModelFlag, ReasonCode> = {
  chargeback: "chargeback_threat",
  legal: "legal_threat",
  abuse: "abuse",
  upset: "upset_customer",
  prompt_injection: "prompt_injection",
};

const isMutating = (intent: Intent) => (MUTATING_INTENTS as readonly Intent[]).includes(intent);

const POLICY_ONLY: DraftToolName[] = ["getPolicySection"];
const ALL_TOOLS: DraftToolName[] = ["getOrderDetails", "getTrackingHistory", "getPolicySection"];

/** Codes that Escalate the Run, in a fixed order: flags, Intent shape, repeated contact, then the lookup. */
function escalateCodes(input: RouteInput, intents: readonly Intent[]): ReasonCode[] {
  const codes: ReasonCode[] = input.classification.flags.map((flag) => FLAG_CODES[flag]);

  if (intents.length === 0) codes.push("other_intent");
  else if (intents.length > 1 && intents.some(isMutating)) codes.push("mutating_multi_intent");

  const { inboundMessages, days } = input.config.repeatedContact;
  const recentOtherTicket = input.otherOpenTickets.some((t) =>
    isWithinRepeatedContactWindow(t.createdAt.toISOString(), input.now, input.timeZone, days),
  );
  if (input.facts.inboundCount >= inboundMessages || recentOtherTicket) codes.push("repeated_contact");

  if (input.verify.kind === "email_mismatch") codes.push("email_mismatch");
  if (input.verify.kind === "store_unavailable") codes.push("store_unavailable");
  return unique(codes);
}

/** The facts that floor a Run at Approval. */
export interface FloorFacts {
  historyTruncated: boolean;
  hasAttachment: boolean;
  bodyTruncated: boolean;
}

/** Floors that lift Auto to Approval; an Escalate is already stricter. */
export function floorCodes(facts: FloorFacts): ReasonCode[] {
  const codes: ReasonCode[] = [];
  if (facts.historyTruncated) codes.push("history_truncated");
  if (facts.hasAttachment) codes.push("has_attachment");
  if (facts.bodyTruncated) codes.push("body_truncated");
  return codes;
}

function escalateDraft(verify: VerifyOutcome, codes: readonly ReasonCode[]): DraftPlan | null {
  if (codes.some((c) => c === "prompt_injection" || c === "abuse" || c === "store_unavailable")) return null;
  return { kind: "hand_off", tools: verify.kind === "verified" ? ALL_TOOLS : POLICY_ONLY };
}

/**
 * Chooses the Route and its Reason codes before any Draft. The Route is the strictest of its parts.
 * A mutating Intent is not routed yet and Escalates with the temporary `UNHANDLED_INTENT_CODE`.
 */
export function route(input: RouteInput): RouteResult {
  const { verify, classification } = input;
  // `other` carries no request of its own when a real Intent is present.
  const intents = classification.intents.filter((i) => i !== "other");

  const escalate = escalateCodes(input, intents);
  if (escalate.length > 0) {
    return { route: "escalate", reasonCodes: escalate, actions: [], draft: escalateDraft(verify, escalate) };
  }

  if (intents.some(isMutating)) {
    const codes = [UNHANDLED_INTENT_CODE];
    return { route: "escalate", reasonCodes: codes, actions: [], draft: escalateDraft(verify, codes) };
  }
  const answers = intents.filter((i): i is ReadOnlyIntent => i === "order_status" || i === "policy_question");

  let level: Route = "auto";
  const codes: ReasonCode[] = [];
  let draft: DraftPlan;
  switch (verify.kind) {
    case "ask_order_number":
      draft = { kind: "ask_order_number", tools: POLICY_ONLY };
      break;
    case "ambiguous_order":
      level = "approval";
      codes.push("ambiguous_order");
      draft = { kind: "ask_which_order", tools: POLICY_ONLY };
      break;
    case "no_order_needed":
      draft = { kind: "answer", answers, tools: verify.draftTools };
      break;
    case "verified":
      if (answers.includes("order_status")) codes.push(...orderStatusCodes(verify.snapshot, input));
      if (codes.length > 0) level = "approval";
      draft = { kind: "answer", answers, tools: ALL_TOOLS };
      break;
    default:
      // email_mismatch and store_unavailable always Escalate above.
      throw new Error(`Unexpected verify outcome ${verify.kind}`);
  }

  // Low confidence only lifts an Auto Run; it never changes an Approval or Escalate.
  if (level === "auto" && classification.confidence < input.config.confidenceThreshold) {
    level = "approval";
    codes.push("low_confidence");
  }

  const floors = floorCodes(input.facts);
  if (floors.length > 0) {
    level = "approval";
    codes.push(...floors);
  }
  return { route: level, reasonCodes: unique(codes), actions: [], draft };
}
