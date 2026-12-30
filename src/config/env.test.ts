import { describe, expect, it } from "vitest";
import { EnvError, loadEnv, saasFeeMicros, spendCapMicros } from "./env";

const valid = {
  DATABASE_URL: "postgres://user:pw-secret-1@localhost:5432/app",
  SHOPIFY_STORE_DOMAIN: "example-store.myshopify.com",
  SHOPIFY_CLIENT_ID: "client-id-value",
  SHOPIFY_CLIENT_SECRET: "client-secret-value",
  GMAIL_CLIENT_ID: "fake-gmail-client-id.apps.example.test",
  GMAIL_CLIENT_SECRET: "fake-gmail-client-secret",
  GMAIL_REDIRECT_URI: "http://localhost:3000/oauth/gmail/callback",
  // 32 bytes of 0x01, base64.
  INBOX_TOKEN_KEY: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
};

const GMAIL_SETTINGS = ["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REDIRECT_URI", "INBOX_TOKEN_KEY"] as const;

function without(names: readonly string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(valid).filter(([k]) => !names.includes(k)));
}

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
  });

  it("keeps explicit values", () => {
    const env = loadEnv({
      ...valid,
      SHOPIFY_API_VERSION: "2027-01",
      STORE_TIMEZONE: "Europe/Paris",
    });
    expect(env.SHOPIFY_API_VERSION).toBe("2027-01");
    expect(env.STORE_TIMEZONE).toBe("Europe/Paris");
  });

  it("ignores seed-only settings", () => {
    const env = loadEnv({
      ...valid,
      SEED_ALLOWED_STORE: "example-store.myshopify.com",
      SEED_CUSTOMER_EMAIL_BASE: "demo.shopper",
    });
    expect(env).not.toHaveProperty("SEED_ALLOWED_STORE");
    expect(env).not.toHaveProperty("SEED_CUSTOMER_EMAIL_BASE");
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

describe("loadEnv sign-in session lifetimes", () => {
  it("defaults to 7 days in total and 24 hours idle", () => {
    const env = loadEnv(valid);
    expect(env.OPERATOR_SESSION_ABSOLUTE_HOURS).toBe(168);
    expect(env.OPERATOR_SESSION_IDLE_HOURS).toBe(24);
  });

  it("keeps explicit values", () => {
    const env = loadEnv({ ...valid, OPERATOR_SESSION_ABSOLUTE_HOURS: "48", OPERATOR_SESSION_IDLE_HOURS: "8" });
    expect(env.OPERATOR_SESSION_ABSOLUTE_HOURS).toBe(48);
    expect(env.OPERATOR_SESSION_IDLE_HOURS).toBe(8);
  });

  it("allows idle equal to the absolute lifetime", () => {
    expect(loadEnv({ ...valid, OPERATOR_SESSION_ABSOLUTE_HOURS: "12", OPERATOR_SESSION_IDLE_HOURS: "12" })
      .OPERATOR_SESSION_IDLE_HOURS).toBe(12);
  });

  it.each([
    ["OPERATOR_SESSION_ABSOLUTE_HOURS", "0"],
    ["OPERATOR_SESSION_ABSOLUTE_HOURS", "-5"],
    ["OPERATOR_SESSION_ABSOLUTE_HOURS", "1.5"],
    ["OPERATOR_SESSION_ABSOLUTE_HOURS", "secret-looking-hours"],
    ["OPERATOR_SESSION_IDLE_HOURS", "0"],
    ["OPERATOR_SESSION_IDLE_HOURS", "secret-looking-hours"],
  ])("names %s, never its value, when it is %j", (name, value) => {
    const err = errorFor({ ...valid, [name]: value });
    expect(err).toBeInstanceOf(EnvError);
    expect(err.variables).toEqual([name]);
    expect(err.message).not.toContain(value);
  });

  it("names the idle setting when it is longer than the absolute lifetime", () => {
    const err = errorFor({ ...valid, OPERATOR_SESSION_ABSOLUTE_HOURS: "12", OPERATOR_SESSION_IDLE_HOURS: "13" });
    expect(err.variables).toEqual(["OPERATOR_SESSION_IDLE_HOURS"]);
    expect(errorFor({ ...valid, OPERATOR_SESSION_ABSOLUTE_HOURS: "12" }).variables).toEqual([
      "OPERATOR_SESSION_IDLE_HOURS",
    ]);
  });
});

describe("loadEnv TRUST_PROXY", () => {
  it("defaults to not trusting X-Forwarded-For", () => {
    expect(loadEnv(valid).TRUST_PROXY).toBe(false);
  });

  it.each([
    ["true", true],
    ["false", false],
  ])("reads %j as %s", (value, expected) => {
    expect(loadEnv({ ...valid, TRUST_PROXY: value }).TRUST_PROXY).toBe(expected);
  });

  it("names TRUST_PROXY, never its value, when it isn't true or false", () => {
    const err = errorFor({ ...valid, TRUST_PROXY: "secret-looking-yes" });
    expect(err.variables).toEqual(["TRUST_PROXY"]);
    expect(err.message).not.toContain("secret-looking-yes");
  });
});

describe("loadEnv Inbox and dev tools settings", () => {
  it("defaults to the Gmail adapter, dev tools off and the fake local Inbox address", () => {
    const env = loadEnv(valid);
    expect(env.INBOX_ADAPTER).toBe("gmail");
    expect(env.DEV_TOOLS).toBe(false);
    expect(env.LOCAL_INBOX_ADDRESS).toBe("support@demo-store.test");
    expect(env.INBOX_BODY_MAX_CHARS).toBe(8000);
    expect(env.INBOX_RESYNC_MAX_PAGES).toBe(5);
    expect(env.INBOX_POLL_SECONDS).toBe(60);
  });

  it("keeps explicit values, with the local address trimmed and lowercased", () => {
    const env = loadEnv({
      ...valid,
      INBOX_ADAPTER: "local",
      DEV_TOOLS: "true",
      LOCAL_INBOX_ADDRESS: " Help@Demo-Store.test ",
      INBOX_BODY_MAX_CHARS: "12000",
      INBOX_RESYNC_MAX_PAGES: "10",
      INBOX_POLL_SECONDS: "5",
    });
    expect(env.INBOX_ADAPTER).toBe("local");
    expect(env.DEV_TOOLS).toBe(true);
    expect(env.LOCAL_INBOX_ADDRESS).toBe("help@demo-store.test");
    expect(env.INBOX_BODY_MAX_CHARS).toBe(12000);
    expect(env.INBOX_RESYNC_MAX_PAGES).toBe(10);
    expect(env.INBOX_POLL_SECONDS).toBe(5);
  });

  it.each([
    ["INBOX_ADAPTER", "secret-looking-adapter"],
    ["DEV_TOOLS", "secret-looking-yes"],
    ["LOCAL_INBOX_ADDRESS", "secret-looking-not-an-address"],
    ["INBOX_BODY_MAX_CHARS", "secret-looking-lots"],
    ["INBOX_BODY_MAX_CHARS", "0"],
    ["INBOX_BODY_MAX_CHARS", "2.5"],
    ["INBOX_RESYNC_MAX_PAGES", "secret-looking-many"],
    ["INBOX_RESYNC_MAX_PAGES", "0"],
    ["INBOX_RESYNC_MAX_PAGES", "1.5"],
    ["INBOX_POLL_SECONDS", "secret-looking-often"],
    ["INBOX_POLL_SECONDS", "4"],
    ["INBOX_POLL_SECONDS", "12.5"],
    ["REPLY_DEFERRAL_HOURS", "secret-looking-long"],
    ["REPLY_DEFERRAL_HOURS", "0"],
    ["REPLY_DEFERRAL_HOURS", "1.5"],
  ])("names %s, never its value, when it is %j", (name, value) => {
    const err = errorFor({ ...valid, [name]: value });
    expect(err.variables).toEqual([name]);
    expect(err.message).not.toContain(value);
  });

  it("lets a reply wait 24 hours for a disconnected Inbox by default, or the set number", () => {
    expect(loadEnv(valid).REPLY_DEFERRAL_HOURS).toBe(24);
    expect(loadEnv({ ...valid, REPLY_DEFERRAL_HOURS: "48" }).REPLY_DEFERRAL_HOURS).toBe(48);
  });

  it("allows dev tools outside production", () => {
    expect(loadEnv({ ...valid, DEV_TOOLS: "true", NODE_ENV: "development" }).DEV_TOOLS).toBe(true);
    expect(loadEnv({ ...valid, DEV_TOOLS: "true", NODE_ENV: "test" }).DEV_TOOLS).toBe(true);
  });

  it("refuses dev tools in production, naming DEV_TOOLS and never its value", () => {
    const err = errorFor({ ...valid, DEV_TOOLS: "true", NODE_ENV: "production" });
    expect(err).toBeInstanceOf(EnvError);
    expect(err.variables).toEqual(["DEV_TOOLS"]);
    expect(err.message).not.toContain("true");
    expect(loadEnv({ ...valid, DEV_TOOLS: "false", NODE_ENV: "production" }).DEV_TOOLS).toBe(false);
  });
});

describe("loadEnv Gmail connection settings", () => {
  it("keeps the client values, the redirect URI and the 32-byte token key for the Gmail adapter", () => {
    const env = loadEnv(valid);
    expect(env.GMAIL_CLIENT_ID).toBe(valid.GMAIL_CLIENT_ID);
    expect(env.GMAIL_CLIENT_SECRET).toBe(valid.GMAIL_CLIENT_SECRET);
    expect(env.GMAIL_REDIRECT_URI).toBe(valid.GMAIL_REDIRECT_URI);
    expect(env.INBOX_TOKEN_KEY).toEqual(Buffer.alloc(32, 1));
  });

  it("requires each of them with the Gmail adapter, named and never valued", () => {
    for (const name of GMAIL_SETTINGS) {
      expect(errorFor(without([name])).variables).toEqual([name]);
    }
    const err = errorFor({ ...without(GMAIL_SETTINGS), INBOX_ADAPTER: "gmail" });
    expect([...err.variables].sort()).toEqual([...GMAIL_SETTINGS].sort());
  });

  it("needs none of them with the local adapter", () => {
    const env = loadEnv({ ...without(GMAIL_SETTINGS), INBOX_ADAPTER: "local" });
    expect(env.INBOX_ADAPTER).toBe("local");
    expect(env.GMAIL_CLIENT_ID).toBeUndefined();
    expect(env.INBOX_TOKEN_KEY).toBeUndefined();
  });

  it.each([
    ["GMAIL_REDIRECT_URI", "secret-looking-not-a-url"],
    ["INBOX_TOKEN_KEY", Buffer.alloc(31, 7).toString("base64")],
    ["INBOX_TOKEN_KEY", Buffer.alloc(33, 7).toString("base64")],
    ["INBOX_TOKEN_KEY", "secret-looking-key-that-is-not-base64!!!!!!="],
  ])("names %s, never its value, when it is %j", (name, value) => {
    const err = errorFor({ ...valid, [name]: value });
    expect(err.variables).toEqual([name]);
    expect(err.message).not.toContain(value);
  });

  it("never puts the client secret or the key in an error about another setting", () => {
    const err = errorFor({ ...valid, GMAIL_REDIRECT_URI: "nope" });
    expect(err.message).not.toContain(valid.GMAIL_CLIENT_SECRET);
    expect(err.message).not.toContain(valid.INBOX_TOKEN_KEY);
  });
});

describe("loadEnv model, spend cap and tracing settings", () => {
  it("defaults to gpt-6-luna, no cap, no Laminar and 7 days of trace retention", () => {
    const env = loadEnv(valid);
    expect(env.MODEL_ID).toBe("gpt-6-luna");
    expect(env.MODEL_SPEND_CAP_USD).toBeUndefined();
    expect(spendCapMicros(env)).toBeNull();
    expect(env.LMNR_PROJECT_API_KEY).toBeUndefined();
    expect(env.LMNR_PROJECT_ID).toBeUndefined();
    expect(env.TRACE_RETENTION_DAYS).toBe(7);
  });

  it("treats empty strings as unset", () => {
    const env = loadEnv({
      ...valid,
      MODEL_ID: "",
      MODEL_SPEND_CAP_USD: "",
      LMNR_PROJECT_API_KEY: "",
      LMNR_PROJECT_ID: "",
      TRACE_RETENTION_DAYS: "",
    });
    expect(env.MODEL_ID).toBe("gpt-6-luna");
    expect(spendCapMicros(env)).toBeNull();
    expect(env.TRACE_RETENTION_DAYS).toBe(7);
  });

  it("keeps explicit values and gives the cap in whole micro-dollars", () => {
    const env = loadEnv({
      ...valid,
      MODEL_ID: "another-model",
      MODEL_SPEND_CAP_USD: "2.50",
      LMNR_PROJECT_API_KEY: "fake-laminar-key",
      LMNR_PROJECT_ID: "fake-laminar-project",
      TRACE_RETENTION_DAYS: "30",
    });
    expect(env.MODEL_ID).toBe("another-model");
    expect(spendCapMicros(env)).toBe(2_500_000);
    expect(env.LMNR_PROJECT_API_KEY).toBe("fake-laminar-key");
    expect(env.LMNR_PROJECT_ID).toBe("fake-laminar-project");
    expect(env.TRACE_RETENTION_DAYS).toBe(30);
  });

  it("accepts a zero cap, which allows no model calls at all", () => {
    expect(spendCapMicros(loadEnv({ ...valid, MODEL_SPEND_CAP_USD: "0" }))).toBe(0);
  });

  it.each(["lots-of-money", "-1", "1,00", "$5"])("names MODEL_SPEND_CAP_USD, never its value, when it is %j", (bad) => {
    const err = errorFor({ ...valid, MODEL_SPEND_CAP_USD: bad });
    expect(err.variables).toEqual(["MODEL_SPEND_CAP_USD"]);
    expect(err.message).not.toContain(bad);
  });

  it.each(["0", "-3", "seven", "1.5", "7days"])("names TRACE_RETENTION_DAYS, never its value, when it is %j", (bad) => {
    const err = errorFor({ ...valid, TRACE_RETENTION_DAYS: bad });
    expect(err.variables).toEqual(["TRACE_RETENTION_DAYS"]);
    expect(err.message).not.toContain(bad);
  });
});

describe("loadEnv assumed per-resolution fee", () => {
  it("has no fee when the setting is unset or empty, so no comparison is shown", () => {
    expect(saasFeeMicros(loadEnv(valid))).toBeNull();
    expect(saasFeeMicros(loadEnv({ ...valid, SAAS_FEE_PER_RESOLUTION_USD: "" }))).toBeNull();
  });

  it("gives the fee in whole micro-dollars", () => {
    expect(saasFeeMicros(loadEnv({ ...valid, SAAS_FEE_PER_RESOLUTION_USD: "0.99" }))).toBe(990_000);
    expect(saasFeeMicros(loadEnv({ ...valid, SAAS_FEE_PER_RESOLUTION_USD: "2" }))).toBe(2_000_000);
    expect(saasFeeMicros(loadEnv({ ...valid, SAAS_FEE_PER_RESOLUTION_USD: "0" }))).toBe(0);
  });

  it.each(["about-a-dollar", "-0.99", "0,99", "$0.99", "0.99 "])(
    "names SAAS_FEE_PER_RESOLUTION_USD, never its value, when it is %j",
    (bad) => {
      const err = errorFor({ ...valid, SAAS_FEE_PER_RESOLUTION_USD: bad });
      expect(err.variables).toEqual(["SAAS_FEE_PER_RESOLUTION_USD"]);
      expect(err.message).not.toContain(bad.trim());
    },
  );
});
