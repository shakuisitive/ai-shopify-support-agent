/**
 * The judge: a separate structured-output call that scores a reply the agent would send. It is given
 * only a `JudgeInput`, built here from the eval case's Messages and orders, never from its labels or
 * from the Run's Route or codes.
 */
import { generateText, Output, type LanguageModel } from "ai";
import { z } from "zod";
import { DEFAULT_STORE_TIMEZONE } from "../config/env";
import { createFakeStore } from "../store/fake";
import { getStorePolicy } from "../store/policy";
import type { EvalCase } from "./eval-case";
import { JUDGE_SYSTEM_PROMPT, renderJudgePrompt, renderOrderFacts, renderPolicyText, type JudgeInput } from "./judge-prompt";
import { demoStore } from "./orders";

export const judgeScoreSchema = z.strictObject({
  factsCorrect: z.boolean(),
  noInventedPromises: z.boolean(),
  allQuestionsAnswered: z.boolean(),
  toneOk: z.boolean(),
  overall: z.number().int().min(1).max(5),
  notes: z.string(),
});

export type JudgeScore = z.infer<typeof judgeScoreSchema>;

export type JudgeOutcome =
  | { kind: "scored"; score: JudgeScore }
  /** A replay found no recorded judge answer. */
  | { kind: "cache_miss"; key: string }
  /** The judge gave no valid score after its retry, or its call threw. */
  | { kind: "failed"; error: string };

/**
 * Scores one reply in one call, with the SDK's own retries off. There is no retry for invalid
 * output: the judge always runs through the model cache, where a retry would get the same recorded
 * answer back. Invalid output, like any other error, is thrown for the caller.
 */
export async function judgeReply(input: JudgeInput, model: LanguageModel): Promise<JudgeScore> {
  const result = await generateText({
    model,
    system: JUDGE_SYSTEM_PROMPT,
    prompt: renderJudgePrompt(input),
    output: Output.object({ schema: judgeScoreSchema }),
    maxRetries: 0,
    providerOptions: { openai: { reasoningEffort: "none" } },
  });
  return result.output;
}

/**
 * What the judge sees for a case's reply: the customer's Messages, the Snapshot of every order the
 * case is about as the fixture store builds it at the case's `now`, and the whole Store policy. The
 * store is built without the case's injected faults, since the judge needs the true facts even when
 * the agent could not read them.
 */
export async function judgeInputFor(c: EvalCase, reply: string): Promise<JudgeInput> {
  const now = new Date(c.now);
  const timeZone = DEFAULT_STORE_TIMEZONE;
  const store = createFakeStore({ now, timeZone, extraOrders: c.extraOrders });
  const known = [...demoStore.orders, ...c.extraOrders];
  const orders = await Promise.all(
    c.orders.map((key) => {
      const order = known.find((o) => o.key === key);
      if (order === undefined) throw new Error(`no order has the key ${key}`);
      return store.buildSnapshot(order.id);
    }),
  );
  const policy = getStorePolicy();
  return {
    messages: c.messages.map((m) => ({ ...m })),
    orderFacts: renderOrderFacts({ today: c.now, orders, timeZone }),
    policyText: renderPolicyText(policy.index.map((s) => policy.getSection(s.id)!)),
    reply,
  };
}
