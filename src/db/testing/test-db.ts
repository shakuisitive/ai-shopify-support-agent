import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach } from "vitest";
import type { Db } from "../db";
import * as schema from "../schema";

const migrationsFolder = fileURLToPath(new URL("../../../drizzle", import.meta.url));
// Starting Postgres in-process takes a few seconds, and much longer when every test file starts at once.
const STARTUP_TIMEOUT_MS = 60_000;

/**
 * Gives the calling test file its own in-process Postgres with the committed migrations applied,
 * and empties every table before each test. Read `db()` inside tests, not at module load.
 */
export function useTestDb(): () => Db {
  let client: PGlite | undefined;
  let db: Db | undefined;

  beforeAll(async () => {
    client = new PGlite();
    const handle = drizzle({ client, schema });
    await migrate(handle, { migrationsFolder });
    db = handle;
  }, STARTUP_TIMEOUT_MS);

  beforeEach(async () => {
    const rows = await client!.query<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'public'",
    );
    if (rows.rows.length === 0) return;
    const names = rows.rows.map((r) => `"${r.tablename}"`).join(", ");
    await db!.execute(sql.raw(`truncate ${names} restart identity cascade`));
  });

  afterAll(async () => {
    await client?.close();
  });

  return () => {
    if (!db) throw new Error("the test database is only ready inside a test");
    return db;
  };
}
