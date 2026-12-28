import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { operators } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { listTickets } from "../inbox/queries";
import { parsePolicy } from "../store/policy/loader";
import { moveAction } from "./actions";
import { runCard } from "./run-card";
import { actionsOf, anOperator, cannedResult, customerWrites, REFUND_REPLY, refundResult, runWith } from "./testing/canned-runs";

const db = useTestDb();
const T0 = new Date("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const EXECUTOR = { by: "executor" } as const;

const policy = parsePolicy("# Store policy\n\n## Refunds {#refunds}\n\nRefunds go back to the original payment method.\n");

async function card(runId: string) {
  const found = await runCard({ db: db(), runId, policy });
  if (!found) throw new Error(`no card for Run ${runId}`);
  return found;
}

describe("runCard", () => {
  it("gathers an Approval Run's summary, plan, reply, evidence, cost and pending decision", async () => {
    const ticketId = await customerWrites(db(), "card-refund", at(0));
    const runId = await runWith(db(), ticketId, refundResult, at(10));

    const found = await card(runId);

    expect(found.run.id).toBe(runId);
    expect(found.ticket).toMatchObject({ id: ticketId, customerEmail: "grace@demo-store.test", waitingSince: at(0) });
    expect(found.summaryLine).toBe("Customer wants: refund for 2 × Ceramic Mug on order #5002 (confidence 0.94)");
    expect(found.firstName).toBe("Grace");
    expect(found.actions.map((a) => a.kind)).toEqual(["refund_order", "send_reply"]);
    expect(found.planSteps.map((s) => [s.number, s.title, s.details])).toEqual([
      [1, "Refund Ceramic Mug ×2, $36.00", ["Back to the original payment method", "No restock"]],
      [2, "Send the reply below to Grace", ["Only if step 1 succeeds"]],
    ]);
    expect(found.planSteps[0]?.exactCall).toBe(found.actions[0]?.payload);
    expect(found.reply).toBe(REFUND_REPLY);
    expect(found.snapshot?.name).toBe("#5002");
    expect(found.policySections).toEqual([
      { id: "refunds", title: "Refunds", text: "Refunds go back to the original payment method." },
      { id: "gone-section", title: null, text: null },
    ]);
    expect(found.checks.map((c) => c.id)).toContain("policy_allows");
    expect(found.checks.map((c) => c.id)).not.toContain("cited_sections_read");
    expect(found.toolCalls.map((c) => c.toolName)).toEqual(["getOrderDetails", "getPolicySection"]);
    expect(found.costMicros).toBeGreaterThan(0);
    expect(found.costMicros).toBe(found.run.costMicros);
    expect(found.traceUrl).toBeNull();
    // The fake clock ticks once per read: the Run starts at 10 and its Actions are created at 11.
    expect(found.decision).toEqual({ kind: "pending", since: at(11) });
    expect(found.unsettled).toEqual([]);
  });

  it("is null for an unknown or malformed Run id", async () => {
    expect(await runCard({ db: db(), runId: "01900000-0000-7000-8000-0000000000ff", policy })).toBeNull();
    expect(await runCard({ db: db(), runId: "not-a-run", policy })).toBeNull();
  });

  it("takes the first name from the Ticket when the Run read no order", async () => {
    const ticketId = await customerWrites(db(), "card-no-order", at(0));
    const runId = await runWith(db(), ticketId, () => cannedResult({ intents: ["policy_question"], route: "approval", reasonCodes: ["low_confidence"] }), at(10));

    const found = await card(runId);

    expect(found.firstName).toBe("Grace");
    expect(found.planSteps.map((s) => s.title)).toEqual(["Send the reply below to Grace"]);
  });

  it("names the Operator who approved and when, a deactivated one included", async () => {
    const ticketId = await customerWrites(db(), "card-approved", at(0));
    const runId = await runWith(db(), ticketId, refundResult, at(10));
    const operator = await anOperator(db(), "Petra Paused");
    for (const action of await actionsOf(db(), runId)) {
      await moveAction({ db: db(), actionId: action.id, from: "awaiting_approval", to: "approved", actor: operator, now: at(30) });
    }
    await db().update(operators).set({ deactivatedAt: at(40) }).where(eq(operators.id, operator.operatorId));

    expect((await card(runId)).decision).toEqual({ kind: "approved", by: "Petra Paused", byOperatorId: operator.operatorId, at: at(30) });
  });

  it("names the Operator who rejected and when, with no reason when the rejection recorded none", async () => {
    const ticketId = await customerWrites(db(), "card-rejected", at(0));
    const runId = await runWith(db(), ticketId, refundResult, at(10));
    const operator = await anOperator(db());
    for (const action of await actionsOf(db(), runId)) {
      await moveAction({ db: db(), actionId: action.id, from: "awaiting_approval", to: "rejected", actor: operator, now: at(30) });
    }

    expect((await card(runId)).decision).toEqual({ kind: "rejected", by: "Olive Operator", byOperatorId: operator.operatorId, at: at(30), reason: null, note: null });
  });

  it("says a plan withdrawn by new activity was withdrawn, and why", async () => {
    const ticketId = await customerWrites(db(), "card-withdrawn", at(0));
    const runId = await runWith(db(), ticketId, refundResult, at(10));
    for (const action of await actionsOf(db(), runId)) {
      await moveAction({
        db: db(),
        actionId: action.id,
        from: "awaiting_approval",
        to: "superseded",
        actor: { by: "ingestion" },
        now: at(30),
        changes: { withdrawnBecause: "new_message" },
      });
    }

    expect((await card(runId)).decision).toEqual({ kind: "withdrawn", because: "new_message" });
  });

  it("says an Auto Run needed no decision, and an Escalate Run planned nothing", async () => {
    const autoTicket = await customerWrites(db(), "card-auto", at(0));
    const autoRun = await runWith(db(), autoTicket, () => cannedResult(), at(10));
    const escalateTicket = await customerWrites(db(), "card-escalate", at(0));
    const escalateRun = await runWith(db(), escalateTicket, () => cannedResult({ route: "escalate", reasonCodes: ["legal_threat"] }), at(10));

    expect((await card(autoRun)).decision).toEqual({ kind: "auto" });
    const escalated = await card(escalateRun);
    expect(escalated.decision).toEqual({ kind: "none" });
    expect(escalated.planSteps).toEqual([]);
    expect(escalated.reply).toBeNull();
  });

  it("shows an Auto Run held for approval as pending, with the earlier Action nobody has settled", async () => {
    const ticketId = await customerWrites(db(), "card-held", at(0));
    const firstRun = await runWith(db(), ticketId, () => cannedResult(), at(1));
    const [earlierReply] = await actionsOf(db(), firstRun);
    await moveAction({ db: db(), actionId: earlierReply!.id, from: "approved", to: "executing", actor: EXECUTOR, now: at(5) });
    await moveAction({
      db: db(),
      actionId: earlierReply!.id,
      from: "executing",
      to: "failed",
      actor: EXECUTOR,
      now: at(6),
      changes: { failureText: "Recipient address rejected" },
    });
    await customerWrites(db(), "card-held", at(20));
    const heldRun = await runWith(db(), ticketId, () => cannedResult(), at(21));

    const found = await card(heldRun);

    expect(found.run.route).toBe("auto");
    expect(found.decision).toEqual({ kind: "pending", since: at(22) });
    expect(found.unsettled).toEqual([
      expect.objectContaining({ id: earlierReply!.id, kind: "send_reply", state: "failed", stateChangedAt: at(6), failureText: "Recipient address rejected" }),
    ]);
  });
});

describe("the Awaiting approval queue", () => {
  it("lists Tickets whose latest Run waits for a decision, longest waiting first", async () => {
    const later = await customerWrites(db(), "queue-later", at(100));
    await runWith(db(), later, refundResult, at(110));
    const earlier = await customerWrites(db(), "queue-earlier", at(50));
    await runWith(db(), earlier, () => cannedResult({ route: "approval", reasonCodes: ["low_confidence"] }), at(120));
    const autoAnswered = await customerWrites(db(), "queue-auto", at(10));
    await runWith(db(), autoAnswered, () => cannedResult(), at(130));

    const listed = await listTickets({ db: db(), queue: "awaiting_approval" });

    const ours = listed.map((row) => row.id).filter((id) => [later, earlier, autoAnswered].includes(id));
    expect(ours).toEqual([earlier, later]);
  });
});
