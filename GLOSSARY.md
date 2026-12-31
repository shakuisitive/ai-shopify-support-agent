# Support inbox

A support desk for one online store: customer emails become tickets, an agent drafts replies and proposes store changes, and a human operator approves anything risky.

## Language

**Ticket**:
One customer conversation, made of one or more **Messages** in the same email thread, with a status that tracks where it is in handling.
_Avoid_: Case, conversation, thread

**Message**:
A single email in a **Ticket**, either inbound from the customer or outbound from the store.
_Avoid_: Email, mail

**Inbox**:
The single store mailbox where customer **Messages** arrive and from which replies are sent. It is either connected or disconnected; while disconnected, no new Messages arrive.
_Avoid_: Mailbox, account

**Action**:
A change to the outside world proposed for a **Ticket**: sending a reply, cancelling an order, refunding, or changing an address. Every Action is approved, by the **Operator** or automatically by the routing rules, before it runs, and it runs at most once. The Actions of one **Run** are approved or rejected together, never one by one.
_Avoid_: Side effect, mutation, task

**Run**:
One pass of the agent over a **Ticket**. It produces the **Intents**, a **Route**, a draft reply and any proposed **Actions**. A Ticket can have several Runs.
_Avoid_: Job, execution, session

**Run ledger**:
The permanent record of every **Run**: what it decided, the **Snapshot** it routed on, what the draft read and wrote, and each model call it made with that call's cost. A Run is written once when it finishes and never changed, and a Run's cost is the sum of its model calls. Every paid model call counts towards the app's model spend, whatever became of its Run; the spend of Runs whose **Actions** were all withdrawn or superseded is also reported on its own.
_Avoid_: Run log, history, audit log

**Audit entry**:
One fact in a **Ticket**'s trail: an **Action**'s state change, a Ticket's status change, an **Operator**'s edit to a reply, or a failed send retried as a new Action. Each names who acted (an Operator by id, or a named part of the system) and when. An entry is written in the same transaction as the change it records and is never changed or removed.
_Avoid_: Event, log line, history

**Intent**:
What the customer wants in a **Ticket**, from a closed list: order status, cancel order, refund request, address change, a question about the **Store policy**, or other. One email can carry several Intents.
_Avoid_: Category, topic, request type

**Route**:
How a **Run**'s outcome is handled: **Auto** (its **Actions** are approved automatically by the routing rules), **Approval** (the **Operator** approves or rejects the Run's **Actions** as one decision) or **Escalate** (no **Actions**; the **Operator** takes over the **Ticket**). Rules in code choose the Route, never the model.
_Avoid_: Path, lane, disposition

**Operator**:
The human who reviews **Actions** and handles escalated **Tickets**. Each Operator signs in with their own account. A deactivated Operator can no longer sign in but stays named on everything they decided.
_Avoid_: Agent (reserved for the automated responder), admin, user

**Store policy**:
The store's customer-facing rules (returns, refunds, shipping, cancellation), written as text the agent may quote in replies. It is divided into **Policy sections**.
_Avoid_: Policy (on its own), FAQ, terms

**Policy section**:
One part of the **Store policy** with a stable id. A reply that answers from the Store policy cites the Policy sections it used.
_Avoid_: Article, clause, snippet

**Snapshot**:
The order and tracking facts a **Run** routed on, kept with the Run. A waiting **Action** is withdrawn if the order no longer matches its Snapshot.
_Avoid_: Cache, copy, baseline

**Resolution**:
How a **Ticket** that has been answered or closed was handled over its whole life, from a closed list: **Auto-resolved** (every reply came from Auto-route **Runs** and the **Operator** made no decision), **Approved** (the Operator approved the agent's **Actions** unchanged), **Edited** (the Operator approved after editing a reply) or **Operator-handled** (the Operator rejected, took over an escalated Ticket, replied directly, closed it by hand, retried a failed send or said whether an Action with an unknown outcome happened). When a Ticket's Runs differ, the most hands-on outcome wins: Operator-handled, then Edited, then Approved, then Auto-resolved. A Run whose Actions were all withdrawn or superseded counts for nothing. It is derived from what happened, never set by hand, and a reopened Ticket's Resolution can change. An open Ticket has none.
_Avoid_: Outcome, disposition, result

**Handed off**:
A **Ticket** whose **Resolution** is Approved, Edited or Operator-handled: a person was needed somewhere in its handling. The opposite of Auto-resolved; a Ticket with no Resolution is neither.
_Avoid_: Escalated (that is one **Route**), manual, human-handled

**Still open**:
A **Ticket** not yet answered or closed, so it has no **Resolution** yet. The daily report and the dashboard count it in its own row beside the four Resolutions, since it may still end up in any of them.
_Avoid_: Unresolved, pending, in progress

**No Resolution**:
A **Ticket** that is answered or closed but has no **Resolution**, because nothing in its history sets one: no reply the agent sent and no **Operator** decision (a **Run** whose **Actions** were all withdrawn or superseded counts for nothing). The daily report and the dashboard show it in its own row, only when there is one, so the rows always add up to the Tickets in.
_Avoid_: Unresolved, Still open (a Ticket not yet answered or closed)

**Reason code**:
A fixed code saying why a **Run** was not handled automatically or why a **Ticket** needs the **Operator** (e.g. `no_policy_match`, `action_failed`). It is shown to the Operator.
_Avoid_: Reason (as free text), error code, tag

**Queue**:
A view of **Tickets** by status in the sidebar: **Awaiting approval**, **Needs you**, **Answered** (answered, or approved and sending) and **All tickets**. Each lists its Tickets longest-waiting first.
_Avoid_: Folder, view, bucket

**Sweep**:
The worker's periodic check, run on a fixed interval, that starts approved **Actions**, picks up customer **Messages** no **Run** has handled and **Tickets** owed a fresh Run after a **Stale** plan, turns an Action left running too long into one whose outcome is unclear, and checks such outcomes again in the store or the **Inbox**. It is the only way an **Operator**'s approval reaches execution.
_Avoid_: Cron, scheduler, poller

**Stale**:
An approved **Action** withdrawn before it ran because the order no longer matched the **Run**'s **Snapshot**, or the refund window closed. A Run whose plan went stale gets one fresh Run on the new facts, the stale re-run; if that Run's plan goes stale too, the **Ticket** goes to the **Operator**.
_Avoid_: Expired, outdated, invalid

**Reject reason**:
Why the **Operator** rejected a **Run**'s **Actions**, from a closed list: wrong amount or items, the **Store policy** doesn't allow it, the Operator will reply themselves, or other, with an optional short note.
_Avoid_: Rejection comment, feedback

**Settle**:
The **Operator**'s answer for an **Action** whose outcome is still unclear after the app checked the store or the **Inbox**: "It happened" or "It didn't happen". It records what happened and runs nothing.
_Avoid_: Resolve (taken by **Resolution**), mark done, override

**Retry send**:
The **Operator** sending a failed reply again. The retry is a new **Action** with its own id, so every Action still runs at most once.
_Avoid_: Resend, retry (on its own)

**Deferred reply**:
An approved reply waiting for a disconnected **Inbox**. It goes out once the Inbox is connected again, is withdrawn if the customer writes again first, and fails, handing the **Ticket** to the **Operator**, if the Inbox stays disconnected too long.
_Avoid_: Queued reply, pending reply
