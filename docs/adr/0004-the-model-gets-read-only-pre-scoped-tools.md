# The model gets read-only, pre-scoped tools; all writes are built by code

A Run makes two kinds of model call. Classify is a single structured-output call with no tools. Draft is a short tool-calling loop with a configurable step cap. In it the model may only read: fetch a policy section, the order's details or its tracking history. Code binds each tool to the order it has already verified against the sender, so no tool takes an order id or an email from the model. No tool writes anything, and none proposes a write. Every Action is built by code from the Route (see ADR 0002 and ADR 0003). The model can therefore choose what to read and what to say, but it has no path to reach another customer's data or to change anything outside the system.

## Considered Options

- **A full tool-calling agent that also proposes Actions through tools.** Rejected. Code would still have to fetch the same facts to route, and then re-check every proposal. Keeping the unsafe-action rate at zero would depend on that re-check, not on what the model can call.
- **A fixed pipeline where the model calls no tools and code puts every fact in the prompt.** Rejected. It is cheaper and fully deterministic, but the draft could not choose which evidence to pull in, so there would be no tool selection to evaluate or improve.

## Consequences

- Tool selection becomes something evals can score (which sections and facts the draft read), next to intent and routing.
- A Run costs more model calls than a fixed two-call pipeline, which counts against the LLM budget.
- Whether a reply is grounded can be checked in code: a policy answer must cite a section the model actually fetched.
