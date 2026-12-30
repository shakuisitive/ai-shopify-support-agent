import { describe, expect, it } from "vitest";
import type { ReasonCode } from "../agent/result";
import { executeRun, type ExecuteRunDeps } from "../approval/execute-run";
import { anOperator, cannedResult, customerWrites, runWith } from "../approval/testing/canned-runs";
import { recordingJobs } from "../approval/testing/recording-jobs";
import { supersedeWaitingActions } from "../approval/supersede";
import { useTestDb } from "../db/testing/test-db";
import { connectLocalInbox, localInboxAdapter, queueLocalMessage } from "../inbox/local-adapter";
import { closeTicket } from "../inbox/status";
import { syncInbox } from "../inbox/sync";
import { untraced } from "../ledger/tracing";
import { createFakeStore } from "../store/fake";
import { policyConfig } from "../store/policy/config";
import { dayRange } from "./day-range";
import { opsFigures } from "./figures";

const db = useTestDb();
const NEW_YORK = "America/New_York";
const INBOX = "support@demo-store.test";
// 10:00 on 2026-12-27 in New York.
const T0 = new Date("2026-12-27T15:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const MINUTE = 60_000;

/** The connected local Inbox; whatever it sends is stamped `sentAt`, as Gmail stamps its `internalDate`. */
async function inboxSendingAt(sentAt: Date) {
  const inbox = localInboxAdapter({ db: db(), address: INBOX, now: () => sentAt });
  await connectLocalInbox({ db: db(), adapter: inbox, now: at(0) });
  return inbox;
}

/** The executor's world, its clock and its Inbox's send time both at `sentAt`. */
async function executor(sentAt: Date, inbox?: ExecuteRunDeps["inbox"]): Promise<ExecuteRunDeps> {
  return {
    db: db(),
    store: createFakeStore({ now: T0 }),
    inbox: inbox ?? (await inboxSendingAt(sentAt)),
    jobs: recordingJobs().jobs,
    now: () => sentAt,
    timeZone: NEW_YORK,
    policyConfig,
    tracing: untraced,
    bodyMaxChars: 8000,
    replyDeferralHours: 24,
    log: () => {},
  };
}

/** The poller runs at `pollAt`, long after the mail it picks up was sent. */
async function poll(pollAt: Date) {
  const result = await syncInbox({
    db: db(),
    adapter: await inboxSendingAt(pollAt),
    now: pollAt,
    bodyMaxChars: 8000,
    onActivity: supersedeWaitingActions,
    log: () => {},
  });
  if (result.outcome !== "synced") throw new Error(`expected a sync, got ${result.outcome}`);
}

/** Grace writes on `thread` at `writtenAt` and the agent answers on its own; its reply goes out at `sentAt`. */
async function agentAnswers(thread: string, writtenAt: Date, sentAt: Date) {
  const ticketId = await customerWrites(db(), thread, writtenAt);
  const runId = await runWith(db(), ticketId, () => cannedResult(), new Date(writtenAt.getTime() + 1000));
  await executeRun({ runId, deps: await executor(sentAt) });
  return ticketId;
}

/** An Escalate Run: the Ticket waits for the Operator with no reply sent. */
async function escalatedTicket(thread: string, writtenAt: Date, ...reasonCodes: ReasonCode[]) {
  const ticketId = await customerWrites(db(), thread, writtenAt);
  await runWith(db(), ticketId, () => cannedResult({ route: "escalate", reasonCodes, draft: null }), new Date(writtenAt.getTime() + 1000));
  return ticketId;
}

/** The Operator replies from Gmail on `thread`: no Action id, sent at `sentAt`. */
async function operatorRepliesFromGmail(thread: string, sentAt: Date) {
  await inboxSendingAt(sentAt);
  await queueLocalMessage({
    db: db(),
    message: {
      threadId: thread,
      labels: ["SENT"],
      fromHeader: INBOX,
      toAddress: "grace@demo-store.test",
      subject: "Re: Refund please",
      textBody: "Hi Grace, I've looked into this myself.",
      htmlBody: null,
      internalDate: sentAt,
    },
  });
}

async function close(ticketId: string, from: "needs_operator" | "answered", when: Date) {
  const operator = await anOperator(db());
  const result = await closeTicket({ db: db(), ticketId, from, operatorId: operator.operatorId, now: when });
  if (!result.changed) throw new Error(`close refused: ${result.why}`);
}

const figuresFor = (date: string) =>
  opsFigures({ db: db(), cohort: dayRange(date, NEW_YORK), now: at(86_400), timeZone: NEW_YORK, saasFeeMicros: null });

describe("opsFigures: Speed", () => {
  it("times the agent's reply from the customer's first Message to the reply's Gmail time", async () => {
    await agentAnswers("agent", at(0), at(150));

    expect((await figuresFor("2026-12-27")).speed).toEqual({
      replied: 1,
      medianMs: 150_000,
      p90Ms: 150_000,
      awaitingFirstReply: 0,
      closedWithoutReply: 0,
    });
  });

  it("takes the agent reply's time from Gmail, not from the executor's clock when it stored the reply", async () => {
    const ticketId = await customerWrites(db(), "late-store", at(0));
    const runId = await runWith(db(), ticketId, () => cannedResult(), at(1));
    // Gmail stamps the reply at 2 min; the executor's clock reads 3 h when it stores it.
    const deps = await executor(at(3 * 3600), await inboxSendingAt(at(120)));
    await executeRun({ runId, deps });

    expect((await figuresFor("2026-12-27")).speed).toMatchObject({ replied: 1, medianMs: 2 * MINUTE });
  });

  it("counts the Operator's reply from Gmail as the first reply, at Gmail's time, not when the poller saw it", async () => {
    await escalatedTicket("by-hand", at(0), "upset_customer");
    await operatorRepliesFromGmail("by-hand", at(0 + 65 * 60));

    await poll(at(5 * 3600));

    expect((await figuresFor("2026-12-27")).speed).toMatchObject({ replied: 1, medianMs: 65 * MINUTE, awaitingFirstReply: 0 });
  });

  it("takes the agent reply's time from the poller's copy when Gmail's time couldn't be read at send time", async () => {
    const ticketId = await customerWrites(db(), "fallback", at(0));
    const runId = await runWith(db(), ticketId, () => cannedResult(), at(1));
    const inbox = await inboxSendingAt(at(120));
    const unreadable = { ...inbox, getSentInternalDate: () => Promise.reject(new Error("read failed")) };
    await executeRun({ runId, deps: await executor(at(120), unreadable) });
    // Sent and the Ticket answered, but no reply is stored yet: it is still awaiting, as far as the report can tell.
    expect((await figuresFor("2026-12-27")).speed).toMatchObject({ replied: 0, awaitingFirstReply: 1 });

    await poll(at(3 * 3600));

    expect((await figuresFor("2026-12-27")).speed).toMatchObject({ replied: 1, medianMs: 2 * MINUTE, awaitingFirstReply: 0 });
  });

  it("measures from the customer's first Message, and only the first reply counts", async () => {
    const ticketId = await customerWrites(db(), "twice", at(0));
    await customerWrites(db(), "twice", at(600));
    const runId = await runWith(db(), ticketId, () => cannedResult(), at(601));
    await executeRun({ runId, deps: await executor(at(900)) });
    await operatorRepliesFromGmail("twice", at(1800));
    await poll(at(2000));

    expect((await figuresFor("2026-12-27")).speed).toMatchObject({ replied: 1, medianMs: 15 * MINUTE, p90Ms: 15 * MINUTE });
  });

  it("doesn't take store mail dated before the customer's first Message for a reply", async () => {
    // The store wrote first; the customer's answer opened the Ticket, and the store's earlier email
    // reached the Ticket later through the poller.
    await escalatedTicket("store-wrote-first", at(600), "upset_customer");
    await operatorRepliesFromGmail("store-wrote-first", at(0));
    await poll(at(700));
    expect((await figuresFor("2026-12-27")).speed).toMatchObject({ replied: 0 });

    await operatorRepliesFromGmail("store-wrote-first", at(900));
    await poll(at(1000));

    expect((await figuresFor("2026-12-27")).speed).toMatchObject({ replied: 1, medianMs: 5 * MINUTE });
  });

  it("gives the median and p90 by nearest rank over the Tickets with a reply", async () => {
    // Waits of 2 min, 4 min, 10 min, 1 h 05 min and 3 d, oldest Ticket first.
    const waits = [120, 240, 600, 65 * 60, 3 * 86_400];
    for (const [i, wait] of waits.entries()) {
      await agentAnswers(`ranked-${i}`, at(i * 60), at(i * 60 + wait));
    }

    expect((await figuresFor("2026-12-27")).speed).toMatchObject({
      replied: 5,
      // Rank ⌈2.5⌉ = 3 of 5, and ⌈4.5⌉ = 5 of 5.
      medianMs: 10 * MINUTE,
      p90Ms: 3 * 86_400_000,
    });
  });

  it("counts open Tickets with no reply as awaiting, and a closed one with no reply on its own line, out of the timings", async () => {
    await agentAnswers("answered", at(0), at(300));
    await escalatedTicket("waiting", at(10), "legal_threat");
    await customerWrites(db(), "not-yet-run", at(20));
    const spam = await escalatedTicket("spam", at(30), "upset_customer");
    await close(spam, "needs_operator", at(400));
    // Answered, then closed: its reply still counts.
    const done = await agentAnswers("answered-then-closed", at(40), at(160));
    await close(done, "answered", at(500));

    expect((await figuresFor("2026-12-27")).speed).toEqual({
      replied: 2,
      medianMs: 2 * MINUTE,
      p90Ms: 5 * MINUTE,
      awaitingFirstReply: 2,
      closedWithoutReply: 1,
    });
  });

  it("has no timings when no Ticket got a reply", async () => {
    await escalatedTicket("nobody-replied", at(0), "upset_customer");

    expect((await figuresFor("2026-12-27")).speed).toEqual({
      replied: 0,
      medianMs: null,
      p90Ms: null,
      awaitingFirstReply: 1,
      closedWithoutReply: 0,
    });
  });

  it("leaves out the Tickets of other days, even when their reply lands on this day", async () => {
    // 23:59 the day before in New York, answered at 00:05.
    await agentAnswers("yesterday", new Date("2026-12-27T04:59:00.000Z"), new Date("2026-12-27T05:05:00.000Z"));
    await agentAnswers("today", at(0), at(60));

    expect((await figuresFor("2026-12-27")).speed).toMatchObject({ replied: 1, medianMs: MINUTE });
    expect((await figuresFor("2026-12-26")).speed).toMatchObject({ replied: 1, medianMs: 6 * MINUTE });
  });

  it("is empty for a day with no Tickets", async () => {
    expect((await figuresFor("2026-12-27")).speed).toEqual({
      replied: 0,
      medianMs: null,
      p90Ms: null,
      awaitingFirstReply: 0,
      closedWithoutReply: 0,
    });
  });
});

