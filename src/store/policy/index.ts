import { readFileSync } from "node:fs";
import { parsePolicy, type StorePolicy } from "./loader";

export type { PolicySection, StorePolicy } from "./loader";
export { policyConfig, policyConfigSchema, type PolicyConfig } from "./config";

let cached: StorePolicy | undefined;

/**
 * The demo store's Store policy, parsed and validated on first use and then
 * kept. The markdown sits next to this module; the worker build copies it next
 * to the bundle (see `build:worker`). The web app bundles the text instead (`webStorePolicy`).
 */
export function getStorePolicy(): StorePolicy {
  cached ??= parsePolicy(readFileSync(new URL("./store-policy.md", import.meta.url), "utf8"));
  return cached;
}
