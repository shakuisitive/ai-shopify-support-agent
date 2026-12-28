import { describe, expect, it } from "vitest";
import { startTracing, type TracingPort } from "./tracing";

const TICKET_ID = "0193f1c2-0000-7000-8000-000000000001";
const TRACE_ID = "0193f1c2-7a4b-7c3d-9e8f-0a1b2c3d4e5f";
const KEY = "test-project-key";

/**
 * Behaves like the SDK: the trace id is readable only while a span is open, and an error thrown by
 * the work comes back out of the span unchanged.
 */
function standInPort(overrides: Partial<TracingPort> = {}) {
  const calls = { start: [] as string[], spans: [] as { name: string; sessionId: string }[], stop: 0 };
  let open = 0;
  const port: TracingPort = {
    start: async (key) => {
      calls.start.push(key);
    },
    inSpan: async (span, work) => {
      calls.spans.push(span);
      open += 1;
      try {
        return await work();
      } finally {
        open -= 1;
      }
    },
    traceId: () => (open > 0 ? TRACE_ID : null),
    stop: async () => {
      calls.stop += 1;
    },
    ...overrides,
  };
  return { port, calls };
}

const settings = { LMNR_PROJECT_API_KEY: KEY, LMNR_PROJECT_ID: "proj-1" };
const silent = () => undefined;

describe("startTracing", () => {
  it("does nothing without a key: the SDK is not started and work runs untraced", async () => {
    const { port, calls } = standInPort();
    const tracing = await startTracing({ LMNR_PROJECT_ID: "proj-1" }, port, silent);

    expect(tracing.enabled).toBe(false);
    const out = await tracing.withTrace({ sessionId: TICKET_ID, name: "run" }, async () => 42);
    expect(out).toEqual({ value: 42, trace: null });
    expect(calls).toEqual({ start: [], spans: [], stop: 0 });
  });

  it("starts the SDK once with the project key", async () => {
    const { port, calls } = standInPort();
    const tracing = await startTracing(settings, port, silent);

    expect(tracing.enabled).toBe(true);
    expect(calls.start).toEqual([KEY]);
  });

  it("stays off and still runs the work when the SDK fails to start", async () => {
    const { port, calls } = standInPort({
      start: async () => {
        throw new Error("invalid project api key");
      },
    });
    const lines: string[] = [];
    const tracing = await startTracing(settings, port, (line) => lines.push(line));

    expect(tracing.enabled).toBe(false);
    expect(await tracing.withTrace({ sessionId: TICKET_ID, name: "run" }, async () => "done")).toEqual({
      value: "done",
      trace: null,
    });
    expect(calls.spans).toEqual([]);
    expect(lines).toEqual(["tracing: off, Laminar failed to start (Error)"]);
  });

  it("never logs the key", async () => {
    const lines: string[] = [];
    await startTracing(settings, standInPort().port, (line) => lines.push(line));
    await startTracing(
      settings,
      standInPort({
        start: async (key) => {
          throw new Error(`bad key ${key}`);
        },
      }).port,
      (line) => lines.push(line),
    );
    expect(lines.join("\n")).not.toContain(KEY);
  });
});

describe("withTrace", () => {
  it("runs the work in a span named for it under the Ticket's session and returns the trace id and link", async () => {
    const { port, calls } = standInPort();
    const tracing = await startTracing(settings, port, silent);

    const out = await tracing.withTrace({ sessionId: TICKET_ID, name: "run" }, async () => ({ outcome: "drafted" }));

    expect(out).toEqual({
      value: { outcome: "drafted" },
      trace: { traceId: TRACE_ID, traceUrl: `https://www.laminar.sh/project/proj-1/traces/${TRACE_ID}` },
    });
    expect(calls.spans).toEqual([{ name: "run", sessionId: TICKET_ID }]);
  });

  it("hands the work its trace while it runs, so what the work records can carry the trace id", async () => {
    const tracing = await startTracing(settings, standInPort().port, silent);

    const out = await tracing.withTrace({ sessionId: TICKET_ID, name: "execute-run" }, async (trace) => trace?.traceId ?? null);

    expect(out.value).toBe(TRACE_ID);
  });

  it("hands untraced work no trace", async () => {
    const tracing = await startTracing({}, standInPort().port, silent);

    expect((await tracing.withTrace({ sessionId: TICKET_ID, name: "execute-run" }, async (trace) => trace)).value).toBeNull();
  });

  it("builds the link on another Laminar frontend when given one", async () => {
    const tracing = await startTracing(
      { ...settings, frontendUrl: "https://laminar.example.test" },
      standInPort().port,
      silent,
    );
    const out = await tracing.withTrace({ sessionId: TICKET_ID, name: "run" }, async () => 1);
    expect(out.trace?.traceUrl).toBe(`https://laminar.example.test/project/proj-1/traces/${TRACE_ID}`);
  });

  it("keeps the trace id but has no link without a project id", async () => {
    const tracing = await startTracing({ LMNR_PROJECT_API_KEY: KEY }, standInPort().port, silent);
    const out = await tracing.withTrace({ sessionId: TICKET_ID, name: "run" }, async () => 1);
    expect(out.trace).toEqual({ traceId: TRACE_ID, traceUrl: null });
  });

  it.each([
    ["a network error", new TypeError("fetch failed")],
    ["a quota error", new Error("429 Too Many Requests: trace quota exceeded")],
  ])("runs the work once and gives a null trace when opening the span fails with %s", async (_label, error) => {
    const { port } = standInPort({
      inSpan: async () => {
        throw error;
      },
    });
    const tracing = await startTracing(settings, port, silent);
    let runs = 0;

    const out = await tracing.withTrace({ sessionId: TICKET_ID, name: "run" }, async () => {
      runs += 1;
      return "done";
    });

    expect(out).toEqual({ value: "done", trace: null });
    expect(runs).toBe(1);
  });

  it("keeps the work's value when the span fails after the work finished", async () => {
    const base = standInPort();
    const { port } = standInPort({
      inSpan: async (span, work) => {
        await base.port.inSpan(span, work);
        throw new Error("export failed while ending the span");
      },
      traceId: base.port.traceId,
    });
    const tracing = await startTracing(settings, port, silent);
    let runs = 0;

    const out = await tracing.withTrace({ sessionId: TICKET_ID, name: "run" }, async () => {
      runs += 1;
      return "done";
    });

    expect(out.value).toBe("done");
    expect(out.trace?.traceId).toBe(TRACE_ID);
    expect(runs).toBe(1);
  });

  it("gives a null trace when reading the trace id fails, and still returns the work's value", async () => {
    const { port } = standInPort({
      traceId: () => {
        throw new Error("no active context");
      },
    });
    const tracing = await startTracing(settings, port, silent);
    expect(await tracing.withTrace({ sessionId: TICKET_ID, name: "run" }, async () => "done")).toEqual({
      value: "done",
      trace: null,
    });
  });

  it("gives a null trace when the span has no real trace id", async () => {
    const { port } = standInPort({ traceId: () => "00000000-0000-0000-0000-000000000000" });
    const tracing = await startTracing(settings, port, silent);
    const out = await tracing.withTrace({ sessionId: TICKET_ID, name: "run" }, async () => "done");
    expect(out.trace).toBeNull();
  });

  it("passes the work's own error through, once, and does not run it again", async () => {
    const { port } = standInPort();
    const tracing = await startTracing(settings, port, silent);
    let runs = 0;
    const failure = new Error("model call failed");

    await expect(
      tracing.withTrace({ sessionId: TICKET_ID, name: "run" }, async () => {
        runs += 1;
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(runs).toBe(1);
  });

  it("passes the work's error through untraced too", async () => {
    const tracing = await startTracing({}, standInPort().port, silent);
    const failure = new Error("model call failed");
    await expect(
      tracing.withTrace({ sessionId: TICKET_ID, name: "run" }, async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(tracing.traceOfFailure(failure)).toBeNull();
  });

  it("keeps the trace of work that failed, found by its error", async () => {
    const tracing = await startTracing(settings, standInPort().port, silent);
    const failure = new Error("model call failed");
    await tracing
      .withTrace({ sessionId: TICKET_ID, name: "run" }, async () => {
        throw failure;
      })
      .catch(() => undefined);

    expect(tracing.traceOfFailure(failure)).toEqual({ traceId: TRACE_ID, traceUrl: expect.stringContaining(TRACE_ID) });
    expect(tracing.traceOfFailure(new Error("model call failed"))).toBeNull();
  });

  it("has no trace for a thrown value that isn't an object", async () => {
    const tracing = await startTracing(settings, standInPort().port, silent);
    await tracing
      .withTrace({ sessionId: TICKET_ID, name: "run" }, async () => {
        throw "model call failed";
      })
      .catch(() => undefined);

    expect(tracing.traceOfFailure("model call failed")).toBeNull();
  });
});

describe("stop", () => {
  it("flushes the SDK when tracing is on and swallows its failure", async () => {
    const { port, calls } = standInPort();
    await (await startTracing(settings, port, silent)).stop();
    expect(calls.stop).toBe(1);

    const failing = standInPort({
      stop: async () => {
        throw new Error("network down");
      },
    });
    await expect((await startTracing(settings, failing.port, silent)).stop()).resolves.toBeUndefined();
  });

  it("does nothing when tracing is off", async () => {
    const { port, calls } = standInPort();
    await (await startTracing({}, port, silent)).stop();
    expect(calls.stop).toBe(0);
  });
});
