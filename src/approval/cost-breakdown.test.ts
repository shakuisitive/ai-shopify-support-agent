import { describe, expect, it } from "vitest";
import type { TicketRun } from "../ledger/runs";
import { costBreakdown } from "./cost-breakdown";

const T0 = new Date("2026-12-20T09:00:00.000Z");
const formatTime = (d: Date) => d.toISOString().slice(0, 16);
const tokens = (over: Partial<TicketRun["tokens"]> = {}): TicketRun["tokens"] => ({
  inputUncached: 0,
  inputCacheRead: 0,
  inputCacheWrite: 0,
  outputText: 0,
  outputReasoning: 0,
  ...over,
});

function run(over: Partial<TicketRun> = {}): TicketRun {
  return {
    id: "run-1",
    attempt: 1,
    rerunOfRunId: null,
    startedAt: T0,
    finishedAt: T0,
    outcome: "completed",
    route: "approval",
    reasonCodes: [],
    roles: [],
    tokens: tokens(),
    costMicros: 0,
    trace: null,
    traceLikelyExpired: false,
    ...over,
  };
}

describe("costBreakdown", () => {
  it("shows the Ticket's total and each Run's Route, roles, tokens and cost, from the stored figures, each cost exact on hover", () => {
    const view = costBreakdown(
      {
        totalCostMicros: 12_345,
        runs: [
          run({
            roles: [
              { role: "classify", calls: 1, tokens: tokens({ inputUncached: 800 }), costMicros: 2_000 },
              { role: "classify_retry", calls: 1, tokens: tokens(), costMicros: 345 },
              { role: "draft_step", calls: 3, tokens: tokens(), costMicros: 10_000 },
            ],
            tokens: tokens({ inputUncached: 1_000, inputCacheRead: 200, inputCacheWrite: 34, outputText: 50, outputReasoning: 6 }),
            costMicros: 12_345,
          }),
        ],
      },
      { formatTime, retentionDays: 7 },
    );

    expect(view.total).toEqual({ text: "$0.0123", title: "12,345 micro-dollars" });
    expect(view.runs).toEqual([
      {
        id: "run-1",
        heading: "Run 1 · Approval",
        route: "approval",
        when: "2026-12-20T09:00",
        roles: [
          { label: "Classify", cost: { text: "$0.0020", title: "2,000 micro-dollars" } },
          { label: "Classify retry", cost: { text: "$0.00035", title: "345 micro-dollars" } },
          { label: "Draft ×3", cost: { text: "$0.0100", title: "10,000 micro-dollars" } },
        ],
        tokens: "1,234 in (200 cached) · 56 out",
        cost: { text: "$0.0123", title: "12,345 micro-dollars" },
        trace: { kind: "none", text: "No trace recorded" },
        actions: [],
      },
    ]);
  });

  it("numbers Runs oldest first and names retries, re-runs and Runs that never routed", () => {
    const view = costBreakdown(
      {
        totalCostMicros: 0,
        runs: [
          run({ id: "a", route: null, outcome: "store_unavailable" }),
          run({ id: "b", attempt: 2, route: "escalate" }),
          run({ id: "c", rerunOfRunId: "b", route: "auto" }),
        ],
      },
      { formatTime, retentionDays: 7 },
    );

    expect(view.runs.map((r) => r.heading)).toEqual(["Run 1 · Didn't route", "Run 2 · Escalate · attempt 2", "Run 3 · Auto · re-run"]);
    expect(view.runs[0]?.roles).toEqual([]);
    expect(view.total).toEqual({ text: "$0", title: "0 micro-dollars" });
  });

  it("links a fresh trace and greys one that Laminar has probably deleted, saying why", () => {
    const view = costBreakdown(
      {
        totalCostMicros: 0,
        runs: [
          run({ id: "old", trace: { traceId: "t1", traceUrl: "https://laminar.test/t1" }, traceLikelyExpired: true }),
          run({ id: "new", trace: { traceId: "t2", traceUrl: "https://laminar.test/t2" } }),
          run({ id: "unlinked", trace: { traceId: "t3", traceUrl: null } }),
        ],
      },
      { formatTime, retentionDays: 7 },
    );

    expect(view.runs.map((r) => r.trace)).toEqual([
      { kind: "expired", url: "https://laminar.test/t1", text: "Open trace", note: "Laminar keeps traces for 7 days, so this one has probably been deleted." },
      { kind: "link", url: "https://laminar.test/t2", text: "Open trace" },
      { kind: "none", text: "No trace link" },
    ]);
  });

  it("says a single day in the singular", () => {
    const view = costBreakdown(
      { totalCostMicros: 0, runs: [run({ trace: { traceId: "t1", traceUrl: "https://laminar.test/t1" }, traceLikelyExpired: true })] },
      { formatTime, retentionDays: 1 },
    );
    expect(view.runs[0]?.trace).toMatchObject({ note: "Laminar keeps traces for 1 day, so this one has probably been deleted." });
  });

  it("puts what became of each Run's Actions under that Run, and nothing under a Run without them", () => {
    const fate = { actionId: "a1", text: "Refund: withdrawn", why: "The customer wrote again", tone: "withdrawn" as const };
    const view = costBreakdown(
      { totalCostMicros: 0, runs: [run({ id: "run-1" }), run({ id: "run-2", route: "escalate" })] },
      { formatTime, retentionDays: 10, history: new Map([["run-1", [fate]]]) },
    );
    expect(view.runs.map((r) => r.actions)).toEqual([[fate], []]);
  });
});
