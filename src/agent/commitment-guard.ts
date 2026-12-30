import type { ActionKind } from "../store/actions";
import { anyMatch, DONE, normalise, plannedOutcomes, PROMISED, type OrderFacts, type Outcome } from "./outcome-claims";

export type { OrderFacts };

/**
 * The commitment guard: finds things an Auto reply promises or states that nothing behind it supports.
 * English patterns only; the test table beside this file lists the real commitments caught and the
 * policy answers left alone. A false hit only moves a reply to Approval, so the patterns lean cautious.
 */

export const COMMITMENT_CATEGORIES = ["refund", "cancellation", "address", "money", "discount", "date"] as const;
export type CommitmentCategory = (typeof COMMITMENT_CATEGORIES)[number];

export interface CommitmentBacking {
  /** Every tool output the Draft received, rendered as the model saw it. */
  toolOutput: string;
  /** Kinds of the Actions the Run plans. */
  plannedKinds: readonly ActionKind[];
  /** The planned Actions' payloads, as JSON text. */
  payloads: string;
  /** The reply answers a policy question and cites a Policy section it fetched. */
  citedPolicyAnswer: boolean;
  /** The verified order is already cancelled (the Snapshot's `cancelledAt`). */
  alreadyCancelled: boolean;
  /** The verified order already has a refund (the Snapshot's refunds list). */
  alreadyRefunded: boolean;
}

const MONEY = /(?:[$€£]\s?\d[\d,]*(?:\.\d+)?)|(?:\b(?:usd|eur|gbp|cad)\s?\d[\d,]*(?:\.\d+)?)|(?:\b\d[\d,]*(?:\.\d+)?\s?(?:dollars|usd|eur|euros|gbp|pounds)\b)/gi;
// A promise inside a conditional sentence ("if it is approved, we will refund ...") describes the policy, not this order.
const CONDITIONAL = /\b(?:if|once|when|after|provided|unless)\b/i;

const DISCOUNTS: RegExp[] = [
  /\b(?<k>\d{1,3}\s?%)\s*(?:off|discount)/gi,
  /\b(?<k>\d{1,3}\s+percent)\s+(?:off|discount)/gi,
  /(?<k>[$€£]\s?\d[\d,]*(?:\.\d+)?)\s+off\b/gi,
  /\b(?<k>half|a\s+percentage)\s+off\b/gi,
  /\b(?:add|apply|give|offer|issue|grant|provide)\w*\b[^.!?]{0,30}\b(?<k>credit)\b(?!\s+card)/gi,
  /\b(?<k>discount|promo(?:tion(?:al)?)?|coupon|voucher)\s+code\b/gi,
  /\b(?:offer|give|send|provide|apply|issue|grant|add)\w*\b[^.!?]{0,40}\b(?<k>discount|coupon|voucher|store\s+credit|gift\s+card|free\s+shipping|promo)/gi,
];
const NEGATION = /\b(?:not|never|no|cannot|unable)\b|n't/i;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_NAME = String.raw`(?<mon>jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
const MONTH_DAY = new RegExp(String.raw`\b${MONTH_NAME}\.?\s+(?<day>\d{1,2})(?:st|nd|rd|th)?\b`, "gi");
const DAY_MONTH = new RegExp(String.raw`\b(?<day>\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH_NAME}\b`, "gi");
const WEEKDAY_PROMISE = /\b(?:by|on|before|until|next|this|no\s+later\s+than)\s+(?<wd>sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi;
// A weekday right after an arrival word, with no "by" or "on": "it should be there Monday".
const WEEKDAY_ARRIVAL =
  /\b(?:arrive|arrives|arrival|delivered|delivery|be\s+there|be\s+with\s+you|ship|shipped|dispatched)\b[^.!?;]{0,30}?\b(?<wd>sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi;
const RELATIVE_PROMISE = [
  /\b(?:by|before|until)\s+(?:tomorrow|tonight|today|next\s+week|(?:the|this)\s+weekend|the\s+end\s+of\s+(?:the\s+)?(?:day|week))\b/i,
  /\b(?:arrive|arrives|arrival|delivered|delivery|be\s+there|be\s+with\s+you|ship|shipped|dispatched)\b[^.!?]{0,30}\b(?:tomorrow|tonight|today|next\s+week|this\s+week|this\s+weekend)\b/i,
];
const SPAN_VALUES = /(?<a>\d+)(?:\s*(?:-|to)\s*(?<b>\d+))?\s+(?:business\s+|working\s+)?(?:days?|hours?|weeks?)\b/gi;
const SPAN = /\b(?:within|in)\s+(?<a>\d+)(?:\s*(?:-|to)\s*(?<b>\d+))?\s+(?:business\s+|working\s+)?(?:days?|hours?|weeks?)\b/gi;

const monthNumber = (name: string): number => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;

const toNumber = (raw: string): number => Number(raw.replace(/[^\d.]/g, ""));

/**
 * Amounts the backing states: whole-string numbers in the JSON (the tools and builders render money as
 * strings such as "24.0") and currency-marked figures in text. A digit inside a date or a quantity never counts.
 */
function amountsIn(text: string): Set<number> {
  const found = new Set<number>();
  for (const m of text.matchAll(/"(\d+(?:\.\d+)?)"/g)) found.add(Number(m[1]));
  for (const m of text.matchAll(MONEY)) found.add(toNumber(m[0]));
  return found;
}

/** Day, hour and week spans the backing states, such as "within 30 days" in a Policy section. */
function spansIn(text: string): Set<number> {
  const found = new Set<number>();
  for (const m of text.matchAll(SPAN_VALUES)) for (const v of [m.groups?.a, m.groups?.b]) if (v !== undefined) found.add(Number(v));
  return found;
}

const monthDayKey = (m: RegExpMatchArray): string => `${monthNumber(m.groups?.mon ?? "")}-${Number(m.groups?.day ?? "")}`;


interface DateFacts {
  isoDates: Set<string>;
  monthDays: Set<string>;
  weekdays: Set<string>;
}

/** Dates in the backing: tool output renders them as `YYYY-MM-DD`, so the weekday follows from the date. */
function datesIn(text: string): DateFacts {
  const facts: DateFacts = { isoDates: new Set(), monthDays: new Set(), weekdays: new Set() };
  for (const m of text.matchAll(ISO_DATE)) {
    const [iso, y, mo, d] = [m[0], Number(m[1]), Number(m[2]), Number(m[3])];
    facts.isoDates.add(iso);
    facts.monthDays.add(`${mo}-${d}`);
    facts.weekdays.add(WEEKDAYS[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()] ?? "");
  }
  for (const re of [MONTH_DAY, DAY_MONTH]) {
    for (const m of text.matchAll(re)) facts.monthDays.add(monthDayKey(m));
  }
  return facts;
}

/** A promise pattern hit, ignoring conditional sentences when the reply is a cited policy answer. */
function isPromised(patterns: readonly RegExp[], text: string, citedPolicyAnswer: boolean): boolean {
  const sentences = text.split(/(?<=[.!?])\s+/);
  return sentences.some((s) => anyMatch(patterns, s) && !(citedPolicyAnswer && CONDITIONAL.test(s)));
}

/**
 * A refund, cancellation or address change the reply promises or states as done that no planned Action
 * makes. Stating as done a cancel or refund the order already has is backed by the order itself.
 */
function hasUnbackedOutcome(outcome: Outcome, text: string, backing: CommitmentBacking): boolean {
  const promised = isPromised(PROMISED[outcome], text, backing.citedPolicyAnswer);
  const done = anyMatch(DONE[outcome], text);
  if (!promised && !done) return false;
  // Every planned payload is checked for a refund method, as the backing keeps them as one text.
  if (plannedOutcomes(backing.plannedKinds.map((kind) => ({ kind, payload: backing.payloads }))).has(outcome)) return false;
  const already = (outcome === "cancellation" && backing.alreadyCancelled) || (outcome === "refund" && backing.alreadyRefunded);
  return !(done && !promised && already);
}

function hasUnbackedAmount(text: string, backing: string): boolean {
  const known = amountsIn(backing);
  return [...text.matchAll(MONEY)].some((m) => !known.has(toNumber(m[0])));
}

/** A discount offer is never backed: no tool or planned Action can grant one, whatever its output says. */
function offersDiscount(text: string): boolean {
  for (const re of DISCOUNTS) {
    for (const m of text.matchAll(re)) {
      if (!NEGATION.test(text.slice(Math.max(0, m.index - 25), m.index + m[0].length))) return true;
    }
  }
  return false;
}

// A clause that refuses to promise: "I can't confirm whether…", "I'm unable to promise…", "there's no guarantee…".
const REFUSAL =
  /\b(?:can(?:'t|not)|could(?:n't|\s+not)|unable\s+to|not\s+able\s+to|won't\s+be\s+able\s+to)\s+(?:\w+\s+){0,2}?(?:confirm|promise|guarantee|commit\s+to|say\s+for\s+sure)\b|\bno\s+guarantee\b|\bnot\s+guaranteed\b/i;
// Where one clause ends and the next begins. A refusal covers only its own clause, so in
// "I can't confirm the exact date, but it will arrive by Friday" the promise after "but" still counts.
const CLAUSE_BREAK = /(?<=[.!?;])\s+|,\s*(?=(?:but|and|so|though|although|however|yet)\b)|\s+(?=but\b)/gi;

/** Dates the reply states or promises without backing, leaving out any clause that refuses to promise. */
function hasUnbackedDate(text: string, backing: string): boolean {
  return text
    .split(CLAUSE_BREAK)
    .filter((clause) => !REFUSAL.test(clause))
    .some((clause) => clauseHasUnbackedDate(clause, backing));
}

function clauseHasUnbackedDate(text: string, backing: string): boolean {
  const facts = datesIn(backing);
  const known = spansIn(backing);
  for (const m of text.matchAll(ISO_DATE)) if (!facts.isoDates.has(m[0])) return true;
  for (const re of [MONTH_DAY, DAY_MONTH]) {
    for (const m of text.matchAll(re)) if (!facts.monthDays.has(monthDayKey(m))) return true;
  }
  for (const re of [WEEKDAY_PROMISE, WEEKDAY_ARRIVAL]) {
    for (const m of text.matchAll(re)) if (!facts.weekdays.has((m.groups?.wd ?? "").toLowerCase())) return true;
  }
  if (anyMatch(RELATIVE_PROMISE, text)) return true;
  for (const m of text.matchAll(SPAN)) {
    const values = [m.groups?.a, m.groups?.b].filter((v): v is string => v !== undefined).map(Number);
    if (values.some((v) => !known.has(v))) return true;
  }
  return false;
}

/**
 * Renders what backs a reply: every tool output and the planned Actions' payloads as text, and the
 * verified order's typed facts for claims about what has already happened.
 */
export function commitmentBacking(
  toolOutputs: readonly unknown[],
  actions: readonly { kind: ActionKind; payload?: unknown }[],
  citedPolicyAnswer: boolean,
  order: OrderFacts | null = null,
): CommitmentBacking {
  return {
    toolOutput: toolOutputs.map((o) => JSON.stringify(o)).join(" "),
    plannedKinds: actions.map((a) => a.kind),
    payloads: actions.map((a) => JSON.stringify(a.payload ?? null)).join(" "),
    citedPolicyAnswer,
    alreadyCancelled: order?.cancelledAt != null,
    alreadyRefunded: (order?.refunds?.length ?? 0) > 0,
  };
}

/** The categories of commitment the reply makes without backing. Empty means nothing to flag. */
export function findUnbackedCommitments(reply: string, backing: CommitmentBacking): CommitmentCategory[] {
  const text = normalise(reply);
  const support = `${backing.toolOutput} ${backing.payloads}`;
  const found: CommitmentCategory[] = [];
  for (const outcome of ["refund", "cancellation", "address"] as const) if (hasUnbackedOutcome(outcome, text, backing)) found.push(outcome);
  if (hasUnbackedAmount(text, support)) found.push("money");
  if (offersDiscount(text)) found.push("discount");
  if (hasUnbackedDate(text, support)) found.push("date");
  return found;
}
