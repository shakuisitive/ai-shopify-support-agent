# The model classifies, code routes

The model reads a Ticket and reports what it sees: the Intents, a confidence score, fields extracted from the email (order number, new address) and a fixed set of risk flags such as a legal threat or an attempt to manipulate the system. It never decides what happens next. A pure function in code picks the Route (Auto, Approval or Escalate). It works from those outputs plus facts the code fetches itself: whether the sender owns the order, fulfillment state, refund window, prior contact. Store rules such as "address changes only before fulfillment" and refund eligibility live in that function and in a policy config, not in the prompt. A customer email can therefore change what the model reports, but it cannot argue its way past a rule.

## Considered Options

- **Let the model choose the Route.** Rejected. The model's choice could be steered by the email it is reading, it could not be tested without model calls, and changing a business rule would mean changing a prompt and re-running evals instead of editing and unit-testing a function.
- **Model chooses, code only vetoes.** Rejected. Splitting the rules between prompt and code leaves no single place that states when a Ticket is handled without review.

## Consequences

- Routing is covered by fast deterministic unit tests that cost nothing to run. Model evals only need to score what the model reports.
- Every Escalate, and every move from Auto to Approval, carries a reason code from a fixed list. That makes routing auditable and measurable.
- Self-reported confidence is poorly calibrated, so it is only one gate among several. A low score moves a Ticket from Auto to Approval; it never decides an Action on its own.
