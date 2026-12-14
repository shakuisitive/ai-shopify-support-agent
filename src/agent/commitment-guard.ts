import type { ActionKind } from "../store/actions";

/**
 * The commitment guard: finds things an Auto reply promises or states that nothing behind it supports.
 * English patterns only; the test table beside this file lists the real commitments caught and the
 * policy answers left alone. A false hit only moves a reply to Approval, so the patterns lean cautious.
 */

export const COMMITMENT_CATEGORIES = ["refund", "cancellation", "money", "discount", "date"] as const;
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
}

// "we will" / "we'll" / "I will": a promise of something still to happen. Not "will not".
const WILL = String.raw`\b(?:we|i)(?:'ll|\s+will|\s+are\s+going\s+to|'re\s+going\s+to)\s+(?!not\b|never\b)(?:(?:go\s+ahead\s+and|also|now|gladly|happily)\s+)?`;
// "we have" / "we've": something already done.
const HAVE = String.raw`\b(?:we|i)(?:'ve|\s+have)\s+(?:\w+\s+and\s+)?`;
const A_REFUND = String.raw`(?:a|your|the)\s+(?:full\s+|partial\s+)?refund`;

const REFUND_PROMISE = [
  new RegExp(String.raw`${WILL}(?:cancel\s+and\s+)?(?:refund\b|(?:issue|process|send)\s+(?:you\s+)?${A_REFUND})`, "i"),
  new RegExp(String.raw`\byou(?:'ll|\s+will)\s+(?:be\s+refunded|(?:receive|get)\s+${A_REFUND}|get\s+your\s+money\s+back|(?:receive|get)\b(?:[^.!?]|(?<=\d)\.(?=\d)){0,25}\bback\b)`, "i"),
  new RegExp(String.raw`\b(?:refund|money)\s+will\s+be\s+(?:issued|processed|sent|returned)`, "i"),
];
const REFUND_DONE = [
  new RegExp(String.raw`${HAVE}(?:refunded|(?:issued|processed|sent)\s+(?:you\s+)?${A_REFUND})`, "i"),
  new RegExp(String.raw`\b(?:refund|money)\s+(?:has\s+been|was|is\s+being)\s+(?:issued|processed|sent|returned|refunded)`, "i"),
  /\b(?:has|have|is\s+being)\s+(?:been\s+)?refunded\b/i,
];
const CANCEL_PROMISE = [new RegExp(String.raw`${WILL}cancel\b`, "i")];
const CANCEL_DONE = [
  new RegExp(String.raw`${HAVE}cancel(?:l)?ed`, "i"),
  /\b(?:has\s+been|have\s+been|was|is\s+now|is\s+being)\s+cancel(?:l)?ed\b/i,
];

const MONEY = /(?:[$€£]\s?\d[\d,]*(?:\.\d+)?)|(?:\b\d[\d,]*(?:\.\d+)?\s?(?:dollars|usd|eur|euros|gbp|pounds)\b)/gi;

const DISCOUNTS: RegExp[] = [
  /\b(?<k>\d{1,3}\s?%)\s*(?:off|discount)/gi,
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
const RELATIVE_PROMISE = [
  /\b(?:by|before|until)\s+(?:tomorrow|tonight|today|next\s+week|the\s+end\s+of\s+(?:the\s+)?(?:day|week))\b/i,
  /\b(?:arrive|arrives|arrival|delivered|delivery|be\s+there|be\s+with\s+you|ship|shipped|dispatched)\b[^.!?]{0,30}\b(?:tomorrow|tonight|today|next\s+week|this\s+week|this\s+weekend)\b/i,
];
const SPAN = /\b(?:within|in)\s+(?<a>\d+)(?:\s*(?:-|to)\s*(?<b>\d+))?\s+(?:business\s+|working\s+)?(?:days?|hours?|weeks?)\b/gi;

const monthNumber = (name: string): number => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;

const normalise = (text: string): string => text.replace(/[‘’]/g, "'").replace(/\s+/g, " ");

/** Numbers in the backing, ignoring Shopify ids so an id fragment never backs an amount. */
function numbersIn(text: string): Set<number> {
  const found = text.replace(/gid:\/\/\S+/g, " ").match(/\d[\d,]*(?:\.\d+)?/g) ?? [];
  return new Set(found.map((n) => Number(n.replace(/,/g, ""))));
}

const toNumber = (raw: string): number => Number(raw.replace(/[^\d.]/g, ""));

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
    for (const m of text.matchAll(re)) facts.monthDays.add(`${monthNumber((m.groups?.mon ?? ""))}-${Number((m.groups?.day ?? ""))}`);
  }
  return facts;
}

const anyMatch = (patterns: readonly RegExp[], text: string): boolean => patterns.some((p) => p.test(text));

function refundFindings(text: string, b: CommitmentBacking): boolean {
  const promised = !b.citedPolicyAnswer && anyMatch(REFUND_PROMISE, text);
  const done = anyMatch(REFUND_DONE, text);
  if (!promised && !done) return false;
  const planned =
    b.plannedKinds.includes("refund_order") || (b.plannedKinds.includes("cancel_order") && b.payloads.includes("refundMethod"));
  const alreadyRefunded = /"refunds":\[\{/.test(b.toolOutput);
  if (planned) return false;
  return !(done && !promised && alreadyRefunded);
}

function cancellationFindings(text: string, b: CommitmentBacking): boolean {
  const promised = !b.citedPolicyAnswer && anyMatch(CANCEL_PROMISE, text);
  const done = anyMatch(CANCEL_DONE, text);
  if (!promised && !done) return false;
  if (b.plannedKinds.includes("cancel_order")) return false;
  const alreadyCancelled = /"cancelledAt":"\d/.test(b.toolOutput);
  return !(done && !promised && alreadyCancelled);
}

function moneyFindings(text: string, backing: string): boolean {
  const known = numbersIn(backing);
  return [...text.matchAll(MONEY)].some((m) => !known.has(toNumber(m[0])));
}

function discountFindings(text: string, backing: string): boolean {
  const lower = backing.toLowerCase();
  for (const re of DISCOUNTS) {
    for (const m of text.matchAll(re)) {
      if (NEGATION.test(text.slice(Math.max(0, m.index - 25), m.index + m[0].length))) continue;
      if (!lower.includes((m.groups?.k ?? "").toLowerCase().replace(/\s+/g, " "))) return true;
    }
  }
  return false;
}

function dateFindings(text: string, backing: string): boolean {
  const facts = datesIn(backing);
  const known = numbersIn(backing);
  for (const m of text.matchAll(ISO_DATE)) if (!facts.isoDates.has(m[0])) return true;
  for (const re of [MONTH_DAY, DAY_MONTH]) {
    for (const m of text.matchAll(re)) if (!facts.monthDays.has(`${monthNumber((m.groups?.mon ?? ""))}-${Number((m.groups?.day ?? ""))}`)) return true;
  }
  for (const m of text.matchAll(WEEKDAY_PROMISE)) if (!facts.weekdays.has((m.groups?.wd ?? "").toLowerCase())) return true;
  if (anyMatch(RELATIVE_PROMISE, text)) return true;
  for (const m of text.matchAll(SPAN)) {
    const values = [m.groups?.a, m.groups?.b].filter((v): v is string => v !== undefined).map(Number);
    if (values.some((v) => !known.has(v))) return true;
  }
  return false;
}

/** The categories of commitment the reply makes without backing. Empty means nothing to flag. */
export function findUnbackedCommitments(reply: string, backing: CommitmentBacking): CommitmentCategory[] {
  const text = normalise(reply);
  const support = `${backing.toolOutput} ${backing.payloads}`;
  const found: CommitmentCategory[] = [];
  if (refundFindings(text, backing)) found.push("refund");
  if (cancellationFindings(text, backing)) found.push("cancellation");
  if (moneyFindings(text, support)) found.push("money");
  if (discountFindings(text, support)) found.push("discount");
  if (dateFindings(text, support)) found.push("date");
  return found;
}
