import { describe, expect, it } from "vitest";
import type { Speed } from "./figures";
import { speedBlock } from "./speed-text";

const MINUTE = 60_000;
const speed = (over: Partial<Speed> = {}): Speed => ({
  replied: 0,
  medianMs: null,
  p90Ms: null,
  awaitingFirstReply: 0,
  closedWithoutReply: 0,
  ...over,
});

describe("speedBlock", () => {
  it("prints the median and p90 waits in plain units, with the Tickets they are over", () => {
    expect(speedBlock(speed({ replied: 3, medianMs: 2 * MINUTE, p90Ms: 65 * MINUTE }))).toEqual({
      median: "2 min",
      p90: "1 h 05 min",
      repliedLine: "over 3 Tickets with a reply",
      awaitingLine: "0 awaiting first reply",
      closedLine: "0 closed without a reply",
    });
  });

  it("shows a dash for both waits when no Ticket has a reply", () => {
    const block = speedBlock(speed({ awaitingFirstReply: 2, closedWithoutReply: 1 }));

    expect(block).toMatchObject({ median: "—", p90: "—", repliedLine: "no Ticket has a reply yet" });
    expect(block.awaitingLine).toBe("2 awaiting first reply");
    expect(block.closedLine).toBe("1 closed without a reply");
  });

  it("says Ticket for exactly one", () => {
    expect(speedBlock(speed({ replied: 1, medianMs: 0, p90Ms: 0 }))).toMatchObject({
      median: "under 1 min",
      repliedLine: "over 1 Ticket with a reply",
    });
  });
});
