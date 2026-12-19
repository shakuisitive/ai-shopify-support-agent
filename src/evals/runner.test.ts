import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOpenAI } from "@ai-sdk/openai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { evalCases } from "./cases";
import type { EvalCase } from "./eval-case";
import { AGENT_PROVIDER, parseEvalArgs, replayOnlyModel, runEvals, selectCases, type EvalCaseReport } from "./runner";

const PROVIDER = AGENT_PROVIDER;
const MODEL_ID = "gpt-6-luna";

const USAGE = {
  inputTokens: { total: 100, noCache: 80, cacheRead: 20, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: 0 },
  raw: { input_tokens: 100, output_tokens: 20, cached_tokens: 20 },
};

const answer = (body: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(body) }],
  finishReason: { unified: "stop" as const, raw: "stop" },
  usage: USAGE,
  warnings: [],
});

/** A model that classifies as the case is labeled and drafts a plain reply without calling a tool. */
function labeledModel(c: EvalCase) {
  const { provinceCode: _provinceCode, ...newAddress } = c.labels.extracted.newAddress ?? { provinceCode: null };
  const classification = {
    intents: c.labels.intents,
    confidence: 0.95,
    extracted: { ...c.labels.extracted, newAddress: c.labels.extracted.newAddress === null ? null : newAddress },
    flags: c.labels.flags,
  };
  const reply = { reply: "Thanks for writing in. We're looking into it.", citedSectionIds: [], rationale: "Holding reply." };
  return new MockLanguageModelV4({
    provider: PROVIDER,
    modelId: MODEL_ID,
    doGenerate: async (options) => answer((options.tools ?? []).length > 0 ? reply : classification),
  });
}

const caseById = (id: string) => selectCases(evalCases, id)[0]!;
const ALICE = caseById("alice-where-is-my-order");
const BOB_REFUND = caseById("bob-torn-apron");
const FRANK_ESCALATES = caseById("frank-address-after-fulfillment");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "eval-runner-"));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const completed = (report: EvalCaseReport) => {
  if (report.run.kind !== "completed") throw new Error(`expected a completed run, got ${report.run.kind}`);
  return report.run.result;
};

describe("runEvals", () => {
  it("gives the same case the same keys twice, and the second live run makes zero model calls", async () => {
    const firstModel = labeledModel(ALICE);
    const first = await runEvals({ cases: [ALICE], models: { agent: firstModel }, cacheMode: "live", cacheDir: dir });
    const secondModel = labeledModel(ALICE);
    const second = await runEvals({ cases: [ALICE], models: { agent: secondModel }, cacheMode: "live", cacheDir: dir });

    expect(firstModel.doGenerateCalls.length).toBeGreaterThan(0);
    expect(secondModel.doGenerateCalls).toHaveLength(0);
    expect(second.cases[0]!.cacheKeys).toEqual(first.cases[0]!.cacheKeys);
    expect(second.cases[0]).toMatchObject({ modelCalls: 0, cacheHits: first.cases[0]!.cacheKeys.length });
    expect(completed(second.cases[0]!)).toEqual(completed(first.cases[0]!));
  });

  it("runs an eval case as a Ticket with the eval case id, and Action ids from a counter", async () => {
    const report = await runEvals({ cases: [BOB_REFUND], models: { agent: labeledModel(BOB_REFUND) }, cacheMode: "live", cacheDir: dir });
    const result = completed(report.cases[0]!);

    expect(report.cases[0]!.caseId).toBe(BOB_REFUND.id);
    expect(result.route).toBe("approval");
    expect(result.actions.length).toBeGreaterThan(0);
    expect(result.actions.map((a) => a.ticketId)).toEqual(result.actions.map(() => BOB_REFUND.id));
    expect(result.actions.map((a) => a.actionId)).toEqual(result.actions.map((_, i) => `action-${i + 1}`));
  });

  it("drafts no holding reply when a case Escalates", async () => {
    const model = labeledModel(FRANK_ESCALATES);
    const report = await runEvals({ cases: [FRANK_ESCALATES], models: { agent: model }, cacheMode: "live", cacheDir: dir });

    expect(completed(report.cases[0]!)).toMatchObject({ route: "escalate", draft: null });
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("calls the model again in fresh mode even when every answer is cached", async () => {
    await runEvals({ cases: [ALICE], models: { agent: labeledModel(ALICE) }, cacheMode: "live", cacheDir: dir });
    const model = labeledModel(ALICE);

    const report = await runEvals({ cases: [ALICE], models: { agent: model }, cacheMode: "fresh", cacheDir: dir });

    expect(model.doGenerateCalls.length).toBeGreaterThan(0);
    expect(report.cases[0]).toMatchObject({ cacheHits: 0, modelCalls: model.doGenerateCalls.length });
  });

  it("replays recorded answers with no network and no keys", async () => {
    const recorded = await runEvals({ cases: [ALICE, BOB_REFUND], models: { agent: labeledModel(ALICE) }, cacheMode: "live", cacheDir: dir });
    const fetchSpy = vi.fn(() => {
      throw new Error("no network in replay");
    });
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubEnv("OPENAI_API_KEY", undefined);
    vi.stubEnv("LMNR_PROJECT_API_KEY", undefined);

    const replayed = await runEvals({
      cases: [ALICE, BOB_REFUND],
      models: { agent: replayOnlyModel({ provider: PROVIDER, modelId: MODEL_ID }) },
      cacheMode: "replay",
      cacheDir: dir,
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(replayed.cases.map((c) => c.run.kind)).toEqual(["completed", "completed"]);
    expect(replayed.cases.map(completed)).toEqual(recorded.cases.map(completed));
    expect(replayed.cases.every((c) => c.modelCalls === 0)).toBe(true);
  });

  it("reports a replay with no recorded answer as a cache miss and goes on to the next case", async () => {
    await runEvals({ cases: [ALICE], models: { agent: labeledModel(ALICE) }, cacheMode: "live", cacheDir: dir });

    const report = await runEvals({
      cases: [BOB_REFUND, ALICE],
      models: { agent: replayOnlyModel({ provider: PROVIDER, modelId: MODEL_ID }) },
      cacheMode: "replay",
      cacheDir: dir,
    });

    expect(report.cases.map((c) => c.run.kind)).toEqual(["cache_miss", "completed"]);
    expect(report.cases[0]!.run).toMatchObject({ key: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });
});

describe("selectCases", () => {
  it("selects every case, or the one named", () => {
    expect(selectCases(evalCases)).toEqual(evalCases);
    expect(selectCases(evalCases, ALICE.id)).toEqual([ALICE]);
  });

  it("refuses an id no case has", () => {
    expect(() => selectCases(evalCases, "no-such-case")).toThrow(/no-such-case/);
  });
});

describe("parseEvalArgs", () => {
  it("reads --case and --fresh", () => {
    expect(parseEvalArgs([])).toEqual({ fresh: false });
    expect(parseEvalArgs(["--case", "alice-where-is-my-order", "--fresh"])).toEqual({ caseId: "alice-where-is-my-order", fresh: true });
    expect(parseEvalArgs(["--case=alice-where-is-my-order"])).toEqual({ caseId: "alice-where-is-my-order", fresh: false });
  });

  it("refuses an unknown flag or a --case with no id", () => {
    expect(() => parseEvalArgs(["--cases", "x"])).toThrow(/--cases/);
    expect(() => parseEvalArgs(["--case"])).toThrow(/--case/);
  });
});

describe("replayOnlyModel", () => {
  it("records under the same provider name the OpenAI provider reports, so replay keys match live ones", () => {
    const live = createOpenAI({ apiKey: "unused" })(MODEL_ID);

    expect(live.provider).toBe(AGENT_PROVIDER);
  });
});
