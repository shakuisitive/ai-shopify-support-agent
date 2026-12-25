import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const PAGE = /^page\.(tsx|ts|jsx|js)$/;
const ROUTE = /^route\.(ts|js)$/;
const SOURCE = /\.(tsx|ts|jsx|js|mts|mjs)$/;
const TEST = /\.test\.(tsx|ts|jsx|js)$/;

const ANY_GUARD = /\brequireOperator\s*\(/;
const REFUSING_GUARD = /\brequireOperator\s*\(\s*\{\s*onSignedOut\s*:\s*["']unauthorized["']\s*,?\s*\}\s*\)/;
const REFUSING_GUARD_TEXT = `requireOperator({ onSignedOut: "unauthorized" })`;
const ORIGIN_CHECK = /\bisSameOrigin\s*\(/;
const DATA_CHANGING_EXPORT = [
  /\bexport\s+(?:async\s+)?(?:function\s*\*?|const|let|var)\s*(POST|PUT|PATCH|DELETE)\b/,
  /\bexport\s*\{[^}]*\b(POST|PUT|PATCH|DELETE)\b[^}]*\}/,
];
const LEADING_DIRECTIVE = /^\s*(?:["']use (?:server|client|strict)["'];?\s*)*["']use server["']/;
const DIRECTIVE_STATEMENT = /(?:^|[{;\n])\s*["']use server["']\s*(?:;|\n|$)/g;

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? filesUnder(p) : [p];
  });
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
 * Every place under `appDir` where a signed-out stranger could get through: a page that doesn't
 * call requireOperator(), a route handler or "use server" file that doesn't call its refusing
 * form, a data-changing route handler that doesn't call isSameOrigin(), and a "use server"
 * directive inside a function, where this scan can't see it as an action. Each entry names the
 * file (relative to `appDir`) and what's missing. `publicFiles` skip the guard check only.
 */
export function findGuardGaps(input: { appDir: string; publicFiles: string[] }): string[] {
  const publicFiles = new Set(input.publicFiles);
  const gaps: string[] = [];

  for (const missing of input.publicFiles.filter((f) => !existsSync(join(input.appDir, f)))) {
    gaps.push(`${missing}: listed as public but does not exist`);
  }

  const files = filesUnder(input.appDir)
    .map((f) => ({ abs: f, rel: relative(input.appDir, f).replaceAll("\\", "/") }))
    .filter(({ rel }) => SOURCE.test(rel) && !TEST.test(rel))
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  for (const { abs, rel } of files) {
    const code = withoutComments(readFileSync(abs, "utf8"));
    const name = rel.slice(rel.lastIndexOf("/") + 1);
    const isPublic = publicFiles.has(rel);
    const isActionFile = LEADING_DIRECTIVE.test(code);

    if (PAGE.test(name) && !isPublic && !ANY_GUARD.test(code)) {
      gaps.push(`${rel}: page does not call requireOperator()`);
    }
    if (ROUTE.test(name)) {
      if (!isPublic && !REFUSING_GUARD.test(code)) {
        gaps.push(`${rel}: route handler does not call ${REFUSING_GUARD_TEXT}`);
      }
      if (DATA_CHANGING_EXPORT.some((re) => re.test(code)) && !ORIGIN_CHECK.test(code)) {
        gaps.push(`${rel}: data-changing route handler does not call isSameOrigin()`);
      }
    }
    if (isActionFile && !isPublic && !REFUSING_GUARD.test(code)) {
      gaps.push(`${rel}: server action file does not call ${REFUSING_GUARD_TEXT}`);
    }
    const directives = [...code.matchAll(DIRECTIVE_STATEMENT)].length;
    if (directives > (isActionFile ? 1 : 0)) {
      gaps.push(`${rel}: "use server" inside a function; move the action to a dedicated "use server" file`);
    }
  }
  return gaps;
}
