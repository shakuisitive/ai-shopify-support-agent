import { describe, expect, it } from "vitest";
import { emptyListText, listHref, listNeighbours, queueFromParam, routeFilterFromParam, ticketHref } from "./queues";

const TICKET = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";

describe("routeFilterFromParam", () => {
  it.each([
    ["auto", "auto"],
    ["approval", "approval"],
    ["escalate", "escalate"],
    ["all", "all"],
    [undefined, "all"],
    ["sideways", "all"],
    [["approval", "auto"], "all"],
  ] as [string | string[] | undefined, string][])("reads %j as %s", (value, filter) => {
    expect(routeFilterFromParam(value)).toBe(filter);
  });
});

describe("list links", () => {
  it("keeps the queue and drops the route when every route is shown", () => {
    expect(listHref({ queue: "answered", route: "all" })).toBe("/?queue=answered");
    expect(ticketHref(TICKET, "answered")).toBe(`/tickets/${TICKET}?queue=answered`);
  });

  it("carries the Route filter beside the queue, so opening a Ticket keeps the filtered list", () => {
    expect(listHref({ queue: "all", route: "escalate" })).toBe("/?queue=all&route=escalate");
    expect(ticketHref(TICKET, "needs_operator", "escalate")).toBe(`/tickets/${TICKET}?queue=needs_operator&route=escalate`);
  });

  it("keeps the open Ticket when a Route chip is picked on its page", () => {
    expect(listHref({ queue: "all", route: "auto", ticketId: TICKET })).toBe(`/tickets/${TICKET}?queue=all&route=auto`);
  });

  it("reads back what it wrote", () => {
    const params = new URLSearchParams(listHref({ queue: "awaiting_approval", route: "approval" }).split("?")[1]);
    expect(queueFromParam(params.get("queue") ?? undefined, "all")).toBe("awaiting_approval");
    expect(routeFilterFromParam(params.get("route") ?? undefined)).toBe("approval");
  });
});

describe("emptyListText", () => {
  it("says the queue is empty with every route shown, and names the Route when one is picked", () => {
    expect(emptyListText("needs_operator", "all")).toBe("Nothing needs you right now");
    expect(emptyListText("needs_operator", "auto")).toBe("No Auto Tickets here");
  });
});

describe("listNeighbours", () => {
  const ids = ["t1", "t2", "t3"];

  it("links the Tickets either side of the open one, in the list's order, keeping the queue and Route filter", () => {
    expect(listNeighbours({ ticketIds: ids, selectedTicketId: "t2", queue: "awaiting_approval", route: "approval" })).toEqual({
      previous: "/tickets/t1?queue=awaiting_approval&route=approval",
      next: "/tickets/t3?queue=awaiting_approval&route=approval",
    });
  });

  it("has nothing past the first and last Tickets", () => {
    expect(listNeighbours({ ticketIds: ids, selectedTicketId: "t1", queue: "all", route: "all" })).toEqual({
      previous: null,
      next: "/tickets/t2?queue=all",
    });
    expect(listNeighbours({ ticketIds: ids, selectedTicketId: "t3", queue: "all", route: "all" }).next).toBeNull();
  });

  it("starts at the first Ticket when none of the list is open", () => {
    for (const selectedTicketId of [null, "elsewhere"]) {
      expect(listNeighbours({ ticketIds: ids, selectedTicketId, queue: "all", route: "all" })).toEqual({
        previous: null,
        next: "/tickets/t1?queue=all",
      });
    }
  });

  it("has nowhere to go in an empty list", () => {
    expect(listNeighbours({ ticketIds: [], selectedTicketId: null, queue: "all", route: "auto" })).toEqual({ previous: null, next: null });
  });
});
