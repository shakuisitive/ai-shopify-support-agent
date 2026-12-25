// Applies the committed migrations in drizzle/ that the database hasn't seen yet. Needs only
// DATABASE_URL. Run by `npm run db:migrate` on a laptop and before the web server starts in its image.
//   npm run db:migrate
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { z } from "zod";
import { databaseUrlSetting, EnvError } from "../src/config/env";
import { parseSettings } from "../src/config/parse-settings";

// Resolved from this file: scripts/ sits beside drizzle/ here, and cli/ sits beside it in the web image.
const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));

let env;
try {
  env = parseSettings(z.object({ DATABASE_URL: databaseUrlSetting }), process.env);
} catch (error) {
  if (!(error instanceof EnvError)) throw error;
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: env.DATABASE_URL });
try {
  await migrate(drizzle(pool), { migrationsFolder });
  process.stdout.write("Migrations applied.\n");
} catch (error) {
  // The driver's message names the failure; the URL, which holds the password, is never printed.
  process.stderr.write(`Migrations failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
