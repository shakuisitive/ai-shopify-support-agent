# Support inbox agent

## Setup

Prerequisites: Node 26 (see `.nvmrc`), Docker with Compose.

```sh
cp .env.example .env   # fill in the Shopify values
docker compose up --build
```

Web is on http://localhost:3000 (`/api/health`), worker health on port 3001 inside the compose network.

Checks: `npm run typecheck`, `npm run lint`, `npm test`. Migrations: `npm run db:migrate`.
