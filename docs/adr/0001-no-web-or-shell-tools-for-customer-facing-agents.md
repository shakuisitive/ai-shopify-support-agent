# No web search or shell tools for customer-facing agents

The support agent reads customer emails, which are untrusted input, and it writes replies that customers see. It therefore gets no web search tool and no shell or code-execution tool. It answers only from the store's own data (orders, fulfillments, tracking) and the store's policy files. If those sources don't cover a question, the agent hands the ticket to a human instead of looking further. This rule applies to every agent that faces customers, not only this one.

## Considered Options

- **Web search for general product or shipping questions.** Rejected. Answers would no longer be traceable to the store's own sources. A crafted email could also steer the agent to pages carrying injected instructions, and nobody could audit why a given reply said what it said.
- **Shell or code execution, for example to calculate refunds or dates.** Rejected. Calculations go in ordinary typed functions that the agent calls as tools. A prompt injection in an email must never be able to reach a command interpreter.

## Consequences

- Every reply is grounded in a store source that can be cited, so evals can check grounding directly.
- Questions outside the store's data get escalated rather than answered. This lowers the auto-resolve rate on purpose.
