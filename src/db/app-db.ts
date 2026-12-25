import { loadEnv } from "../config/env";
import { connectDb, type Db } from "./db";

// One pool per server process. Kept on globalThis so dev reloads don't open a new pool each time.
const holder = globalThis as typeof globalThis & { appDb?: Db };

/** The web app's database handle, opened on first use. */
export function appDb(): Db {
  holder.appDb ??= connectDb(loadEnv().DATABASE_URL).db;
  return holder.appDb;
}
