import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findCommittedSecret } from "./committed-secrets";
import { EVAL_FINDINGS_FILE, EVAL_REPORT_FILE, EVAL_RESULTS_FILE } from "./report";
import { EVAL_CACHE_DIR } from "./runner";

const root = join(__dirname, "..", "..");
const filesIn = (dir: string) => readdirSync(join(root, dir)).map((f) => join(dir, f));
const committed = [
  ...filesIn(EVAL_CACHE_DIR),
  ...[EVAL_RESULTS_FILE, EVAL_REPORT_FILE, EVAL_FINDINGS_FILE].filter((f) => existsSync(join(root, f))),
  ...filesIn("src/evals/cases"),
];

const offendersIn = (files: string[]) =>
  files.filter((f) => findCommittedSecret(readFileSync(join(root, f), "utf8")) !== null);

describe("committed eval, Inbox and setup files", () => {
  it("hold no real address, API key or store token", () => {
    expect(committed.length).toBeGreaterThan(0);
    expect(offendersIn(committed)).toEqual([]);
  });

  it("include the recorded Gmail responses and the tests that use them, which hold no real address either", () => {
    expect(
      offendersIn([
        "src/inbox/testing/gmail-responses.ts",
        "src/inbox/gmail-adapter.test.ts",
        "src/inbox/gmail-access-token.test.ts",
        "src/inbox/gmail-send.test.ts",
      ]),
    ).toEqual([]);
  });

  it("include the setup docs, settings example, Compose file and Ticket fixtures, which hold no real address either", () => {
    expect(offendersIn(["README.md", ".env.example", "docker-compose.yml", "src/inbox/fixtures.ts"])).toEqual([]);
  });

  it.each([
    ["a Gmail address", `"from": "someone+dan@gmail.com"`],
    ["an OpenAI key", `"key": "sk-proj-abc123"`],
    ["a store access token", "token shpat_0123abcd"],
    ["an app secret", "secret=shpss_0123abcd"],
  ])("would be caught holding %s", (_, text) => {
    expect(findCommittedSecret(text)).not.toBeNull();
  });

  it("lets words that merely contain the key prefix through", () => {
    expect(findCommittedSecret("a desk-lamp order for a risk-free return from dan@example.test")).toBeNull();
  });
});
