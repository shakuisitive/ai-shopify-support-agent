import { describe, expect, it } from "vitest";
import { StoreError } from "../errors";
import { createShopifyClient } from "./client";

const config = { storeDomain: "example-store.myshopify.com", clientId: "id", clientSecret: "s", apiVersion: "2026-10" };

type Step = Response | Error | ((init?: RequestInit) => Response | Error);
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
const tokenOk = (expires_in = 86_400, access_token = "tok") => json({ access_token, expires_in });
const netError = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: { code } });

/** Scripted transport: token calls and graphql calls are queued separately. */
function harness(graphqlSteps: Step[], tokenSteps: Step[] = [tokenOk()], clock = { t: 0 }) {
  const calls = { token: 0, graphql: 0, tokensUsed: [] as string[] };
  const transport = (async (url: unknown, init?: RequestInit) => {
    const isToken = String(url).endsWith("/access_token");
    const queue = isToken ? tokenSteps : graphqlSteps;
    if (isToken) calls.token++;
    else {
      calls.graphql++;
      calls.tokensUsed.push((init?.headers as Record<string, string>)["X-Shopify-Access-Token"]!);
    }
    const step = queue.length > 1 ? queue.shift()! : queue[0]!;
    const out = typeof step === "function" ? step(init) : step;
    if (out instanceof Error) throw out;
    return out.clone();
  }) as typeof fetch;
  const sleeps: number[] = [];
  const client = createShopifyClient(config, transport, () => clock.t, {
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { client, calls, sleeps, clock };
}

const ok = (data: unknown = { x: 1 }) => json({ data });
const throttledBody = json({
  errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }],
  extensions: {
    cost: {
      requestedQueryCost: 100,
      throttleStatus: { maximumAvailable: 1000, currentlyAvailable: 50, restoreRate: 50 },
    },
  },
});

async function errorOf(p: Promise<unknown>): Promise<StoreError> {
  try {
    await p;
  } catch (e) {
    return e as StoreError;
  }
  throw new Error("expected rejection");
}

describe("write error mapping", () => {
  it.each([["ENOTFOUND"], ["ECONNREFUSED"], ["UNABLE_TO_VERIFY_LEAF_SIGNATURE"], ["ERR_TLS_CERT_ALTNAME_INVALID"]])(
    "maps %s to unreachable",
    async (code) => {
      const h = harness([netError(code)]);
      expect((await errorOf(h.client.write("m"))).detail.kind).toBe("unreachable");
      expect(h.calls.graphql).toBe(1);
    },
  );

  it.each([["ECONNRESET"], ["UND_ERR_SOCKET"], ["ETIMEDOUT"]])("maps %s to unclear", async (code) => {
    const h = harness([netError(code)]);
    expect((await errorOf(h.client.write("m"))).detail.kind).toBe("unclear");
  });

  it("maps a timeout abort to unclear", async () => {
    const h = harness([Object.assign(new Error("timed out"), { name: "TimeoutError" })]);
    expect((await errorOf(h.client.write("m"))).detail.kind).toBe("unclear");
  });

  it("maps HTTP 5xx to unclear", async () => {
    const h = harness([new Response("bad gateway", { status: 502 })]);
    expect((await errorOf(h.client.write("m"))).detail.kind).toBe("unclear");
    expect(h.calls.graphql).toBe(1);
  });

  it("maps an unparseable body to unclear", async () => {
    const h = harness([new Response("<html>", { status: 200 })]);
    expect((await errorOf(h.client.write("m"))).detail.kind).toBe("unclear");
  });

  it("maps data plus top-level errors to unclear", async () => {
    const h = harness([json({ data: { x: 1 }, errors: [{ message: "partial" }] })]);
    expect((await errorOf(h.client.write("m"))).detail.kind).toBe("unclear");
  });

  it("returns THROTTLED with the bucket state and does not retry", async () => {
    const h = harness([throttledBody]);
    const err = await errorOf(h.client.write("m"));
    expect(err.detail).toEqual({
      kind: "throttled",
      bucket: { maximumAvailable: 1000, currentlyAvailable: 50, restoreRate: 50 },
      requestedCost: 100,
    });
    expect(h.calls.graphql).toBe(1);
  });

  it("treats HTTP 429 as throttled, not user_error", async () => {
    const h = harness([new Response("slow down", { status: 429, headers: { "Retry-After": "2" } })]);
    const err = await errorOf(h.client.write("m"));
    expect(err.detail).toMatchObject({ kind: "throttled", retryAfterMs: 2000 });
    expect(h.calls.graphql).toBe(1);
  });

  it("returns data on success", async () => {
    expect(await harness([ok({ a: 2 })]).client.write("m")).toEqual({ a: 2 });
  });
});

describe("read retries", () => {
  it("waits for the bucket to refill after throttled, then succeeds", async () => {
    const h = harness([throttledBody, ok()]);
    expect(await h.client.read("q")).toEqual({ x: 1 });
    expect(h.calls.graphql).toBe(2);
    // (requested 100 - available 50) / restore 50 per second = 1s
    expect(h.sleeps).toEqual([1000]);
  });

  it("retries unreachable, 5xx and timeouts", async () => {
    const h = harness([
      netError("ECONNREFUSED"),
      new Response("x", { status: 503 }),
      ok(),
    ]);
    expect(await h.client.read("q")).toEqual({ x: 1 });
    expect(h.calls.graphql).toBe(3);
  });

  it("retries a timeout", async () => {
    const h = harness([Object.assign(new Error("t"), { name: "TimeoutError" }), ok()]);
    expect(await h.client.read("q")).toEqual({ x: 1 });
    expect(h.calls.graphql).toBe(2);
  });

  it("is bounded: gives up after the maximum attempts with the last error", async () => {
    const h = harness([netError("ECONNREFUSED")]);
    const err = await errorOf(h.client.read("q"));
    expect(err.detail.kind).toBe("unreachable");
    expect(h.calls.graphql).toBe(3);
  });

  it("returns throttled once attempts are exhausted", async () => {
    const h = harness([throttledBody]);
    expect((await errorOf(h.client.read("q"))).detail.kind).toBe("throttled");
    expect(h.calls.graphql).toBe(3);
  });

  it("does not use partial data when errors accompany it", async () => {
    const h = harness([json({ data: { x: 1 }, errors: [{ message: "partial" }] })]);
    expect((await errorOf(h.client.read("q"))).detail.kind).toBe("user_error");
    expect(h.calls.graphql).toBe(1);
  });

  it("does not retry user errors", async () => {
    const h = harness([json({ errors: [{ message: "bad field" }] })]);
    expect((await errorOf(h.client.read("q"))).detail.kind).toBe("user_error");
    expect(h.calls.graphql).toBe(1);
  });
});

describe("token", () => {
  it("is refreshed a safety margin before expires_in", async () => {
    const clock = { t: 0 };
    const h = harness([ok()], [tokenOk(3600, "a"), tokenOk(3600, "b")], clock);
    await h.client.read("q");
    clock.t = 3_000_000; // 3000s: well inside the 3600s lifetime minus margin
    await h.client.read("q");
    expect(h.calls.token).toBe(1);
    clock.t = 3_400_000; // 3400s: past 3600s minus the margin
    await h.client.read("q");
    expect(h.calls.token).toBe(2);
    expect(h.calls.tokensUsed).toEqual(["a", "a", "b"]);
  });

  it("is fetched single-flight across concurrent calls", async () => {
    const h = harness([ok()]);
    await Promise.all([h.client.read("q"), h.client.read("q"), h.client.write("m")]);
    expect(h.calls.token).toBe(1);
    expect(h.calls.graphql).toBe(3);
  });

  it("refetches once and resends once after a 401, on a write too", async () => {
    const h = harness([new Response("", { status: 401 }), ok()], [tokenOk(86_400, "old"), tokenOk(86_400, "new")]);
    expect(await h.client.write("m")).toEqual({ x: 1 });
    expect(h.calls.token).toBe(2);
    expect(h.calls.tokensUsed).toEqual(["old", "new"]);
  });

  it("gives up with auth after a second 401", async () => {
    const h = harness([new Response("", { status: 401 })], [tokenOk()]);
    expect((await errorOf(h.client.read("q"))).detail.kind).toBe("auth");
    expect(h.calls.graphql).toBe(2);
    expect(h.calls.token).toBe(2);
  });
});
