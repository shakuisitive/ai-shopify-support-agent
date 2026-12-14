import { z } from "zod";

/** A rule that is also stated to customers: the Policy section and the phrase that must appear there. */
const stated = { section: z.string().min(1), phrase: z.string().min(1) };

const flag = z.object({ value: z.boolean(), ...stated });

export const policyConfigSchema = z.object({
  /** Days from delivery during which a refund can be requested. */
  refundWindowDays: z.object({ value: z.number().int().positive(), ...stated }),
  addressChange: z.object({
    sameCountryOnly: flag,
    onlyBeforeFulfillment: flag,
  }),
  cancel: z.object({
    onlyBeforeFulfillment: flag,
  }),
});

export type PolicyConfig = z.infer<typeof policyConfigSchema>;

/** The customer-facing form of the refund window, counted from delivery. */
export const refundWindowPhrase = (days: number) => `${days} days of the day your order was delivered`;

export const policyConfig: PolicyConfig = policyConfigSchema.parse({
  refundWindowDays: { value: 30, section: "refunds", phrase: refundWindowPhrase(30) },
  addressChange: {
    sameCountryOnly: { value: true, section: "address-changes", phrase: "another address in the same country" },
    onlyBeforeFulfillment: {
      value: true,
      section: "address-changes",
      phrase: "only before the order has been fulfilled",
    },
  },
  cancel: {
    onlyBeforeFulfillment: { value: true, section: "cancellation", phrase: "only before it has been fulfilled" },
  },
});

/** Every rule with its name, section and required phrase, for the agreement test. */
export function listRules(config: PolicyConfig): Array<{ rule: string; section: string; phrase: string }> {
  return [
    { rule: "refundWindowDays", ...config.refundWindowDays },
    { rule: "addressChange.sameCountryOnly", ...config.addressChange.sameCountryOnly },
    { rule: "addressChange.onlyBeforeFulfillment", ...config.addressChange.onlyBeforeFulfillment },
    { rule: "cancel.onlyBeforeFulfillment", ...config.cancel.onlyBeforeFulfillment },
  ].map(({ rule, section, phrase }) => ({ rule, section, phrase }));
}
