import { describe, expect, it } from "vitest";
import { parsePolicy } from "./loader";

const ok = `# Store policy

## Returns {#returns}
Return within 30 days.

## Shipping {#shipping}
We ship in 2 days.
`;

describe("parsePolicy", () => {
  it("builds an index of ids and titles and looks sections up by id", () => {
    const p = parsePolicy(ok);
    expect(p.index).toEqual([
      { id: "returns", title: "Returns" },
      { id: "shipping", title: "Shipping" },
    ]);
    expect(p.getSection("returns")).toEqual({ id: "returns", title: "Returns", text: "Return within 30 days." });
    expect(p.getSection("nope")).toBeUndefined();
  });

  it("fails on a duplicate id", () => {
    expect(() => parsePolicy(ok + "\n## Again {#returns}\nText.\n")).toThrow(/duplicate.*returns/i);
  });

  it("fails on an empty section", () => {
    expect(() => parsePolicy("## Returns {#returns}\n\n## Shipping {#shipping}\nText.\n")).toThrow(/returns.*empty/i);
  });

  it("fails on text outside any section", () => {
    expect(() => parsePolicy("Stray text.\n\n## Returns {#returns}\nText.\n")).toThrow(/before the first section/i);
  });

  it("fails on a heading with no id", () => {
    expect(() => parsePolicy("## Returns\nText.\n")).toThrow(/no id.*Returns/i);
  });
});
