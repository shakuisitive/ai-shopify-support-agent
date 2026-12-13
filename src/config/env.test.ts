import { describe, expect, it } from "vitest";
import { EnvError, loadEnv } from "./env";

const valid = {
  DATABASE_URL: "postgres://user:pw-secret-1@localhost:5432/app",
  SHOPIFY_STORE_DOMAIN: "example-store.myshopify.com",
  SHOPIFY_CLIENT_ID: "client-id-value",
  SHOPIFY_CLIENT_SECRET: "client-secret-value",
};

function errorFor(env: Record<string, string | undefined>): EnvError {
  try {
    loadEnv(env);
  } catch (e) {
    return e as EnvError;
  }
  throw new Error("expected loadEnv to throw");
}

describe("loadEnv", () => {
  it("applies defaults", () => {
    const env = loadEnv(valid);
    expect(env.SHOPIFY_API_VERSION).toBe("2026-10");
    expect(env.STORE_TIMEZONE).toBe("America/New_York");
    expect(env.SEED_ALLOWED_STORE).toBeUndefined();
  });

  it("keeps explicit values", () => {
    const env = loadEnv({
      ...valid,
      SHOPIFY_API_VERSION: "2027-01",
      STORE_TIMEZONE: "Europe/Paris",
      SEED_ALLOWED_STORE: "example-store.myshopify.com",
    });
    expect(env.SHOPIFY_API_VERSION).toBe("2027-01");
    expect(env.STORE_TIMEZONE).toBe("Europe/Paris");
    expect(env.SEED_ALLOWED_STORE).toBe("example-store.myshopify.com");
  });

  it("names a missing variable", () => {
    const { SHOPIFY_CLIENT_ID: _omit, ...rest } = valid;
    const err = errorFor(rest);
    expect(err).toBeInstanceOf(EnvError);
    expect(err.message).toContain("SHOPIFY_CLIENT_ID");
  });

  it("treats an empty string as missing", () => {
    expect(errorFor({ ...valid, SHOPIFY_CLIENT_SECRET: "" }).message).toContain(
      "SHOPIFY_CLIENT_SECRET",
    );
  });

  it("names an invalid variable", () => {
    expect(errorFor({ ...valid, DATABASE_URL: "not a url" }).message).toContain(
      "DATABASE_URL",
    );
    expect(errorFor({ ...valid, STORE_TIMEZONE: "Mars/Base" }).message).toContain(
      "STORE_TIMEZONE",
    );
  });

  it("never includes a value in the error message", () => {
    const bad = {
      ...valid,
      DATABASE_URL: "bad-value-with-secret-xyz",
      SHOPIFY_STORE_DOMAIN: "https://leaky.example.com/secret-path",
      SHOPIFY_API_VERSION: "leaky-version",
    };
    const err = errorFor(bad);
    for (const v of [
      "bad-value-with-secret-xyz",
      "leaky.example.com",
      "secret-path",
      "leaky-version",
      valid.SHOPIFY_CLIENT_SECRET,
      valid.SHOPIFY_CLIENT_ID,
    ]) {
      expect(err.message).not.toContain(v);
    }
    expect(err.message).toContain("DATABASE_URL");
    expect(err.message).toContain("SHOPIFY_STORE_DOMAIN");
    expect(err.message).toContain("SHOPIFY_API_VERSION");
  });
});
