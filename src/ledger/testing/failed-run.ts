import type { ModelCallRecord } from "../../agent/result";
import { priceTable } from "../../config/prices";
import type { Db } from "../../db/db";
import { recordRun } from "../runs";

/** One classify call with no usage, for a Run that needs a model call row. */
export const classifyCall: ModelCallRecord = {
  role: "classify",
  modelId: "gpt-6-luna",
  attempt: 1,
  step: null,
  usage: undefined,
  elapsedMs: null,
};

/** Records a Run on `ticketId` that failed to classify and escalated, with the given model calls. */
export async function recordFailedRun(input: {
  db: Db;
  runId: string;
  ticketId: string;
  at: Date;
  modelCalls: ModelCallRecord[];
}): Promise<void> {
  await recordRun({
    db: input.db,
    runId: input.runId,
    ticketId: input.ticketId,
    result: {
      intents: [],
      confidence: null,
      extracted: null,
      flags: [],
      route: "escalate",
      reasonCodes: ["classify_failed"],
      snapshot: null,
      draft: null,
      toolCalls: [],
      toolResults: [],
      actions: [],
      modelCalls: input.modelCalls,
      thresholdSides: null,
      retryable: false,
      outcome: "classify_failed",
    },
    startedAt: input.at,
    finishedAt: input.at,
    attempt: 1,
    trace: null,
    prices: priceTable,
  });
}
