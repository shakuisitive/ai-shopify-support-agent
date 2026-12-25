import { describe, expect, it } from "vitest";
import { EnvError } from "./env";
import { loadOperatorCliEnv } from "./operator-cli-env";

describe("loadOperatorCliEnv", () => {
  it("loads with only DATABASE_URL, and no Shopify settings", () => {
    expect(loadOperatorCliEnv({ DATABASE_URL: "postgres://app:app@localhost:5432/app" })).toEqual({
      DATABASE_URL: "postgres://app:app@localhost:5432/app",
    });
  });

  it("ignores every other setting, valid or not", () => {
    expect(
      loadOperatorCliEnv({
        DATABASE_URL: "postgres://app:app@localhost:5432/app",
        SHOPIFY_STORE_DOMAIN: "not a store",
        OPENAI_API_KEY: "sk-x",
      }),
    ).toEqual({ DATABASE_URL: "postgres://app:app@localhost:5432/app" });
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
});
