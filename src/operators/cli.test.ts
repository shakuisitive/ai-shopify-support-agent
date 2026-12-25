import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import * as schema from "../db/schema";
import { operators } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { runOperatorCli } from "./cli";
import { verifyPassword } from "./password";
import { findSignedInOperator, signIn } from "./sign-in";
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

const lifetimes = { absoluteHours: 168, idleHours: 24 };
const newPassword = "a brand new passphrase";

async function createSam() {
  const result = await run(["create", "sam@store.example", "Sam Rivera", "--password-stdin"], { stdin: `${password}\n` });
  if (result.code !== 0) throw new Error("could not create the test Operator");
}

function signInAs(candidate: string, at: Date = now) {
  return signIn({
    db: db(),
    email: "sam@store.example",
    password: candidate,
    ip: "203.0.113.7",
    now: at,
    lifetimes,
    hashing: TEST_PASSWORD_HASHING,
  });
}

async function signedInToken(): Promise<string> {
  const result = await signInAs(password);
  if (!result.ok) throw new Error("sign-in should succeed");
  return result.token;
}

async function stillSignedIn(token: string): Promise<boolean> {
  return (await findSignedInOperator({ db: db(), token, now, lifetimes })) !== null;
}

function lines(text: string): string[] {
  return text.trimEnd().split("\n");
}

describe("operator create checks", () => {
  it("refuses an empty name with a one-line reason", async () => {
    const result = await run(["create", "sam@store.example", "  ", "--password-stdin"], { stdin: `${password}\n` });

    expect(result.code).toBe(1);
    expect(lines(result.err)).toEqual([expect.stringMatching(/name/i)]);
    expect(await storedHash("sam@store.example")).toBeUndefined();
  });

  it("refuses an email that isn't shaped like an email with a one-line reason", async () => {
    const result = await run(["create", "sam-at-store", "Sam Rivera", "--password-stdin"], { stdin: `${password}\n` });

    expect(result.code).toBe(1);
    expect(lines(result.err)).toEqual([expect.stringMatching(/email/i)]);
  });
});

describe("operator reset-password", () => {
  it("asks twice, ends every sign-in session, and the new password works while the old one doesn't", async () => {
    await createSam();
    const tokens = [await signedInToken(), await signedInToken()];

    const result = await run(["reset-password", "SAM@store.example"], { prompts: [newPassword, newPassword] });

    expect(result.code).toBe(0);
    expect(result.asked).toHaveLength(2);
    expect(lines(result.out)).toEqual([expect.stringContaining("sam@store.example")]);
    for (const token of tokens) expect(await stillSignedIn(token)).toBe(false);
    expect((await signInAs(password)).ok).toBe(false);
    expect((await signInAs(newPassword)).ok).toBe(true);
  });

  it("with --password-stdin, uses the first line of stdin", async () => {
    await createSam();

    const result = await run(["reset-password", "sam@store.example", "--password-stdin"], { stdin: `${newPassword}\r\n` });

    expect(result.code).toBe(0);
    expect(result.asked).toEqual([]);
    expect((await signInAs(newPassword)).ok).toBe(true);
  });

  it("changes nothing when the two entries don't match", async () => {
    await createSam();

    const result = await run(["reset-password", "sam@store.example"], { prompts: [newPassword, `${newPassword}!`] });

    expect(result.code).toBe(1);
    expect(lines(result.err)).toEqual([expect.stringMatching(/match/i)]);
    expect((await signInAs(password)).ok).toBe(true);
  });

  it("refuses a password outside 12 to 128 characters with a one-line reason", async () => {
    await createSam();

    const result = await run(["reset-password", "sam@store.example"], { prompts: ["elevenchars", "elevenchars"] });

    expect(result.code).toBe(1);
    expect(lines(result.err)).toEqual([expect.stringMatching(/12.*128/)]);
    expect((await signInAs(password)).ok).toBe(true);
  });
});

describe("operator deactivate", () => {
  it("ends every sign-in session, and sign-in then fails", async () => {
    await createSam();
    const tokens = [await signedInToken(), await signedInToken()];

    const result = await run(["deactivate", "sam@store.example"]);

    expect(result.code).toBe(0);
    expect(lines(result.out)).toEqual([expect.stringContaining("sam@store.example")]);
    for (const token of tokens) expect(await stillSignedIn(token)).toBe(false);
    expect(await signInAs(password)).toEqual({ ok: false });
  });
});

describe("operator reactivate", () => {
  it("restores sign-in with the old password", async () => {
    await createSam();
    await run(["deactivate", "sam@store.example"]);

    const result = await run(["reactivate", "sam@store.example"]);

    expect(result.code).toBe(0);
    expect(lines(result.out)).toEqual([expect.stringContaining("sam@store.example")]);
    expect((await signInAs(password)).ok).toBe(true);
  });
});

describe("operator commands given an unknown email", () => {
  it.each([
    [["reset-password", "kim@store.example", "--password-stdin"]],
    [["deactivate", "kim@store.example"]],
    [["reactivate", "kim@store.example"]],
  ])("%j fails with a one-line reason naming the email", async (args) => {
    await createSam();

    const result = await run(args, { stdin: `${newPassword}\n` });

    expect(result.code).toBe(1);
    expect(lines(result.err)).toEqual([expect.stringContaining("kim@store.example")]);
    expect(result.out).toBe("");
  });
});

describe("operator commands given a password as an argument", () => {
  it.each([
    [["create", "sam@store.example", "Sam Rivera", newPassword]],
    [["reset-password", "sam@store.example", newPassword]],
    [["reset-password", "sam@store.example", newPassword, "--password-stdin"]],
    [["deactivate", "sam@store.example", newPassword]],
    [["reactivate", "sam@store.example", newPassword]],
    [["list", newPassword]],
  ])("%j refuses it, pointing at the prompt and --password-stdin", async (args) => {
    await createSam();

    const result = await run(args, { prompts: [newPassword] });

    expect(result.code).toBe(1);
    expect(lines(result.err)).toEqual([expect.stringContaining("--password-stdin")]);
    expect(result.err).toMatch(/prompt/i);
    expect(result.err).not.toContain(newPassword);
    expect(result.asked).toEqual([]);
    expect((await signInAs(password)).ok).toBe(true);
  });
});

describe("operator list", () => {
  it("shows each Operator's email, name, status, created date and last sign-in, and no hash", async () => {
    await createSam();
    await run(["create", "kim@store.example", "Kim Lee", "--password-stdin"], { stdin: `${password}\n` });
    await signInAs(password, new Date("2026-12-26T09:30:00Z"));
    await run(["deactivate", "kim@store.example"]);

    const result = await run(["list"]);

    expect(result.code).toBe(0);
    expect(result.err).toBe("");
    const listed = lines(result.out);
    const sam = listed.find((l) => l.includes("sam@store.example"));
    const kim = listed.find((l) => l.includes("kim@store.example"));
    expect(sam).toMatch(/Sam Rivera.*\bactive\b.*2026-12-25.*2026-12-26 09:30/);
    expect(kim).toMatch(/Kim Lee.*deactivated.*2026-12-25.*never/);
    const rows = await db().select().from(operators);
    for (const row of rows) expect(result.out).not.toContain(row.passwordHash);
    expect(result.out).not.toContain("$argon2");
  });

  it("says how to create the first Operator when there are none", async () => {
    const result = await run(["list"]);

    expect(result.code).toBe(0);
    expect(result.out).toContain("operator -- create");
  });
});

describe("operator commands when the database can't be reached", () => {
  it.each([
    [["create", "sam@store.example", "Sam Rivera", "--password-stdin"]],
    [["reset-password", "sam@store.example", "--password-stdin"]],
    [["deactivate", "sam@store.example"]],
    [["reactivate", "sam@store.example"]],
    [["list"]],
  ])("%j fails with a one-line reason", async (args) => {
    const client = new PGlite();
    await client.close();
    let err = "";

    const code = await runOperatorCli({
      args,
      db: drizzle({ client, schema }),
      now,
      hashing: TEST_PASSWORD_HASHING,
      readPassword: async () => newPassword,
      readStdin: async () => `${newPassword}\n`,
      out: { write: () => undefined },
      err: { write: (chunk: string) => (err += chunk) },
    });

    expect(code).toBe(1);
    expect(lines(err)).toEqual([expect.stringMatching(/database/i)]);
    expect(err).not.toContain(newPassword);
  });
});

describe("operator commands given a password where the email goes", () => {
  it.each([
    [["create", "Correct Horse Battery", "Sam Rivera"]],
    [["reset-password", "Correct Horse Battery"]],
    [["deactivate", "Correct Horse Battery"]],
    [["reactivate", "Correct Horse Battery"]],
  ])("%j refuses it before any prompt, without repeating it", async (args) => {
    await createSam();

    const result = await run(args, { prompts: [newPassword, newPassword] });

    expect(result.code).toBe(1);
    expect(lines(result.err)).toEqual([expect.stringMatching(/email/i)]);
    expect(result.err.toLowerCase()).not.toContain("correct horse battery");
    expect(result.asked).toEqual([]);
  });
});
