import { createServer } from "node:http";
import { loadEnv } from "../config/env.js";
import { databaseReachable } from "../db/health.js";
import { getStorePolicy } from "../store/policy/index.js";

const env = loadEnv();

// Parse the Store policy now so a missing or invalid file stops the worker at
// startup, before it reports healthy, not on the first Draft.
getStorePolicy();

const port = Number(process.env.WORKER_HEALTH_PORT ?? 3001);

const server = createServer((req, res) => {
  if (req.url !== "/health") {
    res.writeHead(404).end();
    return;
  }
  databaseReachable(env.DATABASE_URL).then((ok) => {
    res
      .writeHead(ok ? 200 : 503, { "content-type": "application/json" })
      .end(JSON.stringify({ ok }));
  });
});

server.listen(port, () => console.log(`worker health on :${port}`));

function shutdown() {
  server.close(() => process.exit(0));
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
