import { randomUUIDv7 } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { messages, tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { auditTrailForTicket } from "../ledger/audit-entries";
import { resolutionsForTickets } from "../ledger/resolution";
import { getAction } from "./actions";
import { settleUnknown } from "./settle-unknown";
import { anOperator } from "./testing/canned-runs";
import { changeEndedIn } from "./testing/unclear-change";
import { hasUnsettledAction } from "./ticket-actions";

const db = useTestDb();
const T0 = new Date("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const refundEndedIn = async (state: Parameters<typeof changeEndedIn>[1]) => {
  const { changeId, ...rest } = await changeEndedIn(db(), state, T0);
  return { ...rest, refundId: changeId };
};

const ticketOf = async (ticketId: string) => (await db().select().from(tickets).where(eq(tickets.id, ticketId)))[0]!;

describe("settleUnknown", () => {
  it.each([
    [true, "succeeded"],
    [false, "failed"],
  ] as const)("records happened=%s as %s by the Operator in one audit entry, and changes nothing else", async (happened, state) => {
    const { ticketId, refundId, replyId } = await refundEndedIn("unknown");
    const olive = await anOperator(db());
    const trailBefore = await auditTrailForTicket({ db: db(), ticketId });
    const ticketBefore = await ticketOf(ticketId);

    expect(await settleUnknown({ db: db(), actionId: refundId, operatorId: olive.operatorId, happened, now: at(600) })).toEqual({
      settled: true,
      state,
    });

    expect(await getAction({ db: db(), actionId: refundId })).toMatchObject({ state, stateChangedAt: at(600), failureText: "fetch failed mid-request" });
    expect(await getAction({ db: db(), actionId: replyId })).toMatchObject({ state: "superseded", withdrawnBecause: "change_did_not_succeed" });
    const trail = await auditTrailForTicket({ db: db(), ticketId });
    const added = trail.filter((entry) => !trailBefore.some((before) => before.id === entry.id));
    expect(added).toEqual([
      expect.objectContaining({
        kind: "action_state",
        actionId: refundId,
        actor: "operator",
        operator: expect.objectContaining({ id: olive.operatorId, name: "Olive Operator" }),
        fromState: "unknown",
        toState: state,
        at: at(600),
      }),
    ]);
    expect(await ticketOf(ticketId)).toEqual(ticketBefore);
    expect(await db().select().from(messages).where(eq(messages.direction, "outbound"))).toEqual([]);
    expect(await hasUnsettledAction({ db: db(), ticketId })).toBe(false);
  });

  it.each(["failed", "succeeded"] as const)("changes nothing for an Action that is %s, not unknown", async (refundState) => {
    const { ticketId, refundId } = await refundEndedIn(refundState);
    const olive = await anOperator(db());
    const trailBefore = await auditTrailForTicket({ db: db(), ticketId });

    expect(await settleUnknown({ db: db(), actionId: refundId, operatorId: olive.operatorId, happened: true, now: at(600) })).toEqual({
      settled: false,
      why: "not_unknown",
    });

    expect(await getAction({ db: db(), actionId: refundId })).toMatchObject({ state: refundState, stateChangedAt: at(3) });
    expect(await auditTrailForTicket({ db: db(), ticketId })).toHaveLength(trailBefore.length);
  });

  it("changes nothing for an Action settled a moment before, or one that doesn't exist", async () => {
    const { refundId } = await refundEndedIn("unknown");
    const olive = await anOperator(db());
    const sam = await anOperator(db(), "Sam Rivera");
    await settleUnknown({ db: db(), actionId: refundId, operatorId: sam.operatorId, happened: false, now: at(600) });

    expect(await settleUnknown({ db: db(), actionId: refundId, operatorId: olive.operatorId, happened: true, now: at(601) })).toEqual({
      settled: false,
      why: "not_unknown",
    });
    expect(await getAction({ db: db(), actionId: refundId })).toMatchObject({ state: "failed" });
    for (const actionId of [randomUUIDv7(), "not-an-id"]) {
      expect(await settleUnknown({ db: db(), actionId, operatorId: olive.operatorId, happened: true, now: at(601) })).toEqual({
        settled: false,
        why: "not_unknown",
      });
    }
  });

  it("makes the Ticket's Resolution Operator-handled once it is answered", async () => {
    const { ticketId, refundId } = await refundEndedIn("unknown");
    const olive = await anOperator(db());
    await settleUnknown({ db: db(), actionId: refundId, operatorId: olive.operatorId, happened: true, now: at(600) });
    // As if a later Auto Run had answered it: no other Operator entry on the Ticket.
    await db().update(tickets).set({ status: "answered", statusReasonCode: null }).where(eq(tickets.id, ticketId));

    expect((await resolutionsForTickets({ db: db(), ticketIds: [ticketId] })).get(ticketId)).toBe("operator_handled");
  });
});
