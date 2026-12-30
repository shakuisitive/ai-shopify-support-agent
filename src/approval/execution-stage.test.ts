import { describe, expect, it } from "vitest";
import type { ActionState } from "../db/schema";
import { deferredReplySince, executionStage } from "./execution-stage";

const since = new Date("2026-12-29T09:00:00Z");
const change = (state: ActionState) => ({ kind: "refund_order", state, retryOfActionId: null, deferredSince: null });
const reply = (state: ActionState, deferredSince: Date | null = null, retryOfActionId: string | null = null) => ({
  kind: "send_reply",
  state,
  retryOfActionId,
  deferredSince,
});

describe("executionStage", () => {
  it("is queued while every Action of the approved Run still waits for the executor", () => {
    expect(executionStage("executing", [change("approved"), reply("approved")])).toEqual({ kind: "queued" });
  });

  it.each([
    ["the change is being made", [change("executing"), reply("approved")]],
    ["the change is done and the reply is next", [change("succeeded"), reply("approved")]],
    ["the reply is being sent", [change("succeeded"), reply("executing")]],
    ["every Action has finished and the Ticket is being handed on", [change("succeeded"), reply("succeeded")]],
    ["a step failed and the Ticket is being handed back", [change("failed"), reply("superseded")]],
  ])("is running once the executor has started: %s", (_case, actions) => {
    expect(executionStage("executing", actions)).toEqual({ kind: "running" });
  });

  it("is waiting, since the first deferral, while the reply is held back for a disconnected Inbox", () => {
    expect(executionStage("executing", [change("succeeded"), reply("approved", since)])).toEqual({ kind: "waiting", since });
    expect(executionStage("executing", [reply("approved", since)])).toEqual({ kind: "waiting", since });
  });

  it("is done once the Ticket is answered and came back once it needs the Operator", () => {
    expect(executionStage("answered", [change("succeeded"), reply("succeeded")])).toEqual({ kind: "done" });
    expect(executionStage("needs_operator", [change("failed"), reply("superseded")])).toEqual({ kind: "came_back" });
  });

  it.each(["processing", "awaiting_approval", "closed"] as const)("has no stage while the Ticket is %s", (status) => {
    expect(executionStage(status, [change("approved"), reply("approved")])).toBeNull();
  });

  describe("a retried reply", () => {
    const failed = reply("failed");
    const retry = (state: ActionState, deferredSince: Date | null = null) => reply(state, deferredSince, "failed-reply");

    it("goes through the same stages, judged by the retry alone", () => {
      expect(executionStage("executing", [change("succeeded"), failed, retry("approved")])).toEqual({ kind: "queued" });
      expect(executionStage("executing", [change("succeeded"), failed, retry("executing")])).toEqual({ kind: "running" });
      expect(executionStage("executing", [change("succeeded"), failed, retry("succeeded")])).toEqual({ kind: "running" });
      expect(executionStage("executing", [change("succeeded"), failed, retry("approved", since)])).toEqual({ kind: "waiting", since });
      expect(executionStage("answered", [change("succeeded"), failed, retry("succeeded")])).toEqual({ kind: "done" });
    });

    it("follows the latest retry when a retry itself was retried", () => {
      const actions = [failed, retry("failed"), { ...retry("approved"), retryOfActionId: "failed-retry" }];
      expect(executionStage("executing", actions)).toEqual({ kind: "queued" });
    });
  });
});

describe("deferredReplySince", () => {
  const since = new Date("2026-12-27T14:00:00Z");
  it.each([
    { state: "approved", kind: "send_reply", deferredSince: since, waiting: since },
    { state: "approved", kind: "send_reply", deferredSince: null, waiting: null },
    { state: "executing", kind: "send_reply", deferredSince: since, waiting: null },
    { state: "failed", kind: "send_reply", deferredSince: since, waiting: null },
    { state: "approved", kind: "refund_order", deferredSince: since, waiting: null },
  ] as const)("a $state $kind deferred since $deferredSince waits since $waiting", ({ waiting, ...action }) => {
    expect(deferredReplySince([action])).toEqual(waiting);
  });
});
