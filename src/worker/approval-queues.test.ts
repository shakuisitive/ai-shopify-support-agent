import { PGlite } from "@electric-sql/pglite";
import { fromPglite, PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createApprovalQueues,
  EXECUTE_RUN_QUEUE,
  pgBossApprovalJobs,
  POLL_CANCEL_QUEUE,
  PROCESS_TICKET_QUEUE,
  sendProcessTicket,
  startApprovalWorkers,
  SWEEP_QUEUE,
} from "./approval-queues";

// Starting Postgres in-process and installing pg-boss's schema takes a few seconds.
const STARTUP_TIMEOUT_MS = 60_000;
const WAIT = { timeout: 15_000, interval: 100 };

const TICKET_A = "01900000-0000-7000-8000-00000000000a";
const TICKET_B = "01900000-0000-7000-8000-00000000000b";
const TICKET_C = "01900000-0000-7000-8000-00000000000c";
const TICKET_D = "01900000-0000-7000-8000-00000000000d";

let pglite: PGlite;
let boss: PgBoss;
let stopWorkers: (() => void) | undefined;

const RUN_OK = "01900000-0000-7000-8000-0000000000f1";
const RUN_FLAKY = "01900000-0000-7000-8000-0000000000f2";
/** executeRun as the worker runs it: records each start, and fails RUN_FLAKY's first attempt. */
const executions: string[] = [];
const executeRunHandler = async (runId: string) => {
  executions.push(runId);
  if (runId === RUN_FLAKY && executions.filter((r) => r === RUN_FLAKY).length === 1) {
    throw new Error("the store reset the connection for grace@demo-store.test");
  }
};

/** The cancel poll as the worker runs it: records each look. */
const looks: [string, number][] = [];
const pollCancelHandler = async (actionId: string, attempt: number) => {
  looks.push([actionId, attempt]);
};

beforeAll(async () => {
  pglite = new PGlite();
  boss = new PgBoss({ db: fromPglite(pglite), backend: "pglite", supervise: false, schedule: false });
  boss.on("error", (error) => {
    throw error;
  });
  await boss.start();
  await createApprovalQueues(boss);
}, STARTUP_TIMEOUT_MS);

afterAll(async () => {
  stopWorkers?.();
  await boss?.stop({ graceful: false });
  await pglite?.close();
});

const jobsFor = async (ticketId: string) => (await boss.findJobs(PROCESS_TICKET_QUEUE, { key: ticketId })).map((j) => j.state).sort();

/** A processTicket handler whose runs stay open until released, recording each start. */
function heldRuns() {
  const started: string[] = [];
  const release = new Map<string, () => void>();
  const fail = new Set<string>();
  const handler = (ticketId: string) =>
    new Promise<void>((resolve, reject) => {
      started.push(ticketId);
      if (fail.has(ticketId)) {
        reject(new Error(`the agent failed reading grace@demo-store.test on ${ticketId}`));
        return;
      }
      release.set(ticketId, resolve);
    });
  return { started, release, fail, handler };
}

describe("the processTicket job queue", () => {
  it("keeps one queued job per Ticket: a second send while one is queued returns null", async () => {
    expect(await sendProcessTicket(boss, { ticketId: TICKET_A })).not.toBeNull();
    expect(await sendProcessTicket(boss, { ticketId: TICKET_A })).toBeNull();
    expect(await sendProcessTicket(boss, { ticketId: TICKET_B })).not.toBeNull();

    const [queued] = await boss.findJobs<{ ticketId: string }>(PROCESS_TICKET_QUEUE, { key: TICKET_A });
    expect(queued?.data).toEqual({ ticketId: TICKET_A });
  });

  it("runs at most one job per Ticket at a time, other Tickets alongside, and never retries a failed one", async () => {
    const runs = heldRuns();
    runs.fail.add(TICKET_C);
    const sweeps: number[] = [];
    ({ stop: stopWorkers } = await startApprovalWorkers({
      boss,
      processTicket: runs.handler,
      executeRun: executeRunHandler,
      pollCancel: pollCancelHandler,
      sweep: async () => {
        sweeps.push(Date.now());
      },
      sweepSeconds: 30,
      pollingIntervalSeconds: 0.5,
      log: () => undefined,
    }));
    await vi.waitFor(() => expect([...runs.started].sort()).toEqual([TICKET_A, TICKET_B]), WAIT);

    // While A runs, one more job for A can wait, a third can't, and the waiting one isn't started.
    expect(await sendProcessTicket(boss, { ticketId: TICKET_A })).not.toBeNull();
    expect(await sendProcessTicket(boss, { ticketId: TICKET_A })).toBeNull();
    expect(await jobsFor(TICKET_A)).toEqual(["active", "created"]);
    expect(await boss.fetch(PROCESS_TICKET_QUEUE, { ignoreStartAfter: true })).toEqual([]);

    runs.release.get(TICKET_A)!();
    await vi.waitFor(() => expect(runs.started.filter((t) => t === TICKET_A)).toHaveLength(2), WAIT);
    expect(await jobsFor(TICKET_A)).toEqual(["active", "completed"]);
    runs.release.get(TICKET_A)!();
    runs.release.get(TICKET_B)!();

    // A failed Run is failed once: no retry, and nothing of its error's message is stored.
    await sendProcessTicket(boss, { ticketId: TICKET_C });
    await vi.waitFor(async () => expect(await jobsFor(TICKET_C)).toEqual(["failed"]), WAIT);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(runs.started.filter((t) => t === TICKET_C)).toHaveLength(1);
    const [failed] = await boss.findJobs(PROCESS_TICKET_QUEUE, { key: TICKET_C });
    expect(JSON.stringify(failed?.output)).not.toContain("demo-store.test");

    // The sweep started its chain: one pass now, the next queued the interval later.
    await vi.waitFor(() => expect(sweeps.length).toBeGreaterThanOrEqual(1), WAIT);
    const queuedSweeps = await boss.findJobs(SWEEP_QUEUE, { queued: true });
    expect(queuedSweeps).toHaveLength(1);
    const delay = queuedSweeps[0]!.startAfter.getTime() - sweeps[0]!;
    expect(delay).toBeGreaterThan(25_000);
    expect(delay).toBeLessThan(35_000);
  }, 60_000);

  it("completes a job whose payload carries no Ticket id, without running it", async () => {
    const id = await boss.send(PROCESS_TICKET_QUEUE, { ticket: "nope" }, { singletonKey: "malformed" });
    await vi.waitFor(async () => expect((await boss.findJobs(PROCESS_TICKET_QUEUE, { id: id! }))[0]?.state).toBe("completed"), WAIT);
  });
});

describe("the executeRun job queue", () => {
  it("runs executeRun for each job's Run, and retries a failed job: the claim keeps a retry from repeating a call", async () => {
    await boss.send(EXECUTE_RUN_QUEUE, { runId: RUN_OK });
    await boss.send(EXECUTE_RUN_QUEUE, { runId: RUN_FLAKY });

    await vi.waitFor(() => expect(executions.filter((r) => r === RUN_FLAKY)).toHaveLength(2), { timeout: 30_000, interval: 200 });
    expect(executions.filter((r) => r === RUN_OK)).toHaveLength(1);
    const [flaky] = (await boss.findJobs(EXECUTE_RUN_QUEUE)).filter((j) => (j.data as { runId: string }).runId === RUN_FLAKY);
    await vi.waitFor(async () => expect((await boss.findJobs(EXECUTE_RUN_QUEUE, { id: flaky!.id }))[0]?.state).toBe("completed"), WAIT);
    expect(JSON.stringify((await boss.findJobs(EXECUTE_RUN_QUEUE, { id: flaky!.id }))[0]?.output)).not.toContain("demo-store.test");
  }, 60_000);

  it("is created to retry", async () => {
    expect(await boss.getQueue(EXECUTE_RUN_QUEUE)).toMatchObject({ retryLimit: 3, retryBackoff: true });
  });
});

describe("the cancel poll job queue", () => {
  const CANCEL = "01900000-0000-7000-8000-0000000000c1";

  it("sends a look not before its time and runs it with the Action id and attempt", async () => {
    const jobs = pgBossApprovalJobs(boss);
    const later = new Date(Date.now() + 60 * 60_000);

    await jobs.pollCancel({ actionId: CANCEL, attempt: 3, startAfter: later });
    const [queued] = await boss.findJobs(POLL_CANCEL_QUEUE);
    expect(queued!.data).toEqual({ actionId: CANCEL, attempt: 3 });
    expect(Math.abs(queued!.startAfter.getTime() - later.getTime())).toBeLessThan(1_000);

    await jobs.pollCancel({ actionId: CANCEL, attempt: 1, startAfter: new Date() });
    await vi.waitFor(() => expect(looks).toEqual([[CANCEL, 1]]), WAIT);
  });

  it("completes a job with no Action id or no usable attempt, without running it", async () => {
    const bad = [{ attempt: 1 }, { actionId: CANCEL }, { actionId: CANCEL, attempt: 0 }, { actionId: CANCEL, attempt: "2" }];
    const ids = await Promise.all(bad.map((data) => boss.send(POLL_CANCEL_QUEUE, data)));
    for (const id of ids) {
      await vi.waitFor(async () => expect((await boss.findJobs(POLL_CANCEL_QUEUE, { id: id! }))[0]?.state).toBe("completed"), WAIT);
    }
    expect(looks.filter(([, attempt]) => attempt !== 1)).toEqual([]);
  });

  it("is created to retry", async () => {
    expect(await boss.getQueue(POLL_CANCEL_QUEUE)).toMatchObject({ retryLimit: 3, retryBackoff: true });
  });
});

describe("the job port the worker hands processTicket", () => {
  it("sends processTicket for a later start, and executeRun with only the Run id", async () => {
    const jobs = pgBossApprovalJobs(boss);
    const startAfter = new Date(Date.now() + 60 * 60_000);

    await jobs.processTicket({ ticketId: TICKET_D, startAfter });
    await jobs.processTicket({ ticketId: TICKET_D });
    await jobs.executeRun({ runId: "01900000-0000-7000-8000-0000000000e1" });

    const queued = await boss.findJobs(PROCESS_TICKET_QUEUE, { key: TICKET_D });
    expect(queued).toHaveLength(1);
    expect(Math.abs(queued[0]!.startAfter.getTime() - startAfter.getTime())).toBeLessThan(1_000);
    const sent = (await boss.findJobs(EXECUTE_RUN_QUEUE)).filter((j) => (j.data as { runId: string }).runId === "01900000-0000-7000-8000-0000000000e1");
    expect(sent.map((j) => j.data)).toEqual([{ runId: "01900000-0000-7000-8000-0000000000e1" }]);
  });
});
