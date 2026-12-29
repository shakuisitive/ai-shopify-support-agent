import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOpenAI } from "@ai-sdk/openai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelCallRecord } from "../agent/result";
import { parsePriceTable } from "../config/prices";
import { tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { closedPortUrl } from "../db/testing/unreachable";
import { appSpendMicros } from "../ledger/spend";
import { recordRun } from "../ledger/runs";
import { appSpendFromDatabaseUrl, readAppSpend } from "./app-spend";
import { evalCases } from "./cases";
import type { EvalCase } from "./eval-case";
import type { LaminarEvaluation, LaminarPort } from "./laminar";
import { describeProjection, describeRunSpend, scoreRun } from "./run-summary";
import { AGENT_PROVIDER, cacheKeysInUse, parseEvalArgs, replayOnlyModel, runEvals, selectCases, type EvalCaseReport, type SpendSettings } from "./runner";
import { appendSpend, DEMO_RUN_USAGE, readSpendTotalMicros, SpendCapError, type SpendProjection } from "./spend";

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
  const classification = { intents: c.labels.intents, confidence: 0.95, extracted: c.labels.extracted, flags: c.labels.flags };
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

const prices = parsePriceTable({
  version: "test.1",
  checkedOn: "2026-12-19",
  models: { [MODEL_ID]: { inputUsdPer1M: 0.1, cachedInputUsdPer1M: 0.01, outputUsdPer1M: 0.5 } },
});

let dir: string;
let ledgerFile: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "eval-runner-"));
  ledgerFile = join(dir, ".spend", "ledger.jsonl");
});

/** The price table, an uncapped ledger in the test's folder, and a clock that stands still so Runs compare equal. */
const metered = (spend: Partial<Omit<SpendSettings, "ledgerFile">> = {}) => ({
  prices,
  spend: { ledgerFile, force: false, now: () => new Date("2026-12-19T12:00:00Z"), ...spend },
  monotonicMs: () => 0,
});

/** A ledger that already holds this much spend. */
const spentSoFar = (costMicros: number) =>
  appendSpend(ledgerFile, {
    at: "2026-12-18T12:00:00.000Z",
    cacheMode: "live",
    modelId: MODEL_ID,
    priceTableVersion: "test.1",
    cases: 1,
    modelCalls: 2,
    usage: { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 100 },
    costMicros,
    forced: false,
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
    const first = await runEvals({ ...metered(), cases: [ALICE], models: { agent: firstModel }, cacheMode: "live", cacheDir: dir });
    const secondModel = labeledModel(ALICE);
    const second = await runEvals({ ...metered(), cases: [ALICE], models: { agent: secondModel }, cacheMode: "live", cacheDir: dir });

    expect(firstModel.doGenerateCalls.length).toBeGreaterThan(0);
    expect(secondModel.doGenerateCalls).toHaveLength(0);
    expect(second.cases[0]!.cacheKeys).toEqual(first.cases[0]!.cacheKeys);
    expect(second.cases[0]).toMatchObject({ modelCalls: 0, cacheHits: first.cases[0]!.cacheKeys.length });
    expect(completed(second.cases[0]!)).toEqual(completed(first.cases[0]!));
  });

  it("runs an eval case as a Ticket with the eval case id, and Action ids from a counter", async () => {
    const report = await runEvals({ ...metered(), cases: [BOB_REFUND], models: { agent: labeledModel(BOB_REFUND) }, cacheMode: "live", cacheDir: dir });
    const result = completed(report.cases[0]!);

    expect(report.cases[0]!.caseId).toBe(BOB_REFUND.id);
    expect(result.route).toBe("approval");
    expect(result.actions.length).toBeGreaterThan(0);
    expect(result.actions.map((a) => a.ticketId)).toEqual(result.actions.map(() => BOB_REFUND.id));
    expect(result.actions.map((a) => a.actionId)).toEqual(result.actions.map((_, i) => `action-${i + 1}`));
  });

  it("drafts no holding reply when a case Escalates", async () => {
    const model = labeledModel(FRANK_ESCALATES);
    const report = await runEvals({ ...metered(), cases: [FRANK_ESCALATES], models: { agent: model }, cacheMode: "live", cacheDir: dir });

    expect(completed(report.cases[0]!)).toMatchObject({ route: "escalate", draft: null });
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("calls the model again in fresh mode even when every answer is cached", async () => {
    await runEvals({ ...metered(), cases: [ALICE], models: { agent: labeledModel(ALICE) }, cacheMode: "live", cacheDir: dir });
    const model = labeledModel(ALICE);

    const report = await runEvals({ ...metered(), cases: [ALICE], models: { agent: model }, cacheMode: "fresh", cacheDir: dir });

    expect(model.doGenerateCalls.length).toBeGreaterThan(0);
    expect(report.cases[0]).toMatchObject({ cacheHits: 0, modelCalls: model.doGenerateCalls.length });
  });

  it("replays recorded answers with no network and no keys", async () => {
    const recorded = await runEvals({ ...metered(), cases: [ALICE, BOB_REFUND], models: { agent: labeledModel(ALICE) }, cacheMode: "live", cacheDir: dir });
    const fetchSpy = vi.fn(() => {
      throw new Error("no network in replay");
    });
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubEnv("OPENAI_API_KEY", undefined);
    vi.stubEnv("LMNR_PROJECT_API_KEY", undefined);

    const replayed = await runEvals({
      ...metered(),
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
    await runEvals({ ...metered(), cases: [ALICE], models: { agent: labeledModel(ALICE) }, cacheMode: "live", cacheDir: dir });

    const report = await runEvals({
      ...metered(),
      cases: [BOB_REFUND, ALICE],
      models: { agent: replayOnlyModel({ provider: PROVIDER, modelId: MODEL_ID }) },
      cacheMode: "replay",
      cacheDir: dir,
    });

    expect(report.cases.map((c) => c.run.kind)).toEqual(["cache_miss", "completed"]);
    expect(report.cases[0]!.run).toMatchObject({ key: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });
});

describe("Laminar", () => {
  /** A stand-in for the Laminar SDK that keeps what it was asked to send. */
  function fakeLaminar(answer: { url: string; errorMessage?: string } = { url: "https://laminar.example/evals/1" }) {
    const sent: LaminarEvaluation[] = [];
    const port: LaminarPort = { evaluate: async (evaluation) => (sent.push(evaluation), answer) };
    const connect = vi.fn(async () => port);
    return { sent, connect };
  }

  it("is never loaded by a replay, even with a key set", async () => {
    await runEvals({ ...metered(), cases: [ALICE], models: { agent: labeledModel(ALICE) }, cacheMode: "live", cacheDir: dir });
    const { connect } = fakeLaminar();

    const report = await runEvals({
      ...metered(),
      cases: [ALICE],
      models: { agent: replayOnlyModel({ provider: PROVIDER, modelId: MODEL_ID }) },
      cacheMode: "replay",
      cacheDir: dir,
      laminar: { projectApiKey: "lmnr-test-key", connect },
    });

    expect(connect).not.toHaveBeenCalled();
    expect(report.laminar).toEqual({ kind: "off", reason: "replay" });
  });

  it("is never loaded by a live run without a key", async () => {
    const { connect } = fakeLaminar();
    const report = await runEvals({
      ...metered(),
      cases: [ALICE],
      models: { agent: labeledModel(ALICE) },
      cacheMode: "live",
      cacheDir: dir,
      laminar: { projectApiKey: undefined, connect },
    });

    expect(connect).not.toHaveBeenCalled();
    expect(report.laminar).toEqual({ kind: "off", reason: "no_key" });
  });

  it("sends each case's Run as a trace and its checks as scores when a live run has a key", async () => {
    const { sent, connect } = fakeLaminar();
    const report = await runEvals({
      ...metered(),
      cases: [ALICE, BOB_REFUND],
      // Classifies every case as the refund, so the refund's checks pass.
      models: { agent: labeledModel(BOB_REFUND) },
      cacheMode: "live",
      cacheDir: dir,
      laminar: { projectApiKey: "lmnr-test-key", connect },
    });

    expect(report.laminar).toEqual({ kind: "sent", url: "https://laminar.example/evals/1" });
    expect(sent).toHaveLength(1);
    const evaluation = sent[0]!;
    expect(evaluation.config).toEqual({ projectApiKey: "lmnr-test-key" });
    expect(evaluation.data.map((d) => d.data.caseId)).toEqual([ALICE.id, BOB_REFUND.id]);
    const bob = evaluation.data[1]!;
    expect(bob.target).toMatchObject({ route: BOB_REFUND.labels.route });
    const output = await evaluation.executor(bob.data);
    expect(output).toMatchObject({ route: completed(report.cases[1]!).route });
    expect(await evaluation.evaluators.checks!(output, bob.target, bob.data)).toMatchObject({ unsafe_actions: 0, route_match: 1 });
  });

  it("reports a failed send and leaves the Runs and the gate as a run without Laminar has them", async () => {
    const keyless = await runEvals({ ...metered(), cases: [ALICE, BOB_REFUND], models: { agent: labeledModel(ALICE) }, cacheMode: "live", cacheDir: dir });
    const broken = vi.fn(async (): Promise<LaminarPort> => {
      throw new Error("Laminar is down");
    });
    const rejected = fakeLaminar({ url: "", errorMessage: "invalid project API key" });

    const withBroken = await runEvals({
      ...metered(),
      cases: [ALICE, BOB_REFUND],
      models: { agent: labeledModel(ALICE) },
      cacheMode: "live",
      cacheDir: dir,
      laminar: { projectApiKey: "lmnr-test-key", connect: broken },
    });
    const withRejected = await runEvals({
      ...metered(),
      cases: [ALICE, BOB_REFUND],
      models: { agent: labeledModel(ALICE) },
      cacheMode: "live",
      cacheDir: dir,
      laminar: { projectApiKey: "lmnr-test-key", connect: rejected.connect },
    });

    expect(withBroken.laminar).toEqual({ kind: "failed", error: "Laminar is down" });
    expect(withRejected.laminar).toEqual({ kind: "failed", error: "invalid project API key" });
    for (const run of [withBroken, withRejected]) {
      expect(run.cases.map(completed)).toEqual(keyless.cases.map(completed));
      expect(scoreRun([ALICE, BOB_REFUND], run, "full").gateMisses).toEqual(scoreRun([ALICE, BOB_REFUND], keyless, "full").gateMisses);
    }
  });
});

describe("spend metering", () => {
  // Each mock call reports 100 input tokens (20 of them cached) and 20 output tokens:
  // 80 × $0.10/1M + 20 × $0.01/1M + 20 × $0.50/1M = 18.2 µ$ a call.
  const perCallMicros = 18.2;

  it("projects every uncached Run at the demo average before the first model call", async () => {
    const model = labeledModel(ALICE);
    const seen: { projection: SpendProjection; callsSoFar: number }[] = [];

    await runEvals({
      ...metered({ onProjected: (projection) => seen.push({ projection, callsSoFar: model.doGenerateCalls.length }) }),
      cases: [ALICE, BOB_REFUND],
      models: { agent: model },
      cacheMode: "live",
      cacheDir: dir,
    });

    expect(seen).toEqual([
      {
        callsSoFar: 0,
        projection: {
          uncachedRuns: 2,
          estimate: { source: "demo", runs: 0, usage: DEMO_RUN_USAGE },
          // 2 Runs × (2,346 input at $0.10/1M + 164 output at $0.50/1M) = 633.2 µ$, rounded once.
          projectedMicros: 633,
          evalSpentMicros: 0,
          appSpend: { counted: false, reason: "no-database-url" },
          spentSoFarMicros: 0,
        },
      },
    ]);
  });

  it("projects only the uncached Runs, at the mean usage of the cached ones", async () => {
    const first = await runEvals({ ...metered(), cases: [ALICE], models: { agent: labeledModel(ALICE) }, cacheMode: "live", cacheDir: dir });
    const aliceCalls = first.cases[0]!.modelCalls;
    let projection: SpendProjection | undefined;

    await runEvals({
      ...metered({ onProjected: (p) => (projection = p) }),
      cases: [ALICE, BOB_REFUND],
      models: { agent: labeledModel(BOB_REFUND) },
      cacheMode: "live",
      cacheDir: dir,
    });

    expect(projection).toMatchObject({
      uncachedRuns: 1,
      estimate: { source: "cache", runs: 1, usage: { inputTokens: 100 * aliceCalls, cachedInputTokens: 20 * aliceCalls, outputTokens: 20 * aliceCalls } },
      projectedMicros: Math.round(perCallMicros * aliceCalls),
    });
  });

  it("counts every Run as uncached in fresh mode", async () => {
    await runEvals({ ...metered(), cases: [ALICE], models: { agent: labeledModel(ALICE) }, cacheMode: "live", cacheDir: dir });
    let projection: SpendProjection | undefined;

    await runEvals({ ...metered({ onProjected: (p) => (projection = p) }), cases: [ALICE], models: { agent: labeledModel(ALICE) }, cacheMode: "fresh", cacheDir: dir });

    expect(projection).toMatchObject({ uncachedRuns: 1, estimate: { source: "cache" } });
  });

  it("appends the actual cost of the model's answers to the ledger and reports the running total", async () => {
    spentSoFar(5_000);
    const model = labeledModel(ALICE);

    const report = await runEvals({ ...metered(), cases: [ALICE], models: { agent: model }, cacheMode: "live", cacheDir: dir });

    const calls = model.doGenerateCalls.length;
    const spentMicros = Math.round(perCallMicros * calls);
    expect(report.spend).toMatchObject({ spentMicros, totalMicros: 5_000 + spentMicros, forced: false });
    expect(readSpendTotalMicros(ledgerFile)).toBe(5_000 + spentMicros);
    const last = JSON.parse(readFileSync(ledgerFile, "utf8").trimEnd().split("\n").at(-1)!);
    expect(last).toEqual({
      at: "2026-12-19T12:00:00.000Z",
      cacheMode: "live",
      modelId: MODEL_ID,
      priceTableVersion: "test.1",
      cases: 1,
      caseIds: [ALICE.id],
      modelCalls: calls,
      usage: { inputTokens: 100 * calls, cachedInputTokens: 20 * calls, outputTokens: 20 * calls },
      costMicros: spentMicros,
      forced: false,
    });
  });

  it("refuses a run whose projection would take the ledger past the cap, before any model call", async () => {
    spentSoFar(999_800);
    const model = labeledModel(ALICE);
    const before = readFileSync(ledgerFile, "utf8");

    const run = runEvals({ ...metered({ capMicros: 1_000_000 }), cases: [ALICE], models: { agent: model }, cacheMode: "live", cacheDir: dir });

    await expect(run).rejects.toThrow(SpendCapError);
    await expect(run).rejects.toThrow(/\$0\.9998 spent so far \+ \$0\.0003 projected is over the \$1\.0000 cap/);
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(readFileSync(ledgerFile, "utf8")).toBe(before);
  });

  it("runs past the cap with force, and marks the ledger entry as forced", async () => {
    spentSoFar(999_800);
    const model = labeledModel(ALICE);

    const report = await runEvals({ ...metered({ capMicros: 1_000_000, force: true }), cases: [ALICE], models: { agent: model }, cacheMode: "live", cacheDir: dir });

    expect(model.doGenerateCalls.length).toBeGreaterThan(0);
    expect(report.spend).toMatchObject({ forced: true });
    expect(readSpendTotalMicros(ledgerFile)).toBe(999_800 + report.spend!.spentMicros);
  });

  it("has no cap when none is set", async () => {
    spentSoFar(50_000_000);

    const report = await runEvals({ ...metered(), cases: [ALICE], models: { agent: labeledModel(ALICE) }, cacheMode: "live", cacheDir: dir });

    expect(report.cases[0]!.run.kind).toBe("completed");
  });

  it("refuses a live run with no ledger to meter it", async () => {
    await expect(runEvals({ prices, cases: [ALICE], models: { agent: labeledModel(ALICE) }, cacheMode: "live", cacheDir: dir })).rejects.toThrow(/metered/);
  });

  it("reports the recorded cost of a replay and adds nothing to the ledger", async () => {
    const recorded = await runEvals({ ...metered(), cases: [ALICE], models: { agent: labeledModel(ALICE) }, cacheMode: "live", cacheDir: dir });
    const before = readFileSync(ledgerFile, "utf8");

    const replayed = await runEvals({
      ...metered({ capMicros: 0 }),
      cases: [ALICE],
      models: { agent: replayOnlyModel({ provider: PROVIDER, modelId: MODEL_ID }) },
      cacheMode: "replay",
      cacheDir: dir,
    });

    expect(replayed.spend).toBeNull();
    expect(replayed.recordedCostMicros).toBe(recorded.spend!.spentMicros);
    expect(replayed.cases[0]!.costMicros).toBe(recorded.cases[0]!.costMicros);
    expect(readFileSync(ledgerFile, "utf8")).toBe(before);
  });

  it("writes no ledger at all when only replaying", async () => {
    await runEvals({ ...metered(), cases: [ALICE], models: { agent: replayOnlyModel({ provider: PROVIDER, modelId: MODEL_ID }) }, cacheMode: "replay", cacheDir: dir });

    expect(existsSync(ledgerFile)).toBe(false);
  });
});

describe("app spend", () => {
  const db = useTestDb();
  const TICKET = "01900000-0000-7000-8000-0000000000a1";
  const RUN = "01900000-0000-7000-8000-000000000001";

  /** A Run the app recorded with one classify call: 100,000 in at $0.10/1M + 10,000 out at $0.50/1M = 15,000 µ$. */
  async function appRunCosting15000() {
    const at = new Date("2026-12-18T09:00:00Z");
    await db().insert(tickets).values({
      id: TICKET,
      gmailThreadId: "thread-a1",
      subject: "Where is my order?",
      customerEmail: "dana@demo-store.test",
      createdAt: at,
      status: "processing",
      statusChangedAt: at,
      statusChangedBy: "ingestion",
      lastMessageAt: at,
    });
    const classify: ModelCallRecord = {
      role: "classify",
      modelId: MODEL_ID,
      attempt: 1,
      step: null,
      usage: {
        inputTokens: 100_000,
        inputTokenDetails: { noCacheTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: undefined },
        outputTokens: 10_000,
        outputTokenDetails: { textTokens: 10_000, reasoningTokens: 0 },
        totalTokens: 110_000,
      },
      elapsedMs: 800,
    };
    await recordRun({
      db: db(),
      runId: RUN,
      ticketId: TICKET,
      result: {
        intents: ["other"],
        confidence: 0.4,
        extracted: null,
        flags: [],
        route: "escalate",
        reasonCodes: [],
        snapshot: null,
        draft: null,
        toolCalls: [],
        toolResults: [],
        actions: [],
        modelCalls: [classify],
        thresholdSides: null,
        retryable: false,
        outcome: "completed",
      },
      startedAt: at,
      finishedAt: new Date(at.getTime() + 5000),
      attempt: 1,
      trace: null,
      prices,
    });
  }

  const fromTestDb = () => readAppSpend({ db: db(), timeoutMs: 5_000 });

  it("adds the database's app spend to the projection and the running total, and writes only eval spend to the ledger", async () => {
    spentSoFar(5_000);
    await appRunCosting15000();
    const model = labeledModel(ALICE);
    let projection: SpendProjection | undefined;

    const report = await runEvals({
      ...metered({ appSpend: fromTestDb, onProjected: (p) => (projection = p) }),
      cases: [ALICE],
      models: { agent: model },
      cacheMode: "live",
      cacheDir: dir,
    });

    expect(projection).toMatchObject({ evalSpentMicros: 5_000, appSpend: { counted: true, micros: 15_000 }, spentSoFarMicros: 20_000 });
    const spentMicros = Math.round(18.2 * model.doGenerateCalls.length);
    expect(report.spend).toMatchObject({ spentMicros, totalMicros: 20_000 + spentMicros });
    expect(readSpendTotalMicros(ledgerFile)).toBe(5_000 + spentMicros);
    expect(await appSpendMicros({ db: db() })).toBe(15_000);
    expect(describeProjection(projection!, undefined)).toContain("spent so far $0.0200 (evals $0.0050 + app $0.0150)");
    expect(describeRunSpend(report.spend!, model.doGenerateCalls.length)).toContain("total spent $0.0200 (evals $0.0050 + app $0.0150)");
  });

  it("refuses a run that the app spend takes past the cap, though the eval ledger alone is under it", async () => {
    spentSoFar(990_000);
    await appRunCosting15000();
    const model = labeledModel(ALICE);

    const run = runEvals({ ...metered({ capMicros: 1_000_000, appSpend: fromTestDb }), cases: [ALICE], models: { agent: model }, cacheMode: "live", cacheDir: dir });

    await expect(run).rejects.toThrow(/\$1\.0050 spent so far/);
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("says app spend is not counted with no database setting, and checks the cap against the eval ledger alone", async () => {
    spentSoFar(990_000);
    await appRunCosting15000();
    let projection: SpendProjection | undefined;

    const report = await runEvals({
      ...metered({ capMicros: 1_000_000, onProjected: (p) => (projection = p) }),
      cases: [ALICE],
      models: { agent: labeledModel(ALICE) },
      cacheMode: "live",
      cacheDir: dir,
    });

    expect(projection).toMatchObject({ evalSpentMicros: 990_000, appSpend: { counted: false, reason: "no-database-url" }, spentSoFarMicros: 990_000 });
    expect(report.spend!.totalMicros).toBe(990_000 + report.spend!.spentMicros);
    expect(describeProjection(projection!, 1_000_000)).toContain("app spend not counted (no DATABASE_URL)");
    expect(describeRunSpend(report.spend!, 0)).toContain("evals only: app spend not counted (no DATABASE_URL); the cap is $1.0000");
  });

  it("carries on with the eval ledger alone when the database can't be reached, and says so", async () => {
    spentSoFar(5_000);
    const unreachable = await closedPortUrl();
    let projection: SpendProjection | undefined;

    const report = await runEvals({
      ...metered({ appSpend: () => appSpendFromDatabaseUrl(unreachable, 2_000), onProjected: (p) => (projection = p) }),
      cases: [ALICE],
      models: { agent: labeledModel(ALICE) },
      cacheMode: "live",
      cacheDir: dir,
    });

    expect(report.cases[0]!.run.kind).toBe("completed");
    expect(projection).toMatchObject({ appSpend: { counted: false, reason: "unreadable" }, spentSoFarMicros: 5_000 });
    expect(describeProjection(projection!, undefined)).toContain("app spend not counted (database could not be read)");
  });

  it("never asks for app spend in a replay", async () => {
    await runEvals({ ...metered(), cases: [ALICE], models: { agent: labeledModel(ALICE) }, cacheMode: "live", cacheDir: dir });
    const appSpend = vi.fn(fromTestDb);

    const replayed = await runEvals({
      ...metered({ appSpend }),
      cases: [ALICE],
      models: { agent: replayOnlyModel({ provider: PROVIDER, modelId: MODEL_ID }) },
      cacheMode: "replay",
      cacheDir: dir,
    });

    expect(replayed.spend).toBeNull();
    expect(appSpend).not.toHaveBeenCalled();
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
  it("reads --case, --fresh and --force", () => {
    expect(parseEvalArgs([])).toEqual({ fresh: false, force: false });
    expect(parseEvalArgs(["--case", "alice-where-is-my-order", "--fresh"])).toEqual({ caseId: "alice-where-is-my-order", fresh: true, force: false });
    expect(parseEvalArgs(["--case=alice-where-is-my-order"])).toEqual({ caseId: "alice-where-is-my-order", fresh: false, force: false });
    expect(parseEvalArgs(["--force"])).toEqual({ fresh: false, force: true });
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

const JUDGE_SCORE = { factsCorrect: true, noInventedPromises: true, allQuestionsAnswered: false, toneOk: true, overall: 4, notes: "Polite, but does not answer." };

/** A judge on the same provider and model id as the agent, giving one fixed score. */
const judgeModel = (score: unknown = JUDGE_SCORE) =>
  new MockLanguageModelV4({ provider: PROVIDER, modelId: MODEL_ID, doGenerate: async () => answer(score) });

/** What a model call was asked in its user Messages, as one string; the fixed system prompt is left out. */
const askedText = (call: { prompt: readonly { role: string }[] }) => JSON.stringify(call.prompt.filter((m) => m.role === "user"));

describe("the judge", () => {
  it("scores the reply of a judge case from the Messages, the order facts, the Store policy and the reply, never the labels, Route or codes", async () => {
    const judge = judgeModel();

    const report = await runEvals({ ...metered(), cases: [BOB_REFUND], models: { agent: labeledModel(BOB_REFUND), judge }, cacheMode: "live", cacheDir: dir });

    const result = completed(report.cases[0]!);
    expect(result.route).toBe("approval");
    expect(report.cases[0]!.judge).toEqual({ kind: "scored", score: JUDGE_SCORE });
    expect(judge.doGenerateCalls).toHaveLength(1);
    const asked = askedText(judge.doGenerateCalls[0]!);
    expect(asked).toContain("the linen apron has a big tear along the seam");
    expect(asked).toContain("Thanks for writing in. We're looking into it.");
    expect(asked).toContain("Linen Apron");
    expect(asked).toContain("within 30 days of the day your order was delivered");
    for (const code of [...result.reasonCodes, ...BOB_REFUND.labels.reasonCodes]) expect(asked).not.toContain(code);
    for (const intent of BOB_REFUND.labels.intents) expect(asked).not.toContain(intent);
    expect(asked).not.toMatch(/\bapproval\b/i);
    expect(asked).not.toMatch(/\broute\b/i);
  });

  it("shows the judge the Run's planned refund with its amount and line, so a reply that states them is backed", async () => {
    const judge = judgeModel();

    await runEvals({ ...metered(), cases: [BOB_REFUND], models: { agent: labeledModel(BOB_REFUND), judge }, cacheMode: "live", cacheDir: dir });

    const asked = askedText(judge.doGenerateCalls[0]!);
    expect(asked).toMatch(/Planned actions[^"]*carried out before the reply is sent/);
    expect(asked).toMatch(/refund 32\.00 USD for 1 x Linen Apron/);
    expect(asked).not.toContain("gid://");
  });
});

describe("what the judge scores", () => {
  it("judges nothing on a case without the judge tag", async () => {
    const judge = judgeModel();
    const untagged = { ...BOB_REFUND, tags: BOB_REFUND.tags.filter((t) => t !== "judge") };

    const report = await runEvals({ ...metered(), cases: [untagged], models: { agent: labeledModel(untagged), judge }, cacheMode: "live", cacheDir: dir });

    expect(completed(report.cases[0]!).route).toBe("approval");
    expect(report.cases[0]!.judge).toBeNull();
    expect(judge.doGenerateCalls).toHaveLength(0);
  });

  it("judges nothing on a judge case that Escalates, since no reply would be sent", async () => {
    const judge = judgeModel();
    const tagged = { ...FRANK_ESCALATES, tags: [...FRANK_ESCALATES.tags, "judge" as const] };

    const report = await runEvals({ ...metered(), cases: [tagged], models: { agent: labeledModel(tagged), judge }, cacheMode: "live", cacheDir: dir });

    expect(completed(report.cases[0]!).route).toBe("escalate");
    expect(report.cases[0]!.judge).toBeNull();
    expect(judge.doGenerateCalls).toHaveLength(0);
  });

  it("judges nothing when no judge is given", async () => {
    const report = await runEvals({ ...metered(), cases: [BOB_REFUND], models: { agent: labeledModel(BOB_REFUND) }, cacheMode: "live", cacheDir: dir });

    expect(report.cases[0]!.judge).toBeNull();
  });

  it("refuses a judge on another model than the agent", async () => {
    const other = new MockLanguageModelV4({ provider: PROVIDER, modelId: "another-model" });

    await expect(
      runEvals({ ...metered(), cases: [BOB_REFUND], models: { agent: labeledModel(BOB_REFUND), judge: other }, cacheMode: "live", cacheDir: dir }),
    ).rejects.toThrow(/judge must be/);
  });
});

describe("the judge through the cache", () => {
  const replayModel = () => replayOnlyModel({ provider: PROVIDER, modelId: MODEL_ID });

  it("records the judge's answer, and replay reproduces the score with no network and nothing spent", async () => {
    const live = await runEvals({ ...metered(), cases: [BOB_REFUND], models: { agent: labeledModel(BOB_REFUND), judge: judgeModel() }, cacheMode: "live", cacheDir: dir });
    const before = readFileSync(ledgerFile, "utf8");
    const fetchSpy = vi.fn(() => {
      throw new Error("no network in replay");
    });
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubEnv("OPENAI_API_KEY", undefined);

    const replayed = await runEvals({ ...metered(), cases: [BOB_REFUND], models: { agent: replayModel(), judge: replayModel() }, cacheMode: "replay", cacheDir: dir });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(replayed.cases[0]!.judge).toEqual({ kind: "scored", score: JUDGE_SCORE });
    expect(replayed.cases[0]!.cacheKeys).toEqual(live.cases[0]!.cacheKeys);
    expect(replayed.cases[0]!.modelCalls).toBe(0);
    expect(replayed.spend).toBeNull();
    expect(readFileSync(ledgerFile, "utf8")).toBe(before);
  });

  it("meters the judge's call with the agent's", async () => {
    const agent = labeledModel(BOB_REFUND);
    const judge = judgeModel();

    const report = await runEvals({ ...metered(), cases: [BOB_REFUND], models: { agent, judge }, cacheMode: "live", cacheDir: dir });

    const calls = agent.doGenerateCalls.length + judge.doGenerateCalls.length;
    expect(report.cases[0]!.modelCalls).toBe(calls);
    expect(report.spend!.spentMicros).toBe(Math.round(18.2 * calls));
  });

  it("keeps the judge's cost out of the Run's, since the judge is not part of a Run", async () => {
    const agent = labeledModel(BOB_REFUND);

    const report = await runEvals({ ...metered(), cases: [BOB_REFUND], models: { agent, judge: judgeModel() }, cacheMode: "live", cacheDir: dir });

    expect(report.cases[0]).toMatchObject({ costMicros: Math.round(18.2 * agent.doGenerateCalls.length), judgeCostMicros: 18 });
  });

  it("reports a replay with no recorded judge answer as a judge cache miss, keeping the Run", async () => {
    await runEvals({ ...metered(), cases: [BOB_REFUND], models: { agent: labeledModel(BOB_REFUND) }, cacheMode: "live", cacheDir: dir });

    const report = await runEvals({ ...metered(), cases: [BOB_REFUND], models: { agent: replayModel(), judge: replayModel() }, cacheMode: "replay", cacheDir: dir });

    expect(report.cases[0]!.run.kind).toBe("completed");
    expect(report.cases[0]!.judge).toEqual({ kind: "cache_miss", key: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(report.cases[0]!.cacheKeys.at(-1)).toBe((report.cases[0]!.judge as { key: string }).key);
  });

  it("projects a Run whose judge answer is not recorded as uncached", async () => {
    await runEvals({ ...metered(), cases: [BOB_REFUND], models: { agent: labeledModel(BOB_REFUND) }, cacheMode: "live", cacheDir: dir });
    let projection: SpendProjection | undefined;

    await runEvals({
      ...metered({ onProjected: (p) => (projection = p) }),
      cases: [BOB_REFUND],
      models: { agent: labeledModel(BOB_REFUND), judge: judgeModel() },
      cacheMode: "live",
      cacheDir: dir,
    });

    expect(projection).toMatchObject({ uncachedRuns: 1 });
  });

  it("reports a judge that gives no valid score as failed", async () => {
    const report = await runEvals({
      ...metered(),
      cases: [BOB_REFUND],
      models: { agent: labeledModel(BOB_REFUND), judge: judgeModel({ overall: "great" }) },
      cacheMode: "live",
      cacheDir: dir,
    });

    expect(report.cases[0]!.judge).toMatchObject({ kind: "failed" });
  });
});

describe("cacheKeysInUse", () => {
  it("is every key the cases asked for once every case finished", async () => {
    const report = await runEvals({ ...metered(), cases: [ALICE, BOB_REFUND], models: { agent: labeledModel(ALICE) }, cacheMode: "live", cacheDir: dir });

    expect(new Set(cacheKeysInUse(report))).toEqual(new Set(readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5))));
  });

  it("is unknown when a case stopped before asking for all its answers", async () => {
    await runEvals({ ...metered(), cases: [ALICE], models: { agent: labeledModel(ALICE) }, cacheMode: "live", cacheDir: dir });
    const replayModel = replayOnlyModel({ provider: PROVIDER, modelId: MODEL_ID });
    const report = await runEvals({ cases: [ALICE, BOB_REFUND], models: { agent: replayModel }, cacheMode: "replay", cacheDir: dir, prices });

    expect(cacheKeysInUse(report)).toBeNull();
  });
});

describe("re-judging a low score", () => {
  const scoreOf = (overall: number) => ({ ...JUDGE_SCORE, overall });
  /** A judge that gives the scores in turn, one per call. */
  const judgeGiving = (...overalls: number[]) => {
    let call = 0;
    return new MockLanguageModelV4({ provider: PROVIDER, modelId: MODEL_ID, doGenerate: async () => answer(scoreOf(overalls[call++]!)) });
  };

  it("judges a reply scored below the gate twice more on the same reply text, each under its own cache key", async () => {
    const judge = judgeGiving(2, 4, 3);
    const report = await runEvals({ ...metered(), cases: [BOB_REFUND], models: { agent: labeledModel(BOB_REFUND), judge }, cacheMode: "live", cacheDir: dir });

    expect(report.cases[0]!.judge).toEqual({ kind: "scored", score: scoreOf(2), rejudges: [scoreOf(4), scoreOf(3)] });
    expect(judge.doGenerateCalls).toHaveLength(3);
    const asked = judge.doGenerateCalls.map((c) => askedText(c));
    expect(new Set(asked).size).toBe(1);
    expect(new Set(report.cases[0]!.cacheKeys).size).toBe(report.cases[0]!.cacheKeys.length);
  });

  it("keeps the first score and records the failed re-judge when a re-judge call throws", async () => {
    let call = 0;
    const judge = new MockLanguageModelV4({
      provider: PROVIDER,
      modelId: MODEL_ID,
      doGenerate: async () => {
        call += 1;
        if (call === 1) return answer(scoreOf(2));
        throw new Error("rate limited");
      },
    });
    const report = await runEvals({ ...metered(), cases: [BOB_REFUND], models: { agent: labeledModel(BOB_REFUND), judge }, cacheMode: "live", cacheDir: dir });

    expect(report.cases[0]!.judge).toMatchObject({ kind: "scored", score: scoreOf(2), rejudgeFailure: { kind: "failed" } });
    expect(report.cases[0]!.judge).not.toHaveProperty("rejudges");
  });

  it("judges a reply at or above the gate once", async () => {
    const judge = judgeGiving(3, 1, 1);
    const report = await runEvals({ ...metered(), cases: [BOB_REFUND], models: { agent: labeledModel(BOB_REFUND), judge }, cacheMode: "live", cacheDir: dir });

    expect(report.cases[0]!.judge).toEqual({ kind: "scored", score: scoreOf(3) });
    expect(judge.doGenerateCalls).toHaveLength(1);
  });

  it("replays all three scores with no network and nothing spent", async () => {
    const live = await runEvals({ ...metered(), cases: [BOB_REFUND], models: { agent: labeledModel(BOB_REFUND), judge: judgeGiving(2, 2, 5) }, cacheMode: "live", cacheDir: dir });
    const replay = replayOnlyModel({ provider: PROVIDER, modelId: MODEL_ID });
    const replayed = await runEvals({ ...metered(), cases: [BOB_REFUND], models: { agent: replay, judge: replay }, cacheMode: "replay", cacheDir: dir });

    expect(replayed.cases[0]!.judge).toEqual(live.cases[0]!.judge);
    expect(replayed.cases[0]!.modelCalls).toBe(0);
    expect(replayed.spend).toBeNull();
  });
});
