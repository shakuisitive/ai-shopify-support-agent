import { describe, expect, it } from "vitest";
import { countText, plural } from "./count-text";

describe("countText", () => {
  it("prints a count with thousands separators", () => {
    expect(countText(0)).toBe("0");
    expect(countText(1_200)).toBe("1,200");
  });
});

describe("plural", () => {
  it("uses the singular noun only for exactly one", () => {
    expect(plural(1, "Ticket", "Tickets")).toBe("1 Ticket");
    expect(plural(0, "Ticket", "Tickets")).toBe("0 Tickets");
    expect(plural(3, "Ticket", "Tickets")).toBe("3 Tickets");
    expect(plural(1_200, "Ticket", "Tickets")).toBe("1,200 Tickets");
  });
});
