import { describe, expect, it } from "vitest";
import { agentConfig } from "./config";
import { capHistory, readThreadFacts, type ThreadMessage } from "./thread";

const limits = agentConfig.historyCap;

const msg = (text: string, over: Partial<ThreadMessage> = {}): ThreadMessage => ({
  direction: "inbound",
  newContent: text,
  hasAttachment: false,
  bodyTruncated: false,
  ...over,
});
/** Messages "m1".."mN", alternating inbound/outbound ending on inbound. */
const thread = (n: number) =>
  Array.from({ length: n }, (_, i) => msg(`m${i + 1}`, { direction: (n - i) % 2 === 1 ? "inbound" : "outbound" }));

describe("capHistory", () => {
  it.each([
    { name: "empty thread", messages: [], kept: 0, dropped: 0 },
    { name: "exactly at the message limit", messages: thread(8), kept: 8, dropped: 0 },
    { name: "one over the message limit", messages: thread(9), kept: 8, dropped: 1 },
    { name: "far over the message limit", messages: thread(20), kept: 8, dropped: 12 },
  ])("$name", ({ messages, kept, dropped }) => {
    const out = capHistory(messages, limits);
    expect(out.messages).toHaveLength(kept);
    expect(out.droppedCount).toBe(dropped);
    expect(out.marker).toBe(dropped ? `[${dropped} earlier messages not shown]` : null);
    expect(out.floorCodes).toEqual(dropped ? ["history_truncated"] : []);
  });

  it("keeps the newest messages, oldest first, unmodified", () => {
    const messages = thread(10);
    expect(capHistory(messages, limits).messages).toEqual(messages.slice(2));
  });

  it("is exactly at the character limit without dropping", () => {
    const messages = [msg("a".repeat(16_000), { direction: "outbound" }), msg("b".repeat(16_000))];
    expect(capHistory(messages, limits).droppedCount).toBe(0);
  });

  it("drops a whole older message that is one character over the character limit", () => {
    const messages = [msg("a".repeat(16_001), { direction: "outbound" }), msg("b".repeat(16_000))];
    const out = capHistory(messages, limits);
    expect(out.messages).toEqual([messages[1]]);
    expect(out.droppedCount).toBe(1);
  });

  it("keeps a newest inbound message that alone exceeds the character limit", () => {
    const messages = [msg("old"), msg("x".repeat(40_000))];
    const out = capHistory(messages, limits);
    expect(out.messages).toEqual([messages[1]]);
    expect(out.floorCodes).toEqual(["history_truncated"]);
  });

  it("keeps the newest inbound message and anything after it when a later outbound message fills the limit", () => {
    const messages = [msg("old"), msg("in"), msg("o".repeat(32_000), { direction: "outbound" })];
    const out = capHistory(messages, limits);
    expect(out.messages).toEqual(messages.slice(1));
    expect(out.droppedCount).toBe(1);
  });

  it("holds no count other than the marker's", () => {
    const out = capHistory(thread(30), limits);
    expect(JSON.stringify(out.messages)).not.toMatch(/\d{4}-\d\d-\d\d|[0-9a-f]{8}-[0-9a-f]{4}/);
    expect(out.marker).toBe("[22 earlier messages not shown]");
  });
});

describe("readThreadFacts", () => {
  it("reads the inbound count and flags from messages the cap would drop", () => {
    const messages = [
      msg("old", { hasAttachment: true, bodyTruncated: true }),
      ...thread(9).slice(1).map((m) => ({ ...m, direction: "outbound" as const })),
      msg("newest"),
    ];
    expect(capHistory(messages, limits).droppedCount).toBeGreaterThan(0);
    expect(readThreadFacts({ messages })).toEqual({ inboundCount: 2, hasAttachment: true, bodyTruncated: true });
  });

  it("is all zero and false for an empty thread", () => {
    expect(readThreadFacts({ messages: [] })).toEqual({ inboundCount: 0, hasAttachment: false, bodyTruncated: false });
  });
});
