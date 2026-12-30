import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";
import { readTextIfExists } from "./read-text";

/** A provider model the cache can wrap. */
export type CacheableModel = Parameters<typeof wrapLanguageModel>[0]["model"];

type WrapGenerate = NonNullable<LanguageModelMiddleware["wrapGenerate"]>;
type CallOptions = Parameters<WrapGenerate>[0]["params"];
type GenerateResult = Awaited<ReturnType<WrapGenerate>>;

/**
 * `live` reads an entry and records one on a miss, `fresh` always calls the model and records
 * the answer, `replay` never calls the model and throws on a miss.
 */
export type CacheMode = "live" | "fresh" | "replay";

/** What one cache file holds: enough of the model's answer for the SDK to rebuild the result. */
export interface CacheEntry {
  provider: string;
  modelId: string;
  content: GenerateResult["content"];
  structuredOutputText?: string;
  finishReason: GenerateResult["finishReason"];
  usage: GenerateResult["usage"];
}

/** One generate call through the cache: its key, whether the cache or the model answered it, and its usage. */
export interface CacheCall {
  key: string;
  answeredBy: "cache" | "model";
  /** As recorded for a cache answer, as reported for a model answer. */
  usage: GenerateResult["usage"];
}

export class CacheMissError extends Error {
  constructor(readonly key: string) {
    super(`No recorded model response for cache key ${key}; run live to record it`);
    this.name = "CacheMissError";
  }
}

/**
 * Wraps a model so each generate call is answered from, or recorded to, one JSON file per key in
 * `dir`. The key covers every call option that reaches the provider (prompt, tools with their
 * schemas, output schema, settings), plus the provider and model id, so any change to them misses
 * instead of replaying a stale answer. A `sample` above 1 is added to the key, so the same call can
 * be recorded more than once (a reply judged again); sample 1 keys as a call with no sample. Streaming
 * isn't cached, so it is refused.
 */
export function cachedModel({
  model,
  dir,
  mode,
  onCall,
  sample = 1,
}: {
  model: CacheableModel;
  dir: string;
  mode: CacheMode;
  /** Told about every answered call; a replay miss throws instead. */
  onCall?: (call: CacheCall) => void;
  /** Which recording of the same call this is, from 1. */
  sample?: number;
}) {
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      wrapGenerate: async ({ doGenerate, params, model: inner }) => {
        const key = cacheKey(inner.provider, inner.modelId, params, sample);
        const file = join(dir, `${key}.json`);

        if (mode !== "fresh") {
          const entry = readEntry(file);
          if (entry) {
            onCall?.({ key, answeredBy: "cache", usage: entry.usage });
            return fromEntry(entry);
          }
          if (mode === "replay") throw new CacheMissError(key);
        }

        const result = await doGenerate();
        const entry: CacheEntry = { provider: inner.provider, modelId: inner.modelId, ...answerOf(result) };
        mkdirSync(dir, { recursive: true });
        writeFileSync(file, `${JSON.stringify(entry, null, 2)}\n`);
        onCall?.({ key, answeredBy: "model", usage: result.usage });
        return result;
      },
      wrapStream: async () => {
        throw new Error("The model cache only supports generate calls, not streaming");
      },
    },
  });
}

/** SHA-256 of a canonical JSON of the provider, the model id and the call options. */
function cacheKey(provider: string, modelId: string, params: CallOptions, sample: number): string {
  // The abort signal is a live handle and headers are transport, not part of what is asked. The SDK
  // puts its own version in the user agent, so keying on headers would void the cache on upgrade.
  const { abortSignal: _abortSignal, headers: _headers, ...options } = params;
  const canonical = canonicalJson(sample === 1 ? { provider, modelId, options } : { provider, modelId, options, sample });
  return createHash("sha256").update(canonical).digest("hex");
}

/** JSON with object keys sorted at every depth and undefined members dropped. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalise(value));
}

function normalise(value: unknown): unknown {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Uint8Array) return { $bytes: Buffer.from(value).toString("base64") };
  if (value instanceof URL) return { $url: value.href };
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : normalise(item)));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const name of Object.keys(value).sort()) {
      const member = (value as Record<string, unknown>)[name];
      if (member !== undefined) out[name] = normalise(member);
    }
    return out;
  }
  throw new Error(`Cannot build a cache key from a ${typeof value} value`);
}

function readEntry(file: string): CacheEntry | undefined {
  const text = readTextIfExists(file);
  return text === null ? undefined : (JSON.parse(text) as CacheEntry);
}

/** The recorded part of a result: what the SDK needs to rebuild it, and nothing transport-level. */
function answerOf(from: Omit<CacheEntry, "provider" | "modelId">): Omit<CacheEntry, "provider" | "modelId"> {
  return {
    content: from.content,
    ...(from.structuredOutputText === undefined ? {} : { structuredOutputText: from.structuredOutputText }),
    finishReason: from.finishReason,
    usage: from.usage,
  };
}

function fromEntry(entry: CacheEntry): GenerateResult {
  return { ...answerOf(entry), warnings: [] };
}

const ENTRY_FILE = /^([0-9a-f]{64})\.json$/;

/**
 * Deletes every entry in `dir` whose key is not in `used`, and returns the deleted keys. Other files
 * are left alone. Only a run over every eval case knows which entries are still needed.
 */
export function pruneCache(dir: string, used: Iterable<string>): string[] {
  const keep = new Set(used);
  const removed: string[] = [];
  for (const file of readdirSync(dir)) {
    const key = ENTRY_FILE.exec(file)?.[1];
    if (key === undefined || keep.has(key)) continue;
    rmSync(join(dir, file));
    removed.push(key);
  }
  return removed;
}
