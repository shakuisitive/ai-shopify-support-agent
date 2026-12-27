import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ledgerDir = fileURLToPath(new URL(".", import.meta.url));
const moduleFiles = readdirSync(ledgerDir).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));

/** A Drizzle update or delete on either table, or the same written as SQL. */
const CHANGES_APPEND_ONLY_TABLE =
  /\.(?:update|delete)\(\s*(?:\(0,\s*)?(?:[\w$]+\.)?(?:auditEntries|modelCalls)\b|\b(?:update|delete\s+from|truncate)\s+(?:table\s+)?"?(?:audit_entries|model_calls)\b/i;

const changesAppendOnlyTable = (source: string) => CHANGES_APPEND_ONLY_TABLE.test(source);

describe("the ledger module keeps audit entries and model calls append-only", () => {
  it("recognises the updates and deletes it looks for", () => {
    expect(changesAppendOnlyTable("await db.update(auditEntries).set({ note: 'x' })")).toBe(true);
    expect(changesAppendOnlyTable("await db.delete(modelCalls).where(eq(modelCalls.runId, id))")).toBe(true);
    expect(changesAppendOnlyTable("await db.update(schema.auditEntries).set({ note: 'x' })")).toBe(true);
    expect(changesAppendOnlyTable("await db.delete((0,__vite_ssr_import_3__.auditEntries))")).toBe(true);
    expect(changesAppendOnlyTable(`sql\`update "audit_entries" set note = 'x'\``)).toBe(true);
    expect(changesAppendOnlyTable("sql`DELETE FROM model_calls`")).toBe(true);
    expect(changesAppendOnlyTable("await db.insert(auditEntries).values(row)")).toBe(false);
    expect(changesAppendOnlyTable("await db.update(runs).set({ traceUrl })")).toBe(false);
  });

  it("has no export that updates or deletes either table", async () => {
    let exportedFunctions = 0;
    for (const file of moduleFiles) {
      const exports: Record<string, unknown> = await import(`./${file}`);
      for (const [name, value] of Object.entries(exports)) {
        if (typeof value !== "function") continue;
        exportedFunctions += 1;
        expect(changesAppendOnlyTable(value.toString()), `${file}: ${name}`).toBe(false);
      }
    }
    expect(exportedFunctions).toBeGreaterThan(0);
  });

  it("has no source file that updates or deletes either table, exported or not", () => {
    expect(moduleFiles).toContain("audit-entries.ts");
    for (const file of moduleFiles) {
      expect(changesAppendOnlyTable(readFileSync(`${ledgerDir}${file}`, "utf8")), file).toBe(false);
    }
  });
});
