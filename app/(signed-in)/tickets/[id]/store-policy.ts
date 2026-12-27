import { parsePolicy, type StorePolicy } from "../../../../src/store/policy/loader";
// Imported as its text (next.config.ts), so the policy is bundled into the server code. Reading the
// file by URL, as the worker does, turns it into a static web asset in the standalone build.
import markdown from "../../../../src/store/policy/store-policy.md";

let cached: StorePolicy | undefined;

/** The Store policy for the web app, parsed on first use from the text bundled with it. */
export function webStorePolicy(): StorePolicy {
  cached ??= parsePolicy(markdown);
  return cached;
}
