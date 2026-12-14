# Support inbox agent

An AI agent that answers order-support email for a Shopify store. It looks up the order, drafts the reply, and sends refunds, cancellations and address changes to a person for approval before anything changes in the store.

**Status: in progress.** The Shopify store layer is built and tested. The inbox, the agent, evals and the approval UI come next.

## Setup

Prerequisites: Node 26 (see `.nvmrc`), Docker with Compose.

```sh
cp .env.example .env   # fill in the Shopify values
docker compose up --build
```

Web is on http://localhost:3000 (`/api/health`), worker health on port 3001 inside the compose network.

Checks: `npm run typecheck`, `npm run lint`, `npm test`. Migrations: `npm run db:migrate`.
