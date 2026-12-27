import { join, relative, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closedPortUrl, silentServerUrl } from "../db/testing/unreachable";
import { findImportChain } from "../store/testing/import-graph";
import { appSpendFromDatabaseUrl } from "./app-spend";

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
});

describe("appSpendFromDatabaseUrl", () => {
  it("is not counted when no database is set", async () => {
    expect(await appSpendFromDatabaseUrl(undefined)).toEqual({ counted: false, reason: "no-database-url" });
  });

  it("is not counted when nothing answers at the database's address", async () => {
    expect(await appSpendFromDatabaseUrl(await closedPortUrl(), 2_000)).toEqual({ counted: false, reason: "unreachable" });
  });

  it("gives up on a database that never answers within the timeout", async () => {
    const silent = await silentServerUrl();
    stop = silent.stop;
    const started = performance.now();

    const appSpend = await appSpendFromDatabaseUrl(silent.url, 300);

    expect(appSpend).toEqual({ counted: false, reason: "unreachable" });
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("the replay command", () => {
  const root = resolve(__dirname, "../..");
  const replay = [join(root, "scripts/eval-replay.ts")];

  it("cannot reach the database or the app spend reader", () => {
    for (const target of ["src/db/db.ts", "src/evals/app-spend.ts"]) {
      expect(findImportChain(replay, join(root, target))?.map((f) => relative(root, f))).toBeUndefined();
    }
  });

  it("is checked by a walker that does find the reader from the live eval command", () => {
    expect(findImportChain([join(root, "scripts/eval.ts")], join(root, "src/evals/app-spend.ts"))).not.toBeNull();
  });
});
