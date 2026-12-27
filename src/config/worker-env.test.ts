import { describe, expect, it } from "vitest";
import { EnvError, loadEnv } from "./env";
import { loadWorkerEnv } from "./worker-env";

const OPENAI_KEY = "sk-fake-openai-key-value";

const valid = {
  DATABASE_URL: "postgres://user:pw-secret-1@localhost:5432/app",
  SHOPIFY_STORE_DOMAIN: "example-store.myshopify.com",
  SHOPIFY_CLIENT_ID: "client-id-value",
  SHOPIFY_CLIENT_SECRET: "client-secret-value",
  INBOX_ADAPTER: "local",
  OPENAI_API_KEY: OPENAI_KEY,
};

function errorFor(env: Record<string, string | undefined>): EnvError {
  try {
    loadWorkerEnv(env);
  } catch (e) {
    if (e instanceof EnvError) return e;
    throw e;
  }
  throw new Error("expected loadWorkerEnv to throw");
}

describe("loadWorkerEnv", () => {
  it("keeps the app settings, the OpenAI key and a 30-second sweep by default", () => {
    const env = loadWorkerEnv(valid);
    expect(env.OPENAI_API_KEY).toBe(OPENAI_KEY);
    expect(env.SWEEP_SECONDS).toBe(30);
    expect(env.INBOX_ADAPTER).toBe("local");
    expect(env.MODEL_ID).toBe("gpt-6-luna");
  });

  it("keeps an explicit sweep interval", () => {
    expect(loadWorkerEnv({ ...valid, SWEEP_SECONDS: "5" }).SWEEP_SECONDS).toBe(5);
  });

  it.each([undefined, ""])("refuses to start without the OpenAI key (%j), naming it", (key) => {
    expect(errorFor({ ...valid, OPENAI_API_KEY: key }).variables).toEqual(["OPENAI_API_KEY"]);
  });

  it.each(["abc", "1.5", "4", "0", "-30"])("names SWEEP_SECONDS, never its value, for %j", (value) => {
    const error = errorFor({ ...valid, SWEEP_SECONDS: value });
    expect(error.variables).toEqual(["SWEEP_SECONDS"]);
    expect(error.message).not.toContain(value);
  });

  it("checks the app settings as the web app does, and never prints a value", () => {
    const error = errorFor({ ...valid, DATABASE_URL: "not a url", OPENAI_API_KEY: undefined });
    expect(error.variables.sort()).toEqual(["DATABASE_URL", "OPENAI_API_KEY"]);
    expect(error.message).not.toContain("not a url");
    expect(error.message).not.toContain(OPENAI_KEY);
  });
});

describe("loadEnv in the web app", () => {
  it("never reads the OpenAI key or the sweep interval", () => {
    const env = loadEnv({ ...valid, SWEEP_SECONDS: "10" });
    expect(env).not.toHaveProperty("OPENAI_API_KEY");
    expect(env).not.toHaveProperty("SWEEP_SECONDS");
  });
});
