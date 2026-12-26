# The agent core is a pure function with injected dependencies

`runAgent` takes everything it depends on as arguments and returns its whole result as data. The arguments are the thread, the store interface, the language model, the current time, a monotonic clock for timing model calls, the store timezone, a generator for Action ids, the configuration (thresholds, step cap) and a few switches (`modelCallsAllowed`, `draftOnEscalate`). It reads no environment variables, no system clock, no database, no mailbox and no tracing service, and it generates no ids of its own. Its result carries the Intents, the Route and its reason codes, the Snapshot, the draft reply, the built Action payloads, the Draft's tool calls with what each returned and its cited sections, and a record of every model call with its attempt, Draft step, elapsed time and raw token usage. Code that needs a failure the caller must act on, such as an unreachable store, gets an Escalate result with a `retryable` marker rather than an exception.

Routing is two pure functions. `route()` runs before the Draft, from the model's report and the facts fetched from the store. `applyDraftChecks()` runs after it and can only keep or tighten the Route, using what the Draft did: which sections it fetched and cited, which tools it called, and what its text promises. The Draft prompt is built from the first Route, so a later check never loosens a decision the model saw.

## Considered Options

- **Read configuration and the clock inside the agent.** Rejected. Date rules would depend on system time, the same case could route differently on different days, and a recorded model response could not be replayed because its prompt would change.
- **One routing function after the Draft.** Rejected. The Draft needs the Route and the planned Actions to write a reply that matches them, so some routing must come first, and the checks that depend on the draft cannot.
- **Throw on a store failure and let the caller catch it.** Rejected. A thrown error loses the classification already paid for and gives the caller no single place to see why a Run did not complete.

## Consequences

- Evals, the worker and unit tests call the same function. A mocked model and the in-memory store are all a test needs, and a cache that wraps the model needs no change to the agent.
- The caller owns the retry count for an unreachable store, the spend cap, the price table and the tracing set-up. Each of them reaches the agent only as an argument or a switch.
- Any new dependency the agent needs has to be added to its arguments, not read from the process. That keeps the property testable but makes the argument list the place where growth shows up.
