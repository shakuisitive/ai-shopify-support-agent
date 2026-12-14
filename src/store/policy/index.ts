import { readFileSync } from "node:fs";
import { parsePolicy } from "./loader";

export type { PolicySection, StorePolicy } from "./loader";
export { policyConfig, policyConfigSchema, type PolicyConfig } from "./config";

/** The demo store's Store policy, parsed and validated once at load. */
export const storePolicy = parsePolicy(readFileSync(new URL("./store-policy.md", import.meta.url), "utf8"));
