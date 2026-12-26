# Support inbox agent

An AI agent that answers order-support email for a Shopify store. It looks up the order, drafts the reply, and sends refunds, cancellations and address changes to a person for approval before anything changes in the store.

**Status: in progress.** The Shopify store layer and the agent core are built and tested. For each email the agent classifies the request, checks the order belongs to the sender, decides in code whether it can answer on its own, needs approval or goes to a person, and drafts a grounded reply. Refunds, cancellations and address changes are always planned for approval, never run directly. A 70-case backtest checks every decision, and CI replays it for free on every push. Store staff (Operators) sign in with email and password, with accounts managed from a command-line tool, failed attempts limited, and a test that fails if any page or action skips the sign-in check. The inbox and the approval UI come next.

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

The web container applies the committed migrations before it starts, and the worker starts only once web is healthy, so it never reads a table before its migration has run. Web is on http://localhost:3000 (`/api/health`), worker health on port 3001 inside the compose network; it fails when the worker can't reach the database or its job queue. The worker polls the Inbox every `INBOX_POLL_SECONDS` (default 60).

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

Live evals need `OPENAI_API_KEY` in `.env`: `npm run eval:full` runs every case and rewrites the report, `npm run eval -- --case <id>` runs one.

## Deploying

- Start web before the worker. Web applies the migrations as it starts; the worker reads the app's tables, so it must only start once web is healthy. Compose already waits for that.

- Behind a reverse proxy that appends `X-Forwarded-For`, set `TRUST_PROXY=true` so sign-in limits count against the real client IP. Leave it unset anywhere else.
- Passwords are reset from the CLI (`docker compose exec web npm run operator -- reset-password <email>`). There is no reset email.
