import { randomUUIDv7 } from "node:crypto";
import type { Db } from "../../db/db";
import { ingestMessage } from "../../inbox/ingest";
import { parsedMessage } from "../../inbox/testing/parsed-message";
import { recordFailedRun } from "../../ledger/testing/failed-run";
import { supersedeWaitingActions } from "../supersede";

let count = 0;

/** A Ticket opened by a customer email, with one recorded Run, so Actions have a Run and Ticket to belong to. */
export async function ticketWithRun(db: Db, at = new Date("2026-12-27T08:00:00Z")): Promise<{ ticketId: string; runId: string }> {
  count += 1;
  const result = await ingestMessage({
    db,
    inbox: { address: "support@demo-store.test" },
    bodyMaxChars: 8000,
    onActivity: supersedeWaitingActions,
    now: at,
    message: parsedMessage({
      gmailMessageId: `run-msg-${count}`,
      gmailThreadId: `run-thread-${count}`,
      from: { address: "grace@demo-store.test", name: "Grace Lee" },
      internalDate: at,
      subject: "Where is my order?",
      text: "Has order #5002 shipped?",
    }),
  });
  if (result.kind !== "ingested") throw new Error(`expected a Ticket, got ${result.kind}`);
  const runId = randomUUIDv7();
  await recordFailedRun({ db, runId, ticketId: result.ticketId, at, modelCalls: [] });
  return { ticketId: result.ticketId, runId };
}
