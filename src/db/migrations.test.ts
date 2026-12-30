import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, describe, expect, it } from "vitest";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
const STARTUP_TIMEOUT_MS = 60_000;

interface Journal {
  entries: { idx: number; tag: string }[];
}

/** A copy of the committed migrations holding only those before `tag`, as a database made before it saw them. */
function migrationsBefore(tag: string): string {
  const folder = mkdtempSync(join(tmpdir(), "migrations-"));
  cpSync(migrationsFolder, folder, { recursive: true });
  const journalPath = join(folder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as Journal;
  const cut = journal.entries.findIndex((e) => e.tag === tag);
  if (cut === -1) throw new Error(`no migration ${tag}`);
  writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, cut) }));
  return folder;
}

/** Every table's columns, constraints and indexes, in a stable order. */
async function shape(client: PGlite) {
  const columns = await client.query(
    `select table_name, column_name, data_type, udt_name, is_nullable, column_default
       from information_schema.columns where table_schema = 'public' order by table_name, column_name`,
  );
  const constraints = await client.query(
    `select conrelid::regclass::text as table_name, conname, pg_get_constraintdef(oid) as def
       from pg_constraint where connamespace = 'public'::regnamespace order by 1, 2`,
  );
  const indexes = await client.query(
    `select tablename, indexname, indexdef from pg_indexes where schemaname = 'public' order by 1, 2`,
  );
  return { columns: columns.rows, constraints: constraints.rows, indexes: indexes.rows };
}

const clients: PGlite[] = [];
const folders: string[] = [];
afterAll(async () => {
  for (const c of clients) await c.close();
  for (const f of folders) rmSync(f, { recursive: true, force: true });
});

async function freshClient(): Promise<PGlite> {
  const client = new PGlite();
  clients.push(client);
  return client;
}

describe("the committed migrations", () => {
  it(
    "give a database that already held Tickets, Runs and audit entries the same Actions table and audit foreign key as a new database",
    async () => {
      const fresh = await freshClient();
      await migrate(drizzle({ client: fresh }), { migrationsFolder });

      const existing = await freshClient();
      const before = migrationsBefore("0008_create_actions");
      folders.push(before);
      await migrate(drizzle({ client: existing }), { migrationsFolder: before });
      await existing.exec(`
        insert into tickets (id, gmail_thread_id, subject, customer_email, created_at, status, status_changed_at, status_changed_by, last_message_at)
          values ('01900000-0000-7000-8000-0000000000a1', 'thread-1', 'Where is my order?', 'dana@demo-store.test', now(), 'processing', now(), 'ingestion', now());
        insert into audit_entries (id, at, kind, ticket_id, actor, to_state)
          values ('01900000-0000-7000-8000-0000000000e1', now(), 'ticket_status', '01900000-0000-7000-8000-0000000000a1', 'ingestion', 'processing');
      `);
      await migrate(drizzle({ client: existing }), { migrationsFolder });

      const freshShape = await shape(fresh);
      expect(await shape(existing)).toEqual(freshShape);
      expect(freshShape.constraints).toContainEqual(
        expect.objectContaining({ table_name: "audit_entries", def: expect.stringContaining("REFERENCES actions(id)") }),
      );
      const kept = await existing.query("select count(*)::int as n from audit_entries");
      expect(kept.rows).toEqual([{ n: 1 }]);
    },
    STARTUP_TIMEOUT_MS,
  );

  it(
    "index Tickets by creation time, in a new database and in one that already held Tickets",
    async () => {
      const fresh = await freshClient();
      await migrate(drizzle({ client: fresh }), { migrationsFolder });

      const existing = await freshClient();
      const before = migrationsBefore("0011_index_tickets_by_created_at");
      folders.push(before);
      await migrate(drizzle({ client: existing }), { migrationsFolder: before });
      await existing.exec(`
        insert into tickets (id, gmail_thread_id, subject, customer_email, created_at, status, status_changed_at, status_changed_by, last_message_at)
          values ('01900000-0000-7000-8000-0000000000a1', 'thread-1', 'Where is my order?', 'dana@demo-store.test', now(), 'processing', now(), 'ingestion', now());
      `);
      await migrate(drizzle({ client: existing }), { migrationsFolder });

      const freshShape = await shape(fresh);
      expect(await shape(existing)).toEqual(freshShape);
      expect(freshShape.indexes).toContainEqual(
        expect.objectContaining({ tablename: "tickets", indexdef: expect.stringMatching(/ON public\.tickets USING btree \(created_at\)$/) }),
      );
    },
    STARTUP_TIMEOUT_MS,
  );
});
