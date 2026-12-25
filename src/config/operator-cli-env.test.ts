import { describe, expect, it } from "vitest";
import { EnvError } from "./env";
import { loadOperatorCliEnv } from "./operator-cli-env";

describe("loadOperatorCliEnv", () => {
  it("loads with only DATABASE_URL, and no Shopify settings", () => {
    expect(loadOperatorCliEnv({ DATABASE_URL: "postgres://app:app@localhost:5432/app" })).toEqual({
      DATABASE_URL: "postgres://app:app@localhost:5432/app",
      OPERATOR_SESSION_ABSOLUTE_HOURS: 168,
      OPERATOR_SESSION_IDLE_HOURS: 24,
    });
  });

  it("ignores every other setting, valid or not", () => {
    expect(
      loadOperatorCliEnv({
        DATABASE_URL: "postgres://app:app@localhost:5432/app",
        SHOPIFY_STORE_DOMAIN: "not a store",
        OPENAI_API_KEY: "sk-x",
      }),
    ).toEqual({
      DATABASE_URL: "postgres://app:app@localhost:5432/app",
      OPERATOR_SESSION_ABSOLUTE_HOURS: 168,
      OPERATOR_SESSION_IDLE_HOURS: 24,
    });
  });

  it.each([[{}], [{ DATABASE_URL: "" }], [{ DATABASE_URL: "secret-looking value" }]])(
    "names DATABASE_URL, never its value, when it is missing or not a URL: %j",
    (source) => {
      let error: unknown;
      try {
        loadOperatorCliEnv(source);
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(EnvError);
      expect((error as EnvError).variables).toEqual(["DATABASE_URL"]);
      expect((error as EnvError).message).not.toContain("secret-looking");
    },
  );

  it("reads the sign-in session lifetimes with the app's rules", () => {
    const db = { DATABASE_URL: "postgres://app:app@localhost:5432/app" };
    expect(
      loadOperatorCliEnv({ ...db, OPERATOR_SESSION_ABSOLUTE_HOURS: "48", OPERATOR_SESSION_IDLE_HOURS: "8" }),
    ).toMatchObject({ OPERATOR_SESSION_ABSOLUTE_HOURS: 48, OPERATOR_SESSION_IDLE_HOURS: 8 });
    let error: unknown;
    try {
      loadOperatorCliEnv({ ...db, OPERATOR_SESSION_ABSOLUTE_HOURS: "12", OPERATOR_SESSION_IDLE_HOURS: "13" });
    } catch (e) {
      error = e;
    }
    expect((error as EnvError).variables).toEqual(["OPERATOR_SESSION_IDLE_HOURS"]);
  });
});
