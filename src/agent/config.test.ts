import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { agentConfig, resolveAgentConfig } from "./config";

describe("agent config", () => {
  it("holds the decided defaults", () => {
    expect(agentConfig).toMatchObject({
      confidenceThreshold: 0.85,
      staleTrackingDays: 7,
      repeatedContact: { inboundMessages: 3, days: 7 },
      historyCap: { messages: 8, chars: 32_000 },
      draftStepCap: 4,
      orderLookupWindowDays: 60,
    });
    expect(agentConfig.emailLookupLimit).toBeGreaterThan(0);
  });

  it("applies overrides without mutating the defaults", () => {
    const c = resolveAgentConfig({ confidenceThreshold: 0.9, historyCap: { messages: 2, chars: 100 } });
    expect(c.confidenceThreshold).toBe(0.9);
    expect(c.historyCap).toEqual({ messages: 2, chars: 100 });
    expect(c.draftStepCap).toBe(4);
    expect(agentConfig.confidenceThreshold).toBe(0.85);
  });

  it("rejects invalid values", () => {
    expect(() => resolveAgentConfig({ confidenceThreshold: 1.5 })).toThrow();
    expect(() => resolveAgentConfig({ draftStepCap: 0 })).toThrow();
  });
});

describe("agent code reads no environment", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? files(p) : [p];
    });
  it("never touches process.env or import.meta.env", () => {
    const offenders = files(__dirname)
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .filter((f) => /process\.env|import\.meta\.env|config\/env/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
