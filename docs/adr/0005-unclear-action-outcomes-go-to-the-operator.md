# Unclear Action outcomes go to the Operator, never a blind retry

An Action runs at most once (ADR 0002). The executor enforces this by claiming the Action with a conditional state update (`approved` to `executing`) in its own transaction before any outside call. A job retry or a second worker that finds the Action already claimed does nothing, so the claim is the guard, not the job queue's retry limit. If the outcome of an outside call is unclear (a crash after the claim, a timeout, an ambiguous error), the Action becomes `unknown`. A reconcile check then reads the outside state: whether the order is cancelled, whether the refund exists, whether the address matches, whether the Gmail thread holds a sent message carrying the Action's id in a header. A refund is retried only with its original idempotency key and byte-identical payload, and only while Shopify still remembers the key (24 hours). If the check cannot confirm the outcome, the Action stays `unknown` until the Operator marks it as happened or not happened.

## Considered Options

- **At-least-once with automatic retries.** Rejected. Cancelling an order, changing an address and sending an email have no idempotency key on the outside side, so a retry after an unclear failure can cancel twice, overwrite a later change or send the customer a duplicate reply. A refund retried after its key expires can pay out twice.
- **Treat an unclear outcome as failed.** Rejected. If the change did happen, the paired reply and the Ticket's status would describe something false, and a retry by the Operator would repeat it.

## Consequences

- Some Tickets need an Operator decision that a retrying system would have resolved on its own. That is accepted: these cases are rare, and a wrong guess about money or a customer's order costs more.
- Every Action needs a reconcile check written for its kind, and outgoing replies carry the Action id in a header so they can be found again.
- A failed reply is retried only as a new Action with a new id, so each id still runs at most once.
