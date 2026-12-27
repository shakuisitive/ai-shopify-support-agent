import type { LanguageModelUsage } from "ai";
import type { ModelCallRecord, ModelCallRole } from "./result";

/** A reading in milliseconds from a clock that only moves forward, such as `performance.now`. */
export type MonotonicMs = () => number;

/**
 * Collects one record per provider call, from the SDK's call start and end events, so a call is
 * recorded however its attempt ends: answered, unparseable or stopped at the step cap. Each call is
 * timed on the given clock, from just before the request to its parsed response.
 */
export function modelCallRecorder(role: ModelCallRole, modelId: string, monotonicMs: MonotonicMs) {
  const records: ModelCallRecord[] = [];
  return {
    records,
    /** The callbacks for one attempt's `generateText`, plus what to do when that attempt gives no output. */
    attempt(attempt: number) {
      let calls = 0;
      let startedAt: number | null = null;
      const push = (usage: LanguageModelUsage | undefined, elapsedMs: number | null) => {
        calls += 1;
        records.push({ role, modelId, attempt, step: role === "draft" ? calls : null, usage, elapsedMs });
      };
      return {
        callbacks: {
          onLanguageModelCallStart: () => {
            startedAt = monotonicMs();
          },
          onLanguageModelCallEnd: (event: { usage: LanguageModelUsage }) => {
            push(event.usage, startedAt === null ? null : Math.round(monotonicMs() - startedAt));
            startedAt = null;
          },
        },
        /** An attempt that ended with no output and no call reported back still made a call: it is recorded with no usage and no time. */
        noOutput() {
          if (calls === 0) push(undefined, null);
        },
      };
    },
  };
}
