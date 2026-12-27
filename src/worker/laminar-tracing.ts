/**
 * The real tracing port, for the worker only. The SDK is imported when tracing starts, so a worker
 * without a Laminar key never loads it. The web app, the command-line tools and the tests must not
 * import this file; an import-graph test guards that.
 */
import type { TracingPort } from "../ledger/tracing";

type LaminarSdk = typeof import("@lmnr-ai/lmnr");

let sdk: LaminarSdk | null = null;

export const laminarTracingPort: TracingPort = {
  async start(projectApiKey) {
    // The SDK and the AI SDK's integration list are process-wide, so a second start must not register twice.
    if (sdk) return;
    const loaded = await import("@lmnr-ai/lmnr");
    // No auto-instrumentation: model calls reach Laminar through the AI SDK's telemetry, and
    // patching the provider as well would trace each call twice.
    loaded.Laminar.initialize({ projectApiKey, instrumentModules: {} });
    // Every AI SDK call with telemetry now reports here; `runAgent` sets the session id on each.
    loaded.registerAiSdkTelemetry();
    sdk = loaded;
  },
  inSpan(span, work) {
    if (!sdk) return Promise.reject(new Error("tracing was not started"));
    return sdk.observe({ name: span.name, sessionId: span.sessionId, ignoreInput: true, ignoreOutput: true }, work);
  },
  traceId() {
    return sdk?.Laminar.getTraceId() ?? null;
  },
  async stop() {
    await sdk?.Laminar.shutdown();
  },
};
