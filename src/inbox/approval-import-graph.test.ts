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

describe("the Inbox stays below approval", () => {
  it("reaches nothing in the approval module: new activity comes back only through the onActivity hook", () => {
    const inboxFiles = filesUnder(join(root, "src/inbox")).filter(isSource);
    const approvalFiles = filesUnder(join(root, "src/approval")).filter(isSource);
    const chains = approvalFiles
      .map((target) => findImportChain(inboxFiles, target, { aliasRoot: root }))
      .filter((chain) => chain !== null)
      .map((chain) => chain.map(rel));

    expect(inboxFiles.length).toBeGreaterThan(0);
    expect(chains).toEqual([]);
  });
});
