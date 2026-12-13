import { loadEnv } from "../../../src/config/env";
import { databaseReachable } from "../../../src/db/health";

export const dynamic = "force-dynamic";

export async function GET() {
  const env = loadEnv();
  const ok = await databaseReachable(env.DATABASE_URL);
  return Response.json({ ok }, { status: ok ? 200 : 503 });
}
