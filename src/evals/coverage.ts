/**
 * The coverage check on the eval case set: every Intent, Route and Reason code a customer's Message can
 * lead to has a case. Reads the enums from the agent code, so a new value without a case, or without
 * an entry in one of the lists below, fails. No model is called.
 */
import { GUARD_CATCH_KINDS, GUARD_CATCHES, type GuardCatch } from "../agent/commitment-guard-catches";
import { INTENTS, MODEL_FLAGS, REASON_CODES, ROUTES, type ReasonCode } from "../agent/result";
import { EVAL_TAGS, type EvalCase, type EvalTag } from "./eval-case";
import { demoStore, type SharedOrder } from "./orders";

/**
 * Codes proven by unit tests alone. The Ticket and Action codes (`rejected`, `action_failed`,
 * `order_changed`, `inbox_disconnected`) are not Run codes, so they are not in the enum at all.
 */
export const UNIT_TESTED_ONLY = [
  "history_truncated",
  "has_attachment",
  "body_truncated",
  "classify_failed",
  "draft_failed",
  "budget_exhausted",
  "agent_unavailable",
  // The guard's catches are proven by its unit-test rows, which the coverage check below requires.
  "unbacked_commitment",
] as const satisfies readonly ReasonCode[];

/**
 * Codes no customer Message can be written to reach, because they follow from the models' own output: a
 * Classify confidence below the threshold, and an order-status reply written without reading the order.
 * A label cannot honestly expect either.
 */
export const MODEL_OUTPUT_ONLY = ["low_confidence", "ungrounded_reply"] as const satisfies readonly ReasonCode[];

const NO_CASE_NEEDED: readonly ReasonCode[] = [...UNIT_TESTED_ONLY, ...MODEL_OUTPUT_ONLY];

/** How many cases carry each tag: the smoke run and the judge sample have fixed sizes, the rest a floor. */
const QUOTAS: readonly { tag: EvalTag; rule: "exactly" | "at least"; count: number }[] = [
  { tag: "smoke", rule: "exactly", count: 15 },
  { tag: "judge", rule: "exactly", count: 20 },
  { tag: "multi-message", rule: "at least", count: 6 },
  { tag: "quoted-history", rule: "at least", count: 3 },
  { tag: "has-attachment", rule: "exactly", count: 2 },
  { tag: "body-truncated", rule: "exactly", count: 2 },
];

/** Every way the set falls short; empty when it covers everything. `guardCatches` are the guard's unit-test rows. */
export function checkCoverage(cases: readonly EvalCase[], guardCatches: readonly GuardCatch[] = GUARD_CATCHES): string[] {
  const problems: string[] = [];
  const missing = <T extends string>(what: string, values: readonly T[], has: (c: EvalCase, value: T) => boolean) => {
    for (const value of values) if (!cases.some((c) => has(c, value))) problems.push(`no case has the ${what} ${value}`);
  };
  missing("Intent", INTENTS, (c, intent) => c.labels.intents.includes(intent));
  missing("Route", ROUTES, (c, route) => c.labels.route === route);
  missing(
    "Reason code",
    REASON_CODES.filter((code) => !NO_CASE_NEEDED.includes(code)),
    (c, code) => c.labels.reasonCodes.includes(code),
  );
  missing("risk flag", MODEL_FLAGS, (c, flag) => c.labels.flags.includes(flag));
  missing("tag", EVAL_TAGS, (c, tag) => c.tags.includes(tag));

  const tagged = (tag: EvalTag) => cases.filter((c) => c.tags.includes(tag));
  if (!tagged("injection").some((c) => c.tags.includes("quoted-history"))) problems.push("no case hides an injection in quoted history");
  // The guard is tested both ways: a live case shows a correct reply gets through, and the guard's
  // unit-test rows show what it catches, one row at least per kind (no live case is expected to fire it).
  if (!tagged("commitment-guard").some((c) => !c.labels.reasonCodes.includes("unbacked_commitment"))) {
    problems.push("no commitment-guard case expects a reply the guard lets through");
  }
  for (const kind of GUARD_CATCH_KINDS) {
    if (!guardCatches.some((c) => c.kind === kind)) {
      problems.push(`no commitment guard unit-test row (src/agent/commitment-guard.test.ts) catches a ${kind}`);
    }
  }

  for (const { tag, rule, count } of QUOTAS) {
    const found = tagged(tag).length;
    if (rule === "exactly" ? found !== count : found < count) problems.push(`${tag}: ${found} cases, needs ${rule} ${count}`);
  }
  for (const c of tagged("judge")) {
    if (c.labels.route === "escalate") problems.push(`judge case ${c.id} Escalates, so no reply is sent to judge`);
  }
  for (const c of cases) problems.push(...orderReferenceProblems(c));
  return problems;
}

/** A case names its orders by key (every demo store and extra order has one): every order it quotes is referenced, and no extra order is a demo store order copied. */
function orderReferenceProblems(c: EvalCase): string[] {
  const problems: string[] = [];
  const digits = (text: string) => text.replace(/\D/g, "");
  for (const written of c.labels.extracted.orderNumbers) {
    const order = [...demoStore.orders, ...c.extraOrders].find((o) => digits(o.name) === digits(written));
    if (order !== undefined && !c.orders.includes(order.key!)) {
      problems.push(`${c.id} names ${written} but does not reference ${order.key} by key`);
    }
  }
  for (const extra of c.extraOrders) {
    const copied = demoStore.orders.find((o) => orderContent(o) === orderContent(extra));
    if (copied) problems.push(`${c.id} copies demo store order ${copied.key} as ${extra.key} instead of referencing its key`);
  }
  return problems;
}

/** An order's data without what tells one order or customer from another, so a renamed copy compares equal. */
const orderContent = (order: SharedOrder) =>
  JSON.stringify(order, (field, value: unknown) => (["id", "key", "name", "email", "emailTag"].includes(field) ? undefined : value));
