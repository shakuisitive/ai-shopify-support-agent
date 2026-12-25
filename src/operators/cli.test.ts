import { describe, expect, it } from "vitest";
import { operators } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { runOperatorCli } from "./cli";
import { verifyPassword } from "./password";
import { TEST_PASSWORD_HASHING } from "./testing";

const db = useTestDb();
const now = new Date("2026-12-25T10:00:00Z");
const password = "correct horse battery";

/** Runs the CLI with scripted prompt answers and stdin, and checks no output ever holds a password. */
async function run(args: string[], options: { prompts?: string[]; stdin?: string } = {}) {
  const prompts = [...(options.prompts ?? [])];
  const asked: string[] = [];
  let out = "";
  let err = "";
  const code = await runOperatorCli({
    args,
    db: db(),
    now,
    hashing: TEST_PASSWORD_HASHING,
    readPassword: async (prompt) => {
      asked.push(prompt);
      const answer = prompts.shift();
      if (answer === undefined) throw new Error("the test ran out of prompt answers");
      return answer;
    },
    readStdin: async () => {
      if (options.stdin === undefined) throw new Error("the test gave no stdin");
      return options.stdin;
    },
    out: { write: (chunk: string) => (out += chunk) },
    err: { write: (chunk: string) => (err += chunk) },
  });
  const secrets = [...(options.prompts ?? []), ...(options.stdin ?? "").split(/\r?\n/)].filter((s) => s.length > 0);
  for (const secret of secrets) {
    expect(out).not.toContain(secret);
    expect(err).not.toContain(secret);
  }
  return { code, out, err, asked };
}

async function storedHash(email: string): Promise<string | undefined> {
  const rows = await db().select().from(operators);
  return rows.find((r) => r.email === email)?.passwordHash;
}

describe("operator create", () => {
  it("asks for the password twice and confirms the new Operator by email in one line", async () => {
    const result = await run(["create", "Sam@Store.example", "Sam Rivera"], { prompts: [password, password] });

    expect(result.code).toBe(0);
    expect(result.asked).toHaveLength(2);
    expect(result.out.trimEnd().split("\n")).toEqual([expect.stringContaining("sam@store.example")]);
    expect(result.err).toBe("");
    const hash = await storedHash("sam@store.example");
    expect(hash && (await verifyPassword(hash, password))).toBe(true);
  });

  it("fails and saves nothing when the two entries don't match", async () => {
    const result = await run(["create", "sam@store.example", "Sam Rivera"], {
      prompts: [password, "correct horse battery!"],
    });

    expect(result.code).not.toBe(0);
    expect(result.err.trimEnd().split("\n")).toHaveLength(1);
    expect(result.err).toMatch(/match/i);
    expect(await storedHash("sam@store.example")).toBeUndefined();
  });

  it("with --password-stdin, uses the first line of stdin without its newline and nothing else trimmed", async () => {
    const spaced = "  padded passphrase  ";
    const result = await run(["create", "sam@store.example", "Sam Rivera", "--password-stdin"], {
      stdin: `${spaced}\nsecond line is ignored\n`,
    });

    expect(result.code).toBe(0);
    expect(result.asked).toEqual([]);
    const hash = await storedHash("sam@store.example");
    expect(hash && (await verifyPassword(hash, spaced))).toBe(true);
    expect(hash && (await verifyPassword(hash, spaced.trim()))).toBe(false);
  });

  it("with --password-stdin, drops a Windows line ending too", async () => {
    const result = await run(["create", "sam@store.example", "Sam Rivera", "--password-stdin"], {
      stdin: `${password}\r\n`,
    });

    expect(result.code).toBe(0);
    const hash = await storedHash("sam@store.example");
    expect(hash && (await verifyPassword(hash, password))).toBe(true);
  });

  it("refuses a password outside 12 to 128 characters with a one-line reason", async () => {
    const result = await run(["create", "sam@store.example", "Sam Rivera"], { prompts: ["elevenchars", "elevenchars"] });

    expect(result.code).not.toBe(0);
    expect(result.err.trimEnd().split("\n")).toHaveLength(1);
    expect(result.err).toMatch(/12.*128/);
    expect(await storedHash("sam@store.example")).toBeUndefined();
  });

  it("refuses an email that already belongs to an Operator, naming it", async () => {
    await run(["create", "sam@store.example", "Sam Rivera"], { prompts: [password, password] });

    const result = await run(["create", "SAM@store.example", "Sam Again"], {
      prompts: ["another passphrase", "another passphrase"],
    });

    expect(result.code).not.toBe(0);
    expect(result.err.trimEnd().split("\n")).toEqual([expect.stringContaining("sam@store.example")]);
  });

  it("refuses a password given as an argument, pointing at the prompt and --password-stdin", async () => {
    const result = await run(["create", "sam@store.example", "Sam Rivera", password]);

    expect(result.code).not.toBe(0);
    expect(result.err).toContain("--password-stdin");
    expect(result.err).not.toContain(password);
    expect(await storedHash("sam@store.example")).toBeUndefined();
  });

  it("fails with a one-line reason when the password can't be read", async () => {
    const result = await run(["create", "sam@store.example", "Sam Rivera"]);

    expect(result.code).not.toBe(0);
    expect(result.err.trimEnd().split("\n")).toHaveLength(1);
  });
});

describe("operator failures", () => {
  it("does not blame the database for a failure that happened elsewhere", async () => {
    let err = "";
    const code = await runOperatorCli({
      args: ["create", "sam@store.example", "Sam Rivera", "--password-stdin"],
      db: db(),
      now,
      // argon2 refuses a memory cost this low, so hashing fails before the database is touched.
      hashing: { memoryCost: 1, timeCost: 1, parallelism: 1 },
      readPassword: async () => password,
      readStdin: async () => `${password}\n`,
      out: { write: () => undefined },
      err: { write: (chunk: string) => (err += chunk) },
    });

    expect(code).not.toBe(0);
    expect(err.trimEnd().split("\n")).toHaveLength(1);
    expect(err).not.toMatch(/database/i);
    expect(err).not.toContain(password);
  });
});

describe("operator usage", () => {
  it.each([[[]], [["delete", "sam@store.example"]], [["create", "sam@store.example"]]])(
    "fails with usage for %j",
    async (args) => {
      const result = await run(args);

      expect(result.code).not.toBe(0);
      expect(result.err).toMatch(/usage/i);
    },
  );
});
