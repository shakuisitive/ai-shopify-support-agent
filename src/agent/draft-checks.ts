import type { ActionKind } from "../store/actions";
import { commitmentBacking, findUnbackedCommitments, type OrderFacts } from "./commitment-guard";
import { ROUTES, type DraftResult, type DraftToolResult, type ReasonCode, type Route } from "./result";
import { floorCodes, type FloorFacts, type ReadOnlyIntent } from "./route";

export interface DraftChecksInput {
  /** The Route and codes `route()` chose before the Draft. */
  route: Route;
  reasonCodes: readonly ReasonCode[];
  /** The read-only Intents the Draft answers; empty when the Draft only asks a question or hands off. */
  answers: readonly ReadOnlyIntent[];
  reply: DraftResult;
  toolResults: readonly DraftToolResult[];
  /** The verified order, or null when none was verified. */
  snapshot: ({ fulfillments: readonly unknown[] } & OrderFacts) | null;
  /** The Actions the Run plans; the payload is what the executor will send. */
  actions: readonly { kind: ActionKind; payload?: unknown }[];
  /** Facts that floor the Route at Approval. */
  floors: FloorFacts;
}

export interface DraftChecksResult {
  route: Route;
  reasonCodes: ReasonCode[];
}

const rank = (route: Route): number => ROUTES.indexOf(route);
const strictest = (a: Route, b: Route): Route => (rank(a) >= rank(b) ? a : b);

/**
 * Phrases a reply uses to say the Store policy does not answer the question. Each is judged within one
 * sentence that also names the Store policy (or its terms, information or details), so a rule such as
 * "return shipping is not covered" is not read as a gap. The test table beside this file lists both directions.
 */
const POLICY_SUBJECT = /\b(?:polic(?:y|ies)|terms|section|guidelines|information|details)\b/i;
const GAP_PATTERNS_NEEDING_SUBJECT: readonly RegExp[] = [
  /\b(?:does(?:n't| not)|do(?:n't| not)|did(?:n't| not)|is(?:n't| not)|are(?:n't| not)|was(?:n't| not)|can(?:'t|not)|couldn't|could not)\s+(?:\w+\s+){0,2}?(?:specif(?:y|ied)|cover(?:ed)?|mention(?:ed)?|address(?:ed)?|say|stated?|defined?|includ(?:e|ed)|list(?:ed)?|contain|provide[d]?|outline[d]?|describe[d]?|spell\s+out|find)\b/i,
  /\bno\s+(?:specific\s+|further\s+|other\s+)?(?:information|details|reference)\b/i,
];
/** Phrases that only make sense about the Store policy, so they count without naming it. */
const GAP_PATTERNS_ANYWHERE: readonly RegExp[] = [
  /\bno\s+mention\b/i,
  /\bmakes?\s+no\s+mention\b/i,
  /\b(?:unable\s+to|(?:can't|cannot|couldn't|could\s+not))\s+find\b/i,
  // The hand-off the Draft prompt asks for when the sections read do not answer the question.
  /\b(?:(?:a\s+)?member\s+of\s+(?:our|the)\s+team|(?:our|the|a)\s+team(?:\s+member)?)\s+will\s+confirm\b/i,
];

/** True when the reply says the Store policy does not cover, specify or mention something. */
export function claimsPolicyGap(reply: string): boolean {
  const sentences = reply.replace(/[‘’]/g, "'").split(/(?<=[.!?])\s+/);
  return sentences.some(
    (s) => GAP_PATTERNS_ANYWHERE.some((p) => p.test(s)) || (POLICY_SUBJECT.test(s) && GAP_PATTERNS_NEEDING_SUBJECT.some((p) => p.test(s))),
  );
}

/** Ids of the Policy sections the Draft actually read: the tool returned a section, not an error. */
function fetchedSectionIds(results: readonly DraftToolResult[]): Set<string> {
  const ids = new Set<string>();
  for (const r of results) {
    if (r.toolName !== "getPolicySection" || typeof r.output !== "object" || r.output === null) continue;
    const out = r.output as { id?: unknown; error?: unknown };
    if (out.error === undefined && typeof out.id === "string") ids.add(out.id);
  }
  return ids;
}

/**
 * Checks the Draft in code and can only keep or tighten the Route; every input code is kept. Policy
 * and order grounding and the commitment guard act on an Auto Run only: an Approval or Escalate is
 * already reviewed by a person. The floors apply to any Run.
 */
export function applyDraftChecks(input: DraftChecksInput): DraftChecksResult {
  let route = input.route;
  const codes: ReasonCode[] = [...input.reasonCodes];
  const hit = (level: Route, code: ReasonCode) => {
    route = strictest(route, level);
    if (!codes.includes(code)) codes.push(code);
  };

  if (input.route === "auto") {
    const called = new Set(input.toolResults.map((r) => r.toolName));
    let citedPolicyAnswer = false;

    if (input.answers.includes("policy_question")) {
      const fetched = fetchedSectionIds(input.toolResults);
      citedPolicyAnswer = input.reply.citedSectionIds.some((id) => fetched.has(id));
      if (!citedPolicyAnswer) hit("escalate", "no_policy_match");
      else if (claimsPolicyGap(input.reply.reply)) hit("approval", "no_policy_match");
    }

    if (input.answers.includes("order_status") && input.snapshot !== null) {
      const fulfilled = input.snapshot.fulfillments.length > 0;
      if (!called.has(fulfilled ? "getTrackingHistory" : "getOrderDetails")) hit("approval", "ungrounded_reply");
    }

    const unbacked = findUnbackedCommitments(
      input.reply.reply,
      commitmentBacking(input.toolResults.map((r) => r.output), input.actions, citedPolicyAnswer, input.snapshot),
    );
    if (unbacked.length > 0) hit("approval", "unbacked_commitment");
  }

  for (const code of floorCodes(input.floors)) hit("approval", code);

  return { route, reasonCodes: codes };
}
