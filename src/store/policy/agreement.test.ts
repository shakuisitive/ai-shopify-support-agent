import { describe, expect, it } from "vitest";
import { policyConfig, policyConfigSchema, refundWindowText } from "./config";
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
  it("states the refund window in its section in customer-facing form", () => {
    const { section } = policyConfig.refundWindowDays;
    const text = storePolicy.getSection(section)?.text;
    expect(text, `section ${section} exists`).toBeDefined();
    expect(text).toContain(refundWindowText(policyConfig.refundWindowDays.value));
  });

  it("holds only the customer-facing rules", () => {
    expect(policyConfig.refundWindowDays.value).toBe(30);
    expect(policyConfig.addressChange).toEqual({ sameCountryOnly: true, onlyBeforeFulfillment: true });
    expect(policyConfig.cancel).toEqual({ onlyBeforeFulfillment: true });
  });

  it("rejects an invalid config", () => {
    expect(() => policyConfigSchema.parse({ refundWindowDays: { value: -1, section: "returns" } })).toThrow();
  });
});
