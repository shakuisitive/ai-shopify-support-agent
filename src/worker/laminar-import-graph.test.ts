import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findImportChain } from "../store/testing/import-graph";

const root = resolve(__dirname, "../..");
const rel = (f: string) => relative(root, f).replaceAll("\\", "/");

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name.startsWith(".")) return [];
    const p = join(dir, name);
    return statSync(p).isDirectory() ? filesUnder(p) : [p];
  });
}

const isSource = (f: string) => /\.(ts|tsx|mts|mjs)$/.test(f) && !/\.test\.tsx?$/.test(f);

/** The worker's tracing port, and the eval runner's optional Laminar upload. */
const workerTracing = join(root, "src/worker/laminar-tracing.ts");
const evalLaminar = join(root, "src/evals/laminar.ts");

// Every file Next.js can serve from or run at start-up.
const webEntries = [
  ...filesUnder(join(root, "app")).filter(isSource),
  join(root, "instrumentation.ts"),
  join(root, "proxy.ts"),
];
const scripts = filesUnder(join(root, "scripts")).filter(isSource);
// Only the live eval commands send their results to Laminar, and only with a key.
const evalScripts = scripts.filter((f) => /^eval/.test(rel(f).replace("scripts/", "")));
const commandLineTools = scripts.filter((f) => !evalScripts.includes(f));

function chain(entries: string[], target: string): string[] | undefined {
  return findImportChain(entries, target, { aliasRoot: root })?.map(rel);
}

describe("the Laminar SDK stays in the worker", () => {
  it("is imported only by the worker's tracing port and the eval runner's upload", () => {
    const importers = [...filesUnder(join(root, "src")), ...filesUnder(join(root, "app")), ...scripts]
      .filter(isSource)
      .filter((f) => /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)["']@lmnr-ai\/lmnr["']/.test(readFileSync(f, "utf8")))
      .map(rel)
      .sort();
    expect(importers).toEqual(["src/evals/laminar.ts", "src/worker/laminar-tracing.ts"]);
  });

  it("is not reachable from the web app", () => {
    expect(webEntries.length).toBeGreaterThan(2);
    expect(chain(webEntries, workerTracing)).toBeUndefined();
    expect(chain(webEntries, evalLaminar)).toBeUndefined();
  });

  it("is not reachable from the command-line tools", () => {
    expect(commandLineTools.map(rel)).toContain("scripts/operator.ts");
    expect(chain(commandLineTools, workerTracing)).toBeUndefined();
    expect(chain(commandLineTools, evalLaminar)).toBeUndefined();
  });

  it("keeps the worker's tracing port out of the eval commands", () => {
    expect(evalScripts.map(rel)).toContain("scripts/eval.ts");
    expect(chain(evalScripts, workerTracing)).toBeUndefined();
  });

  it("is reached by the worker", () => {
    expect(chain([join(root, "src/worker/main.ts")], workerTracing)).toEqual([
      "src/worker/main.ts",
      "src/worker/laminar-tracing.ts",
    ]);
  });

  it("cannot be loaded by a test", async () => {
    // Vitest wraps the guard's error in its own; the guard's message is in the cause.
    const error: unknown = await import("@lmnr-ai/lmnr").then(
      () => null,
      (e: unknown) => e,
    );
    expect(String((error as { cause?: unknown } | null)?.cause)).toContain("must not be loaded in tests");
  });
});
