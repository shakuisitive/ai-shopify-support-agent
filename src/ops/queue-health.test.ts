import { describe, expect, it } from "vitest";
import { anOperator, cannedResult, customerWrites, refundResult, runWith } from "../approval/testing/canned-runs";
import { decideRun } from "../approval/decide-run";
import { recordingJobs } from "../approval/testing/recording-jobs";
import { changeEndedIn } from "../approval/testing/unclear-change";
import { inbox as inboxTable } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { connectLocalInbox, localInboxAdapter } from "../inbox/local-adapter";
import { resetTicketData } from "../inbox/reset";
import { encryptRefreshToken } from "../inbox/token-crypto";
import { queueHealth } from "./queue-health";

const db = useTestDb();
const INBOX = "support@demo-store.test";
const T0 = new Date("2026-12-27T15:00:00.000Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const LOCAL = { INBOX_ADAPTER: "local", INBOX_TOKEN_KEY: undefined } as const;
const KEY = Buffer.alloc(32, 7);
const GMAIL = { INBOX_ADAPTER: "gmail", INBOX_TOKEN_KEY: KEY } as const;

const health = (input: { capMicros?: number | null; settings?: typeof LOCAL | typeof GMAIL } = {}) =>
  queueHealth({ db: db(), capMicros: input.capMicros ?? null, inboxSettings: input.settings ?? LOCAL });

/** One escalated Ticket, one plan waiting since minute 20, one rejected plan and one unclear address change. */
async function aBusyQueue() {
  const escalate = () => cannedResult({ route: "escalate", reasonCodes: ["legal_threat"], draft: null });
  await runWith(db(), await customerWrites(db(), "health-1", at(0)), escalate, at(1));
  await runWith(db(), await customerWrites(db(), "health-2", at(19)), refundResult, at(20));
  const rejected = await runWith(db(), await customerWrites(db(), "health-3", at(29)), refundResult, at(30));
  const olive = await anOperator(db());
  const decided = await decideRun({
    db: db(),
    runId: rejected,
    operatorId: olive.operatorId,
    decision: { kind: "reject", reason: "will_reply_myself" },
    now: at(31),
    jobs: recordingJobs().jobs,
  });
  expect(decided.ok).toBe(true);
  await changeEndedIn(db(), "unknown", at(40));
}

async function storeGmailInbox(state: "connected" | "disconnected") {
  await db()
    .insert(inboxTable)
    .values({
      address: "support@demo-store.test",
      adapter: "gmail",
      state,
      refreshTokenEncrypted: encryptRefreshToken("fake-refresh-token", KEY),
      historyPoint: "1",
      connectedAt: at(0),
    });
}

describe("queueHealth", () => {
  it("reads what waits now: the queues, why Tickets need the Operator, unclear Actions and the oldest plan", async () => {
    await aBusyQueue();

    const now = await health();
    expect(now).toMatchObject({
      awaitingApproval: 1,
      needsYou: 3,
      needsYouByReason: [
        { code: "legal_threat", count: 1 },
        { code: "rejected", count: 1 },
        { code: "action_failed", count: 1 },
      ],
      unknownActions: 1,
      inbox: "local",
    });
    expect(now.oldestWaitingSince!.getTime()).toBeGreaterThanOrEqual(at(20).getTime());
    expect(now.oldestWaitingSince!.getTime()).toBeLessThan(at(21).getTime());
  });

  it("shows no waiting plan when none waits", async () => {
    expect((await health()).oldestWaitingSince).toBeNull();
  });

  it.each(["connected", "disconnected"] as const)("says the Gmail Inbox is %s", async (state) => {
    await storeGmailInbox(state);
    expect((await health({ settings: GMAIL })).inbox).toBe(state);
  });

  it("reads all-time spend against the cap, or no cap when none is set", async () => {
    await runWith(db(), await customerWrites(db(), "health-spend", at(0)), refundResult, at(1));

    const uncapped = await health();
    expect(uncapped.spend.capMicros).toBeNull();
    expect(uncapped.spend.spentMicros).toBeGreaterThan(0);

    const capped = await health({ capMicros: 1_000_000 });
    expect(capped.spend).toEqual({ spentMicros: uncapped.spend.spentMicros, capMicros: 1_000_000, allowed: true });
  });

  it("is all zero after tickets:reset", async () => {
    const adapter = localInboxAdapter({ db: db(), address: INBOX, now: () => at(60) });
    await connectLocalInbox({ db: db(), adapter, now: at(0) });
    await aBusyQueue();

    await resetTicketData({ db: db(), adapter, now: at(120) });

    expect(await health({ capMicros: 1_000_000 })).toEqual({
      awaitingApproval: 0,
      needsYou: 0,
      needsYouByReason: [],
      unknownActions: 0,
      oldestWaitingSince: null,
      inbox: "local",
      spend: { spentMicros: 0, capMicros: 1_000_000, allowed: true },
    });
  });
});
