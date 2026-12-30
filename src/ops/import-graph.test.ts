import { existsSync, readdirSync, statSync } from "node:fs";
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

/**
 * The module's own pages and the cards they share: the only code outside `src/ops` allowed to use
 * it. Each ops page's folder is listed here as it is added.
 */
const OPS_PAGES = ["_ops", "reports", "dashboard"].map((dir) => join(root, "app/(signed-in)", dir));

describe("the ops module sits on top", () => {
  it("lists only page folders that exist, so a misspelt one can't let another folder through", () => {
    expect(OPS_PAGES.filter((dir) => !existsSync(dir)).map(rel)).toEqual([]);
  });

  it("is imported by no other module and by no page but its own", () => {
    const opsDir = join(root, "src/ops");
    const opsFiles = filesUnder(opsDir).filter(isSource);
    const others = [
      ...filesUnder(join(root, "src")).filter((f) => !f.startsWith(opsDir)),
      ...filesUnder(join(root, "app")).filter((f) => !OPS_PAGES.some((dir) => f.startsWith(dir))),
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
