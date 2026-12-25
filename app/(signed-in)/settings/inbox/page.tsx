import { Button } from "@/components/ui/button";
import { loadEnv } from "../../../../src/config/env";
import { appDb } from "../../../../src/db/app-db";
import type { ConnectFailure } from "../../../../src/inbox/gmail-connect";
import { inboxStatus } from "../../../../src/inbox/inbox-status";
import { requireOperator } from "../../../../src/operators/require-operator";
import { INBOX_STATE_LOOK, InboxStateDot } from "../../_workspace/inbox-status-link";
import { Workspace } from "../../_workspace/workspace";
import { formatStoreTime } from "../../format-time";
import { connectGmailAction } from "./actions";

const FAILURE_TEXT: Record<ConnectFailure, string> = {
  cancelled: "Gmail wasn't connected. The consent screen was cancelled, so nothing changed.",
  invalid_state: "Gmail wasn't connected. That link was already used or started in another browser. Click the button to try again.",
  expired_state: "Gmail wasn't connected. The link was more than 10 minutes old. Click the button to try again.",
  different_account:
    "Gmail wasn't connected. That Google account isn't this store's Inbox. Choose the Inbox's account on Google's screen.",
  google_error: "Gmail wasn't connected. Google didn't finish the connection. Try again in a moment.",
};

function failureText(error: string | string[] | undefined): string | null {
  return typeof error === "string" && Object.hasOwn(FAILURE_TEXT, error) ? FAILURE_TEXT[error as ConnectFailure] : null;
}

/** The store Inbox: whether it's connected, to which address, since when, and when it last synced. */
export default async function InboxSettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { operator } = await requireOperator();
  const params = await searchParams;
  const status = await inboxStatus({ db: appDb(), settings: loadEnv() });
  const failure = failureText(params.error);
  const justConnected = params.connected === "1" && status.kind === "connected";

  return (
    <Workspace operatorName={operator.name} queue={null} now={new Date()}>
      <div className="mx-auto w-full max-w-xl p-6">
        <h1 className="text-lg font-semibold">Inbox</h1>
        <p className="mt-1 text-sm text-slate-500">Where customer emails come from, and where replies are sent from.</p>

        {failure ? (
          <p role="alert" className="mt-4 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
            {failure}
          </p>
        ) : null}
        {justConnected ? (
          <p role="status" className="mt-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            Gmail is connected. Only mail that arrives from now on becomes Tickets.
          </p>
        ) : null}

        <div className="mt-6 rounded-lg border border-slate-200 p-4">
          {status.kind === "local" ? (
            <>
              <p className="flex items-center gap-2 font-medium">
                <InboxStateDot status={status} />
                {INBOX_STATE_LOOK.local.word}
              </p>
              <p className="mt-1 text-sm text-slate-500">
                Mail comes from a table of fake emails for development. There is nothing to connect.
              </p>
            </>
          ) : (
            <>
              <p className="flex items-center gap-2 font-medium">
                <InboxStateDot status={status} />
                {INBOX_STATE_LOOK[status.kind].word}
              </p>
              <dl className="mt-3 grid grid-cols-[8rem_1fr] gap-y-1 text-sm">
                <dt className="text-slate-500">Address</dt>
                <dd>{status.address ?? "Not connected yet"}</dd>
                <dt className="text-slate-500">Connected</dt>
                <dd>{status.connectedAt ? formatStoreTime(status.connectedAt) : "Never"}</dd>
                <dt className="text-slate-500">Last sync</dt>
                <dd>{status.lastSyncedAt ? formatStoreTime(status.lastSyncedAt) : "Not yet"}</dd>
              </dl>
              {status.kind === "disconnected" ? (
                <form action={connectGmailAction} className="mt-4">
                  <Button type="submit">{status.address === null ? "Connect Gmail" : "Reconnect Gmail"}</Button>
                  <p className="mt-2 text-xs text-slate-500">
                    Google asks to let this app read, send and label mail in the Inbox, and nothing else.
                  </p>
                </form>
              ) : null}
            </>
          )}
        </div>
      </div>
    </Workspace>
  );
}
