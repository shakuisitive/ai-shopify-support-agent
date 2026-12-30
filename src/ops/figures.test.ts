import { randomUUIDv7 } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { AgentResult, ModelCallRecord } from "../agent/result";
import { priceTable } from "../config/prices";
import { operators } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { ingestMessage } from "../inbox/ingest";
import { closeTicket } from "../inbox/status";
import { ignoreActivity } from "../inbox/testing/activity";
import { parsedMessage } from "../inbox/testing/parsed-message";
import { recordRun } from "../ledger/runs";
import { dayRange } from "./day-range";
import { opsFigures } from "./figures";

const db = useTestDb();
const NEW_YORK = "America/New_York";
const INBOX = "support@demo-store.test";

/** A customer email in `thread`, arriving at `at` by Gmail's `internalDate`. Returns its Ticket id. */
async function customerWrites(thread: string, at: string): Promise<string> {
  const result = await ingestMessage({
    db: db(),
    message: parsedMessage({
      gmailMessageId: `msg-${randomUUIDv7()}`,
      gmailThreadId: thread,
      from: { address: `${thread}@demo-store.test`, name: "Dana Customer" },
      internalDate: new Date(at),
    }),
    inbox: { address: INBOX },
    bodyMaxChars: 8000,
    onActivity: ignoreActivity,
    now: new Date(at),
  });
  if (result.kind !== "ingested") throw new Error(`the email was not ingested: ${result.kind}`);
  return result.ticketId;
}

/** A reply typed by the Operator in Gmail, stored as an outbound Message. */
async function operatorRepliesFromGmail(thread: string, at: string): Promise<void> {
  const result = await ingestMessage({
    db: db(),
    message: parsedMessage({
      gmailMessageId: `msg-${randomUUIDv7()}`,
      gmailThreadId: thread,
      from: { address: INBOX, name: "Demo Store Support" },
      recipients: [`${thread}@demo-store.test`],
      labels: ["SENT"],
      internalDate: new Date(at),
    }),
    inbox: { address: INBOX },
    bodyMaxChars: 8000,
    onActivity: ignoreActivity,
    now: new Date(at),
  });
  if (result.kind !== "ingested" || result.direction !== "outbound") throw new Error("the reply was not stored as outbound");
}

/** 1000 uncached input tokens and 100 output tokens on gpt-6-luna. */
const classifyCall: ModelCallRecord = {
  role: "classify",
  modelId: "gpt-6-luna",
  attempt: 1,
  step: null,
  usage: {
    inputTokens: 1000,
    inputTokenDetails: { noCacheTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: undefined },
    outputTokens: 100,
    outputTokenDetails: { textTokens: 100, reasoningTokens: 0 },
    totalTokens: 1100,
  },
  elapsedMs: 500,
};

const escalated: AgentResult = {
  intents: ["other"],
  confidence: 0.4,
  extracted: { orderNumbers: [], lineItems: [], newAddress: null },
  flags: [],
  route: "escalate",
  reasonCodes: ["low_confidence"],
  snapshot: null,
  draft: null,
  toolCalls: [],
  toolResults: [],
  actions: [],
  modelCalls: [classifyCall],
  thresholdSides: null,
  retryable: false,
  outcome: "completed",
};

/** A Run on the Ticket that started at `at`: an escalation with one priced model call, or an error Run. */
async function agentRuns(ticketId: string, at: string, kind: "escalated" | "error" = "escalated"): Promise<number> {
  const { costMicros } = await recordRun({
    db: db(),
    runId: randomUUIDv7(),
    ticketId,
    result: kind === "error" ? { outcome: "error", retryable: true } : escalated,
    startedAt: new Date(at),
    finishedAt: new Date(at),
    attempt: 1,
    trace: null,
    prices: priceTable,
  });
  return costMicros;
}

const figuresFor = (date: string) =>
  opsFigures({ db: db(), cohort: dayRange(date, NEW_YORK), now: new Date("2027-01-15T12:00:00Z"), timeZone: NEW_YORK, saasFeeMicros: null });

describe("opsFigures: Volume", () => {
  it("counts the day's Tickets, every customer Message they hold whenever it arrived, and every Run made on them", async () => {
    // 10:00 and 15:00 in New York on 2026-12-30.
    const first = await customerWrites("first", "2026-12-30T15:00:00Z");
    await customerWrites("second", "2026-12-30T20:00:00Z");
    await operatorRepliesFromGmail("first", "2026-12-30T16:00:00Z");
    await customerWrites("first", "2026-12-31T14:00:00Z");
    await agentRuns(first, "2026-12-30T15:01:00Z");
    await agentRuns(first, "2026-12-31T14:01:00Z", "error");
    // A Ticket from the day before, with its own Message and Run.
    const older = await customerWrites("older", "2026-12-29T15:00:00Z");
    await agentRuns(older, "2026-12-30T15:30:00Z");

    const { volume } = await figuresFor("2026-12-30");

    expect(volume).toEqual({ tickets: 2, inboundMessages: 3, runs: 2 });
  });

  it("puts a Ticket that arrived at 23:59 store time and one that arrived at 00:00 on different days", async () => {
    await customerWrites("before-midnight", "2026-12-31T04:59:00Z");
    await customerWrites("at-midnight", "2026-12-31T05:00:00Z");

    expect((await figuresFor("2026-12-30")).volume.tickets).toBe(1);
    expect((await figuresFor("2026-12-31")).volume.tickets).toBe(1);
  });

  it("keeps a Ticket the customer wrote to again after it was closed on the day it first arrived", async () => {
    const ticketId = await customerWrites("reopened", "2026-12-30T15:00:00Z");
    const [operator] = await db()
      .insert(operators)
      .values({ email: "olive@demo-store.test", name: "Olive Operator", passwordHash: "x" })
      .returning({ id: operators.id });
    await closeTicket({ db: db(), ticketId, from: "processing", operatorId: operator!.id, now: new Date("2026-12-30T16:00:00Z") });
    await customerWrites("reopened", "2026-12-31T15:00:00Z");

    expect((await figuresFor("2026-12-30")).volume).toEqual({ tickets: 1, inboundMessages: 2, runs: 0 });
    expect((await figuresFor("2026-12-31")).volume).toEqual({ tickets: 0, inboundMessages: 0, runs: 0 });
  });

  it.each([
    // Clocks go forward at 02:00 on 2026-03-08: the day runs from 05:00Z to 04:00Z the next day.
    { date: "2026-03-08", inside: ["2026-03-08T05:00:00Z", "2026-03-09T03:59:59Z"], outside: ["2026-03-08T04:59:59Z", "2026-03-09T04:00:00Z"] },
    // Clocks go back at 02:00 on 2026-11-01: the day runs from 04:00Z to 05:00Z the next day.
    { date: "2026-11-01", inside: ["2026-11-01T04:00:00Z", "2026-11-02T04:59:59Z"], outside: ["2026-11-01T03:59:59Z", "2026-11-02T05:00:00Z"] },
  ])("counts exactly the hours of $date, a DST day in New York", async ({ date, inside, outside }) => {
    for (const [i, at] of [...inside, ...outside].entries()) await customerWrites(`dst-${i}`, at);

    expect((await figuresFor(date)).volume.tickets).toBe(inside.length);
  });
});

describe("opsFigures: model spend incurred in the range", () => {
  it("counts every model call made in the range, whichever day its Ticket arrived", async () => {
    const older = await customerWrites("older", "2026-12-29T15:00:00Z");
    const costToday = await agentRuns(older, "2026-12-30T15:00:00Z");
    await agentRuns(older, "2026-12-29T15:01:00Z");
    await agentRuns(older, "2026-12-30T16:00:00Z", "error");

    const figures = await figuresFor("2026-12-30");

    expect(costToday).toBeGreaterThan(0);
    expect(figures.volume.tickets).toBe(0);
    expect(figures.spendIncurredMicros).toBe(costToday);
  });

  it("is zero on a day with no model calls", async () => {
    expect((await figuresFor("2026-12-30")).spendIncurredMicros).toBe(0);
  });
});

describe("opsFigures: nothing that identifies a customer", () => {
  it("holds no customer name, address, subject or message text, so a report can be pasted anywhere", async () => {
    const ticketId = await customerWrites("private", "2026-12-30T15:00:00Z");
    await agentRuns(ticketId, "2026-12-30T15:01:00Z");

    const printed = JSON.stringify(await figuresFor("2026-12-30"));

    for (const secret of ["Dana", "private@demo-store.test", "Refund please", "I'd like a refund", ticketId]) {
      expect(printed).not.toContain(secret);
    }
  });
});
