import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const PAGE = /^page\.(tsx|ts|jsx|js)$/;
const ROUTE = /^route\.(ts|js)$/;
const SOURCE = /\.(tsx|ts|jsx|js|mts|mjs)$/;
const TEST = /\.test\.(tsx|ts|jsx|js)$/;

const HTTP_METHODS = new Set(["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]);
const DATA_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const ANY_GUARD = /\brequireOperator\s*\(/;
const REFUSING_GUARD = /\brequireOperator\s*\(\s*\{\s*onSignedOut\s*:\s*["']unauthorized["']\s*,?\s*\}\s*\)/;
const REFUSING_GUARD_TEXT = `requireOperator({ onSignedOut: "unauthorized" })`;
const ORIGIN_CHECK = /\bisSameOrigin\s*\(/;

const LEADING_DIRECTIVE = /^\s*(?:["']use (?:server|client|strict)["'];?\s*)*["']use server["']/;
const DIRECTIVE_STATEMENT = /(?:^|[{;\n])\s*["']use server["']\s*(?:;|\n|$)/g;

// Top-level exports start a line once formatted. Each runs until the next one.
const EXPORT_START = /^[ \t]*export\b/gm;
const NAMED_EXPORT = /^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\s*\*?\s*|(?:const|let|var)\s+)([A-Za-z_$][\w$]*)/;
const TYPE_EXPORT = /^\s*export\s+(?:type|interface|declare)\b/;
const UNREADABLE =
  "uses an export form the guard test can't check; export each handler or action as a named function or const";

type Exported = { name: string; body: string };

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? filesUnder(p) : [p];
  });
}

/** Source files under `dir`, relative with forward slashes, sorted, without tests. */
function sourceFiles(dir: string): { abs: string; rel: string }[] {
  return filesUnder(dir)
    .map((f) => ({ abs: f, rel: relative(dir, f).replaceAll("\\", "/") }))
    .filter(({ rel }) => SOURCE.test(rel) && !TEST.test(rel))
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

/**
 * The source with comments blanked out, so a guard mentioned in a comment doesn't count.
 * Strings are kept, because directives are strings.
 */
function withoutComments(src: string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    const next = src[i + 1];
    if (c === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (c === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? src.length : end + 2;
      // Keep the newlines so statement boundaries survive.
      out += src.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
    } else if (c === '"' || c === "'" || c === "`") {
      const start = i++;
      while (i < src.length && src[i] !== c) i += src[i] === "\\" ? 2 : 1;
      out += src.slice(start, ++i);
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * Each named function or const export with the code up to the next export, and whether the file
 * has an export this can't attribute to a name (a re-export, a star export, a destructured const).
 * Type exports are skipped.
 */
function exportsOf(code: string): { named: Exported[]; unreadable: boolean } {
  const starts = [...code.matchAll(EXPORT_START)].map((m) => m.index);
  const named: Exported[] = [];
  let unreadable = false;
  starts.forEach((start, i) => {
    const body = code.slice(start, starts[i + 1] ?? code.length);
    if (TYPE_EXPORT.test(body)) return;
    const name = NAMED_EXPORT.exec(body)?.[1];
    if (name) named.push({ name, body });
    else if (/^\s*export\s+default\b/.test(body)) named.push({ name: "default", body });
    else unreadable = true;
  });
  return { named, unreadable };
}

/**
 * Every place under `appDir` where a signed-out stranger could get through: a page that doesn't
 * call requireOperator(), a route handler or server action that doesn't call its refusing form, a
 * data-changing route handler that doesn't call isSameOrigin(), an export the scan can't
 * attribute to a handler or action, and a "use server" directive inside a function, where the
 * scan can't see it as an action. Handlers and actions are checked one by one. Each entry names
 * the file (relative to `appDir`) and what's missing. `publicFiles` skip the guard check only.
 */
export function findGuardGaps(input: { appDir: string; publicFiles: string[] }): string[] {
  const publicFiles = new Set(input.publicFiles);
  const gaps: string[] = [];

  for (const missing of input.publicFiles.filter((f) => !existsSync(join(input.appDir, f)))) {
    gaps.push(`${missing}: listed as public but does not exist`);
  }

  for (const { abs, rel } of sourceFiles(input.appDir)) {
    const code = withoutComments(readFileSync(abs, "utf8"));
    const fileName = rel.slice(rel.lastIndexOf("/") + 1);
    const isPublic = publicFiles.has(rel);
    const isActionFile = LEADING_DIRECTIVE.test(code);
    const isRoute = ROUTE.test(fileName);

    if (PAGE.test(fileName) && !isPublic && !ANY_GUARD.test(code)) {
      gaps.push(`${rel}: page does not call requireOperator()`);
    }

    if (isRoute || isActionFile) {
      const { named, unreadable } = exportsOf(code);
      if (unreadable) gaps.push(`${rel}: ${UNREADABLE}`);
      for (const { name, body } of named) {
        if (isRoute && !HTTP_METHODS.has(name)) continue; // config such as `dynamic`
        const label = isRoute ? name : `server action ${name}`;
        if (!isPublic && !REFUSING_GUARD.test(body)) gaps.push(`${rel}: ${label} does not call ${REFUSING_GUARD_TEXT}`);
        if (isRoute && DATA_CHANGING_METHODS.has(name) && !ORIGIN_CHECK.test(body)) {
          gaps.push(`${rel}: ${name} does not call isSameOrigin()`);
        }
      }
    }

    const directives = [...code.matchAll(DIRECTIVE_STATEMENT)].length;
    if (directives > (isActionFile ? 1 : 0)) {
      gaps.push(`${rel}: "use server" inside a function; move the action to a dedicated "use server" file`);
    }
  }
  return gaps;
}

/** Every file under `dir` with a "use server" directive. Server actions belong under app/, where findGuardGaps sees them. */
export function findServerActionsOutside(dir: string): string[] {
  return sourceFiles(dir)
    .filter(({ abs }) => [...withoutComments(readFileSync(abs, "utf8")).matchAll(DIRECTIVE_STATEMENT)].length > 0)
    .map(
      ({ rel }) =>
        `${rel}: "use server" outside the app directory; move server actions into a "use server" file under app/`,
    );
}
