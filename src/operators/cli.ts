import type { Db } from "../db/db";
import { createOperator, normaliseEmail } from "./operators";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, type PasswordHashing } from "./password";

type Output = { write(chunk: string): unknown };

export type OperatorCliDeps = {
  args: readonly string[];
  db: Db;
  now: Date;
  /** One hidden prompt. The CLI asks twice and compares. */
  readPassword: (prompt: string) => Promise<string>;
  /** Everything on stdin. Only the first line is used. */
  readStdin: () => Promise<string>;
  out: Output;
  err: Output;
  hashing?: PasswordHashing;
};

const USAGE = "usage: npm run operator -- create <email> <name> [--password-stdin]";
const PASSWORD_STDIN = "--password-stdin";

class CliFailure extends Error {}

/**
 * Runs one Operator command and returns the process exit code. Failures print one line to `err`.
 * No password is ever written to either stream.
 */
export async function runOperatorCli(deps: OperatorCliDeps): Promise<number> {
  const [command, ...rest] = deps.args;
  try {
    if (command === "create") return await create(deps, rest);
    throw new CliFailure(USAGE);
  } catch (error) {
    const reason = error instanceof CliFailure ? error.message : "failed: the database could not be reached or refused the change";
    deps.err.write(`${reason}\n`);
    return 1;
  }
}

async function create(deps: OperatorCliDeps, rest: readonly string[]): Promise<number> {
  const fromStdin = rest.includes(PASSWORD_STDIN);
  const positional = rest.filter((a) => a !== PASSWORD_STDIN);
  if (positional.length < 2) throw new CliFailure(USAGE);
  if (positional.length > 2) {
    throw new CliFailure(
      `create takes only <email> <name> (quote a name with spaces); a password is never an argument, type it at the prompt or use ${PASSWORD_STDIN}`,
    );
  }
  const [email, name] = positional as [string, string];

  const password = fromStdin ? firstLine(await read(deps.readStdin)) : await promptTwice(deps.readPassword);

  const result = await createOperator({ db: deps.db, now: deps.now, email, name, password, hashing: deps.hashing });
  if (!result.ok) {
    if (result.error === "duplicate_email") {
      throw new CliFailure(`an Operator with the email ${normaliseEmail(email)} already exists`);
    }
    throw new CliFailure(`the password must be ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters long`);
  }
  deps.out.write(`Created Operator ${result.operator.email}\n`);
  return 0;
}

async function promptTwice(readPassword: OperatorCliDeps["readPassword"]): Promise<string> {
  const first = await read(() => readPassword("Password: "));
  const second = await read(() => readPassword("Repeat password: "));
  if (first !== second) throw new CliFailure("the two passwords don't match; nothing was saved");
  return first;
}

/** The first line, without its line ending. Spaces are part of the password. */
function firstLine(text: string): string {
  const end = text.search(/\r?\n/);
  return end === -1 ? text : text.slice(0, end);
}

async function read(reader: () => Promise<string>): Promise<string> {
  try {
    return await reader();
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown error";
    throw new CliFailure(`could not read the password: ${detail}`);
  }
}
