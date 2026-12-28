import { describe, expect, it } from "vitest";
import { ACTION_STATES, ACTORS, type ActionState, type StatusActor } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { auditTrailForTicket } from "../ledger/audit-entries";
import { createOperator } from "../operators/operators";
import { TEST_PASSWORD_HASHING } from "../operators/testing";
import { buildSendReply, serialisePayload } from "../store/actions";
import { createActions, getAction, isAllowedActionMove, moveAction, type ActionActor } from "./actions";
import { ticketWithRun } from "./testing/ticket-with-run";

const db = useTestDb();
const T0 = new Date("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

/** Every allowed move, with each actor allowed to make it. */
const ALLOWED: [ActionState, ActionState, StatusActor][] = [
  ["awaiting_approval", "approved", "operator"],
  ["awaiting_approval", "rejected", "operator"],
  ["awaiting_approval", "superseded", "ingestion"],
  ["awaiting_approval", "superseded", "routing_rules"],
  ["approved", "executing", "executor"],
  ["approved", "stale", "executor"],
  ["approved", "superseded", "routing_rules"],
  ["approved", "superseded", "executor"],
  ["approved", "superseded", "sweep"],
  ["approved", "failed", "executor"],
  ["executing", "succeeded", "executor"],
  ["executing", "failed", "executor"],
  ["executing", "unknown", "executor"],
  ["executing", "unknown", "sweep"],
  ["unknown", "succeeded", "reconcile"],
  ["unknown", "succeeded", "operator"],
  ["unknown", "failed", "operator"],
];

let operatorCount = 0;
async function anOperator(): Promise<string> {
  operatorCount += 1;
  const created = await createOperator({
    db: db(),
    now: T0,
    email: `sam${operatorCount}@demo-store.test`,
    name: "Sam Rivera",
    password: "correct horse battery staple",
    hashing: TEST_PASSWORD_HASHING,
  });
  if (!created.ok) throw new Error(`could not create an Operator: ${created.error}`);
  return created.operator.id;
}

async function actorFor(by: StatusActor): Promise<ActionActor> {
  return by === "operator" ? { by, operatorId: await anOperator() } : { by };
}

let actionCount = 0;
/** A reply Action of a new Run, created by the routing rules and moved along allowed moves to `state`. */
async function replyIn(state: ActionState) {
  const { ticketId, runId } = await ticketWithRun(db());
  actionCount += 1;
  const id = `01900000-0000-7000-8000-${String(actionCount).padStart(12, "0")}`;
  const start = state === "awaiting_approval" ? "awaiting_approval" : "approved";
  await createActions({
    db: db(),
    runId,
    state: start,
    actor: { by: "routing_rules" },
    now: T0,
    actions: [{ id, ticketId, kind: "send_reply", seq: 1, payload: serialisePayload(buildSendReply({ actionId: id, ticketId, text: "It ships today." })) }],
  });
  const paths: Partial<Record<ActionState, ActionState[]>> = { executing: ["executing"], unknown: ["executing", "unknown"] };
  const path = paths[state] ?? [];
  let from: ActionState = start;
  for (const to of path) {
    const moved = await moveAction({ db: db(), actionId: id, from, to, actor: { by: "executor" }, now: T0 });
    if (!moved.moved) throw new Error(`could not move to ${to}`);
    from = to;
  }
  return { ticketId, runId, actionId: id };
}

describe("isAllowedActionMove", () => {
  it("allows exactly the listed moves, each only by its listed actors", () => {
    const allowed = [];
    for (const from of ACTION_STATES)
      for (const to of ACTION_STATES)
        for (const actor of ACTORS) if (isAllowedActionMove(from, to, actor)) allowed.push([from, to, actor]);
    expect(allowed).toEqual(expect.arrayContaining(ALLOWED));
    expect(allowed).toHaveLength(ALLOWED.length);
  });
});

describe("createActions", () => {
  it("stores a Run's Actions with their payload text and records each creation in the audit trail", async () => {
    const { ticketId, runId } = await ticketWithRun(db());
    const id = "01900000-0000-7000-8000-0000000000f1";
    const payload = serialisePayload(buildSendReply({ actionId: id, ticketId, text: "Your order ships today." }));

    await createActions({
      db: db(),
      runId,
      state: "awaiting_approval",
      actor: { by: "routing_rules" },
      now: T0,
      traceId: "trace-1",
      actions: [{ id, ticketId, kind: "send_reply", seq: 1, payload }],
    });

    expect(await getAction({ db: db(), actionId: id })).toMatchObject({
      id,
      runId,
      ticketId,
      kind: "send_reply",
      seq: 1,
      payload,
      state: "awaiting_approval",
      stateChangedAt: T0,
      claimedAt: null,
    });
    const trail = await auditTrailForTicket({ db: db(), ticketId });
    expect(trail.filter((e) => e.kind === "action_state")).toEqual([
      expect.objectContaining({ runId, actionId: id, actor: "routing_rules", fromState: null, toState: "awaiting_approval", traceId: "trace-1" }),
    ]);
  });

  it("refuses a start state or creator that isn't allowed, and stores nothing", async () => {
    const { ticketId, runId } = await ticketWithRun(db());
    const id = "01900000-0000-7000-8000-0000000000f2";
    const actions = [{ id, ticketId, kind: "send_reply" as const, seq: 1, payload: serialisePayload(buildSendReply({ actionId: id, ticketId, text: "Hi" })) }];

    await expect(createActions({ db: db(), runId, state: "executing", actor: { by: "routing_rules" }, now: T0, actions })).rejects.toThrow();
    await expect(
      createActions({ db: db(), runId, state: "awaiting_approval", actor: { by: "operator", operatorId: await anOperator() }, now: T0, actions }),
    ).rejects.toThrow();
    await expect(createActions({ db: db(), runId, state: "approved", actor: { by: "executor" }, now: T0, actions })).rejects.toThrow();

    expect(await getAction({ db: db(), actionId: id })).toBeNull();
    expect((await auditTrailForTicket({ db: db(), ticketId })).filter((e) => e.kind === "action_state")).toEqual([]);
  });

  it("refuses a payload whose Action id isn't the row's", async () => {
    const { ticketId, runId } = await ticketWithRun(db());
    const id = "01900000-0000-7000-8000-0000000000f3";
    const payload = serialisePayload(buildSendReply({ actionId: "01900000-0000-7000-8000-0000000000f4", ticketId, text: "Hi" }));

    await expect(
      createActions({ db: db(), runId, state: "approved", actor: { by: "routing_rules" }, now: T0, actions: [{ id, ticketId, kind: "send_reply", seq: 1, payload }] }),
    ).rejects.toThrow();
    expect(await getAction({ db: db(), actionId: id })).toBeNull();
  });
});

describe("moveAction", () => {
  it.each(ALLOWED)("moves %s to %s by %s and records one audit entry", async (from, to, by) => {
    const { ticketId, runId, actionId } = await replyIn(from);
    const actor = await actorFor(by);
    const entriesBefore = (await auditTrailForTicket({ db: db(), ticketId })).length;

    const result = await moveAction({ db: db(), actionId, from, to, actor, now: at(60), audit: { traceId: "trace-2" } });

    expect(result).toEqual({ moved: true });
    expect(await getAction({ db: db(), actionId })).toMatchObject({ state: to, stateChangedAt: at(60) });
    const trail = await auditTrailForTicket({ db: db(), ticketId });
    expect(trail).toHaveLength(entriesBefore + 1);
    expect(trail.at(-1)).toMatchObject({
      kind: "action_state",
      runId,
      actionId,
      actor: by,
      operator: actor.by === "operator" ? { id: actor.operatorId, name: "Sam Rivera" } : null,
      fromState: from,
      toState: to,
      at: at(60),
      traceId: "trace-2",
    });
  });

  it("refuses a move not on the list, or by an actor the move doesn't allow, and writes nothing", async () => {
    const { ticketId, actionId } = await replyIn("awaiting_approval");
    const before = await auditTrailForTicket({ db: db(), ticketId });

    expect(await moveAction({ db: db(), actionId, from: "awaiting_approval", to: "executing", actor: { by: "executor" }, now: at(1) })).toEqual({
      moved: false,
      why: "not_allowed",
    });
    expect(await moveAction({ db: db(), actionId, from: "awaiting_approval", to: "approved", actor: { by: "routing_rules" }, now: at(1) })).toEqual({
      moved: false,
      why: "not_allowed",
    });

    expect(await getAction({ db: db(), actionId })).toMatchObject({ state: "awaiting_approval", stateChangedAt: T0 });
    expect(await auditTrailForTicket({ db: db(), ticketId })).toEqual(before);
  });

  it("writes nothing when the Action isn't in the expected state any more", async () => {
    const { ticketId, actionId } = await replyIn("approved");
    const before = await auditTrailForTicket({ db: db(), ticketId });

    const result = await moveAction({ db: db(), actionId, from: "awaiting_approval", to: "approved", actor: await actorFor("operator"), now: at(1) });

    expect(result).toEqual({ moved: false, why: "stale" });
    expect(await getAction({ db: db(), actionId })).toMatchObject({ state: "approved", stateChangedAt: T0 });
    expect(await auditTrailForTicket({ db: db(), ticketId })).toEqual(before);
  });

  it("reports an unknown Action as stale", async () => {
    expect(
      await moveAction({ db: db(), actionId: "01900000-0000-7000-8000-0000000000ff", from: "approved", to: "executing", actor: { by: "executor" }, now: at(1) }),
    ).toEqual({ moved: false, why: "stale" });
  });

  it("lets exactly one of two racing moves win; the loser changes nothing and writes no audit entry", async () => {
    const { ticketId, actionId } = await replyIn("awaiting_approval");
    const operatorId = await anOperator();

    const results = await Promise.all([
      moveAction({ db: db(), actionId, from: "awaiting_approval", to: "approved", actor: { by: "operator", operatorId }, now: at(1) }),
      moveAction({ db: db(), actionId, from: "awaiting_approval", to: "superseded", actor: { by: "ingestion" }, now: at(2), changes: { withdrawnBecause: "new_message" } }),
    ]);

    expect(results.filter((r) => r.moved)).toHaveLength(1);
    expect(results.filter((r) => !r.moved)).toEqual([{ moved: false, why: "stale" }]);
    const moves = (await auditTrailForTicket({ db: db(), ticketId })).filter((e) => e.kind === "action_state" && e.fromState !== null);
    expect(moves).toHaveLength(1);
    expect((await getAction({ db: db(), actionId }))!.state).toBe(moves[0]!.toState);
  });

  it("lets only one of two identical claims win", async () => {
    const { ticketId, actionId } = await replyIn("approved");

    const results = await Promise.all([
      moveAction({ db: db(), actionId, from: "approved", to: "executing", actor: { by: "executor" }, now: at(1) }),
      moveAction({ db: db(), actionId, from: "approved", to: "executing", actor: { by: "executor" }, now: at(2) }),
    ]);

    expect(results).toEqual(expect.arrayContaining([{ moved: true }, { moved: false, why: "stale" }]));
    const claims = (await auditTrailForTicket({ db: db(), ticketId })).filter((e) => e.toState === "executing");
    expect(claims).toHaveLength(1);
  });

  it("leaves neither the state change nor its audit entry when the surrounding transaction rolls back", async () => {
    const { ticketId, actionId } = await replyIn("approved");
    const before = await auditTrailForTicket({ db: db(), ticketId });

    await expect(
      db().transaction(async (tx) => {
        const moved = await moveAction({ db: tx, actionId, from: "approved", to: "executing", actor: { by: "executor" }, now: at(1) });
        expect(moved).toEqual({ moved: true });
        throw new Error("the caller's next step failed");
      }),
    ).rejects.toThrow("the caller's next step failed");

    expect(await getAction({ db: db(), actionId })).toMatchObject({ state: "approved", claimedAt: null });
    expect(await auditTrailForTicket({ db: db(), ticketId })).toEqual(before);
  });

  it("sets the claim time when the executor claims an Action", async () => {
    const { actionId } = await replyIn("approved");

    await moveAction({ db: db(), actionId, from: "approved", to: "executing", actor: { by: "executor" }, now: at(5) });

    expect(await getAction({ db: db(), actionId })).toMatchObject({ state: "executing", claimedAt: at(5) });
  });

  it("stores what the move found: the outside reference, the failure and why an Action was withdrawn", async () => {
    const sent = await replyIn("executing");
    await moveAction({ db: db(), actionId: sent.actionId, from: "executing", to: "succeeded", actor: { by: "executor" }, now: at(1), changes: { outsideRef: "18f0000000000c01" }, audit: { detail: { gmailMessageId: "18f0000000000c01" } } });
    expect(await getAction({ db: db(), actionId: sent.actionId })).toMatchObject({ outsideRef: "18f0000000000c01" });
    expect((await auditTrailForTicket({ db: db(), ticketId: sent.ticketId })).at(-1)).toMatchObject({ detail: { gmailMessageId: "18f0000000000c01" } });

    const failed = await replyIn("approved");
    await moveAction({
      db: db(),
      actionId: failed.actionId,
      from: "approved",
      to: "failed",
      actor: { by: "executor" },
      now: at(1),
      changes: { failureReasonCode: "inbox_disconnected", failureText: "The Inbox was disconnected for over 24 hours." },
    });
    expect(await getAction({ db: db(), actionId: failed.actionId })).toMatchObject({
      failureReasonCode: "inbox_disconnected",
      failureText: "The Inbox was disconnected for over 24 hours.",
    });

    const stale = await replyIn("approved");
    await moveAction({
      db: db(),
      actionId: stale.actionId,
      from: "approved",
      to: "stale",
      actor: { by: "executor" },
      now: at(1),
      changes: { withdrawnBecause: "order_changed", changedFields: ["fulfillmentStatus", "shippingAddress"] },
    });
    expect(await getAction({ db: db(), actionId: stale.actionId })).toMatchObject({
      withdrawnBecause: "order_changed",
      changedFields: ["fulfillmentStatus", "shippingAddress"],
    });
  });
});
