import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { operators, tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { transitionTicketStatus } from "../inbox/status";
import { auditTrailForTicket } from "../ledger/audit-entries";
import { parsePolicy } from "../store/policy/loader";
import { moveAction } from "./actions";
import { decideRun, type Decision } from "./decide-run";
import { runCard } from "./run-card";
import { actionsOf, anOperator, cannedResult, customerWrites, REFUND_REPLY, refundResult, runWith } from "./testing/canned-runs";
import { recordingJobs } from "./testing/recording-jobs";

const db = useTestDb();
const T0 = new Date("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const EXECUTOR = { by: "executor" } as const;
const policy = parsePolicy("# Store policy\n\n## Refunds {#refunds}\n\nRefunds go back to the original payment method.\n");

let threads = 0;

/** A Ticket whose refund Run (started at 10, Actions created at 11) waits for the Operator. */
async function waitingRefund() {
  threads += 1;
  const ticketId = await customerWrites(db(), `decide-${threads}`, at(0));
  const runId = await runWith(db(), ticketId, refundResult, at(10));
  return { ticketId, runId };
}

async function ticketOf(ticketId: string) {
  const [row] = await db().select().from(tickets).where(eq(tickets.id, ticketId));
  return row!;
}

/** Everything decideRun could have changed, to compare before and after a refusal. */
async function stateOf(ticketId: string, runId: string) {
  const ticket = await ticketOf(ticketId);
  return {
    status: ticket.status,
    reason: ticket.statusReasonCode,
    actions: await actionsOf(db(), runId),
    trail: (await auditTrailForTicket({ db: db(), ticketId })).length,
  };
}

async function decide(runId: string, operatorId: string, decision: Decision, now = at(30)) {
  const { jobs, sent } = recordingJobs();
  const result = await decideRun({ db: db(), runId, operatorId, decision, now, jobs });
  return { result, sent };
}

describe("decideRun", () => {
  it("approves: every waiting Action approved by the Operator, the Ticket executing, then executeRun sent", async () => {
    const { ticketId, runId } = await waitingRefund();
    const olive = await anOperator(db());

    const { result, sent } = await decide(runId, olive.operatorId, { kind: "approve" });

    expect(result).toEqual({ ok: true });
    expect((await actionsOf(db(), runId)).map((a) => [a.kind, a.state, a.stateChangedAt, a.editedText])).toEqual([
      ["refund_order", "approved", at(30), null],
      ["send_reply", "approved", at(30), null],
    ]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "executing", statusChangedBy: "operator", statusChangedByOperatorId: olive.operatorId });
    expect(sent).toEqual([{ name: "executeRun", runId }]);
    const decided = (await auditTrailForTicket({ db: db(), ticketId })).filter((e) => e.at.getTime() === at(30).getTime());
    expect(decided).toHaveLength(3);
    expect(decided.every((e) => e.actor === "operator" && e.operator?.id === olive.operatorId)).toBe(true);
  });

  it("still approves when the job queue can't be reached, leaving the work for the sweep", async () => {
    const { ticketId, runId } = await waitingRefund();
    const olive = await anOperator(db());
    const { jobs } = recordingJobs({ failing: true });

    const result = await decideRun({ db: db(), runId, operatorId: olive.operatorId, decision: { kind: "approve" }, now: at(30), jobs });

    expect(result).toEqual({ ok: true });
    expect((await ticketOf(ticketId)).status).toBe("executing");
  });

  it("approves with an edited reply, keeping the draft in the payload and recording the edit", async () => {
    const { ticketId, runId } = await waitingRefund();
    const olive = await anOperator(db());
    const before = await actionsOf(db(), runId);

    const edited = "Hi Grace, the refund of $36.00 for both mugs is on its way. Sorry for the trouble!";
    const { result, sent } = await decide(runId, olive.operatorId, { kind: "approve_edited", text: `  ${edited}\n` });

    expect(result).toEqual({ ok: true });
    const [refund, reply] = await actionsOf(db(), runId);
    expect(refund).toMatchObject({ state: "approved", editedText: null, editedByOperatorId: null, editedAt: null });
    expect(reply).toMatchObject({ state: "approved", editedText: edited, editedByOperatorId: olive.operatorId, editedAt: at(30) });
    expect(reply!.payload).toBe(before[1]!.payload);
    expect(sent).toEqual([{ name: "executeRun", runId }]);
    const edits = (await auditTrailForTicket({ db: db(), ticketId })).filter((e) => e.kind === "reply_edited");
    expect(edits).toEqual([
      expect.objectContaining({ runId, actionId: reply!.id, actor: "operator", operator: { id: olive.operatorId, name: "Olive Operator" }, at: at(30) }),
    ]);
    expect((await runCard({ db: db(), runId, policy }))!.reply).toBe(edited);
  });

  it.each([
    ["blank", " \n\t "],
    ["the draft after trimming", `\n${REFUND_REPLY}   `],
    ["over 10,000 characters", "a".repeat(10_001)],
  ])("refuses an edited reply that is %s, changing nothing", async (_case, text) => {
    const { ticketId, runId } = await waitingRefund();
    const olive = await anOperator(db());
    const before = await stateOf(ticketId, runId);

    const { result, sent } = await decide(runId, olive.operatorId, { kind: "approve_edited", text });

    expect(result).toEqual({ ok: false, why: "invalid_edit" });
    expect(await stateOf(ticketId, runId)).toEqual(before);
    expect(sent).toEqual([]);
  });

  it("accepts an edited reply of exactly 10,000 characters", async () => {
    const { runId } = await waitingRefund();
    const olive = await anOperator(db());

    const { result } = await decide(runId, olive.operatorId, { kind: "approve_edited", text: "b".repeat(10_000) });

    expect(result).toEqual({ ok: true });
  });

  it("rejects: Actions rejected with the reason and note, the Ticket needs the Operator, nothing sent", async () => {
    const { ticketId, runId } = await waitingRefund();
    const olive = await anOperator(db());

    const { result, sent } = await decide(runId, olive.operatorId, { kind: "reject", reason: "wrong_amount_or_items", note: "  Only one mug was broken " });

    expect(result).toEqual({ ok: true });
    expect((await actionsOf(db(), runId)).map((a) => a.state)).toEqual(["rejected", "rejected"]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "rejected", statusChangedByOperatorId: olive.operatorId });
    expect(sent).toEqual([]);
    const rejections = (await auditTrailForTicket({ db: db(), ticketId })).filter((e) => e.toState === "rejected");
    expect(rejections).toHaveLength(2);
    for (const entry of rejections) {
      expect(entry).toMatchObject({ actor: "operator", note: "Only one mug was broken", detail: { rejectReason: "wrong_amount_or_items" } });
    }
    expect((await runCard({ db: db(), runId, policy }))!.decision).toEqual({
      kind: "rejected",
      by: "Olive Operator",
      byOperatorId: olive.operatorId,
      at: at(30),
      reason: "wrong_amount_or_items",
      note: "Only one mug was broken",
    });
  });

  it("rejects without a note, a blank one counting as none", async () => {
    const { ticketId, runId } = await waitingRefund();
    const olive = await anOperator(db());

    const { result } = await decide(runId, olive.operatorId, { kind: "reject", reason: "will_reply_myself", note: "   " });

    expect(result).toEqual({ ok: true });
    const rejections = (await auditTrailForTicket({ db: db(), ticketId })).filter((e) => e.toState === "rejected");
    expect(rejections.map((e) => e.note)).toEqual([null, null]);
    expect((await runCard({ db: db(), runId, policy }))!.decision).toMatchObject({ reason: "will_reply_myself", note: null });
  });

  it("says who already decided and when, a deactivated Operator included, and changes nothing", async () => {
    const { ticketId, runId } = await waitingRefund();
    const petra = await anOperator(db(), "Petra Paused");
    const olive = await anOperator(db());
    await decide(runId, petra.operatorId, { kind: "reject", reason: "other" }, at(30));
    await db().update(operators).set({ deactivatedAt: at(40) }).where(eq(operators.id, petra.operatorId));
    const before = await stateOf(ticketId, runId);

    for (const decision of [{ kind: "approve" }, { kind: "approve_edited", text: "Something else entirely" }, { kind: "reject", reason: "other" }] as const) {
      const { result, sent } = await decide(runId, olive.operatorId, decision, at(50));
      expect(result).toEqual({ ok: false, why: "already_decided", decision: "rejected", by: "Petra Paused", at: at(30) });
      expect(sent).toEqual([]);
    }
    expect(await stateOf(ticketId, runId)).toEqual(before);
  });

  it("says a plan withdrawn before anyone decided was withdrawn, and changes nothing", async () => {
    const { ticketId, runId } = await waitingRefund();
    for (const action of await actionsOf(db(), runId)) {
      await moveAction({
        db: db(),
        actionId: action.id,
        from: "awaiting_approval",
        to: "superseded",
        actor: { by: "ingestion" },
        now: at(20),
        changes: { withdrawnBecause: "new_message" },
      });
    }
    const olive = await anOperator(db());
    const before = await stateOf(ticketId, runId);

    const { result, sent } = await decide(runId, olive.operatorId, { kind: "approve" });

    expect(result).toEqual({ ok: false, why: "withdrawn" });
    expect(sent).toEqual([]);
    expect(await stateOf(ticketId, runId)).toEqual(before);
  });

  it("refuses when the Ticket moved on while the plan still waits, and changes nothing", async () => {
    const { ticketId, runId } = await waitingRefund();
    // A new Message withdraws the plan as it moves the Ticket, so move the Ticket alone to reach this guard.
    await transitionTicketStatus({ db: db(), ticketId, from: "awaiting_approval", to: "processing", actor: { by: "ingestion" }, now: at(20) });
    const olive = await anOperator(db());
    const before = await stateOf(ticketId, runId);

    const { result, sent } = await decide(runId, olive.operatorId, { kind: "approve" });

    expect(result).toEqual({ ok: false, why: "changed_since_seen" });
    expect(sent).toEqual([]);
    expect(await stateOf(ticketId, runId)).toEqual(before);
  });

  it("finds nothing to decide on an unknown Run, an Escalate Run or an Auto Run the rules approved", async () => {
    const olive = await anOperator(db());
    const autoTicket = await customerWrites(db(), "decide-auto", at(0));
    const autoRun = await runWith(db(), autoTicket, () => cannedResult(), at(10));
    const escalateTicket = await customerWrites(db(), "decide-escalate", at(0));
    const escalateRun = await runWith(db(), escalateTicket, () => cannedResult({ route: "escalate", reasonCodes: ["legal_threat"] }), at(10));
    const autoBefore = await stateOf(autoTicket, autoRun);

    for (const runId of ["01900000-0000-7000-8000-0000000000ff", "not-a-run", autoRun, escalateRun]) {
      const { result, sent } = await decide(runId, olive.operatorId, { kind: "approve" });
      expect(result).toEqual({ ok: false, why: "nothing_to_decide" });
      expect(sent).toEqual([]);
    }
    expect(await stateOf(autoTicket, autoRun)).toEqual(autoBefore);
  });

  it("approves an Auto Run held for approval behind an earlier failed reply", async () => {
    const ticketId = await customerWrites(db(), "decide-held", at(0));
    const firstRun = await runWith(db(), ticketId, () => cannedResult(), at(1));
    const [earlierReply] = await actionsOf(db(), firstRun);
    await moveAction({ db: db(), actionId: earlierReply!.id, from: "approved", to: "executing", actor: EXECUTOR, now: at(5) });
    await moveAction({ db: db(), actionId: earlierReply!.id, from: "executing", to: "failed", actor: EXECUTOR, now: at(6), changes: { failureText: "Recipient address rejected" } });
    await customerWrites(db(), "decide-held", at(20));
    const heldRun = await runWith(db(), ticketId, () => cannedResult(), at(21));
    const olive = await anOperator(db());

    const { result, sent } = await decide(heldRun, olive.operatorId, { kind: "approve" });

    expect(result).toEqual({ ok: true });
    expect((await actionsOf(db(), heldRun)).map((a) => a.state)).toEqual(["approved"]);
    expect((await ticketOf(ticketId)).status).toBe("executing");
    expect(sent).toEqual([{ name: "executeRun", runId: heldRun }]);
  });

  it("applies exactly one of two decisions racing on one Run", async () => {
    const { ticketId, runId } = await waitingRefund();
    const olive = await anOperator(db());
    const sam = await anOperator(db(), "Sam Rivera");
    const jobs = recordingJobs();

    const results = await Promise.all([
      decideRun({ db: db(), runId, operatorId: olive.operatorId, decision: { kind: "approve" }, now: at(30), jobs: jobs.jobs }),
      decideRun({ db: db(), runId, operatorId: sam.operatorId, decision: { kind: "reject", reason: "other" }, now: at(31), jobs: jobs.jobs }),
    ]);

    const applied = results.filter((r) => r.ok);
    const refused = results.filter((r) => !r.ok);
    expect(applied).toHaveLength(1);
    expect(refused).toHaveLength(1);
    const states = (await actionsOf(db(), runId)).map((a) => a.state);
    const status = (await ticketOf(ticketId)).status;
    if (results[0]!.ok) {
      expect(states).toEqual(["approved", "approved"]);
      expect(status).toBe("executing");
      expect(jobs.sent).toEqual([{ name: "executeRun", runId }]);
      expect(refused[0]).toEqual({ ok: false, why: "already_decided", decision: "approved", by: "Olive Operator", at: at(30) });
    } else {
      expect(states).toEqual(["rejected", "rejected"]);
      expect(status).toBe("needs_operator");
      expect(jobs.sent).toEqual([]);
      expect(refused[0]).toEqual({ ok: false, why: "already_decided", decision: "rejected", by: "Sam Rivera", at: at(31) });
    }
    const operatorEntries = (await auditTrailForTicket({ db: db(), ticketId })).filter((e) => e.actor === "operator");
    expect(operatorEntries).toHaveLength(3);
  });
});
