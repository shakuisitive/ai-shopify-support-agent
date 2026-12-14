import { describe, expect, it } from "vitest";
import { listRules, policyConfig, policyConfigSchema } from "./config";
import { getStorePolicy } from "./index";

const storePolicy = getStorePolicy();

describe("store policy", () => {
  it("covers returns, refunds, shipping, cancellation and address changes", () => {
    const ids = storePolicy.index.map((s) => s.id);
    for (const id of ["returns", "refunds", "shipping", "cancellation", "address-changes"]) {
      expect(ids).toContain(id);
    }
  });
});

describe("policy config agrees with the Store policy", () => {
  it.each(listRules(policyConfig))("$rule is stated in section $section", ({ rule, section, phrase }) => {
    const text = storePolicy.getSection(section)?.text;
    expect(text, `rule ${rule}: section "${section}" exists`).toBeDefined();
    expect(text, `rule ${rule}: section "${section}" must contain "${phrase}"`).toContain(phrase);
  });

  it("holds only the customer-facing rules", () => {
    expect(policyConfig.refundWindowDays.value).toBe(30);
    expect(policyConfig.addressChange.sameCountryOnly.value).toBe(true);
    expect(policyConfig.addressChange.onlyBeforeFulfillment.value).toBe(true);
    expect(policyConfig.cancel.onlyBeforeFulfillment.value).toBe(true);
  });

  it("rejects an invalid config", () => {
    expect(() => policyConfigSchema.parse({ refundWindowDays: { value: -1, section: "refunds" } })).toThrow();
  });
});
