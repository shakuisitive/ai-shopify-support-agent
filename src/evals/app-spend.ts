/**
 * The app half of the eval runner's spend cap: the app's model spend, read from its database. Only
 * live and fresh runs import this; a replay never opens a database.
 */
import { connectDb, type Db } from "../db/db";
import { appSpendMicros } from "../ledger/spend";
import { APP_SPEND_NOT_SET, type AppSpend } from "./spend";

/** How long a live run waits for the database before going on without app spend. */
export const APP_SPEND_TIMEOUT_MS = 3_000;

const UNREADABLE: AppSpend = { counted: false, reason: "unreadable" };

/** Settles with `promise`, or with `fallback` once `ms` have passed, whichever is first. */
async function within<T>(ms: number, promise: Promise<T>, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The app's spend from `db`, or not counted when it can't be read within `timeoutMs`: the database
 * is down or hangs, or the query fails. Never throws.
 */
export async function readAppSpend({ db, timeoutMs }: { db: Db; timeoutMs: number }): Promise<AppSpend> {
  const read = appSpendMicros({ db }).then(
    (micros): AppSpend => ({ counted: true, micros }),
    (): AppSpend => UNREADABLE,
  );
  return within(timeoutMs, read, UNREADABLE);
}

/** The app's spend from the database at `databaseUrl`; not counted when it is unset or can't be read. */
export async function appSpendFromDatabaseUrl(
  databaseUrl: string | undefined,
  timeoutMs: number = APP_SPEND_TIMEOUT_MS,
): Promise<AppSpend> {
  if (databaseUrl === undefined) return APP_SPEND_NOT_SET;
  // The pool's own timeouts end a pending connection or query, so its sockets close too.
  const { db, close } = connectDb(databaseUrl, { timeoutMs });
  try {
    return await readAppSpend({ db, timeoutMs });
  } finally {
    // Closing waits on the server; don't let that hold the run up past the same timeout.
    await within(timeoutMs, close().catch(() => undefined), undefined);
  }
}
