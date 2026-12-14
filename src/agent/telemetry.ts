/**
 * The only tracing the agent does: stable metadata on each model call (a function id and the session
 * id, which is the Ticket id). Setting up an exporter and capturing trace ids belong to the Run ledger.
 */
export function telemetryOptions(functionId: string, sessionId: string | undefined) {
  return sessionId === undefined
    ? { telemetry: { functionId } }
    : { runtimeContext: { sessionId }, telemetry: { functionId, includeRuntimeContext: { sessionId: true } } };
}
