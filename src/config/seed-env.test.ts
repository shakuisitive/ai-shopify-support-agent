import { describe, expect, it } from "vitest";
import { EnvError } from "./env";
import { loadSeedEnv } from "./seed-env";

const shopify = {
  SHOPIFY_STORE_DOMAIN: "example-store.myshopify.com",
  SHOPIFY_CLIENT_ID: "client-id-value",
  SHOPIFY_CLIENT_SECRET: "client-secret-value",
};

function errorFor(env: Record<string, string | undefined>): EnvError {
  try {
    loadSeedEnv(env);
  } catch (e) {
    return e as EnvError;
  }
  throw new Error("expected loadSeedEnv to throw");
}

describe("loadSeedEnv", () => {
  it("loads with only the Shopify settings, and no DATABASE_URL", () => {
    expect(loadSeedEnv(shopify)).toEqual({
      ...shopify,
      SHOPIFY_API_VERSION: "2026-10",
      STORE_TIMEZONE: "America/New_York",
    });
  });

  it("ignores app-only settings", () => {
    expect(loadSeedEnv({ ...shopify, DATABASE_URL: "not a url", OPENAI_API_KEY: "sk-x" })).not.toHaveProperty(
      "DATABASE_URL",
    );
  });

  it("keeps the seed guard and customer email base", () => {
    const env = loadSeedEnv({
      ...shopify,
      SEED_ALLOWED_STORE: "example-store.myshopify.com",
      SEED_CUSTOMER_EMAIL_BASE: "demo.shopper",
    });
    expect(env.SEED_ALLOWED_STORE).toBe("example-store.myshopify.com");
    expect(env.SEED_CUSTOMER_EMAIL_BASE).toBe("demo.shopper");
  });

  it("treats empty seed settings as unset", () => {
    const env = loadSeedEnv({ ...shopify, SEED_ALLOWED_STORE: "", SEED_CUSTOMER_EMAIL_BASE: "" });
    expect(env.SEED_ALLOWED_STORE).toBeUndefined();
    expect(env.SEED_CUSTOMER_EMAIL_BASE).toBeUndefined();
  });

  it("names a missing Shopify setting", () => {
    const { SHOPIFY_CLIENT_SECRET: _omit, ...rest } = shopify;
    expect(errorFor(rest).message).toContain("SHOPIFY_CLIENT_SECRET");
  });

  it("rejects an email base that is a whole address or already has a tag, without echoing it", () => {
    for (const bad of ["demo.shopper@gmail.com", "demo.shopper+x", "has space"]) {
      const err = errorFor({ ...shopify, SEED_CUSTOMER_EMAIL_BASE: bad });
      expect(err).toBeInstanceOf(EnvError);
      expect(err.message).toContain("SEED_CUSTOMER_EMAIL_BASE");
      expect(err.message).not.toContain(bad);
    }
  });
});
