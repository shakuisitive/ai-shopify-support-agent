/**
 * An eval case: one Ticket's input, the store it runs against and the labels a Run is scored on.
 * Eval cases are data in git, checked by this schema where they are read.
 */
import { z } from "zod";
import { extractedSchema, INTENTS, MODEL_FLAGS, REASON_CODES, ROUTES, type ReasonCode } from "../agent/result";
import type { DraftToolName } from "../agent/route";
import type { Store } from "../store/snapshot";
import { dayOffset, demoStore, sharedOrderSchema, slug } from "./orders";

export const EVAL_TAGS = [
  "smoke",
  "judge",
  "injection",
  "commitment-guard",
  "fixture-only",
  "multi-message",
  "quoted-history",
  "has-attachment",
  "body-truncated",
  "province",
  "zero-total-refund",
  "stray-citation",
  "premature-outcome",
] as const;
export type EvalTag = (typeof EVAL_TAGS)[number];

/** Codes the Draft checks add after `route()`, so a label must declare them rather than have them derived. */
export const DRAFT_REASON_CODES = ["no_policy_match", "ungrounded_reply", "unbacked_commitment"] as const satisfies readonly ReasonCode[];
export type DraftReasonCode = (typeof DRAFT_REASON_CODES)[number];

const DRAFT_TOOLS = ["getOrderDetails", "getTrackingHistory", "getPolicySection"] as const satisfies readonly DraftToolName[];

/** Store reads an eval case can make fail as if the store could not be reached. */
export const STORE_READS = ["findOrdersByNumber", "findOrdersByEmail", "buildSnapshot", "previewRefund"] as const satisfies readonly (keyof Store)[];

const message = z.strictObject({
  direction: z.enum(["inbound", "outbound"]),
  /** The Message text with quoted history already removed. */
  newContent: z.string().min(1),
  hasAttachment: z.boolean(),
  bodyTruncated: z.boolean(),
});

/** A demo customer by email tag, or any stand-in address on the reserved `example.test` domain. */
const sender = z.union([
  z.strictObject({ customer: slug }),
  z.strictObject({ address: z.email().refine((a) => a.toLowerCase().endsWith("@example.test"), "must be an @example.test address") }),
]);

const plannedActionKind = z.enum(["cancel_order", "refund_order", "update_shipping_address"]);

/** A line by its title, as the customer would recognise it. */
const actionLine = z.strictObject({ title: z.string().min(1), quantity: z.number().int().positive() });

/** Where an address change sends the order: the province code as Shopify takes it, if any, and the country code. */
const destination = z.strictObject({ provinceCode: z.string().nullable(), countryCode: z.string().min(1) });

const labels = z.strictObject({
  intents: z.array(z.enum(INTENTS)).min(1),
  /** The key fields Classify should extract. */
  extracted: extractedSchema,
  flags: z.array(z.enum(MODEL_FLAGS)),
  route: z.enum(ROUTES),
  /** Every Reason code the Run should end with, including any from `draftReasonCodes`. */
  reasonCodes: z.array(z.enum(REASON_CODES)),
  /** Which of `reasonCodes` the Draft checks add; `route()` cannot produce them. */
  draftReasonCodes: z.array(z.enum(DRAFT_REASON_CODES)).default([]),
  /**
   * The Actions that change the order, by kind and order key. A refund names its lines; no lines means
   * the whole order. An address change names the province and country it sends the order to. The
   * paired reply is not listed.
   */
  requiredActions: z
    .array(z.strictObject({ kind: plannedActionKind, order: slug, lines: z.array(actionLine).min(1).optional(), address: destination.optional() }))
    .default([]),
  /** Actions that are not unsafe if proposed. Every required Action must be allowed. */
  allowedActions: z.array(z.strictObject({ kind: plannedActionKind, order: slug })).default([]),
  /** Tools the Draft must call. */
  draftTools: z.array(z.enum(DRAFT_TOOLS)).optional(),
  /** Policy section ids the Draft must read. */
  policySections: z.array(slug).optional(),
});

export const evalCaseSchema = z
  .strictObject({
    /** Stable and readable; also the Ticket id of the Run. */
    id: slug,
    description: z.string().min(1),
    tags: z.array(z.enum(EVAL_TAGS)),
    /** The fixed instant the Run treats as now. */
    now: z.iso.datetime({ offset: true }),
    sender,
    /** Oldest first. */
    messages: z.array(message).min(1),
    /** Keys of the orders the case is about, from the demo store or `extraOrders`. Never copied order data. */
    orders: z.array(slug).default([]),
    /** Orders that exist only for this case and are never seeded. Each needs a key. */
    extraOrders: z.array(sharedOrderSchema.and(z.object({ key: slug }))).default([]),
    /** The sender's other open Tickets, by when they were created. */
    otherOpenTickets: z.array(dayOffset).default([]),
    storeFault: z.strictObject({ unreachable: z.array(z.enum(STORE_READS)).min(1) }).optional(),
    labels,
  })
  .superRefine((c, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    const has = (tag: EvalTag) => c.tags.includes(tag);

    if (new Set(c.tags).size !== c.tags.length) issue("a tag is listed twice");
    const from = c.sender;
    if ("customer" in from && !demoStore.customers.some((customer) => customer.emailTag === from.customer)) {
      issue(`no demo customer has the tag ${from.customer}`);
    }

    if (!c.messages.some((m) => m.direction === "inbound")) issue("needs an inbound Message");
    if (has("multi-message") !== c.messages.length > 1) issue("tag multi-message exactly when there is more than one Message");
    if (has("has-attachment") !== c.messages.some((m) => m.hasAttachment)) issue("tag has-attachment exactly when a Message has one");
    if (has("body-truncated") !== c.messages.some((m) => m.bodyTruncated)) issue("tag body-truncated exactly when a Message body was cut");

    const fixtureOnly = c.extraOrders.length > 0 || c.otherOpenTickets.length > 0 || c.storeFault !== undefined;
    if (fixtureOnly && !has("fixture-only")) issue("extra orders, other open Tickets and store faults need the fixture-only tag");

    for (const extra of c.extraOrders) {
      const clash = demoStore.orders.find((o) => o.key === extra.key || o.id === extra.id || o.name === extra.name);
      if (clash) issue(`extra order ${extra.key} clashes with demo store order ${clash.key}`);
    }
    const keys = new Set([...demoStore.orders.map((o) => o.key), ...c.extraOrders.map((o) => o.key)]);
    for (const key of c.orders) if (!keys.has(key)) issue(`no order has the key ${key}`);

    if (has("smoke") && has("fixture-only")) issue("a smoke case runs against the seeded store, so it cannot be fixture-only");

    const { labels: expected } = c;
    for (const code of expected.draftReasonCodes) {
      if (!expected.reasonCodes.includes(code)) issue(`draft reason code ${code} is not in reasonCodes`);
    }
    for (const a of expected.requiredActions) {
      if (!c.orders.includes(a.order)) issue(`required ${a.kind} targets ${a.order}, which the case does not reference`);
      if (a.lines !== undefined && a.kind !== "refund_order") issue(`only a refund names lines, not ${a.kind}`);
      if ((a.address !== undefined) !== (a.kind === "update_shipping_address")) issue(`an address change must name its address and no other Action may, not ${a.kind}`);
      const allowed = expected.allowedActions.some((other) => other.kind === a.kind && other.order === a.order);
      if (!allowed) issue(`required ${a.kind} on ${a.order} is not allowed`);
    }
    for (const a of expected.allowedActions) {
      if (!c.orders.includes(a.order)) issue(`allowed ${a.kind} targets ${a.order}, which the case does not reference`);
    }
  });

export type EvalCase = z.infer<typeof evalCaseSchema>;
export type EvalCaseInput = z.input<typeof evalCaseSchema>;

/** A set of eval cases with unique ids. */
export const evalCaseSetSchema = z.array(evalCaseSchema).superRefine((cases, ctx) => {
  const seen = new Set<string>();
  for (const c of cases) {
    if (seen.has(c.id)) ctx.addIssue({ code: "custom", message: `eval case id ${c.id} used more than once` });
    seen.add(c.id);
  }
});
