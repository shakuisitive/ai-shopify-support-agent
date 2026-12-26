"use server";

import { redirect } from "next/navigation";
import { loadEnv } from "../../../../src/config/env";
import { appDb } from "../../../../src/db/app-db";
import { appGmailConnection } from "../../../../src/inbox/app-gmail-connection";
import { startGmailConnect } from "../../../../src/inbox/gmail-connect";
import { requireOperator } from "../../../../src/operators/require-operator";

/** Sends the Operator to Google's consent screen, with a single-use state bound to this sign-in session. */
export async function connectGmailAction(): Promise<void> {
  const { signInSessionId } = await requireOperator({ onSignedOut: "unauthorized" });
  const connection = appGmailConnection(loadEnv());
  if (!connection) redirect("/settings/inbox");
  const url = await startGmailConnect({
    db: appDb(),
    signInSessionId,
    now: new Date(),
    oauthClient: connection.oauthClient,
  });
  redirect(url);
}
