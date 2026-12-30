import type { OnActivity } from "../ingest";

/** An `onActivity` hook that does nothing, for Inbox tests with no Actions to withdraw. */
export const ignoreActivity: OnActivity = async () => {};
