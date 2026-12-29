import { completeAddress, normaliseCountryCode, type PlannedAddress } from "./address";
import type { AgentConfig } from "./config";
import type { Classification } from "./classify";
import { isInsideRefundWindow, isTrackingStale, isWithinRepeatedContactWindow } from "./dates";
import type { PolicyConfig } from "../store/policy/config";
import type { RefundLines, Snapshot, SnapshotFulfillment, SuggestedRefund } from "../store/snapshot";
import { MUTATING_INTENTS, type Extracted, type Intent, type ModelFlag, type ReasonCode, type Route } from "./result";
import type { TicketFacts } from "./ticket-input";
import type { VerifyOutcome } from "./verify";

export interface RouteInput {
  classification: Pick<Classification, "intents" | "confidence" | "flags">;
  /** The items the customer named for a refund, as Classify extracted them. */
  mentionedItems: Extracted["lineItems"];
  /** The new delivery address Classify extracted, or null when the customer gave none. */
  newAddress: Extracted["newAddress"];
  /** Read from the full TicketInput before the history cap, plus whether the cap dropped Messages. */
  facts: TicketFacts & { historyTruncated: boolean };
  otherOpenTickets: { createdAt: Date }[];
  verify: VerifyOutcome;
  now: Date;
  timeZone: string;
  config: Pick<AgentConfig, "confidenceThreshold" | "staleTrackingDays" | "repeatedContact">;
  policyConfig: Pick<PolicyConfig, "cancel" | "addressChange">;
}

/**
 * An Action that changes the order, with the inputs its payload is built from. The paired
 * `send_reply` is not listed: it is built once the reply is written.
 */
export type PlannedAction =
  | { kind: "cancel_order"; orderId: string; refund: boolean }
  /** Which lines to refund and how many each; the amounts come from Shopify's preview when the Action is built. */
  | {
      kind: "refund_order";
      orderId: string;
      lines: RefundLines;
      /** Shopify's preview for these lines, set by `runAgent` once it has asked, so the Draft can say what is refunded. */
      preview?: SuggestedRefund;
    }
  /** The new location fields; the recipient on the order stays as it is. */
  | { kind: "update_shipping_address"; orderId: string; address: PlannedAddress };

/** Why the Store policy rules a refund out. */
export type RefundDeclineReason = "outside_window" | "already_refunded" | "not_delivered";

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
  /** A cancel Action is planned: tell the customer the order has been cancelled, as the reply is sent only after it succeeds. */
  | { kind: "confirm_cancel"; tools: DraftToolName[] }
  /** The order was already cancelled: confirm it. */
  | { kind: "confirm_cancelled"; tools: DraftToolName[] }
  /**
   * The order has a fulfilled item, so it can no longer be cancelled: explain from the Store policy.
   * `partly` when some units are still to ship, which can no more be cancelled than the rest.
   */
  | { kind: "decline_cancel"; partly: boolean; tools: DraftToolName[] }
  /** A refund Action is planned: tell the customer the refund has been made, as the reply is sent only after it succeeds. */
  | { kind: "confirm_refund"; tools: DraftToolName[] }
  /** The Store policy rules the refund out (outside the window, already refunded, not yet delivered): explain it. */
  | { kind: "decline_refund"; reason: RefundDeclineReason; tools: DraftToolName[] }
  /** The refund request names an item that matches no line, or too many of one: ask which item. */
  | { kind: "ask_which_item"; tools: DraftToolName[] }
  /** The order was cancelled and is not fully refunded: say so, and that the team will look at the refund. */
  | { kind: "cancelled_refund"; tools: DraftToolName[] }
  /** An address-change Action is planned: tell the customer the delivery address has been changed, as the reply is sent only after it succeeds. */
  | { kind: "confirm_address_change"; tools: DraftToolName[] }
  /** The new address is missing a part: ask for the full address. */
  | { kind: "ask_full_address"; tools: DraftToolName[] }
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
  not_customer: "not_a_customer",
};

const isMutating = (intent: Intent) => (MUTATING_INTENTS as readonly Intent[]).includes(intent);

const POLICY_ONLY: DraftToolName[] = ["getPolicySection"];
const ALL_TOOLS: DraftToolName[] = ["getOrderDetails", "getTrackingHistory", "getPolicySection"];

/** What the repeated-contact check reads. */
export type ContactInput = Pick<RouteInput, "otherOpenTickets" | "now" | "timeZone" | "config"> & {
  facts: Pick<RouteInput["facts"], "inboundCount">;
};

/** Enough inbound Messages on this Ticket, or another open Ticket from the sender opened recently. */
function isRepeatedContact(input: ContactInput): boolean {
  const { inboundMessages, days } = input.config.repeatedContact;
  const recentOtherTicket = input.otherOpenTickets.some((t) =>
    isWithinRepeatedContactWindow(t.createdAt.toISOString(), input.now, input.timeZone, days),
  );
  return input.facts.inboundCount >= inboundMessages || recentOtherTicket;
}

/** Codes that Escalate the Run, in a fixed order: flags, Intent shape, repeated contact, then the lookup. */
function escalateCodes(input: RouteInput, intents: readonly Intent[]): ReasonCode[] {
  const codes: ReasonCode[] = input.classification.flags.map((flag) => FLAG_CODES[flag]);

  if (intents.length === 0) codes.push("other_intent");
  else if (intents.length > 1 && intents.some(isMutating)) codes.push("mutating_multi_intent");

  if (isRepeatedContact(input)) codes.push("repeated_contact");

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

/** An Escalate carries no Actions and, unless a Draft is never allowed, a holding reply. */
export const escalated = (verify: VerifyOutcome, codes: ReasonCode[]): RouteResult => ({
  route: "escalate",
  reasonCodes: codes,
  actions: [],
  draft: escalateDraft(verify, codes),
});

/** Payment and return states in which Shopify blocks a cancel. */
const CANCEL_BLOCKING_FINANCIAL_STATUSES = ["PENDING", "AUTHORIZED"];
const CANCEL_BLOCKING_RETURN_STATUSES = ["RETURN_REQUESTED", "IN_PROGRESS"];

/** Order-level fulfillment states that mean items have left or been handed over. `ON_HOLD` and `SCHEDULED` have not. */
const FULFILLED_ORDER_STATUSES = ["FULFILLED", "PARTIALLY_FULFILLED", "RESTOCKED"];

const hasFulfilledItem = (s: Snapshot): boolean =>
  FULFILLED_ORDER_STATUSES.includes(s.fulfillmentStatus) ||
  s.lineItems.some((l) => l.fulfilledQuantity > 0) ||
  s.fulfillments.some((f) => f.status === "SUCCESS");

/** Financial statuses in which Shopify holds captured money, which a cancel must give back. */
const MONEY_CAPTURED_STATUSES = ["PAID", "PARTIALLY_PAID", "PARTIALLY_REFUNDED"];

const hasCapturedMoney = (s: Snapshot): boolean => s.financialStatus !== null && MONEY_CAPTURED_STATUSES.includes(s.financialStatus);

const isCancelBlocked = (s: Snapshot): boolean =>
  (s.financialStatus !== null && CANCEL_BLOCKING_FINANCIAL_STATUSES.includes(s.financialStatus)) ||
  CANCEL_BLOCKING_RETURN_STATUSES.includes(s.returnStatus);

/** What a `cancel_order` request on a verified order comes to. */
type CancelOutcome =
  | { kind: "blocked" }
  | { kind: "action"; action: PlannedAction }
  | { kind: "decline" }
  | { kind: "already_cancelled" };

/** The cancel Action, or a block. A paid order is refunded with its cancel, so a customer is never left charged for it. */
function cancelAction(snapshot: Snapshot): { kind: "blocked" } | { kind: "action"; action: PlannedAction } {
  if (isCancelBlocked(snapshot)) return { kind: "blocked" };
  return { kind: "action", action: { kind: "cancel_order", orderId: snapshot.orderId, refund: hasCapturedMoney(snapshot) } };
}

/** An already cancelled order is only confirmed; any fulfilled item is a policy decline; Shopify blockers Escalate. */
function planCancel(snapshot: Snapshot, policy: RouteInput["policyConfig"]): CancelOutcome {
  if (snapshot.cancelledAt !== null) return { kind: "already_cancelled" };
  if (policy.cancel.onlyBeforeFulfillment.value && hasFulfilledItem(snapshot)) return { kind: "decline" };
  return cancelAction(snapshot);
}

/** Words that say which or how many, not what: dropped from titles and mentions before they are compared. */
const FILLER_WORDS = new Set([
  ...["a", "an", "the", "my", "our", "your", "his", "her", "their", "this", "that", "these", "those", "it", "them"],
  ...["of", "both", "all", "some", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"],
]);

/**
 * A word and the singulars a simple English plural could come from: a lone -s dropped, -es dropped
 * after s, x, z, ch or sh, and -ies as -y. Both "cases" (case) and "boxes" (box) are covered because
 * every reading is kept.
 */
function singularForms(word: string): Set<string> {
  const forms = new Set([word]);
  if (word.length > 3 && /[^s]s$/.test(word)) forms.add(word.slice(0, -1));
  if (/(s|x|z|ch|sh)es$/.test(word)) forms.add(word.slice(0, -2));
  if (word.length > 4 && word.endsWith("ies")) forms.add(`${word.slice(0, -3)}y`);
  return forms;
}

/** The words of a title or mention that name the item, each with its singular forms: lower case, no accents, filler words and numbers dropped. */
const itemWords = (text: string): Set<string>[] =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== "" && !FILLER_WORDS.has(w) && !/^\d+$/.test(w))
    .map(singularForms);

const sameWord = (a: Set<string>, b: Set<string>): boolean => [...a].some((form) => b.has(form));

/** Every word left in the mention is in the line's title; a mention with no words left names nothing. */
function mentionMatchesTitle(mention: string, title: string): boolean {
  const words = itemWords(mention);
  const titleWords = itemWords(title);
  return words.length > 0 && words.every((w) => titleWords.some((t) => sameWord(w, t)));
}

/** The mention is the line's title once both are normalised: the same words in the same order. */
function mentionIsTitle(mention: string, title: string): boolean {
  const words = itemWords(mention);
  const titleWords = itemWords(title);
  return words.length > 0 && words.length === titleWords.length && words.every((w, i) => sameWord(w, titleWords[i] ?? new Set()));
}

type LineItem = Snapshot["lineItems"][number];

/**
 * The lines a mention could name: on several lines, those whose titles hold all its words, narrowed
 * to the line whose title is the mention when more than one does, so "Ceramic Mug" is not lost
 * beside a "Ceramic Mug Lid".
 */
function linesForMention(lineItems: readonly LineItem[], mention: string): readonly LineItem[] {
  if (lineItems.length === 1) return lineItems;
  const matching = lineItems.filter((l) => mentionMatchesTitle(mention, l.title));
  return matching.length > 1 ? matching.filter((l) => mentionIsTitle(mention, l.title)) : matching;
}

/** Which lines a refund covers: the whole order, named lines with quantities, or no match. */
type LineMatch = { kind: "matched"; lines: RefundLines } | { kind: "unmatched" };

/**
 * A one-line order maps any mentioned item to that line; on several lines a mention matches a line
 * when all its words are in the line's title, and must name exactly one line, a title that is the
 * mention winning over titles that only contain it. Nothing mentioned means the whole order. A
 * quantity above what was bought on a line is no match.
 */
function matchRefundLines(lineItems: readonly LineItem[], mentioned: Extracted["lineItems"]): LineMatch {
  if (mentioned.length === 0) return { kind: "matched", lines: "whole_order" };
  const wanted = new Map<string, { line: LineItem; quantity: number }>();
  for (const item of mentioned) {
    const candidates = linesForMention(lineItems, item.title);
    if (candidates.length !== 1) return { kind: "unmatched" };
    const [line] = candidates;
    if (line === undefined) return { kind: "unmatched" };
    const quantity = (wanted.get(line.id)?.quantity ?? 0) + (item.quantity ?? line.quantity);
    if (quantity > line.quantity) return { kind: "unmatched" };
    wanted.set(line.id, { line, quantity });
  }
  return { kind: "matched", lines: [...wanted.values()].map(({ line, quantity }) => ({ lineItemId: line.id, quantity })) };
}

/** When a fulfillment was delivered: its `deliveredAt`, else its latest delivered event; null when neither is dated. */
export function deliveryDate(f: SnapshotFulfillment): string | null {
  if (f.deliveredAt !== null) return f.deliveredAt;
  const times = f.events.filter((e) => e.status === "DELIVERED").map((e) => e.happenedAt);
  return times.length === 0 ? null : times.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
}

const moneyValue = (m: { amount: string }): number => Number(m.amount);

/** Money, lines or the financial status says nothing is left to refund. */
const isFullyRefunded = (s: Snapshot): boolean =>
  s.financialStatus === "REFUNDED" ||
  (s.lineItems.length > 0 && s.lineItems.every((l) => l.refundedQuantity >= l.quantity)) ||
  (moneyValue(s.totals.orderTotal) > 0 && moneyValue(s.totals.totalRefunded) >= moneyValue(s.totals.orderTotal));

/** Some units are fulfilled and some are not, so a refund could cover units that may still ship. */
const isPartlyFulfilled = (s: Snapshot): boolean =>
  hasFulfilledItem(s) && (s.fulfillmentStatus === "PARTIALLY_FULFILLED" || s.lineItems.some((l) => l.unfulfilledQuantity > 0));

/** The match covers every unit of every line, which is the same as naming the whole order. */
const coversWholeOrder = (lineItems: readonly LineItem[], lines: RefundLines): boolean =>
  lines === "whole_order" || lineItems.every((l) => lines.some((w) => w.lineItemId === l.id && w.quantity >= l.quantity));

/** What a `refund_request` on a verified order comes to. */
type RefundOutcome =
  | { kind: "blocked" }
  /** The refund cannot be decided by the rules (part of an order to cancel, units that may still ship, an undated delivery): a person decides. */
  | { kind: "needs_review" }
  | { kind: "action"; action: PlannedAction; draft: DraftPlan }
  | { kind: "unmatched_item" }
  | { kind: "order_cancelled" }
  | { kind: "decline"; reason: RefundDeclineReason };

/**
 * A cancelled order is only declined (fully refunded) or noted as cancelled. Otherwise a fully refunded
 * order is declined, items that match no line ask which item, an unfulfilled order plans a cancel with
 * a refund, and a fulfilled one plans a refund once every fulfilled unit is delivered and the latest
 * delivery is inside the window.
 */
function planRefund(snapshot: Snapshot, input: RouteInput, refundWindowDays: number): RefundOutcome {
  if (snapshot.cancelledAt !== null) return isFullyRefunded(snapshot) ? { kind: "decline", reason: "already_refunded" } : { kind: "order_cancelled" };
  if (isFullyRefunded(snapshot)) return { kind: "decline", reason: "already_refunded" };

  const match = matchRefundLines(snapshot.lineItems, input.mentionedItems);
  if (match.kind === "unmatched") return { kind: "unmatched_item" };

  if (!hasFulfilledItem(snapshot)) {
    // orderCancel cannot cancel part of an order.
    if (!coversWholeOrder(snapshot.lineItems, match.lines)) return { kind: "needs_review" };
    const cancel = cancelAction(snapshot);
    return cancel.kind === "action" ? { kind: "action", action: cancel.action, draft: { kind: "confirm_cancel", tools: ALL_TOOLS } } : cancel;
  }

  if (isPartlyFulfilled(snapshot)) return { kind: "needs_review" };

  const shipped = snapshot.fulfillments.filter((f) => f.status === "SUCCESS");
  if (shipped.length === 0 || !shipped.every(isDelivered)) return { kind: "decline", reason: "not_delivered" };
  // A delivery with no date cannot be placed in the window. It is not declined, since the customer did receive the order.
  const deliveredAts = shipped.flatMap((f) => deliveryDate(f) ?? []);
  if (deliveredAts.length < shipped.length) return { kind: "needs_review" };
  if (!isInsideRefundWindow(deliveredAts, input.now, input.timeZone, refundWindowDays)) return { kind: "decline", reason: "outside_window" };
  return {
    kind: "action",
    action: { kind: "refund_order", orderId: snapshot.orderId, lines: match.lines },
    draft: { kind: "confirm_refund", tools: ALL_TOOLS },
  };
}

/** What an `address_change` request on a verified order comes to. */
type AddressOutcome =
  | { kind: "escalate"; code: ReasonCode }
  | { kind: "already_cancelled" }
  | { kind: "ask_full_address" }
  | { kind: "action"; action: PlannedAction };

/**
 * A cancelled order is only noted as cancelled. A partly or fully fulfilled order cannot change address.
 * The order must have a shipping address with a country, and a different country Escalates even when
 * the rest of the new address is incomplete.
 * Otherwise a missing part means asking for the full address, and a complete one plans the update.
 */
function planAddressChange(snapshot: Snapshot, input: RouteInput): AddressOutcome {
  const rules = input.policyConfig.addressChange;
  if (snapshot.cancelledAt !== null) return { kind: "already_cancelled" };
  if (rules.onlyBeforeFulfillment.value && hasFulfilledItem(snapshot)) return { kind: "escalate", code: "address_after_fulfillment" };

  const current = normaliseCountryCode(snapshot.shippingAddress?.countryCode ?? null);
  if (current === null) return { kind: "escalate", code: "no_shipping_address" };
  const requested = normaliseCountryCode(input.newAddress?.countryCode ?? null);
  if (rules.sameCountryOnly.value && requested !== null && requested !== current) return { kind: "escalate", code: "cross_country_address" };

  const complete = completeAddress(input.newAddress);
  if (complete.kind === "incomplete") return { kind: "ask_full_address" };
  return { kind: "action", action: { kind: "update_shipping_address", orderId: snapshot.orderId, address: complete.address } };
}

/**
 * Mail the model says isn't from a customer (an automated report, a notification, a newsletter):
 * always Escalate, never an Action or a Draft, whatever the Intents. The Operator usually closes it.
 */
export const NOT_A_CUSTOMER: RouteResult = { route: "escalate", reasonCodes: ["not_a_customer"], actions: [], draft: null };

/** Flags kept next to `not_a_customer`: a misjudged customer making one of these still needs a careful look. */
const NOT_CUSTOMER_RISK_FLAGS: readonly ModelFlag[] = ["chargeback", "legal", "abuse", "prompt_injection"];

export const isNotCustomer = (flags: readonly ModelFlag[]): boolean => flags.includes("not_customer");

/**
 * The Escalate for mail that isn't from a customer: `not_a_customer` first, then any risk flag's code
 * and `repeated_contact`, in the same order as any other Escalate. Reads no order.
 */
export function notCustomerRoute(input: ContactInput & { classification: Pick<Classification, "flags"> }): RouteResult {
  const risks = NOT_CUSTOMER_RISK_FLAGS.filter((flag) => input.classification.flags.includes(flag)).map((flag) => FLAG_CODES[flag]);
  const repeated: ReasonCode[] = isRepeatedContact(input) ? ["repeated_contact"] : [];
  return { ...NOT_A_CUSTOMER, reasonCodes: [...NOT_A_CUSTOMER.reasonCodes, ...risks, ...repeated] };
}

/** Chooses the Route and its Reason codes before any Draft. The Route is the strictest of its parts. */
export function route(input: RouteInput): RouteResult {
  const { verify, classification } = input;
  if (isNotCustomer(classification.flags)) return notCustomerRoute(input);
  // `other` carries no request of its own when a real Intent is present.
  const intents = classification.intents.filter((i) => i !== "other");

  const escalate = escalateCodes(input, intents);
  if (escalate.length > 0) return escalated(verify, escalate);

  const answers = intents.filter((i): i is ReadOnlyIntent => i === "order_status" || i === "policy_question");

  let level: Route = "auto";
  const codes: ReasonCode[] = [];
  const actions: PlannedAction[] = [];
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
      if (intents.includes("cancel_order")) {
        const cancel = planCancel(verify.snapshot, input.policyConfig);
        if (cancel.kind === "blocked") return escalated(verify, ["cancel_blocked"]);
        if (cancel.kind === "action") {
          level = "approval";
          codes.push("mutating_action");
          actions.push(cancel.action);
          draft = { kind: "confirm_cancel", tools: ALL_TOOLS };
        } else if (cancel.kind === "decline") {
          level = "approval";
          codes.push("policy_decline");
          draft = { kind: "decline_cancel", partly: isPartlyFulfilled(verify.snapshot), tools: ALL_TOOLS };
        } else {
          draft = { kind: "confirm_cancelled", tools: ALL_TOOLS };
        }
        break;
      }
      if (intents.includes("refund_request")) {
        const refund = planRefund(verify.snapshot, input, verify.refundWindowDays);
        if (refund.kind === "blocked") return escalated(verify, ["cancel_blocked"]);
        if (refund.kind === "needs_review") return escalated(verify, ["refund_needs_review"]);
        level = "approval";
        if (refund.kind === "action") {
          codes.push("mutating_action");
          actions.push(refund.action);
          draft = refund.draft;
        } else if (refund.kind === "unmatched_item") {
          codes.push("unmatched_item");
          draft = { kind: "ask_which_item", tools: ALL_TOOLS };
        } else if (refund.kind === "order_cancelled") {
          codes.push("order_cancelled");
          draft = { kind: "cancelled_refund", tools: ALL_TOOLS };
        } else {
          codes.push("policy_decline");
          draft = { kind: "decline_refund", reason: refund.reason, tools: ALL_TOOLS };
        }
        break;
      }
      if (intents.includes("address_change")) {
        const change = planAddressChange(verify.snapshot, input);
        if (change.kind === "escalate") return escalated(verify, [change.code]);
        if (change.kind === "already_cancelled") {
          level = "approval";
          codes.push("order_cancelled");
          draft = { kind: "confirm_cancelled", tools: ALL_TOOLS };
        } else if (change.kind === "action") {
          level = "approval";
          codes.push("mutating_action");
          actions.push(change.action);
          draft = { kind: "confirm_address_change", tools: ALL_TOOLS };
        } else {
          draft = { kind: "ask_full_address", tools: POLICY_ONLY };
        }
        break;
      }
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
  return { route: level, reasonCodes: unique(codes), actions, draft };
}
