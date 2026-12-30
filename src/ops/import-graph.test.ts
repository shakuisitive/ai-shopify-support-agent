import { readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findImportChain } from "../store/testing/import-graph";

const root = resolve(__dirname, "../..");
const rel = (f: string) => relative(root, f).replaceAll("\\", "/");

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? filesUnder(p) : [p];
  });
}

const isSource = (f: string) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f);

/** The pages that show the ops figures: the only code outside the module allowed to use it. */
const REPORT_PAGES = join(root, "app/(signed-in)/reports");

describe("the ops module sits on top", () => {
  it("is imported by no other module and by no page but the reports", () => {
    const opsDir = join(root, "src/ops");
    const opsFiles = filesUnder(opsDir).filter(isSource);
    const others = [
      ...filesUnder(join(root, "src")).filter((f) => !f.startsWith(opsDir)),
      ...filesUnder(join(root, "app")).filter((f) => !f.startsWith(REPORT_PAGES)),
      ...filesUnder(join(root, "components")),
      ...filesUnder(join(root, "scripts")),
    ].filter(isSource);
    const chains = opsFiles
      .map((target) => findImportChain(others, target, { aliasRoot: root }))
      .filter((chain) => chain !== null)
      .map((chain) => chain.map(rel));

    expect(opsFiles.length).toBeGreaterThan(0);
    expect(chains).toEqual([]);
  });
});
