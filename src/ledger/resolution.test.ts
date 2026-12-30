import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  actions,
  auditEntries,
  modelCalls,
  operators,
  runs,
  tickets,
  type ActionState,
  type StatusActor,
  type TicketStatus,
} from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { addActionRows } from "../approval/testing/action-rows";
import { appendAuditEntry, type AuditEntryInput } from "./audit-entries";
import {
  resolutionsForTickets,
  ticketResolution,
  withdrawnRunIds,
  type Resolution,
  type ResolutionEntry,
  type ResolutionRun,
  type WithdrawalEntry,
} from "./resolution";
import { withdrawnRunSpendMicros } from "./spend";

const db = useTestDb();

const RUN_1 = "run-1";
const RUN_2 = "run-2";
const SEND_1 = "send-reply-1";
const SEND_2 = "send-reply-2";
const REFUND_1 = "refund-1";

const autoRun = (id = RUN_1): ResolutionRun => ({ id, route: "auto" });
const approvalRun = (id = RUN_1): ResolutionRun => ({ id, route: "approval" });

function created(actionId: string, runId: string, toState: "approved" | "awaiting_approval"): ResolutionEntry {
  return { kind: "action_state", actor: "routing_rules", runId, actionId, fromState: null, toState };
}

function moved(actionId: string, runId: string, fromState: ActionState, toState: ActionState, actor: StatusActor): ResolutionEntry {
  return { kind: "action_state", actor, runId, actionId, fromState, toState };
}

function status(fromState: TicketStatus, toState: TicketStatus, actor: StatusActor): ResolutionEntry {
  return { kind: "ticket_status", actor, runId: null, actionId: null, fromState, toState };
}

/** An Operator edited the reply of a waiting `send_reply` Action; its state stays as it was. */
function edited(actionId: string, runId: string): ResolutionEntry {
  return { kind: "reply_edited", actor: "operator", runId, actionId, fromState: "awaiting_approval", toState: "awaiting_approval" };
}

/** An entry of the table; a retried send also names the failed Action it retries. */
type TableEntry = ResolutionEntry & { relatedActionId?: string };

/** An Operator retried a failed send: `actionId` is the new Action, approved from the start. */
function retried(actionId: string, failedActionId: string, runId: string): TableEntry {
  return { kind: "send_retried", actor: "operator", runId, actionId, fromState: null, toState: "approved", relatedActionId: failedActionId };
}

/** An Action that the routing rules approved and the executor sent. */
const autoSent = (actionId = SEND_1, runId = RUN_1): ResolutionEntry[] => [
  created(actionId, runId, "approved"),
  moved(actionId, runId, "approved", "executing", "executor"),
  moved(actionId, runId, "executing", "succeeded", "executor"),
];

/** An Action that waited for the Operator, who approved it, and the executor sent. */
const operatorApprovedSent = (actionId = SEND_1, runId = RUN_1): ResolutionEntry[] => [
  created(actionId, runId, "awaiting_approval"),
  moved(actionId, runId, "awaiting_approval", "approved", "operator"),
  moved(actionId, runId, "approved", "executing", "executor"),
  moved(actionId, runId, "executing", "succeeded", "executor"),
];

interface Row {
  name: string;
  status: TicketStatus;
  runs?: ResolutionRun[];
  entries?: TableEntry[];
  expected: Resolution | null;
}

const rows: Row[] = [
  { name: "an open Ticket has none", status: "processing", expected: null },
  {
    name: "an open Ticket has none even after an automatic reply",
    status: "needs_operator",
    runs: [autoRun()],
    entries: autoSent(),
    expected: null,
  },
  {
    name: "a reply the routing rules approved and the executor sent is Auto-resolved",
    status: "answered",
    runs: [autoRun()],
    entries: [...autoSent(), status("executing", "answered", "executor")],
    expected: "auto_resolved",
  },
  {
    name: "an answered Ticket with no sent reply and no Operator decision has none",
    status: "answered",
    runs: [autoRun()],
    entries: [created(SEND_1, RUN_1, "approved")],
    expected: null,
  },
  {
    name: "an Operator approving the agent's reply unchanged is Approved",
    status: "answered",
    runs: [approvalRun()],
    entries: [...operatorApprovedSent(), status("executing", "answered", "executor")],
    expected: "approved",
  },
  {
    name: "an Operator editing the reply before approving it is Edited",
    status: "answered",
    runs: [approvalRun()],
    entries: [
      created(SEND_1, RUN_1, "awaiting_approval"),
      edited(SEND_1, RUN_1),
      ...operatorApprovedSent().slice(1),
      status("executing", "answered", "executor"),
    ],
    expected: "edited",
  },
  {
    name: "an Operator rejecting one Action is Operator-handled even when the reply was approved",
    status: "answered",
    runs: [approvalRun()],
    entries: [
      created(REFUND_1, RUN_1, "awaiting_approval"),
      moved(REFUND_1, RUN_1, "awaiting_approval", "rejected", "operator"),
      ...operatorApprovedSent(),
      status("executing", "answered", "executor"),
    ],
    expected: "operator_handled",
  },
  {
    name: "an Escalated Run is Operator-handled even when a later Run replied automatically",
    status: "answered",
    runs: [{ id: RUN_1, route: "escalate" }, autoRun(RUN_2)],
    entries: [...autoSent(SEND_2, RUN_2), status("executing", "answered", "executor")],
    expected: "operator_handled",
  },
  {
    name: "an Operator replying from Gmail is Operator-handled",
    status: "answered",
    runs: [approvalRun()],
    entries: [created(SEND_1, RUN_1, "awaiting_approval"), status("awaiting_approval", "answered", "ingestion")],
    expected: "operator_handled",
  },
  {
    name: "an Operator closing the Ticket by hand is Operator-handled",
    status: "closed",
    runs: [autoRun()],
    entries: [...autoSent(), status("executing", "answered", "executor"), status("answered", "closed", "operator")],
    expected: "operator_handled",
  },
  {
    name: "an Operator's Retry send after a failed reply is Operator-handled",
    status: "answered",
    runs: [autoRun()],
    entries: [
      created(SEND_1, RUN_1, "approved"),
      moved(SEND_1, RUN_1, "approved", "executing", "executor"),
      moved(SEND_1, RUN_1, "executing", "failed", "executor"),
      retried(SEND_2, SEND_1, RUN_1),
      moved(SEND_2, RUN_1, "approved", "executing", "executor"),
      moved(SEND_2, RUN_1, "executing", "succeeded", "executor"),
      status("executing", "answered", "executor"),
    ],
    expected: "operator_handled",
  },
  {
    name: "an Operator's It happened on an unknown Action is Operator-handled",
    status: "answered",
    runs: [autoRun()],
    entries: [
      created(SEND_1, RUN_1, "approved"),
      moved(SEND_1, RUN_1, "approved", "executing", "executor"),
      moved(SEND_1, RUN_1, "executing", "unknown", "executor"),
      moved(SEND_1, RUN_1, "unknown", "succeeded", "operator"),
      status("needs_operator", "answered", "operator"),
    ],
    expected: "operator_handled",
  },
  {
    name: "an Operator's It didn't happen on an unknown Action is Operator-handled",
    status: "answered",
    runs: [autoRun()],
    entries: [
      created(REFUND_1, RUN_1, "approved"),
      moved(REFUND_1, RUN_1, "approved", "executing", "executor"),
      moved(REFUND_1, RUN_1, "executing", "unknown", "executor"),
      moved(REFUND_1, RUN_1, "unknown", "failed", "operator"),
      ...autoSent(),
      status("executing", "answered", "executor"),
    ],
    expected: "operator_handled",
  },
  {
    name: "an edit on a Run whose Actions were all superseded counts for nothing",
    status: "answered",
    runs: [approvalRun(RUN_1), autoRun(RUN_2)],
    entries: [
      created(SEND_1, RUN_1, "awaiting_approval"),
      edited(SEND_1, RUN_1),
      moved(SEND_1, RUN_1, "awaiting_approval", "superseded", "ingestion"),
      ...autoSent(SEND_2, RUN_2),
      status("executing", "answered", "executor"),
    ],
    expected: "auto_resolved",
  },
  {
    name: "an approval on a Run whose Actions all went stale counts for nothing",
    status: "answered",
    runs: [approvalRun(RUN_1), autoRun(RUN_2)],
    entries: [
      created(SEND_1, RUN_1, "awaiting_approval"),
      created(REFUND_1, RUN_1, "awaiting_approval"),
      moved(SEND_1, RUN_1, "awaiting_approval", "approved", "operator"),
      moved(SEND_1, RUN_1, "approved", "stale", "executor"),
      moved(REFUND_1, RUN_1, "awaiting_approval", "superseded", "ingestion"),
      ...autoSent(SEND_2, RUN_2),
      status("executing", "answered", "executor"),
    ],
    expected: "auto_resolved",
  },
  {
    name: "an Action entry with no Run id still withdraws the Run its creation named",
    status: "answered",
    runs: [approvalRun(RUN_1), autoRun(RUN_2)],
    entries: [
      created(SEND_1, RUN_1, "awaiting_approval"),
      moved(SEND_1, RUN_1, "awaiting_approval", "approved", "operator"),
      { ...moved(SEND_1, RUN_1, "approved", "stale", "sweep"), runId: null },
      ...autoSent(SEND_2, RUN_2),
      status("executing", "answered", "executor"),
    ],
    expected: "auto_resolved",
  },
  {
    name: "an Operator's Close naming a withdrawn Run still makes the Ticket Operator-handled",
    status: "closed",
    runs: [approvalRun(RUN_1), autoRun(RUN_2)],
    entries: [
      created(SEND_1, RUN_1, "awaiting_approval"),
      moved(SEND_1, RUN_1, "awaiting_approval", "superseded", "ingestion"),
      ...autoSent(SEND_2, RUN_2),
      status("executing", "answered", "executor"),
      { ...status("answered", "closed", "operator"), runId: RUN_1 },
    ],
    expected: "operator_handled",
  },
  {
    name: "a Run with one Action left standing is not withdrawn",
    status: "answered",
    runs: [approvalRun()],
    entries: [
      created(REFUND_1, RUN_1, "awaiting_approval"),
      moved(REFUND_1, RUN_1, "awaiting_approval", "superseded", "ingestion"),
      ...operatorApprovedSent(),
      status("executing", "answered", "executor"),
    ],
    expected: "approved",
  },
  {
    name: "a reopened Ticket that is open again has none",
    status: "processing",
    runs: [autoRun(RUN_1)],
    entries: [...autoSent(), status("executing", "answered", "executor"), status("answered", "processing", "ingestion")],
    expected: null,
  },
  {
    name: "a reopened Ticket auto-resolved first and edited the second time is Edited",
    status: "answered",
    runs: [autoRun(RUN_1), approvalRun(RUN_2)],
    entries: [
      ...autoSent(SEND_1, RUN_1),
      status("executing", "answered", "executor"),
      status("answered", "processing", "ingestion"),
      created(SEND_2, RUN_2, "awaiting_approval"),
      edited(SEND_2, RUN_2),
      ...operatorApprovedSent(SEND_2, RUN_2).slice(1),
      status("executing", "answered", "executor"),
    ],
    expected: "edited",
  },
  {
    name: "a reopened Ticket approved first and escalated the second time is Operator-handled",
    status: "answered",
    runs: [approvalRun(RUN_1), { id: RUN_2, route: "escalate" }],
    entries: [
      ...operatorApprovedSent(SEND_1, RUN_1),
      status("executing", "answered", "executor"),
      status("answered", "processing", "ingestion"),
      status("processing", "needs_operator", "routing_rules"),
      status("needs_operator", "answered", "ingestion"),
    ],
    expected: "operator_handled",
  },
  {
    name: "a reopened Ticket edited first and auto-resolved the second time stays Edited",
    status: "answered",
    runs: [approvalRun(RUN_1), autoRun(RUN_2)],
    entries: [
      created(SEND_1, RUN_1, "awaiting_approval"),
      edited(SEND_1, RUN_1),
      ...operatorApprovedSent(SEND_1, RUN_1).slice(1),
      status("executing", "answered", "executor"),
      status("answered", "processing", "ingestion"),
      ...autoSent(SEND_2, RUN_2),
      status("executing", "answered", "executor"),
    ],
    expected: "edited",
  },
];

describe("ticketResolution", () => {
  it.each(rows)("$name", ({ status, runs = [], entries = [], expected }) => {
    expect(ticketResolution({ status, runs, entries })).toBe(expected);
  });
});

/** States an Action reaches only through its claim, which the table requires a claim time for. */
const CLAIMED: readonly ActionState[] = ["executing", "succeeded", "unknown"];

const T0 = new Date("2026-12-26T09:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

/** Gives each label used in a table row its own uuid, fresh for every row. */
function uuidsFor(rowIndex: number): (label: string) => string {
  const ids = new Map<string, string>();
  return (label) => {
    if (!ids.has(label)) {
      const n = (rowIndex + 1) * 100 + ids.size;
      ids.set(label, `01900000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`);
    }
    return ids.get(label)!;
  };
}

async function addOperator(): Promise<string> {
  const [row] = await db()
    .insert(operators)
    .values({ name: "Sam Rivera", email: "sam@demo-store.test", passwordHash: "not-a-real-hash" })
    .returning({ id: operators.id });
  return row!.id;
}

/**
 * Stores one table row as a Ticket with its Runs, the Actions its entries name, and the entries;
 * returns the Ticket's id. Each Action's row ends in the state its last entry named, with a claim time
 * where that state needs one, so the Actions table agrees with the entries.
 */
async function storeRow(row: Row, rowIndex: number, operatorId: string): Promise<string> {
  const uuid = uuidsFor(rowIndex);
  const ticketId = uuid("ticket");
  await db().insert(tickets).values({
    id: ticketId,
    gmailThreadId: `thread-${ticketId}`,
    subject: "Where is my order?",
    customerEmail: "dana@demo-store.test",
    createdAt: T0,
    status: row.status,
    statusReasonCode: row.status === "needs_operator" ? "action_failed" : null,
    statusChangedAt: T0,
    statusChangedBy: "ingestion",
    lastMessageAt: T0,
  });
  for (const [i, run] of (row.runs ?? []).entries()) {
    await db().insert(runs).values({
      id: uuid(run.id),
      ticketId,
      attempt: 1,
      startedAt: at(i),
      finishedAt: at(i),
      outcome: "completed",
      retryable: false,
      intents: ["order_status"],
      flags: [],
      route: run.route,
      reasonCodes: [],
      citedSectionIds: [],
      toolCalls: [],
      costMicros: 0,
    });
  }
  // Each Action belongs to the Run of the first entry naming both.
  const actionsOfRun = new Map<string, Set<string>>();
  const placed = new Set<string>();
  for (const e of row.entries ?? []) {
    if (e.actionId === null || e.runId === null || placed.has(e.actionId)) continue;
    placed.add(e.actionId);
    actionsOfRun.set(e.runId, (actionsOfRun.get(e.runId) ?? new Set()).add(e.actionId));
  }
  for (const [runLabel, labels] of actionsOfRun) {
    await addActionRows(db(), { ticketId, runId: uuid(runLabel), ids: [...labels].map(uuid) });
  }
  for (const [i, { actionId, relatedActionId, ...entry }] of (row.entries ?? []).entries()) {
    await appendAuditEntry({
      db: db(),
      entry: {
        ...entry,
        at: at(100 + i),
        ticketId,
        runId: entry.runId === null ? null : uuid(entry.runId),
        operatorId: entry.actor === "operator" ? operatorId : null,
        ...(actionId === null ? {} : { actionId: uuid(actionId) }),
        ...(relatedActionId === undefined ? {} : { relatedActionId: uuid(relatedActionId) }),
      } as AuditEntryInput,
    });
  }
  const lastState = new Map<string, ActionState>();
  for (const e of row.entries ?? []) {
    if (e.actionId !== null && (e.kind === "action_state" || e.kind === "send_retried")) lastState.set(e.actionId, e.toState as ActionState);
  }
  for (const [label, state] of lastState) {
    await db().update(actions).set({ state, stateChangedAt: at(100), claimedAt: CLAIMED.includes(state) ? at(100) : null }).where(eq(actions.id, uuid(label)));
  }
  return ticketId;
}

describe("resolutionsForTickets", () => {
  it("gives every Ticket the same Resolution as the table, in one read", async () => {
    const operatorId = await addOperator();
    const ticketIds: string[] = [];
    for (const [i, row] of rows.entries()) ticketIds.push(await storeRow(row, i, operatorId));

    const resolutions = await resolutionsForTickets({ db: db(), ticketIds });

    expect(ticketIds.map((id) => resolutions.get(id))).toEqual(rows.map((row) => row.expected));
  });

  it("has no entry for an id that is not a stored Ticket", async () => {
    const resolutions = await resolutionsForTickets({
      db: db(),
      ticketIds: ["01900000-0000-7000-8000-00000000ffff", "not-a-ticket-id"],
    });

    expect(resolutions.size).toBe(0);
  });
});

describe("withdrawn Runs", () => {
  it("are the same Runs in the withdrawn spend as in Resolution, on every table row", async () => {
    const operatorId = await addOperator();
    const ticketIds: string[] = [];
    for (const [i, row] of rows.entries()) ticketIds.push(await storeRow(row, i, operatorId));
    // One model call per Run, each at its own instant, so a one-millisecond range picks out one Run.
    const storedRuns = await db().select({ id: runs.id }).from(runs).orderBy(asc(runs.id));
    const callAt = (i: number) => at(1000 + i);
    for (const [i, run] of storedRuns.entries()) {
      await db()
        .insert(modelCalls)
        .values({
          id: `01900000-0000-7000-8000-${(0xc000 + i).toString(16).padStart(12, "0")}`,
          runId: run.id,
          seq: 1,
          role: "classify",
          attempt: 1,
          step: null,
          modelId: "model-a",
          inputUncached: 1000,
          inputCacheRead: 0,
          inputCacheWrite: 0,
          outputText: 100,
          outputReasoning: 0,
          usageMissing: false,
          costMicros: 3000,
          priceTableVersion: "test-1",
          rawUsage: null,
          latencyMs: 800,
          at: callAt(i),
        });
    }

    const entries = await db()
      .select({ kind: auditEntries.kind, runId: auditEntries.runId, actionId: auditEntries.actionId, toState: auditEntries.toState })
      .from(auditEntries)
      .where(and(inArray(auditEntries.ticketId, ticketIds), isNotNull(auditEntries.actionId)))
      .orderBy(asc(auditEntries.at), asc(auditEntries.id));
    const fromAuditTrail = withdrawnRunIds(entries.map((e) => ({ ...e, toState: e.toState as WithdrawalEntry["toState"] })));
    const inWithdrawnSpend: string[] = [];
    for (const [i, run] of storedRuns.entries()) {
      const spend = await withdrawnRunSpendMicros({ db: db(), from: callAt(i), to: new Date(callAt(i).getTime() + 1) });
      if (spend > 0) inWithdrawnSpend.push(run.id);
    }

    // The table withdraws a Run on each of four rows; a Run with no Actions or one Action left standing is not among them.
    expect(fromAuditTrail.size).toBe(4);
    expect(inWithdrawnSpend).toEqual([...fromAuditTrail].sort());
  });
});
