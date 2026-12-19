import { describe, expect, it } from "vitest";
import { evalEmailForTag, evalEmailOf, sharedOrderSchema, sharedOrders } from "./orders";

const fields = {
  id: "gid://shopify/Order/9001",
  name: "#9001",
  customerFirstName: "Alice",
  processedDaysAgo: 3,
  currency: "USD",
  lineItems: [{ id: "gid://shopify/LineItem/9001", title: "Canvas Tote", quantity: 1 }],
  total: "24.0",
  totalRefunded: "0.0",
};

describe("shared order shape", () => {
  it("accepts a demo customer's order named by email tag", () => {
    expect(sharedOrderSchema.parse({ ...fields, emailTag: "alice" })).toMatchObject({ emailTag: "alice" });
  });

  it("accepts a test-only order with an email", () => {
    expect(sharedOrderSchema.parse({ ...fields, email: "dana.example@example.com" })).toMatchObject({
      email: "dana.example@example.com",
    });
  });

  it("rejects an order with neither an email tag nor an email", () => {
    expect(sharedOrderSchema.safeParse(fields).success).toBe(false);
  });

  it("rejects an order with both an email tag and an email", () => {
    expect(sharedOrderSchema.safeParse({ ...fields, emailTag: "alice", email: "alice@example.com" }).success).toBe(false);
  });

  it("rejects a tag that cannot sit inside an email address", () => {
    expect(sharedOrderSchema.safeParse({ ...fields, emailTag: "alice@home" }).success).toBe(false);
  });

  it("parses the committed definition", () => {
    expect(() => sharedOrderSchema.array().parse(sharedOrders)).not.toThrow();
  });
});

describe("eval stand-in address", () => {
  it("turns a tag into a plus address on the reserved test domain", () => {
    expect(evalEmailForTag("alice")).toBe("shopper+alice@example.test");
  });

  it("resolves a tagged order through the tag and keeps a test-only order's email", () => {
    expect(evalEmailOf({ ...fields, emailTag: "bob" })).toBe("shopper+bob@example.test");
    expect(evalEmailOf({ ...fields, email: "dana.example@example.com" })).toBe("dana.example@example.com");
  });
});
