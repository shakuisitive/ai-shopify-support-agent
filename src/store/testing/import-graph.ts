import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

const EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs"];
// import x from "m", import "m", export ... from "m", import("m"), require("m")
const SPECIFIER =
  /(?:\bimport\s+(?:[^"'()]*?\s+from\s+)?|\bexport\s+(?:[^"'()]*?\s+)?from\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)["']([^"']+)["']/g;

function resolveFile(from: string, specifier: string, aliasRoot: string | undefined): string | null {
  let base: string;
  if (specifier.startsWith(".")) base = resolve(dirname(from), specifier);
  // The "@/*" path alias, when the caller names the directory it points at.
  else if (aliasRoot !== undefined && specifier.startsWith("@/")) base = resolve(aliasRoot, specifier.slice(2));
  else return null; // packages are not part of this repo's graph
  const candidates = [
    base,
    // TypeScript sources imported as "./x.js"
    base.replace(/\.(m?)js$/, ".$1ts"),
    base.replace(/\.(m?)js$/, ".tsx"),
    ...EXTENSIONS.map((e) => base + e),
    ...EXTENSIONS.map((e) => resolve(base, "index" + e)),
  ];
  return candidates.find((c) => existsSync(c) && statSync(c).isFile()) ?? null;
}

/**
 * Walks every static and dynamic-literal import reachable from `entries`.
 * Returns the chain of files from an entry to `target`, or null if unreachable. With `aliasRoot`,
 * "@/x" imports are followed from that directory too.
 */
export function findImportChain(entries: string[], target: string, options: { aliasRoot?: string } = {}): string[] | null {
  const goal = resolve(target);
  const parent = new Map<string, string | null>();
  const queue: string[] = [];
  for (const e of entries) {
    const abs = resolve(e);
    if (!parent.has(abs)) {
      parent.set(abs, null);
      queue.push(abs);
    }
  }
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (file === goal) {
      const chain: string[] = [];
      for (let f: string | null | undefined = file; f; f = parent.get(f)) chain.unshift(f);
      return chain;
    }
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(SPECIFIER)) {
      const next = resolveFile(file, m[1]!, options.aliasRoot);
      if (next && !parent.has(next)) {
        parent.set(next, file);
        queue.push(next);
      }
    }
  }
  return null;
}
