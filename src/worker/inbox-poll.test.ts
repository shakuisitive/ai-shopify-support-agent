import { PGlite } from "@electric-sql/pglite";
import { fromPglite, PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { INBOX_POLL_QUEUE, INBOX_POLL_SINGLETON_KEY, startInboxPolling } from "./inbox-poll";

// Starting Postgres in-process and installing pg-boss's schema takes a few seconds.
const STARTUP_TIMEOUT_MS = 60_000;

let pglite: PGlite;
let boss: PgBoss;
let stopPolling: (() => void) | undefined;

beforeAll(async () => {
  pglite = new PGlite();
  boss = new PgBoss({ db: fromPglite(pglite), backend: "pglite", supervise: false, schedule: false });
  boss.on("error", (error) => {
    throw error;
  });
  await boss.start();
}, STARTUP_TIMEOUT_MS);

afterAll(async () => {
  stopPolling?.();
  await boss?.stop({ graceful: false });
  await pglite?.close();
});

describe("the Inbox poll job", () => {
  it("runs one poll at a time and queues the next one the poll interval later", async () => {
    let finishPoll!: () => void;
    const polls: number[] = [];
    ({ stop: stopPolling } = await startInboxPolling({
      boss,
      pollSeconds: 30,
      pollingIntervalSeconds: 0.5,
      requeueCheckSeconds: 1,
      poll: () =>
        new Promise<void>((resolve) => {
          polls.push(Date.now());
          finishPoll = resolve;
        }),
    }));
    await vi.waitFor(() => expect(polls).toHaveLength(1), { timeout: 15_000, interval: 100 });

    // While the first poll runs, the next one waits 30 seconds out, and a second worker starting
    // polling can neither queue another nor take the queued one early.
    const jobs = await boss.findJobs(INBOX_POLL_QUEUE);
    const queued = jobs.filter((j) => j.state === "created");
    expect(jobs.filter((j) => j.state === "active")).toHaveLength(1);
    expect(queued).toHaveLength(1);
    const delay = queued[0]!.startAfter.getTime() - polls[0]!;
    expect(delay).toBeGreaterThan(25_000);
    expect(delay).toBeLessThan(35_000);
    expect(await boss.send(INBOX_POLL_QUEUE, null, { singletonKey: INBOX_POLL_SINGLETON_KEY })).toBeNull();
    expect(await boss.fetch(INBOX_POLL_QUEUE, { ignoreStartAfter: true })).toEqual([]);

    finishPoll();
    await vi.waitFor(
      async () => {
        const states = (await boss.findJobs(INBOX_POLL_QUEUE)).map((j) => j.state).sort();
        expect(states).toEqual(["completed", "created"]);
      },
      { timeout: 15_000, interval: 100 },
    );
    expect(polls).toHaveLength(1);

    // A next poll that never got queued (its send failed) is queued again, so polling never stops.
    expect(await boss.deleteQueuedJobs(INBOX_POLL_QUEUE)).toBe(1);
    await vi.waitFor(
      async () => expect((await boss.findJobs(INBOX_POLL_QUEUE, { queued: true })).length).toBe(1),
      { timeout: 15_000, interval: 100 },
    );
  });
});
