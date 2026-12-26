import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { loadEnv } from "../../../../src/config/env";
import { appDb } from "../../../../src/db/app-db";
import { appGmailConnection } from "../../../../src/inbox/app-gmail-connection";
import { finishGmailConnect } from "../../../../src/inbox/gmail-connect";
import { requireOperator } from "../../../../src/operators/require-operator";

export const dynamic = "force-dynamic";

/**
 * Where Google sends the Operator back after the consent screen. Checks and consumes the state,
 * stores the connection, and returns to the Inbox settings page with the outcome. The query
 * holds a one-time code, so nothing from it is logged.
 */
export async function GET(request: NextRequest) {
  const { operator, signInSessionId } = await requireOperator({ onSignedOut: "unauthorized" });
  const connection = appGmailConnection(loadEnv());
  if (!connection) redirect("/settings/inbox");
  const params = request.nextUrl.searchParams;
  const result = await finishGmailConnect({
    db: appDb(),
    query: { code: params.get("code"), state: params.get("state"), error: params.get("error") },
    signInSessionId,
    operatorId: operator.id,
    now: new Date(),
    oauthClient: connection.oauthClient,
    tokenKey: connection.tokenKey,
  });
  redirect(result.ok ? "/settings/inbox?connected=1" : `/settings/inbox?error=${result.reason}`);
}
