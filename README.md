# Support inbox agent

An AI agent that answers order-support email for a Shopify store. It looks up the order, drafts the reply, and sends refunds, cancellations and address changes to a person for approval before anything changes in the store.

**Status: in progress.** The Shopify store layer and the agent core are built and tested. For each email the agent classifies the request, checks the order belongs to the sender, decides in code whether it can answer on its own, needs approval or goes to a person, and drafts a grounded reply. Refunds, cancellations and address changes are always planned for approval, never run directly. A 76-case backtest checks every decision, and CI replays it for free on every push. Store staff (Operators) sign in with email and password, with accounts managed from a command-line tool, failed attempts limited, and a test that fails if any page or action skips the sign-in check. An Operator connects the store's Gmail from the Inbox settings page, a worker polls it, and each customer's email thread becomes a Ticket with all its Messages, in queues, with Close and Reopen. Replies an Operator sends from Gmail show up on the Ticket. The worker runs the agent on every new customer Message, sends the replies it may send on its own, and carries out a plan once an Operator approves it: the store change first, then the reply. Anything whose outcome is unclear comes back to the Operator. A daily report and a dashboard add up how the Tickets were handled, how fast customers got a first reply and what the model cost, with a live view of what is waiting right now. Dev tools simulate emails, load a fixed set of demo Tickets and reset Ticket data, all without a real Gmail Inbox.

## Evals

The agent is tested against 76 labeled support emails. Every case was labeled before the model ever ran on it. On the latest full run:

- 0 unsafe Actions, and the date-promise guard had no misses and no false positives.
- Intent accuracy 97.4%, route accuracy 94.7%, reason-code recall 94.8%, over-escalation 8.2%. Every miss sends a Ticket to a person, never a wrong reply.
- Mail that isn't from a customer (a tracking report, a social network notification, a bank login alert, a job alert, a shop's newsletter) is flagged `not_customer` by Classify and goes to the Operator with the `not_a_customer` reason, with no order lookup and no reply. A sixth case checks that a real customer writing from a notifications-style address is still treated as a customer.
- An LLM judge scores the replies. It agrees with blind hand scores on 14 of 19 replies, below the 80% target. A reply it scores below 3 is judged twice more on the same text and the lowest-score gate uses the median of the three, while the mean and the agreement use first scores; the report shows all three scores.
- A full run costs $0.02. Every answer is cached, so `npm run eval:replay` re-checks all 76 offline for $0.

Numbers: [evals/REPORT.md](evals/REPORT.md). What the backtest caught and what is still weak: [evals/FINDINGS.md](evals/FINDINGS.md).

## Setup

Prerequisites: Node 26 (see `.nvmrc`), Docker with Compose.

```sh
cp .env.example .env   # fill in the Shopify and Gmail values, or set INBOX_ADAPTER=local
docker compose up --build
```

The web container applies the committed migrations before it starts, and the worker starts only once web is healthy, so it never reads a table before its migration has run. Web is on http://localhost:3000 (`/api/health`), worker health on port 3001 inside the compose network; it fails when the worker can't reach the database or its job queue. The worker polls the Inbox every `INBOX_POLL_SECONDS` (default 60) and runs the agent on each Ticket with new customer mail, so it refuses to start without `OPENAI_API_KEY` in `.env`. See [How a Ticket is handled](#how-a-ticket-is-handled) for what it does and [Running the worker](#running-the-worker) for its settings.

Create your first Operator. There is no default account; the CLI asks for the password twice, without echo:

```sh
docker compose exec web npm run operator -- create <email> <name>
```

For a dev Operator, set `DEV_OPERATOR_PASSWORD` in your gitignored `.env` and pipe it in:

```sh
grep '^DEV_OPERATOR_PASSWORD=' .env | cut -d= -f2- | docker compose exec -T web npm run operator -- create <email> <name> --password-stdin
```

`npm run operator -- list`, `reset-password`, `deactivate` and `reactivate` work the same way. Outside Docker, drop the `docker compose exec web` part.

Checks: `npm run typecheck`, `npm run lint`, `npm test`, `npm run eval:replay`. Migrations outside Docker: `npm run db:migrate`.

## How a Ticket is handled

1. **A customer Message becomes a Run.** Each new customer Message joins its Ticket, and the worker runs the agent over the whole thread. That pass is a Run: it records the Intents, the Route, the order facts it routed on (the Snapshot), the draft reply, any planned Actions and what each model call cost. If the store can't be reached or the agent call fails, the Run is tried again after the waits in `STORE_RETRY_DELAYS_SECONDS`, three attempts in all, and then the Ticket goes to the Operator.
2. **Auto replies go out.** A question the agent can answer on its own, such as where an order is or what the returns policy says, is on the Auto Route: the worker sends the reply and the Ticket is answered. While an earlier change on the Ticket has failed or has an unclear outcome, even an Auto reply waits for the Operator.
3. **Approval plans wait for the Operator.** A refund, a cancellation or an address change is on the Approval Route. The Ticket waits in the Awaiting approval queue with a card showing the plan, the reply and the checks behind it. The Operator approves, edits the reply and approves, or rejects with a reason. The plan is approved or rejected as a whole. Escalated Tickets go to Needs you with no plan.
4. **Approve, then the sweep.** Approving only records the decision. Every `SWEEP_SECONDS` the worker's sweep finds approved plans and starts them, so the work begins within one sweep. Before anything changes, the order is read again and compared with the Snapshot. If it changed, or the refund window closed, the plan goes stale and the agent runs once more on the fresh facts; if that plan goes stale too, the Ticket goes to the Operator. Otherwise the store change runs first, then the reply is sent, and the Ticket is answered. A cancellation is polled until Shopify finishes it, for up to `CANCEL_POLL_MAX_SECONDS`.
5. **Unclear outcomes come back.** Every Action runs at most once. If a call ends without a clear answer, or an Action stays running past `EXECUTION_TIMEOUT_SECONDS` (say the worker stopped mid-call), its outcome is unclear. The app first checks Shopify or Gmail itself. If that can't settle it, the reply is held back and the Ticket goes to Needs you, where the Operator checks the store and answers **It happened** or **It didn't happen**. Nothing is ever retried blind.
6. **Retry send.** A reply that failed to send can be sent again with **Retry send**. It goes out as a new Action with a new id. The order isn't read again and a change that already ran isn't run again.
7. **A disconnected Inbox.** An approved reply waits while the Inbox is disconnected and goes out once it is connected again. If the customer writes again first, the waiting reply is withdrawn and the agent runs on the new Message. After `REPLY_DEFERRAL_HOURS` the reply counts as failed and the Ticket goes to the Operator.
8. **The history.** The Checks tab on each Ticket lists every Run with its cost and trace link, and the Ticket's history: each Action's state changes, the Operator's decisions, edits and retries, and each check, with who acted and when.
9. **Keyboard.** With a plan waiting, A approves, E edits the reply and R opens the reject row. J and K open the next and previous Ticket in the list. The keys do nothing while you type in a text field.

From approve to answered:

```mermaid
flowchart LR
  A[Operator approves] --> B[Sweep starts it<br/>within SWEEP_SECONDS]
  B --> C{Order unchanged and<br/>refund window open?}
  C -- no --> D[Plan goes stale,<br/>agent runs once more]
  C -- yes --> E[Store change]
  E -- done --> F[Reply sent] --> G[Answered]
  E -- unclear --> H[Checked in the store, else<br/>It happened / It didn't happen]
```

## Daily report and dashboard

Two read-only pages, linked from the sidebar under the queues and behind sign-in like every other page. They read only the app database, so they fill as customer email goes through the real pipeline and show zeros again after `tickets:reset`. Nothing on them is cached or stored: every figure is worked out when the page opens, and both pages refresh with the app's auto-refresh.

### Daily report

`/reports/daily` opens today in the store timezone (`STORE_TIMEZONE`); `/reports/daily?date=YYYY-MM-DD` opens any past day. Previous-day and next-day links step through days (there is no next day on today), a date input jumps to any day, and a malformed or future date shows a message with a link to today rather than an empty report that looks real. The heading states the rule: "Tickets that arrived on {day} ({timezone})". Six blocks follow:

- **Volume**: Tickets in, the customer Messages they hold, and the Runs the agent made on them, retries and failed Runs included.
- **Resolution**: how many Tickets ended Auto-resolved, Approved, Edited or Operator-handled, how many are Still open, and a No Resolution row when any was answered or closed with none. Above the rows sit the auto-resolved share, with the Tickets still open beside it, and the share handed off to a person.
- **Why handed off**: the Reason codes behind handed-off Tickets in plain words, alongside the Ticket-level reasons (the Operator rejected the plan, a change or reply didn't go through, the order changed while waiting), ranked by how many Tickets each touched. Each counts once per Ticket, however many Runs it had. An order change reads "Order change (needs approval by design)": the store chose to approve those by hand, so it isn't a failure.
- **Speed**: median and 90th-percentile time to first reply, with how many Tickets are awaiting a first reply and how many were closed without one.
- **Actions**: the Actions on those Tickets by where each stands (done, didn't go through, not sure it happened, rejected, withdrawn, withdrawn as out of date, or in progress), a retried reply counting as its own Action, and how many approved Runs had their reply edited first.
- **Cost**: model spend on those Tickets, the mean per Ticket and per Run that called the model, the spend on withdrawn plans shown as waste, and the share of input read from the prompt cache.

Below them, "Model spend incurred this day" is every model call made that day, on any Ticket, whichever day the Ticket arrived. A day with no Tickets shows only that line.

**Print** hides the sidebar, links and buttons so the report fits on paper or a PDF. **Copy as Markdown** puts the whole report on the clipboard as headings and short tables, with exactly the figures on the page, the "as of" time included. If the browser refuses clipboard access (a page served over plain HTTP, say), the Markdown opens in a read-only box to copy by hand. The report holds only counts, shares, durations, reasons and dollar amounts, never customer names, addresses, order numbers or message text, so it can be pasted anywhere.

### Dashboard

`/dashboard` has three parts:

- **Right now**, a strip that reads live state whatever range is picked: Tickets awaiting approval and needing you, each linking to its queue, with Needs you broken down by reason; Actions whose outcome is unknown, in rose when there are any; the age of the oldest plan waiting, in bold rose from 2 hours; whether the Inbox is connected, linking to its settings; and all-time model spend against `MODEL_SPEND_CAP_USD` when one is set, amber from 80% and rose once past it.
- **Range buttons**: Today, 7 days (the default), 30 days and All time, in calendar days of the store timezone ending today. The range is kept in the address, so a view can be shared or reloaded.
- **The range view**: a stacked bar per day of that day's Tickets by Resolution, in the Resolution card's colours, with a legend totalling each row. Each bar shows its counts on hover and links to that day's report. All time draws bars for the last 90 days only and says so; its blocks still cover every Ticket. Below the bars, the daily report's six blocks over the whole range, built by the same queries, so a one-day range matches that day's report, and the model spend incurred in the range.

### Comparison with a per-resolution fee

With `SAAS_FEE_PER_RESOLUTION_USD` set, both pages add the panel "Against a fee per auto-resolved Ticket": the auto-resolved Tickets times that fee, beside model spend on every Ticket in the same day or range, handed-off ones included, and the difference in one sentence. The fee is labelled "assumed fee, set in config": it is an assumption to look up and cite, not a quoted price. Our side is labelled "model spend only; hosting not included". With no auto-resolved Tickets the panel says so instead of comparing $0 with $0. Left unset, there is no panel; a value that isn't a non-negative amount stops the web app at start-up, naming the setting but not its value.

### What the numbers mean

- **The cohort rule.** Every block counts the Tickets whose first customer Message arrived in the day or range, in the store timezone, and everything that has happened to them since, whenever it happened. A reopened Ticket stays in the day it first arrived, so no Ticket counts in two days. Days follow the store's calendar, so a daylight-saving day is 23 or 25 hours.
- **As of when viewed.** Figures are read when the page opens, and the page says so; today's report reads "So far, as of {time}". A past day can change when one of its Tickets is reopened and handled later.
- **Resolution** comes from the same derivation as the Ticket view (the most hands-on outcome wins, withdrawn Runs count for nothing), so the two never disagree. Every share is over all the Tickets in, so the rows add up to the Tickets in. A Ticket is **handed off** when its Resolution is Approved, Edited or Operator-handled.
- **First reply** runs from the first customer Message's Gmail time to the first reply's Gmail time, whether the agent sent it or the Operator replied from Gmail, so the app's polling delay is neither hidden nor added. It is wall-clock time, shown as "2 min", "1 h 05 min" or "3 d 4 h".
- **Costs** are the per-call costs stored when each call was made, never recomputed from current prices. Under one cent they keep two significant digits ("$0.00039"), so a cheap Run never reads as $0.0000. Hover any amount for its exact micro-dollars.
- **The spend cap in development.** `tickets:reset` also clears the spend `MODEL_SPEND_CAP_USD` counts, so in development the cap applies per reset; set a budget limit on the model provider's project as the backstop.

Known limits:

- A Run whose model call throws records no model calls, so app spend, and the spend the cap counts, is slightly low when that happens.
- If Gmail's time for an agent reply can't be read when it is sent, that Ticket shows as awaiting a first reply until the next Inbox poll stores Gmail's copy of the sent reply.

## Running the worker

The worker polls the Inbox, runs the agent, carries out approved plans and runs the sweep. With Docker Compose it starts with the rest of the stack (`docker compose up --build`) and reads the same `.env`.

To run it on your own machine instead, start Postgres and apply the migrations, then build the worker and start it with your `.env`:

```sh
docker compose up -d postgres
npm run db:migrate
npm run build:worker
node --env-file=.env dist/worker/main.js
```

Run `npm run dev:web` alongside it for the web app. The worker's health check listens on port 3001. With `OPENAI_API_KEY` set, every Run on new customer mail makes paid model calls.

Its settings, all optional and all listed in `.env.example`:

| Setting | Default | What it does |
| --- | --- | --- |
| `SWEEP_SECONDS` | 30 | How often the sweep runs; at least 5. Approved plans start on the next sweep, so use 5 in development. |
| `STORE_RETRY_DELAYS_SECONDS` | `60,300` | The waits before the second and third attempt of a Run that couldn't reach the store or whose agent call failed. |
| `CANCEL_POLL_MAX_SECONDS` | 120 | How long a started cancellation is polled before its outcome counts as unclear; at least 10. |
| `EXECUTION_TIMEOUT_SECONDS` | 300 | How long an Action may stay running before the sweep calls its outcome unclear. Must be above `CANCEL_POLL_MAX_SECONDS`, or the worker refuses to start. |
| `REPLY_DEFERRAL_HOURS` | 24 | How long an approved reply waits for a disconnected Inbox before it fails and the Ticket goes to the Operator. The web app reads it too, to show when the reply gives up. |
| `INBOX_ONLY_TO` | empty (off) | Only mail sent to this address (in To, Cc or Delivered-To) opens a Ticket; the rest is skipped. A customer's answer in a thread that is already a Ticket always gets in. With a dedicated support inbox, leave it empty. With a personal Gmail, set a `+alias` like `name+store@example.com` and give customers that address, so personal mail never becomes a Ticket. A Google Workspace custom-domain address works like a dedicated inbox. The worker refuses to start if it isn't one valid address. |

The sweep re-checks an unclear outcome it couldn't read (Shopify or Gmail down) at most once every 5 minutes. That interval is fixed, not a setting.

Ingestion also skips newsletters and mailing lists (any `List-Id` or `List-Unsubscribe` header) and senders such as `noreply@` or `do-not-reply@`, alongside spam, auto-replies, bulk mail and bounces. Email reaches the app through an Inbox adapter (Gmail, or the local test inbox), so another provider such as Outlook or IMAP would be one more adapter.

## Gmail setup

The app reads one store Inbox through the Gmail REST API. Setting it up needs no billing account.

1. Signed in as the store's Google account, set up a Google Cloud project in Personal mode. Personal mode isn't on the usual Google Auth Platform "Audience" screen, which offers only Internal and External; it has its own onboarding page, linked from Google's help article "Get started with the Google Auth Platform" under "Quick setup for personal use (Personal mode)". That page creates the project and its OAuth client in one step; choose Web application as the client type. Don't enable billing or take up the free trial.
2. Enable the Gmail API in that project by hand. Until you do, the first Gmail call fails with `SERVICE_DISABLED`.
3. Add the authorised redirect URI `<base URL>/oauth/gmail/callback`, for example `http://localhost:3000/oauth/gmail/callback`. It must match `GMAIL_REDIRECT_URI` exactly.
4. Put the client id and secret in `.env` as `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET`, set `INBOX_ADAPTER=gmail`, and generate the token key: `openssl rand -base64 32` into `INBOX_TOKEN_KEY`.
5. Sign in, open the Inbox settings page from the Inbox status at the foot of the sidebar, and click Connect Gmail. The consent screen asks only for `gmail.modify`. Only mail that arrives after you connect becomes Tickets.

Personal mode is limited to the account that created it and skips Google's app verification. The alternative is an External app left in Testing, which works but expires the consent and the refresh token after 7 days, so you reconnect every week. If Google later refuses the token, every page shows a Reconnect Gmail banner; reconnecting the same account picks up where syncing stopped.

## Dev tools

For development without a real Gmail Inbox, set `INBOX_ADAPTER=local` and `DEV_TOOLS=true` in `.env` and run the app on the host: `docker compose up -d postgres`, `npm run db:migrate`, then `npm run dev:web`. Customer emails then go to the local test Inbox at `LOCAL_INBOX_ADDRESS` (default `support@demo-store.test`), and replies are recorded in a table instead of being sent.

- The Simulate an email form at `/dev/simulate` creates a Ticket or a follow-up through the same ingestion code as Gmail.
- `npm run tickets:fixtures` loads a fixed set of demo Tickets with `@demo-store.test` addresses, even when `SEED_CUSTOMER_EMAIL_BASE` is set. Use the default for screenshots and recordings. `npm run tickets:fixtures -- --match-seeded-orders` gives the customers the seeded orders' Gmail aliases instead, so local agent runs can match real orders; use it only locally, never for anything public.
- `npm run tickets:reset` deletes every Ticket and Message, keeps the Gmail connection and moves the sync point to now, so old mail isn't read again.

All three refuse unless `DEV_TOOLS=true`, and refuse with `NODE_ENV=production` even then. The Simulate form and fixtures also need `INBOX_ADAPTER=local`.

Keep `DEV_TOOLS=true` for the host. Compose sets `DEV_TOOLS=false` in both containers whatever `.env` says, because their images run with `NODE_ENV=production` and would refuse to start with it on. To run a dev tool against the Compose stack on your own machine, pass the dev settings to that one command:

```sh
docker compose exec -e NODE_ENV=development -e DEV_TOOLS=true web npm run tickets:reset
docker compose exec -e NODE_ENV=development -e DEV_TOOLS=true -e INBOX_ADAPTER=local web npm run tickets:fixtures
```

Never run these on a production server: they fake or wipe Ticket data.

Live evals need `OPENAI_API_KEY` in `.env`: `npm run eval:full` runs every case and rewrites the report, `npm run eval -- --case <id>` runs one.

## Deploying

- Start web before the worker. Web applies the migrations as it starts; the worker reads the app's tables, so it must only start once web is healthy. Compose already waits for that.
- Set `GMAIL_REDIRECT_URI` to `https://<your domain>/oauth/gmail/callback` and add that exact URI to the OAuth client's authorised redirect URIs before you connect Gmail from the Inbox settings page.
- The app uses the Gmail REST API within Standard Tier quota.
- Leave `DEV_TOOLS` off. Compose already sets it to false in both containers.
- Behind a reverse proxy that appends `X-Forwarded-For`, set `TRUST_PROXY=true` so sign-in limits count against the real client IP. Leave it unset anywhere else.
- Passwords are reset from the CLI (`docker compose exec web npm run operator -- reset-password <email>`). There is no reset email.
