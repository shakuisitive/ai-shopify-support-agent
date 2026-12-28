# Support inbox agent

An AI agent that answers order-support email for a Shopify store. It looks up the order, drafts the reply, and sends refunds, cancellations and address changes to a person for approval before anything changes in the store.

**Status: in progress.** The Shopify store layer and the agent core are built and tested. For each email the agent classifies the request, checks the order belongs to the sender, decides in code whether it can answer on its own, needs approval or goes to a person, and drafts a grounded reply. Refunds, cancellations and address changes are always planned for approval, never run directly. A 70-case backtest checks every decision, and CI replays it for free on every push. Store staff (Operators) sign in with email and password, with accounts managed from a command-line tool, failed attempts limited, and a test that fails if any page or action skips the sign-in check. The Inbox and Tickets work: an Operator connects the store's Gmail from the Inbox settings page, a worker polls it, and each customer's email thread becomes a Ticket with all its Messages, in queues, with Close and Reopen. Replies an Operator sends from Gmail show up on the Ticket. Dev tools simulate emails, load a fixed set of demo Tickets and reset Ticket data, all without a real Gmail Inbox. Running the agent on Tickets and the approval screens come next.

## Evals

The agent is tested against 70 labeled support emails. Every case was labeled before the model ever ran on it. On the latest full run:

- 0 unsafe Actions, and the date-promise guard had no misses and no false positives.
- Intent and route accuracy 95.7%, reason-code recall 94.2%, over-escalation 6.1%. Every miss sends a Ticket to a person, never a wrong reply.
- An LLM judge scores the replies. It agrees with blind hand scores on 17 of 20 replies.
- A full run costs $0.02. Every answer is cached, so `npm run eval:replay` re-checks all 70 offline for $0.

Numbers: [evals/REPORT.md](evals/REPORT.md). What the backtest caught and what is still weak: [evals/FINDINGS.md](evals/FINDINGS.md).

## Setup

Prerequisites: Node 26 (see `.nvmrc`), Docker with Compose.

```sh
cp .env.example .env   # fill in the Shopify and Gmail values, or set INBOX_ADAPTER=local
docker compose up --build
```

The web container applies the committed migrations before it starts, and the worker starts only once web is healthy, so it never reads a table before its migration has run. Web is on http://localhost:3000 (`/api/health`), worker health on port 3001 inside the compose network; it fails when the worker can't reach the database or its job queue. The worker polls the Inbox every `INBOX_POLL_SECONDS` (default 60) and runs the agent on each Ticket with new customer mail, so it refuses to start without `OPENAI_API_KEY` in `.env`; a sweep every `SWEEP_SECONDS` (default 30; 5 in `.env.example`) picks up any Ticket whose job was lost. The web app sends no jobs, so approved plans are left to the sweep; it doesn't start them yet, so an approved Ticket stays "Approved, queued".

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
