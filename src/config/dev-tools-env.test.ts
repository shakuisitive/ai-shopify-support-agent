import { describe, expect, it } from "vitest";
import { loadDevToolsEnv } from "./dev-tools-env";
import { EnvError } from "./env";

const db = { DATABASE_URL: "postgres://app:app@localhost:5432/app" };

function errorFor(source: Record<string, string | undefined>): EnvError {
  try {
    loadDevToolsEnv(source);
  } catch (e) {
    if (e instanceof EnvError) return e;
    throw e;
  }
  throw new Error("expected an EnvError");
}

describe("loadDevToolsEnv", () => {
  it("loads with only DATABASE_URL, dev tools off and the Gmail adapter", () => {
    expect(loadDevToolsEnv(db)).toEqual({
      ...db,
      DEV_TOOLS: false,
      INBOX_ADAPTER: "gmail",
      LOCAL_INBOX_ADDRESS: "support@demo-store.test",
      INBOX_BODY_MAX_CHARS: 8000,
    });
  });

  it("reads the dev settings and the seed customer base, ignoring Shopify and every other setting", () => {
    expect(
      loadDevToolsEnv({
        ...db,
        NODE_ENV: "development",
        DEV_TOOLS: "true",
        INBOX_ADAPTER: "local",
        INBOX_BODY_MAX_CHARS: "500",
        SEED_CUSTOMER_EMAIL_BASE: "fake.base",
        SHOPIFY_STORE_DOMAIN: "not a store",
        OPENAI_API_KEY: "sk-x",
      }),
    ).toEqual({
      ...db,
      NODE_ENV: "development",
      DEV_TOOLS: true,
      INBOX_ADAPTER: "local",
      LOCAL_INBOX_ADDRESS: "support@demo-store.test",
      INBOX_BODY_MAX_CHARS: 500,
      SEED_CUSTOMER_EMAIL_BASE: "fake.base",
    });
  });

  it("refuses dev tools in production, naming DEV_TOOLS and never its value", () => {
    const err = errorFor({ ...db, DEV_TOOLS: "true", NODE_ENV: "production" });
    expect(err.variables).toEqual(["DEV_TOOLS"]);
  });

  it("names DATABASE_URL, never its value, when it is missing", () => {
    const err = errorFor({ DATABASE_URL: "secret-looking value" });
    expect(err.variables).toEqual(["DATABASE_URL"]);
    expect(err.message).not.toContain("secret-looking");
  });
});
