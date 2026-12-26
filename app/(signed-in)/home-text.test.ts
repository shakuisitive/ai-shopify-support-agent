import { describe, expect, it } from "vitest";
import { ticketsNeedYouLabel } from "./home-text";

describe("ticketsNeedYouLabel", () => {
  it("reads in the singular for exactly one Ticket", () => {
    expect(ticketsNeedYouLabel(1)).toBe("Ticket needs you");
  });

  it("reads in the plural for none", () => {
    expect(ticketsNeedYouLabel(0)).toBe("Tickets need you");
  });

  it("reads in the plural for more than one", () => {
    expect(ticketsNeedYouLabel(2)).toBe("Tickets need you");
  });
});
