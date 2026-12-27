import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const signedIn = import.meta.dirname;

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return tsxFiles(path);
    return entry.name.endsWith(".tsx") ? [path] : [];
  });
}

/** Every `className="…"` in the signed-in pages, with the file it is in. */
const classNames = tsxFiles(signedIn).flatMap((file) =>
  [...readFileSync(file, "utf8").matchAll(/className="([^"]*)"/g)].map((match) => ({
    file: relative(signedIn, file).replaceAll("\\", "/"),
    classes: match[1]!.split(/\s+/),
  })),
);

const isScrollPane = (cls: string) => /^([a-z0-9-]+:)?scroll-pane$/.test(cls);

describe("vertical scroll containers in the signed-in pages", () => {
  it("all reserve a steady, thin scrollbar gutter, so a scrollbar appearing never narrows the content", () => {
    const scrolling = classNames.filter(({ classes }) => classes.some((cls) => /(^|:)overflow-y-auto$/.test(cls)));

    expect(scrolling.map(({ file }) => file).sort()).toEqual([
      "_workspace/ticket-list.tsx",
      "_workspace/workspace.tsx",
      "tickets/[id]/page.tsx",
      "tickets/[id]/page.tsx",
      "tickets/[id]/page.tsx",
      "tickets/[id]/page.tsx",
    ]);
    for (const { file, classes } of scrolling) {
      expect(classes.some(isScrollPane), `${file}: ${classes.join(" ")}`).toBe(true);
    }
  });

  it("share one scroll-pane class with a stable gutter, a thin width and a light thumb on a clear track", () => {
    const css = readFileSync(join(signedIn, "..", "globals.css"), "utf8");
    const rule = /@utility scroll-pane \{([^}]*)\}/.exec(css)?.[1] ?? "";

    expect(rule).toMatch(/scrollbar-gutter-stable/);
    expect(rule).toMatch(/scrollbar-thin/);
    expect(rule).toMatch(/scrollbar-thumb-slate-\d+/);
    expect(rule).toMatch(/scrollbar-track-transparent/);
  });
});
