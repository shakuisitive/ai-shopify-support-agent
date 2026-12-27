/**
 * The app half of the eval runner's spend cap: the app's model spend, read from its database. Only
 * live and fresh runs import this; a replay never opens a database.
 */
import { connectDb, type Db } from "../db/db";
import { appSpendMicros } from "../ledger/spend";
import { APP_SPEND_NOT_SET, type AppSpend } from "./spend";

/** How long a live run waits for the database before going on without app spend. */
export const APP_SPEND_TIMEOUT_MS = 3_000;

/** The app's spend from `db`, or not counted when it can't be read within `timeoutMs`. Never throws. */
export async function readAppSpend({ db, timeoutMs }: { db: Db; timeoutMs: number }): Promise<AppSpend> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<AppSpend>((resolve) => {
    timer = setTimeout(() => resolve({ counted: false, reason: "unreachable" }), timeoutMs);
  });
  const read = appSpendMicros({ db }).then(
    (micros): AppSpend => ({ counted: true, micros }),
    (): AppSpend => ({ counted: false, reason: "unreachable" }),
  );
  try {
    return await Promise.race([read, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** The app's spend from the database at `databaseUrl`; not counted when it is unset or can't be read. */
export async function appSpendFromDatabaseUrl(
  databaseUrl: string | undefined,
  timeoutMs: number = APP_SPEND_TIMEOUT_MS,
): Promise<AppSpend> {
  if (databaseUrl === undefined) return APP_SPEND_NOT_SET;
  const { db, close } = connectDb(databaseUrl, { timeoutMs });
  try {
    return await readAppSpend({ db, timeoutMs });
  } finally {
    // The pool's own timeouts end a connection attempt still pending, so closing it is bounded too.
    await close().catch(() => undefined);
  }
}
