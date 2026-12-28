import { describe, expect, it } from "vitest";
import { useTestDb } from "../db/testing/test-db";
import { ingestMessage } from "../inbox/ingest";
import { markMessagesProcessed, unprocessedInboundMessageIds } from "../inbox/hand-off";
import { parsedMessage } from "../inbox/testing/parsed-message";
import type { ApprovalJobs } from "./jobs";
import { sweep } from "./sweep";
import { recordingJobs } from "./testing/recording-jobs";
import { ticketWithRun } from "./testing/ticket-with-run";
import { supersedeWaitingActions } from "./supersede";

const db = useTestDb();
const T0 = new Date("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

let messageCount = 0;

/** A customer email on `thread` at `when`; returns its Ticket id. */
async function customerWrites(thread: string, when: Date): Promise<string> {
  messageCount += 1;
  const ingested = await ingestMessage({
    db: db(),
    inbox: { address: "support@demo-store.test" },
    bodyMaxChars: 8000,
    onActivity: supersedeWaitingActions,
    now: when,
    message: parsedMessage({
      gmailMessageId: `sweep-msg-${messageCount}`,
      gmailThreadId: thread,
      from: { address: "grace@demo-store.test", name: "Grace Lee" },
      internalDate: when,
      subject: "Where is my order?",
      text: "Has order #5002 shipped?",
    }),
  });
  if (ingested.kind !== "ingested") throw new Error(`expected a stored Message, got ${ingested.kind}`);
  return ingested.ticketId;
}

describe("sweep", () => {
  it("sends processTicket for every Ticket with unprocessed customer Messages, oldest waiting first", async () => {
    const later = await customerWrites("thread-later", at(20));
    const earlier = await customerWrites("thread-earlier", at(10));
    const { jobs, sent } = recordingJobs();

    await sweep({ db: db(), jobs, log: () => undefined });

    expect(sent).toEqual([
      { name: "processTicket", ticketId: earlier, startAfter: null },
      { name: "processTicket", ticketId: later, startAfter: null },
    ]);
  });

  it("leaves a Ticket whose customer Messages have all been handled", async () => {
    const { ticketId, runId } = await ticketWithRun(db());
    const handled = await unprocessedInboundMessageIds({ db: db(), ticketId });
    await markMessagesProcessed({ db: db(), messageIds: handled, runId, now: at(5) });
    const { jobs, sent } = recordingJobs();

    await sweep({ db: db(), jobs, log: () => undefined });

    expect(sent).toEqual([]);
  });

  it("picks up a Ticket again on every pass while its Messages wait, as when its job was lost", async () => {
    const ticketId = await customerWrites("thread-lost", at(0));
    const { jobs, sent } = recordingJobs();

    await sweep({ db: db(), jobs, log: () => undefined });
    await sweep({ db: db(), jobs, log: () => undefined });

    expect(sent.map((job) => job.name === "processTicket" && job.ticketId)).toEqual([ticketId, ticketId]);
  });

  it("still sends the other Tickets' jobs when one send fails, and logs only counts", async () => {
    const first = await customerWrites("thread-send-fails", at(10));
    const second = await customerWrites("thread-send-works", at(20));
    const sentFor: string[] = [];
    const jobs: ApprovalJobs = {
      executeRun: async () => undefined,
      pollCancel: async () => undefined,
      processTicket: async ({ ticketId }) => {
        if (ticketId === first) throw new Error("queue down for grace@demo-store.test");
        sentFor.push(ticketId);
      },
    };
    const logged: string[] = [];

    await sweep({ db: db(), jobs, log: (line) => logged.push(line) });

    expect(sentFor).toEqual([second]);
    expect(logged.join("\n")).not.toContain("demo-store.test");
    expect(logged.join("\n")).toMatch(/1 of 2/);
  });
});
