# The worker's sweep is the only path from approve to execution

Approving a plan in the web app only records the decision: the Actions move to `approved` with an audit entry, in one transaction. The web app sends no jobs. The worker's sweep, which runs every `SWEEP_SECONDS` (default 30, 5 in development), sends `executeRun` for every Run with an `approved` Action and none `executing`, on every pass, except a Run whose reply is waiting for a disconnected Inbox. The same sweep already picks up lost jobs, stuck Actions and unhandled Messages, so approvals take the same road. A duplicate send is harmless: the executor claims each Action with a conditional state update before any outside call (ADR 0005), so a second job finds nothing to claim.

## Considered Options

- **The web app sends `executeRun` itself, with the sweep as a backstop.** Rejected. The job queue (pg-boss) can only send from a started instance, because its connection pool only opens on start. Every web process would need one started at boot and stopped cleanly, for a send that the sweep has to repeat anyway whenever it is lost.
- **The web app writes the job row into the queue's tables by hand.** Rejected. It ties the web app to the queue's internal schema, which can change between versions without notice.
- **A database notification (LISTEN/NOTIFY) that wakes the worker on approve.** Rejected for now. It adds a second wake-up path to test and keep in step with the sweep, for a few seconds saved on a step the Operator does not wait on.

## Consequences

- An approved plan starts up to `SWEEP_SECONDS` after approval, plus the time to run the job. The Ticket shows "Approved, queued" in the meantime. A shorter sweep shortens the wait but queries the database more often.
- The web app never connects to the job queue, so the job queue has one owner, the worker. If the worker is down, approvals are kept and start when it comes back.
- Approval has no send that can be lost: a plan approved while the worker was down or mid-restart is found on the next pass.
