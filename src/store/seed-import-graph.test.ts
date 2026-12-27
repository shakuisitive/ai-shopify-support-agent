import { mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findImportChain } from "./testing/import-graph";

const root = resolve(__dirname, "../..");
const seedExport = join(root, "src/store/shopify/seed.ts");

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? filesUnder(p) : [p];
  });
}

const isSource = (f: string) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f);

// Every file Next.js can serve from, plus the worker.
const webEntries = [...filesUnder(join(root, "app")).filter(isSource), join(root, "instrumentation.ts")];
const workerEntries = [join(root, "src/worker/main.ts")];

describe("seed-only export is unreachable from the running app", () => {
  it("is not reachable from the web entry points", () => {
    expect(webEntries.length).toBeGreaterThan(1);
    const chain = findImportChain(webEntries, seedExport, { aliasRoot: root });
    expect(chain?.map((f) => relative(root, f))).toBeUndefined();
  });

  it("is not reachable from the worker entry point", () => {
    const chain = findImportChain(workerEntries, seedExport);
    expect(chain?.map((f) => relative(root, f))).toBeUndefined();
  });
});

describe("the walker itself", () => {
  function fixture(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "import-graph-"));
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(join(dir, name, ".."), { recursive: true });
      writeFileSync(join(dir, name), body);
    }
    return dir;
  }

  it("fails on a planted bad import several hops deep", () => {
    const dir = fixture({
      "entry.ts": `import { a } from "./mid/a";\nexport const e = a;`,
      "mid/a.ts": `export { b } from "./b.js";`,
      "mid/b.ts": `export const b = () => import("../seed");`,
      "seed.ts": `export const seed = 1;`,
    });
    const chain = findImportChain([join(dir, "entry.ts")], join(dir, "seed.ts"));
    expect(chain?.map((f) => relative(dir, f).replaceAll("\\", "/"))).toEqual([
      "entry.ts",
      "mid/a.ts",
      "mid/b.ts",
      "seed.ts",
    ]);
  });

  it("follows index files and re-exports", () => {
    const dir = fixture({
      "entry.ts": `import "./lib";`,
      "lib/index.ts": `export * from "../seed";`,
      "seed.ts": `export const seed = 1;`,
    });
    expect(findImportChain([join(dir, "entry.ts")], join(dir, "seed.ts"))).not.toBeNull();
  });

  it("follows the @/ path alias only when given its root", () => {
    const dir = fixture({
      "app/page.ts": `import { x } from "@/lib/x";`,
      "lib/x.ts": `export { seed as x } from "../seed";`,
      "seed.ts": `export const seed = 1;`,
    });
    const entry = [join(dir, "app/page.ts")];
    expect(findImportChain(entry, join(dir, "seed.ts"), { aliasRoot: dir })).not.toBeNull();
    expect(findImportChain(entry, join(dir, "seed.ts"))).toBeNull();
  });

  it("returns null for a clean graph", () => {
    const dir = fixture({
      "entry.ts": `import { a } from "./a";`,
      "a.ts": `import fs from "node:fs";\nexport const a = fs;`,
      "seed.ts": `export const seed = 1;`,
    });
    expect(findImportChain([join(dir, "entry.ts")], join(dir, "seed.ts"))).toBeNull();
  });
});
