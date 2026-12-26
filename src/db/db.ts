import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

/** Any Drizzle Postgres handle: node-postgres in the app, PGlite in tests. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

/** A pooled node-postgres handle. Call `close` when a short-lived process is done. */
export function connectDb(databaseUrl: string): { db: Db; close: () => Promise<void> } {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  // An idle connection the server closes (a restart, a dropped network) is removed from the pool and
  // reported here. Without a listener Node ends the process; the next query opens a new connection.
  pool.on("error", () => undefined);
  return { db: drizzle(pool, { schema }), close: () => pool.end() };
}
