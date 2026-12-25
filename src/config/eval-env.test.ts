import { describe, expect, it } from "vitest";
import { EnvError } from "./env";
import { loadEvalEnv, MissingOpenAiKeyError, requireOpenAiKey } from "./eval-env";

describe("loadEvalEnv", () => {
  it("needs nothing set, and defaults the model", () => {
    const env = loadEvalEnv({});
    expect(env).toEqual({ MODEL_ID: "gpt-6-luna" });
  });

  it("ignores app settings such as DATABASE_URL", () => {
    expect(loadEvalEnv({ DATABASE_URL: "not a url" })).toEqual({ MODEL_ID: "gpt-6-luna" });
  });

  it("keeps explicit values and reads the spend cap as a number", () => {
    const env = loadEvalEnv({
      OPENAI_API_KEY: "sk-test-value",
      MODEL_ID: "gpt-6.1-terra",
      MODEL_SPEND_CAP_USD: "1.00",
      LMNR_PROJECT_API_KEY: "lmnr-test-value",
    });
    expect(env).toEqual({
      OPENAI_API_KEY: "sk-test-value",
      MODEL_ID: "gpt-6.1-terra",
      MODEL_SPEND_CAP_USD: 1,
      LMNR_PROJECT_API_KEY: "lmnr-test-value",
    });
  });

  it("treats empty strings as unset", () => {
    const env = loadEvalEnv({ OPENAI_API_KEY: "", MODEL_ID: "", MODEL_SPEND_CAP_USD: "", LMNR_PROJECT_API_KEY: "" });
    expect(env).toEqual({ MODEL_ID: "gpt-6-luna" });
  });

  it("names a spend cap that is not a non-negative amount, without its value", () => {
    for (const bad of ["lots-of-money", "-1", "1,00"]) {
      let err: unknown;
      try {
        loadEvalEnv({ MODEL_SPEND_CAP_USD: bad });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(EnvError);
      expect((err as EnvError).message).toContain("MODEL_SPEND_CAP_USD");
      expect((err as EnvError).message).not.toContain(bad);
    }
  });
});

describe("requireOpenAiKey", () => {
  it("returns the key when it is set", () => {
    expect(requireOpenAiKey(loadEvalEnv({ OPENAI_API_KEY: "sk-test-value" }))).toBe("sk-test-value");
  });

  it("fails with a message naming the setting and how to avoid a live run", () => {
    const run = () => requireOpenAiKey(loadEvalEnv({}));
    expect(run).toThrow(MissingOpenAiKeyError);
    expect(run).toThrow(/OPENAI_API_KEY/);
    expect(run).toThrow(/replay mode/);
  });
});
