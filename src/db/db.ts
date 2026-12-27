import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

/** Any Drizzle Postgres handle: node-postgres in the app, PGlite in tests. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

/**
 * A pooled node-postgres handle. Call `close` when a short-lived process is done. With `timeoutMs`,
 * opening a connection and each query give up after that long instead of waiting on the server.
 */
export function connectDb(databaseUrl: string, options: { timeoutMs?: number } = {}): { db: Db; close: () => Promise<void> } {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    ...(options.timeoutMs === undefined ? {} : { connectionTimeoutMillis: options.timeoutMs, query_timeout: options.timeoutMs }),
  });
  // An idle connection the server closes (a restart, a dropped network) is removed from the pool and
  // reported here. Without a listener Node ends the process; the next query opens a new connection.
  pool.on("error", () => undefined);
  return { db: drizzle(pool, { schema }), close: () => pool.end() };
}
