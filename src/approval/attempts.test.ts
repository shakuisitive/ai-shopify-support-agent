import { describe, expect, it } from "vitest";
import { nextAttempt, type PriorRun } from "./attempts";

const FINISHED = new Date("2026-12-27T09:00:00.000Z");
const DELAYS = [60, 300] as const;

const prior = (over: Partial<PriorRun>): PriorRun => ({ outcome: "store_unavailable", retryable: true, attempt: 1, finishedAt: FINISHED, handledMessages: false, ...over });

describe("nextAttempt", () => {
  it.each<[string, PriorRun | null, { attempt: number; dueAt: string | null }]>([
    ["no earlier Run", null, { attempt: 1, dueAt: null }],
    ["a finished Run", prior({ outcome: "completed", retryable: false }), { attempt: 1, dueAt: null }],
    ["a spend-cap Run", prior({ outcome: "budget_exhausted", retryable: false }), { attempt: 1, dueAt: null }],
    ["store outage, attempt 1", prior({ attempt: 1 }), { attempt: 2, dueAt: "2026-12-27T09:01:00.000Z" }],
    ["store outage, attempt 2", prior({ attempt: 2 }), { attempt: 3, dueAt: "2026-12-27T09:05:00.000Z" }],
    ["store outage, attempt 3 (the last)", prior({ attempt: 3 }), { attempt: 1, dueAt: null }],
    ["agent error, attempt 1", prior({ outcome: "error", attempt: 1 }), { attempt: 2, dueAt: "2026-12-27T09:01:00.000Z" }],
    ["agent error, attempt 2", prior({ outcome: "error", attempt: 2 }), { attempt: 3, dueAt: "2026-12-27T09:05:00.000Z" }],
    ["agent error, attempt 3 (the last)", prior({ outcome: "error", attempt: 3 }), { attempt: 1, dueAt: null }],
    ["a store outage that handled its Messages (the Ticket had left processing)", prior({ handledMessages: true }), { attempt: 1, dueAt: null }],
    ["an agent error that handled its Messages", prior({ outcome: "error", attempt: 2, handledMessages: true }), { attempt: 1, dueAt: null }],
    ["a store outage marked not retryable", prior({ retryable: false }), { attempt: 1, dueAt: null }],
  ])("after %s", (_label, latest, expected) => {
    const next = nextAttempt(latest, DELAYS);
    expect({ attempt: next.attempt, dueAt: next.dueAt?.toISOString() ?? null }).toEqual(expected);
  });

  it("uses the configured delays", () => {
    expect(nextAttempt(prior({ attempt: 2 }), [5, 10]).dueAt?.toISOString()).toBe("2026-12-27T09:00:10.000Z");
  });
});
