// Manages Operators. Needs only DATABASE_URL. Passwords come from a hidden prompt or the first
// line of stdin, never from an argument, and are never printed.
//   npm run operator -- create <email> <name>
//   printf '%s\n' "$PASSWORD" | npm run operator -- create <email> <name> --password-stdin
//   npm run operator -- reset-password <email> [--password-stdin]
//   npm run operator -- deactivate <email>
//   npm run operator -- reactivate <email>
//   npm run operator -- list
// Operators are never deleted, so there is no delete command.
import { EnvError } from "../src/config/env";
import { loadOperatorCliEnv } from "../src/config/operator-cli-env";
import { connectDb } from "../src/db/db";
import { runOperatorCli } from "../src/operators/cli";

/** Reads one line from the terminal with echo off. Prompts go to stderr so stdout stays clean. */
function readHiddenLine(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) return Promise.reject(new Error(`no terminal to prompt on; use --password-stdin`));
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = (settle: () => void) => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write("\n");
      settle();
    };
    const onData = (chunk: string) => {
      // Arrow keys, bracketed-paste markers and other escape sequences are not part of a password.
      // eslint-disable-next-line no-control-regex -- matching the terminal escape character is the point
      for (const ch of chunk.replace(/\u001b\[[0-9;]*[A-Za-z~]/g, "")) {
        if (ch === "\r" || ch === "\n") return finish(() => resolve(value));
        if (ch === "\u0003" || ch === "\u0004") return finish(() => reject(new Error("cancelled")));
        if (ch === "\u007f" || ch === "\b") value = [...value].slice(0, -1).join("");
        else if (ch >= " ") value += ch;
      }
    };
    process.stderr.write(prompt);
    stdin.setEncoding("utf8");
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

async function readAllStdin(): Promise<string> {
  let text = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

let env;
try {
  env = loadOperatorCliEnv();
} catch (error) {
  if (!(error instanceof EnvError)) throw error;
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}

const { db, close } = connectDb(env.DATABASE_URL);
const code = await runOperatorCli({
  args: process.argv.slice(2),
  db,
  now: new Date(),
  readPassword: readHiddenLine,
  readStdin: readAllStdin,
  out: process.stdout,
  err: process.stderr,
});
await close();
process.exitCode = code;
