import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateText, Output, tool } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { CacheMissError, cachedModel, pruneCache } from "./model-cache";

const USAGE = {
  inputTokens: { total: 120, noCache: 100, cacheRead: 20, cacheWrite: undefined },
  outputTokens: { total: 30, text: 30, reasoning: 0 },
  raw: { input_tokens: 120, output_tokens: 30, cached_tokens: 20 },
};

const reply = (text: string) => ({
  content: [{ type: "text" as const, text }],
  finishReason: { unified: "stop" as const, raw: "stop" },
  usage: USAGE,
  warnings: [],
});

const mockModel = (text = "Your order shipped.", modelId = "test-model") =>
  new MockLanguageModelV4({ provider: "openai.responses", modelId, doGenerate: async () => reply(text) });

const lookupOrder = (schema: z.ZodType = z.object({ orderNumber: z.string() })) =>
  tool({ description: "Look up an order", inputSchema: schema, execute: async () => ({ status: "shipped" }) });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "model-cache-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const entries = () => readdirSync(dir).sort();

describe("cachedModel", () => {
  type CallOverrides = {
    prompt?: string;
    temperature?: number;
    providerOptions?: Parameters<typeof generateText>[0]["providerOptions"];
    headers?: Record<string, string>;
    tools?: Parameters<typeof generateText>[0]["tools"];
    output?: z.ZodType;
    modelId?: string;
  };

  /** Runs the base call once in `fresh` mode with the change applied. */
  async function callWith(over: CallOverrides = {}) {
    const text = over.output ? JSON.stringify({ status: "shipped" }) : "Your order shipped.";
    await generateText({
      model: cachedModel({ model: mockModel(text, over.modelId), dir, mode: "fresh" }),
      system: "Be brief.",
      prompt: over.prompt ?? "Where is #5001?",
      temperature: over.temperature ?? 0,
      tools: over.tools ?? { lookupOrder: lookupOrder() },
      ...(over.providerOptions ? { providerOptions: over.providerOptions } : {}),
      ...(over.headers ? { headers: over.headers } : {}),
      ...(over.output ? { output: Output.object({ schema: over.output }) } : {}),
    });
  }

  it("gives the same call the same key, so two identical calls leave one entry", async () => {
    await callWith();
    await callWith();

    expect(entries()).toHaveLength(1);
    expect(entries()[0]).toMatch(/^[0-9a-f]{64}\.json$/);
  });

  it("keeps the key when only request headers change, so an SDK upgrade's user agent can't void the cache", async () => {
    await callWith();
    await callWith({ headers: { "x-request-id": "abc-123", "user-agent": "ai/99.0.0" } });

    expect(entries()).toHaveLength(1);
  });

  it.each<[string, CallOverrides]>([
    ["the prompt", { prompt: "Where is #5002?" }],
    ["a model setting", { temperature: 0.7 }],
    ["a provider option", { providerOptions: { openai: { reasoningEffort: "high" } } }],
    ["the model id", { modelId: "other-model" }],
    ["a tool's description", { tools: { lookupOrder: tool({ description: "Find an order", inputSchema: z.object({ orderNumber: z.string() }) }) } }],
    ["a tool's schema", { tools: { lookupOrder: lookupOrder(z.object({ orderNumber: z.string(), email: z.string() })) } }],
    ["the output schema", { output: z.object({ status: z.string() }) }],
  ])("changes the key when %s changes", async (_what, over) => {
    await callWith();
    await callWith(over);

    expect(entries()).toHaveLength(2);
  });

  const ask = (model: ReturnType<typeof cachedModel>) =>
    generateText({ model, prompt: "Where is #5001?", tools: { lookupOrder: lookupOrder() } });

  it("fails a replay with no recorded entry and never calls the model", async () => {
    const inner = mockModel();

    await expect(ask(cachedModel({ model: inner, dir, mode: "replay" }))).rejects.toThrow(CacheMissError);
    expect(inner.doGenerateCalls).toHaveLength(0);
  });

  it("answers a second live call from the cache with zero model calls", async () => {
    const first = await ask(cachedModel({ model: mockModel(), dir, mode: "live" }));
    const inner = mockModel("A different answer.");

    const second = await ask(cachedModel({ model: inner, dir, mode: "live" }));

    expect(inner.doGenerateCalls).toHaveLength(0);
    expect(second.text).toBe("Your order shipped.");
    expect(second.usage).toEqual(first.usage);
    expect(second.finishReason).toBe("stop");
  });

  it("replays a recorded entry offline", async () => {
    await ask(cachedModel({ model: mockModel(), dir, mode: "live" }));
    const inner = mockModel("A different answer.");

    const replayed = await ask(cachedModel({ model: inner, dir, mode: "replay" }));

    expect(inner.doGenerateCalls).toHaveLength(0);
    expect(replayed.text).toBe("Your order shipped.");
  });

  it("calls the model again in fresh mode and records the new answer", async () => {
    await ask(cachedModel({ model: mockModel(), dir, mode: "live" }));
    const inner = mockModel("A newer answer.");

    const fresh = await ask(cachedModel({ model: inner, dir, mode: "fresh" }));
    const replayed = await ask(cachedModel({ model: mockModel("unused"), dir, mode: "replay" }));

    expect(inner.doGenerateCalls).toHaveLength(1);
    expect(fresh.text).toBe("A newer answer.");
    expect(replayed.text).toBe("A newer answer.");
  });

  it("records the response content, finish reason and raw usage in the entry", async () => {
    await ask(cachedModel({ model: mockModel(), dir, mode: "live" }));

    const entry = JSON.parse(readFileSync(join(dir, entries()[0]!), "utf8"));

    expect(entry).toEqual({
      provider: "openai.responses",
      modelId: "test-model",
      content: [{ type: "text", text: "Your order shipped." }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 120, noCache: 100, cacheRead: 20 },
        outputTokens: { total: 30, text: 30, reasoning: 0 },
        raw: { input_tokens: 120, output_tokens: 30, cached_tokens: 20 },
      },
    });
  });
});

describe("pruneCache", () => {
  const askAbout = (prompt: string, mode: "live" | "replay", onKey: (key: string) => void = () => {}) =>
    generateText({ model: cachedModel({ model: mockModel(), dir, mode, onCall: ({ key }) => onKey(key) }), prompt });

  it("removes the entries no call used and keeps the ones that were", async () => {
    const used: string[] = [];
    await askAbout("Where is #5001?", "live", (key) => used.push(key));
    await askAbout("Where is #5002?", "live");

    const removed = pruneCache(dir, used);

    expect(removed).toHaveLength(1);
    expect(entries()).toEqual([`${used[0]}.json`]);
    await expect(askAbout("Where is #5001?", "replay")).resolves.toMatchObject({ text: "Your order shipped." });
    await expect(askAbout("Where is #5002?", "replay")).rejects.toThrow(CacheMissError);
  });

  it("leaves files that are not entries alone", () => {
    writeFileSync(join(dir, "README.md"), "notes");

    expect(pruneCache(dir, [])).toEqual([]);
    expect(entries()).toEqual(["README.md"]);
  });
});

describe("cachedModel samples", () => {
  const ask = (mode: "fresh" | "replay", sample?: number) =>
    generateText({ model: cachedModel({ model: mockModel(), dir, mode, ...(sample === undefined ? {} : { sample }) }), prompt: "Score this reply." });

  it("keeps the key of a first sample the same as a call with no sample, so recorded answers still replay", async () => {
    await ask("fresh");
    await ask("fresh", 1);
    expect(entries()).toHaveLength(1);
  });

  it("records each later sample of the same call under its own key, and replays each one", async () => {
    await ask("fresh");
    await ask("fresh", 2);
    await ask("fresh", 3);
    expect(entries()).toHaveLength(3);

    await expect(ask("replay", 2)).resolves.toBeDefined();
    await expect(ask("replay", 4)).rejects.toBeInstanceOf(CacheMissError);
  });
});
