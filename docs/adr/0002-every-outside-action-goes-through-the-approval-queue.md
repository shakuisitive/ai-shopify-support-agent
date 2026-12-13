# Every outside action goes through the approval queue

The agent never changes anything outside the system itself: no sending email, no cancelling, refunding or editing orders. It only proposes Actions. Each Action is stored in the approval queue and run by a single executor, at most once, after it is approved. This also covers the replies the routing rules allow to go out without review. Those count as approved, but they still take the same path. One path means one place that enforces at-most-once execution and one place that writes the audit trail. It also means the agent can be run and evaluated on its own, because it has no side effects.

## Considered Options

- **Send safe replies directly from the agent and queue only risky actions.** Rejected. That gives two execution paths with separate idempotency and audit handling, and an automatically approved reply would leave a weaker record than an operator-approved one. Changing a reply's intent from safe to risky would then mean moving it between code paths instead of changing a rule.

## Consequences

- Auto-sent replies pay the queue's latency (enqueue, then execute) instead of being sent inline. That is acceptable for email.
- The Gmail adapter's send function and the store tools' mutating calls are called only by the executor.
