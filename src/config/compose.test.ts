import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const compose = readFileSync(join(__dirname, "..", "..", "docker-compose.yml"), "utf8");

/** Each service's lines, by name. The file is plain two-space YAML, so indentation is enough. */
function services(text: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) current = null;
    const name = /^ {2}([\w-]+):\s*$/.exec(line);
    if (name?.[1]) found.set(name[1], (current = []));
    else if (current && line.startsWith("    ")) current.push(line);
  }
  return found;
}

/** The service's own `environment:` entries, which Compose sets over anything from `env_file`. */
function environment(lines: string[]): Record<string, string> {
  const start = lines.findIndex((l) => /^ {4}environment:\s*$/.test(l));
  if (start === -1) return {};
  const entries: Record<string, string> = {};
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("      ")) break;
    const entry = /^ {6}([A-Z0-9_]+):\s*"?([^"]*)"?\s*$/.exec(line);
    if (entry?.[1]) entries[entry[1]] = entry[2] ?? "";
  }
  return entries;
}

describe("docker-compose.yml", () => {
  const all = services(compose);
  const readingDotEnv = [...all].filter(([, lines]) => lines.some((l) => /^ {4}env_file:\s*\.env\s*$/.test(l)));

  it("passes .env to web and the worker", () => {
    expect(readingDotEnv.map(([name]) => name).sort()).toEqual(["web", "worker"]);
  });

  // Both images run with NODE_ENV=production, which refuses DEV_TOOLS=true at start-up, so a
  // DEV_TOOLS=true kept in .env for the host must not reach either container.
  it.each(readingDotEnv.map(([name, lines]) => [name, lines] as const))(
    "sets DEV_TOOLS to false for %s, whatever .env says",
    (_, lines) => {
      expect(environment(lines).DEV_TOOLS).toBe("false");
    },
  );
});
