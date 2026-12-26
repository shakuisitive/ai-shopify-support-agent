import { cache } from "react";
import { loadEnv } from "../../../src/config/env";
import { appDb } from "../../../src/db/app-db";
import { inboxStatus } from "../../../src/inbox/inbox-status";

/** The Inbox state, read once per render: the layout's banner and the page's sidebar share it. */
export const currentInboxStatus = cache(() => inboxStatus({ db: appDb(), settings: loadEnv() }));
