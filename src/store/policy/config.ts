import { z } from "zod";

/** A numeric rule plus the Policy section that states it to customers. */
const sectionNumber = z.object({
  value: z.number().int().positive(),
  section: z.string().min(1),
});

export const policyConfigSchema = z.object({
  /** Days from delivery during which a refund can be requested. */
  refundWindowDays: sectionNumber,
  addressChange: z.object({
    sameCountryOnly: z.boolean(),
    onlyBeforeFulfillment: z.boolean(),
  }),
  cancel: z.object({
    onlyBeforeFulfillment: z.boolean(),
  }),
});

export type PolicyConfig = z.infer<typeof policyConfigSchema>;

/** The customer-facing form of the refund window, as it must appear in the policy text. */
export const refundWindowText = (days: number) => `${days} days`;

export const policyConfig: PolicyConfig = policyConfigSchema.parse({
  refundWindowDays: { value: 30, section: "refunds" },
  addressChange: { sameCountryOnly: true, onlyBeforeFulfillment: true },
  cancel: { onlyBeforeFulfillment: true },
});
