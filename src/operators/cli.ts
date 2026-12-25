import { DrizzleQueryError } from "drizzle-orm";
import type { Db } from "../db/db";
import {
  createOperator,
  deactivateOperator,
  listOperators,
  looksLikeEmail,
  normaliseEmail,
  reactivateOperator,
  resetPassword,
  type CreateOperatorError,
  type OperatorListing,
  type ResetPasswordError,
  TransactionError,
} from "./operators";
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

const PASSWORD_STDIN = "--password-stdin";
const CREATE_COMMAND = "npm run operator -- create <email> <name>";
const USAGE = [
  "usage: npm run operator --",
  `create <email> <name> [${PASSWORD_STDIN}]`,
  `| reset-password <email> [${PASSWORD_STDIN}]`,
  "| deactivate <email> | reactivate <email> | list",
].join(" ");

class CliFailure extends Error {}

/**
 * Runs one Operator command and returns the process exit code. Failures print one line to `err`.
 * No password is ever written to either stream. There is deliberately no delete command:
 * Operators are deactivated, so past decisions can always name them.
 */
export async function runOperatorCli(deps: OperatorCliDeps): Promise<number> {
  const [command, ...rest] = deps.args;
  try {
    switch (command) {
      case "create":
        return await create(deps, rest);
      case "reset-password":
        return await resetPasswordCommand(deps, rest);
      case "deactivate":
        return await deactivate(deps, rest);
      case "reactivate":
        return await reactivate(deps, rest);
      case "list":
        return await list(deps, rest);
      default:
        throw new CliFailure(USAGE);
    }
  } catch (error) {
    deps.err.write(`${failureReason(error)}\n`);
    return 1;
  }
}


/**
 * Splits a command's arguments into exactly `names.length` positionals and whether
 * --password-stdin was given. An extra argument may be a password typed by mistake, so it is
 * refused without ever being repeated back.
 */
function parseArgs(
  command: string,
  rest: readonly string[],
  names: readonly string[],
  options: { takesPassword: boolean; extraHint?: string },
): { positional: string[]; fromStdin: boolean } {
  const fromStdin = options.takesPassword && rest.includes(PASSWORD_STDIN);
  const positional = options.takesPassword ? rest.filter((a) => a !== PASSWORD_STDIN) : [...rest];
  if (positional.length < names.length) throw new CliFailure(USAGE);
  if (positional.length > names.length) {
    const takes = names.length === 0 ? "takes no arguments" : `takes only ${names.join(" ")}`;
    const where = options.takesPassword
      ? `type it at the prompt or use ${PASSWORD_STDIN}`
      : `passwords are read from a hidden prompt or ${PASSWORD_STDIN}`;
    throw new CliFailure(`${command} ${takes}${options.extraHint ?? ""}; a password is never an argument, ${where}`);
  }
  return { positional, fromStdin };
}

/**
 * The email argument, normalised. Checked before any prompt so a typo fails at once. Something
 * not shaped like an email may be a password typed in the wrong place, so it is never repeated back.
 */
function emailArg(raw: string): string {
  const email = normaliseEmail(raw);
  if (!looksLikeEmail(email)) {
    throw new CliFailure("the email isn't shaped like an email address (it isn't repeated here in case it was a password)");
  }
  return email;
}

async function create(deps: OperatorCliDeps, rest: readonly string[]): Promise<number> {
  const { positional, fromStdin } = parseArgs("create", rest, ["<email>", "<name>"], {
    takesPassword: true,
    extraHint: " (quote a name with spaces)",
  });
  const email = emailArg(positional[0]!);
  const name = positional[1]!;

  const password = await readNewPassword(deps, fromStdin);

  const result = await createOperator({ db: deps.db, now: deps.now, email, name, password, hashing: deps.hashing });
  if (!result.ok) throw new CliFailure(errorMessage(result.error, email));
  deps.out.write(`Created Operator ${result.operator.email}\n`);
  return 0;
}

async function resetPasswordCommand(deps: OperatorCliDeps, rest: readonly string[]): Promise<number> {
  const { positional, fromStdin } = parseArgs("reset-password", rest, ["<email>"], { takesPassword: true });
  const email = emailArg(positional[0]!);

  const password = await readNewPassword(deps, fromStdin);

  const result = await resetPassword({ db: deps.db, now: deps.now, email, password, hashing: deps.hashing });
  if (!result.ok) throw new CliFailure(errorMessage(result.error, email));
  deps.out.write(`Reset the password for ${email} and ended all of their sign-in sessions\n`);
  return 0;
}

async function deactivate(deps: OperatorCliDeps, rest: readonly string[]): Promise<number> {
  const email = emailArg(parseArgs("deactivate", rest, ["<email>"], { takesPassword: false }).positional[0]!);

  const result = await deactivateOperator({ db: deps.db, now: deps.now, email });
  if (!result.ok) throw new CliFailure(errorMessage(result.error, email));
  deps.out.write(`Deactivated ${email} and ended all of their sign-in sessions\n`);
  return 0;
}

async function reactivate(deps: OperatorCliDeps, rest: readonly string[]): Promise<number> {
  const email = emailArg(parseArgs("reactivate", rest, ["<email>"], { takesPassword: false }).positional[0]!);

  const result = await reactivateOperator({ db: deps.db, now: deps.now, email });
  if (!result.ok) throw new CliFailure(errorMessage(result.error, email));
  deps.out.write(`Reactivated ${email}; they can sign in with their existing password\n`);
  return 0;
}

async function list(deps: OperatorCliDeps, rest: readonly string[]): Promise<number> {
  parseArgs("list", rest, [], { takesPassword: false });

  const listed = await listOperators({ db: deps.db, now: deps.now });
  if (listed.length === 0) {
    deps.out.write(`No Operators yet. Create the first one with: ${CREATE_COMMAND}\n`);
    return 0;
  }
  deps.out.write(formatTable(["EMAIL", "NAME", "STATUS", "CREATED", "LAST SIGN-IN"], listed.map(listingRow)));
  return 0;
}

/** Times are shown in UTC so the output reads the same on a laptop and on a server. */
function listingRow(operator: OperatorListing): string[] {
  return [
    operator.email,
    operator.name,
    operator.active ? "active" : "deactivated",
    operator.createdAt.toISOString().slice(0, 10),
    operator.lastSignInAt ? `${operator.lastSignInAt.toISOString().slice(0, 16).replace("T", " ")} UTC` : "never",
  ];
}

function formatTable(header: string[], rows: string[][]): string {
  const all = [header, ...rows];
  const widths = header.map((_, i) => Math.max(...all.map((row) => row[i]!.length)));
  return all.map((row) => row.map((cell, i) => cell.padEnd(widths[i]!)).join("  ").trimEnd() + "\n").join("");
}

function errorMessage(error: CreateOperatorError | ResetPasswordError, email: string): string {
  switch (error) {
    case "duplicate_email":
      return `an Operator with the email ${email} already exists`;
    case "unknown_email":
      return `no Operator has the email ${email}`;
    case "invalid_email":
      return "the email isn't shaped like an email address";
    case "empty_name":
      return "the name can't be empty";
    case "password_length":
      return `the password must be ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters long`;
  }
}

/**
 * One line, never a password. Database and library messages are not printed: a failed query's
 * message carries its parameters, which include the password hash.
 */
function failureReason(error: unknown): string {
  if (error instanceof CliFailure) return error.message;
  if (error instanceof DrizzleQueryError || error instanceof TransactionError) return "failed: the database could not be reached or refused the change";
  return `failed unexpectedly (${error instanceof Error ? error.name : "unknown error"}); nothing was saved`;
}

async function readNewPassword(deps: OperatorCliDeps, fromStdin: boolean): Promise<string> {
  return fromStdin ? firstLine(await readOrFail(deps.readStdin)) : await promptTwice(deps.readPassword);
}

async function promptTwice(readPassword: OperatorCliDeps["readPassword"]): Promise<string> {
  const first = await readOrFail(() => readPassword("Password: "));
  const second = await readOrFail(() => readPassword("Repeat password: "));
  if (first !== second) throw new CliFailure("the two passwords don't match; nothing was saved");
  return first;
}

/** The first line, without its line ending (LF or CRLF, for files saved on Windows). Spaces are part of the password. */
function firstLine(text: string): string {
  const end = text.search(/\r?\n/);
  return end === -1 ? text : text.slice(0, end);
}

async function readOrFail(reader: () => Promise<string>): Promise<string> {
  try {
    return await reader();
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown error";
    throw new CliFailure(`could not read the password: ${detail}`);
  }
}
