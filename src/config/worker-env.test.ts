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

  it.each([undefined, ""])("leaves the support-address filter off when INBOX_ONLY_TO is %j", (value) => {
    expect(loadWorkerEnv({ ...valid, INBOX_ONLY_TO: value }).INBOX_ONLY_TO).toBeNull();
  });

  it("keeps INBOX_ONLY_TO trimmed and lowercased, +tag included", () => {
    expect(loadWorkerEnv({ ...valid, INBOX_ONLY_TO: " Owner+Store@Example.com " }).INBOX_ONLY_TO).toBe("owner+store@example.com");
  });

  it.each(["owner+store", "Owner <owner@example.com>", "a@b@example.com", "two@example.com, more@example.com"])(
    "refuses to start with INBOX_ONLY_TO set to something other than one address (%j), never printing it",
    (value) => {
      const error = errorFor({ ...valid, INBOX_ONLY_TO: value });
      expect(error.variables).toEqual(["INBOX_ONLY_TO"]);
      expect(error.message).not.toContain(value);
    },
  );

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

  it("gives a cancel 120 seconds of polling by default, or the set number", () => {
    expect(loadWorkerEnv(valid).CANCEL_POLL_MAX_SECONDS).toBe(120);
    expect(loadWorkerEnv({ ...valid, CANCEL_POLL_MAX_SECONDS: "60" }).CANCEL_POLL_MAX_SECONDS).toBe(60);
  });

  it.each(["abc", "1.5", "9", "0", "-120"])("names CANCEL_POLL_MAX_SECONDS, never its value, for %j", (value) => {
    const error = errorFor({ ...valid, CANCEL_POLL_MAX_SECONDS: value });
    expect(error.variables).toEqual(["CANCEL_POLL_MAX_SECONDS"]);
    expect(error.message).not.toContain(value);
  });

  it("counts an executing Action as stuck after 300 seconds by default, or the set number", () => {
    expect(loadWorkerEnv(valid).EXECUTION_TIMEOUT_SECONDS).toBe(300);
    expect(loadWorkerEnv({ ...valid, EXECUTION_TIMEOUT_SECONDS: "600" }).EXECUTION_TIMEOUT_SECONDS).toBe(600);
  });

  it.each(["abc", "1.5", "0", "-300"])("names EXECUTION_TIMEOUT_SECONDS, never its value, for %j", (value) => {
    const error = errorFor({ ...valid, EXECUTION_TIMEOUT_SECONDS: value });
    expect(error.variables).toEqual(["EXECUTION_TIMEOUT_SECONDS"]);
    expect(error.message).not.toContain(value);
  });

  it.each([
    ["120", "120"],
    ["100", "120"],
    ["200", "300"],
  ])("refuses an execution timeout of %s seconds that isn't above a %s-second cancel poll", (timeout, poll) => {
    const error = errorFor({ ...valid, EXECUTION_TIMEOUT_SECONDS: timeout, CANCEL_POLL_MAX_SECONDS: poll });
    expect(error.variables).toEqual(["EXECUTION_TIMEOUT_SECONDS"]);
  });

  it("accepts an execution timeout one second above the cancel poll", () => {
    const env = loadWorkerEnv({ ...valid, EXECUTION_TIMEOUT_SECONDS: "121", CANCEL_POLL_MAX_SECONDS: "120" });
    expect(env.EXECUTION_TIMEOUT_SECONDS).toBe(121);
  });

  it("waits 60 then 300 seconds between store-outage attempts by default", () => {
    expect(loadWorkerEnv(valid).STORE_RETRY_DELAYS_SECONDS).toEqual([60, 300]);
  });

  it("keeps explicit store-outage delays, spaces allowed", () => {
    expect(loadWorkerEnv({ ...valid, STORE_RETRY_DELAYS_SECONDS: "5, 20" }).STORE_RETRY_DELAYS_SECONDS).toEqual([5, 20]);
  });

  it.each(["60", "60,300,900", "abc,300", "0,300", "60,-1", "1.5,3", "60,,300"])(
    "names STORE_RETRY_DELAYS_SECONDS, never its value, for %j",
    (value) => {
      const error = errorFor({ ...valid, STORE_RETRY_DELAYS_SECONDS: value });
      expect(error.variables).toEqual(["STORE_RETRY_DELAYS_SECONDS"]);
      expect(error.message).not.toContain(value);
    },
  );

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
    expect(env).not.toHaveProperty("STORE_RETRY_DELAYS_SECONDS");
  });
});
