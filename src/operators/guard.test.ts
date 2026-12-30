import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";
import { findGuardGaps, findServerActionsOutside } from "./guard-scan";

const root = resolve(__dirname, "../..");

// The only entry points a signed-out stranger may reach. The health check returns only whether
// the database answers, so a load balancer can call it without signing in.
const PUBLIC_FILES = ["sign-in/page.tsx", "sign-in/actions.ts", "api/health/route.ts"];

describe("every page, route handler and server action in the app is guarded", () => {
  it("finds no gaps", () => {
    expect(findGuardGaps({ appDir: join(root, "app"), publicFiles: PUBLIC_FILES })).toEqual([]);
  });

  it.each(["tickets/[id]/decision-actions.ts", "tickets/[id]/settle-actions.ts", "tickets/[id]/retry-actions.ts"])("checks the Ticket view's server actions in %s", (file) => {
    // The real file with its guard taken out must show up as a gap, so the scan reads it.
    const source = readFileSync(join(root, "app/(signed-in)", file), "utf8");
    const unguarded = source.replace(/await requireOperator\(\{ onSignedOut: "unauthorized" \}\)/g, "await Promise.resolve({ operator: { id: \"x\" } })");
    expect(unguarded).not.toBe(source);
    const dir = mkdtempSync(join(tmpdir(), "guard-scan-"));
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), unguarded);
    expect(findGuardGaps({ appDir: dir, publicFiles: [] })).not.toEqual([]);
  });

  it.each(["reports/daily/page.tsx", "dashboard/page.tsx"])("checks the ops page %s", (file) => {
    // The real page with its guard taken out must show up as a gap, so the scan reads it.
    const source = readFileSync(join(root, "app/(signed-in)", file), "utf8");
    const unguarded = source.replace(/await requireOperator\(\)/g, "await Promise.resolve({ operator: { name: \"x\" } })");
    expect(unguarded).not.toBe(source);
    const dir = mkdtempSync(join(tmpdir(), "guard-scan-"));
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), unguarded);
    expect(findGuardGaps({ appDir: dir, publicFiles: [] })).toEqual([`${file}: page does not call requireOperator()`]);
  });

  it("defines no server actions outside the app directory, where the scan can't see them", () => {
    expect(findServerActionsOutside(join(root, "src"))).toEqual([]);
  });

  it("keeps the framework's own origin check on server actions", () => {
    expect(nextConfig.experimental?.serverActions?.allowedOrigins).toBeUndefined();
  });
});

describe("the scanner itself", () => {
  function fixture(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "guard-scan-"));
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(join(dir, name, ".."), { recursive: true });
      writeFileSync(join(dir, name), body);
    }
    return dir;
  }

  const guardedPage = `import { requireOperator } from "x";\nexport default async function P() {\n  await requireOperator();\n  return null;\n}\n`;
  const refusing = `await requireOperator({ onSignedOut: "unauthorized" });`;
  const refusingText = `requireOperator({ onSignedOut: "unauthorized" })`;

  it("passes a guarded page, a guarded GET handler and a guarded action file", () => {
    const dir = fixture({
      "page.tsx": guardedPage,
      "api/things/route.ts": `export async function GET() {\n  ${refusing}\n  return Response.json([]);\n}\n`,
      "actions.ts": `"use server";\nexport async function act() {\n  ${refusing}\n}\n`,
    });
    expect(findGuardGaps({ appDir: dir, publicFiles: [] })).toEqual([]);
  });

  it("names an unguarded page", () => {
    const dir = fixture({ "tickets/page.tsx": `export default function P() {\n  return null;\n}\n` });
    expect(findGuardGaps({ appDir: dir, publicFiles: [] })).toEqual([
      "tickets/page.tsx: page does not call requireOperator()",
    ]);
  });

  it("doesn't count a call that is only in a comment", () => {
    const dir = fixture({ "page.tsx": `// requireOperator() is called by the layout\nexport default function P() {}\n` });
    expect(findGuardGaps({ appDir: dir, publicFiles: [] })).toHaveLength(1);
  });

  it("names a route handler or server action that redirects instead of refusing with a 401", () => {
    const dir = fixture({
      "api/things/route.ts": `export async function GET() {\n  await requireOperator();\n}\n`,
      "actions.ts": `"use server";\nexport async function act() {\n  await requireOperator();\n}\n`,
    });
    expect(findGuardGaps({ appDir: dir, publicFiles: [] })).toEqual([
      `actions.ts: server action act does not call ${refusingText}`,
      `api/things/route.ts: GET does not call ${refusingText}`,
    ]);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])("names a %s handler missing the Origin check", (method) => {
    const dir = fixture({
      "api/things/route.ts": `export async function ${method}(request: Request) {\n  ${refusing}\n}\n`,
    });
    expect(findGuardGaps({ appDir: dir, publicFiles: [] })).toEqual([
      `api/things/route.ts: ${method} does not call isSameOrigin()`,
    ]);
  });

  it("finds a data-changing handler exported as a const", () => {
    const dir = fixture({ "a/route.ts": `export const POST = async () => {\n  ${refusing}\n};\n` });
    expect(findGuardGaps({ appDir: dir, publicFiles: [] })).toEqual(["a/route.ts: POST does not call isSameOrigin()"]);
  });

  it("passes a data-changing handler that checks the Origin", () => {
    const dir = fixture({
      "api/things/route.ts": `export async function POST(request: Request) {\n  if (!isSameOrigin({ origin: request.headers.get("origin"), host: request.headers.get("host") })) return new Response(null, { status: 403 });\n  ${refusing}\n}\n`,
    });
    expect(findGuardGaps({ appDir: dir, publicFiles: [] })).toEqual([]);
  });

  it("checks each handler and each action on its own, not just the file", () => {
    const dir = fixture({
      "route.ts": `export async function GET() {\n  ${refusing}\n  isSameOrigin({ origin: null, host: null });\n}\n\nexport async function POST() {\n  return new Response(null);\n}\n`,
      "actions.ts": `"use server";\nexport async function signOut() {\n  ${refusing}\n}\n\nexport const deleteThing = async () => {};\n`,
    });
    expect(findGuardGaps({ appDir: dir, publicFiles: [] })).toEqual([
      `actions.ts: server action deleteThing does not call ${refusingText}`,
      `route.ts: POST does not call ${refusingText}`,
      "route.ts: POST does not call isSameOrigin()",
    ]);
  });

  it("ignores a route file's config exports and an action file's types", () => {
    const dir = fixture({
      "route.ts": `export const dynamic = "force-dynamic";\nexport async function GET() {\n  ${refusing}\n}\n`,
      "actions.ts": `"use server";\nexport type State = { ok: boolean };\nexport async function act() {\n  ${refusing}\n}\n`,
    });
    expect(findGuardGaps({ appDir: dir, publicFiles: [] })).toEqual([]);
  });

  it.each([
    ["a re-export by name", `async function remove() {}\nexport { remove as DELETE };\n`],
    ["a star re-export", `export * from "./handlers";\n`],
    ["a destructured export", `export const { GET, POST } = handlers;\n`],
  ])("names %s, which it can't check", (_case, body) => {
    const dir = fixture({ "route.ts": body, "actions.ts": `"use server";\n${body}` });
    const unreadable =
      "uses an export form the guard test can't check; export each handler or action as a named function or const";
    expect(findGuardGaps({ appDir: dir, publicFiles: [] })).toEqual([`actions.ts: ${unreadable}`, `route.ts: ${unreadable}`]);
  });

  it("names an inline server action in a component file, even a guarded one", () => {
    const dir = fixture({
      "settings/page.tsx": `${guardedPage}async function save() {\n  "use server";\n  ${refusing}\n}\n`,
    });
    expect(findGuardGaps({ appDir: dir, publicFiles: [] })).toEqual([
      `settings/page.tsx: "use server" inside a function; move the action to a dedicated "use server" file`,
    ]);
  });

  it("lets the public files through, and names a public file that no longer exists", () => {
    const dir = fixture({ "sign-in/page.tsx": `export default function P() {}\n` });
    expect(findGuardGaps({ appDir: dir, publicFiles: ["sign-in/page.tsx", "api/health/route.ts"] })).toEqual([
      "api/health/route.ts: listed as public but does not exist",
    ]);
  });

  it("ignores test files and layouts", () => {
    const dir = fixture({
      "layout.tsx": `export default function L() {}\n`,
      "page.test.ts": `it("x", () => {});\n`,
    });
    expect(findGuardGaps({ appDir: dir, publicFiles: [] })).toEqual([]);
  });

  it("names a server action file outside the app directory", () => {
    const dir = fixture({
      "lib/save.ts": `"use server";\nexport async function save() {}\n`,
      "lib/helper.ts": `// not "use server"\nexport const x = 1;\n`,
    });
    expect(findServerActionsOutside(dir)).toEqual([
      `lib/save.ts: "use server" outside the app directory; move server actions into a "use server" file under app/`,
    ]);
  });
});
