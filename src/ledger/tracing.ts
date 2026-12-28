/**
 * Optional tracing for the worker's Runs and execution jobs. Laminar is reached only through a
 * `TracingPort`, so this module never loads its SDK: the worker passes the real port, tests pass a
 * stand-in. Tracing is best effort. With no key, or if Laminar fails in any way, the work still runs
 * once and its value comes back with a null trace.
 */
import type { Env } from "../config/env";
import type { RunTrace } from "./runs";
import { errorName } from "../shared/error-name";
import { traceLink } from "./trace-links";

/** The tracing SDK as this module sees it. */
export interface TracingPort {
  /** Starts the SDK with the project key and makes it receive the AI SDK's telemetry. */
  start(projectApiKey: string): Promise<void>;
  /** Runs `work` inside a new span with the session id; the work's own error comes back out unchanged. */
  inSpan<T>(span: TraceSpan, work: () => Promise<T>): Promise<T>;
  /** The trace id of the span open in the current context, or null. */
  traceId(): string | null;
  /** Sends any spans still buffered. */
  stop(): Promise<void>;
}

/** A span named for the work, in the session of the Ticket it is for. */
export interface TraceSpan {
  name: string;
  /** The Ticket id, so a Ticket's Runs and execution jobs share one session. */
  sessionId: string;
}

export type TracingSettings = Partial<Pick<Env, "LMNR_PROJECT_API_KEY" | "LMNR_PROJECT_ID">> & {
  /** Laminar's web app for links; Laminar Cloud when unset. */
  frontendUrl?: string;
};

export interface Traced<T> {
  value: T;
  trace: RunTrace | null;
}

export interface Tracing {
  /** False when there is no key or Laminar failed to start. */
  readonly enabled: boolean;
  /**
   * Runs `work` inside a trace whose session is `sessionId` (the Ticket id) and returns its value
   * and trace. The work is handed its trace (null untraced), so what it records can carry the id.
   */
  withTrace<T>(span: TraceSpan, work: (trace: RunTrace | null) => Promise<T>): Promise<Traced<T>>;
  /**
   * The trace of work that failed inside `withTrace`, found by the error it threw (which comes out
   * unchanged), or null: tracing off, no trace id, or a thrown value that isn't an object.
   */
  traceOfFailure(error: unknown): RunTrace | null;
  /** Sends buffered spans before the process exits. Never throws. */
  stop(): Promise<void>;
}

/** What an inactive or non-recording span reports instead of a trace id. */
const NO_TRACE = /^[0-]*$/;

/** Tracing that is off: the work runs and comes back with no trace. What `startTracing` gives without a key. */
export const untraced: Tracing = {
  enabled: false,
  withTrace: async (_span, work) => ({ value: await work(null), trace: null }),
  traceOfFailure: () => null,
  stop: async () => undefined,
};

/**
 * Starts tracing for the process when a Laminar key is set. Call it once, at start-up; without a key
 * it does not touch the port at all.
 */
export async function startTracing(
  settings: TracingSettings,
  port: TracingPort,
  log: (line: string) => void = console.log,
): Promise<Tracing> {
  const projectApiKey = settings.LMNR_PROJECT_API_KEY;
  if (!projectApiKey) {
    log("tracing: off (LMNR_PROJECT_API_KEY not set)");
    return untraced;
  }
  try {
    await port.start(projectApiKey);
  } catch (error) {
    log(`tracing: off, Laminar failed to start (${errorName(error)})`);
    return untraced;
  }
  log(settings.LMNR_PROJECT_ID ? "tracing: on" : "tracing: on, without links (LMNR_PROJECT_ID not set)");

  const readTraceId = (): string | null => {
    try {
      const id = port.traceId();
      return id && !NO_TRACE.test(id) ? id : null;
    } catch {
      return null;
    }
  };

  const traceOf = (id: string): RunTrace => ({
    traceId: id,
    traceUrl: traceLink({ projectId: settings.LMNR_PROJECT_ID, traceId: id, frontendUrl: settings.frontendUrl }),
  });
  // Held weakly, so an error nobody asks about is still collected.
  const failedTraces = new WeakMap<object, RunTrace>();

  async function withTrace<T>(span: TraceSpan, work: (trace: RunTrace | null) => Promise<T>): Promise<Traced<T>> {
    let traceId: string | null = null;
    // Set once the work has run, so a failure can be told apart: the work's own (rethrown) from
    // Laminar's before it started (run the work untraced) or after it finished (keep its value).
    let settled: { ok: true; value: T } | { ok: false; error: unknown } | undefined;
    try {
      await port.inSpan(span, async () => {
        traceId = readTraceId();
        const id: string | null = traceId;
        try {
          settled = { ok: true, value: await work(id === null ? null : traceOf(id)) };
          return settled.value;
        } catch (error) {
          settled = { ok: false, error };
          throw error; // so the span records the failure
        }
      });
    } catch (error) {
      // The work's own error is rethrown below; anything else is Laminar's and is only reported.
      if (settled === undefined || settled.ok) log(`tracing: span failed (${errorName(error)})`);
    }
    // Laminar failed before the work started: run it untraced, still exactly once.
    if (settled === undefined) return { value: await work(null), trace: null };
    const id: string | null = traceId;
    const trace = id === null ? null : traceOf(id);
    if (!settled.ok) {
      const { error } = settled;
      if (trace !== null && typeof error === "object" && error !== null) failedTraces.set(error, trace);
      throw error;
    }
    return { value: settled.value, trace };
  }

  return {
    enabled: true,
    withTrace,
    traceOfFailure: (error) => (typeof error === "object" && error !== null ? (failedTraces.get(error) ?? null) : null),
    stop: async () => {
      try {
        await port.stop();
      } catch (error) {
        log(`tracing: flush failed (${errorName(error)})`);
      }
    },
  };
}
