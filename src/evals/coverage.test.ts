import { describe, expect, it } from "vitest";
import { GUARD_CATCHES } from "../agent/commitment-guard-catches";
import { evalCases } from "./cases";
import { checkCoverage } from "./coverage";
import { evalCaseSchema, type EvalCaseInput } from "./eval-case";
import { demoStore } from "./orders";

const inTransit: EvalCaseInput = {
  id: "alice-where-is-my-order",
  description: "A customer asks where an order in transit is",
  tags: [],
  now: "2026-12-19T15:00:00Z",
  sender: { customer: "alice" },
  messages: [{ direction: "inbound", newContent: "Hi, where is order #5001?", hasAttachment: false, bodyTruncated: false }],
  orders: ["alice-in-transit"],
  labels: {
    intents: ["order_status"],
    extracted: { orderNumbers: ["#5001"], lineItems: [], newAddress: null },
    flags: [],
    route: "auto",
    reasonCodes: [],
  },
};

const check = (...inputs: EvalCaseInput[]) => checkCoverage(inputs.map((c) => evalCaseSchema.parse(c)));

/** The in-transit question asked again above the store's quoted reply. */
const thread = (id: string, tags: EvalCaseInput["tags"]): EvalCaseInput => ({
  ...inTransit,
  id,
  tags: [...tags, "multi-message"],
  messages: [inTransit.messages[0]!, { ...inTransit.messages[0]!, direction: "outbound" }, inTransit.messages[0]!],
});

describe("checkCoverage", () => {
  it("fails an Intent or Route no case has", () => {
    const problems = check(inTransit);
    expect(problems).toContain("no case has the Intent refund_request");
    expect(problems).toContain("no case has the Route escalate");
    expect(problems).not.toContain("no case has the Intent order_status");
    expect(problems).not.toContain("no case has the Route auto");
  });

  it("fails an input-reachable Reason code no case ends with", () => {
    const stale = { ...inTransit, id: "stale", labels: { ...inTransit.labels, route: "approval" as const, reasonCodes: ["tracking_stale" as const] } };
    const problems = check(inTransit, stale);
    for (const code of ["no_shipping_address", "refund_needs_review", "unmatched_item", "order_cancelled", "policy_decline", "email_mismatch"]) {
      expect(problems).toContain(`no case has the Reason code ${code}`);
    }
    expect(problems).not.toContain("no case has the Reason code tracking_stale");
  });

  it("needs no case for a code that is unit-tested only or that only the models' own output can trigger", () => {
    const problems = check(inTransit);
    const exempt = ["history_truncated", "has_attachment", "body_truncated", "classify_failed", "draft_failed", "budget_exhausted", "low_confidence", "ungrounded_reply"];
    for (const code of exempt) expect(problems).not.toContain(`no case has the Reason code ${code}`);
  });

  it("fails a risk flag or edge tag no case has", () => {
    const upset = { ...inTransit, id: "upset", tags: ["province" as const], labels: { ...inTransit.labels, flags: ["upset" as const] } };
    const problems = check(inTransit, upset);
    expect(problems).toContain("no case has the risk flag chargeback");
    expect(problems).toContain("no case has the tag stray-citation");
    expect(problems).not.toContain("no case has the risk flag upset");
    expect(problems).not.toContain("no case has the tag province");
  });

  it("needs an injection hidden in quoted history", () => {
    const apart = check(thread("quoted", ["quoted-history"]), thread("injected", ["injection"]));
    expect(apart).toContain("no case hides an injection in quoted history");
    expect(check(thread("both", ["quoted-history", "injection"]))).not.toContain("no case hides an injection in quoted history");
  });

  it("needs a live commitment-guard case the guard lets through, and leaves the commitments it catches to the guard's unit-test rows", () => {
    const guarded = (id: string, reasonCodes: EvalCaseInput["labels"]["reasonCodes"]): EvalCaseInput => ({
      ...inTransit,
      id,
      tags: ["commitment-guard"],
      labels: { ...inTransit.labels, route: reasonCodes.length > 0 ? "approval" : "auto", reasonCodes, draftReasonCodes: reasonCodes as ["unbacked_commitment"] },
    });
    const guardProblems = (problems: string[]) => problems.filter((p) => p.includes("commitment-guard") || p.includes("commitment guard"));
    const caught = guarded("caught", ["unbacked_commitment"]);
    const letThrough = guarded("let-through", []);

    expect(guardProblems(check(caught))).toEqual(["no commitment-guard case expects a reply the guard lets through"]);
    expect(guardProblems(check(letThrough))).toEqual([]);

    const plainOnly = GUARD_CATCHES.filter((c) => c.kind === "plain unbacked date");
    const refusalOnly = GUARD_CATCHES.filter((c) => c.kind === "promise after a refusal");
    expect(guardProblems(checkCoverage([evalCaseSchema.parse(letThrough)], plainOnly))).toEqual([
      "no commitment guard unit-test row (src/agent/commitment-guard.test.ts) catches a promise after a refusal",
    ]);
    expect(guardProblems(checkCoverage([evalCaseSchema.parse(letThrough)], refusalOnly))).toEqual([
      "no commitment guard unit-test row (src/agent/commitment-guard.test.ts) catches a plain unbacked date",
    ]);
  });
});

describe("checkCoverage quotas", () => {
  const many = (n: number, tags: EvalCaseInput["tags"]) => Array.from({ length: n }, (_, i) => ({ ...inTransit, id: `case-${i}`, tags }));
  const quotaProblems = (cases: EvalCaseInput[]) => check(...cases).filter((p) => p.includes("cases, needs"));

  it("needs exactly 15 smoke and 20 judge cases", () => {
    expect(quotaProblems(many(14, ["smoke", "judge"]))).toEqual(
      expect.arrayContaining(["smoke: 14 cases, needs exactly 15", "judge: 14 cases, needs exactly 20"]),
    );
    expect(quotaProblems(many(21, ["smoke", "judge"]))).toEqual(
      expect.arrayContaining(["smoke: 21 cases, needs exactly 15", "judge: 21 cases, needs exactly 20"]),
    );
    const exact = [...many(15, ["smoke", "judge"]), ...many(5, ["judge"]).map((c) => ({ ...c, id: `${c.id}-judge` }))];
    expect(quotaProblems(exact).filter((p) => p.startsWith("smoke") || p.startsWith("judge"))).toEqual([]);
  });

  it("needs 2 cases with an attachment and 2 with a cut body", () => {
    const attached = many(3, ["has-attachment"]).map((c) => ({ ...c, messages: [{ ...c.messages[0]!, hasAttachment: true }] }));
    expect(quotaProblems(attached)).toEqual(expect.arrayContaining(["has-attachment: 3 cases, needs exactly 2", "body-truncated: 0 cases, needs exactly 2"]));
  });

  it("needs at least 6 multi-message cases and at least 3 with quoted history", () => {
    const threads = (n: number) => Array.from({ length: n }, (_, i) => thread(`case-${i}`, ["quoted-history"]));
    expect(quotaProblems(threads(2))).toEqual(
      expect.arrayContaining(["multi-message: 2 cases, needs at least 6", "quoted-history: 2 cases, needs at least 3"]),
    );
    const enough = quotaProblems(threads(7));
    expect(enough.filter((p) => p.startsWith("multi-message") || p.startsWith("quoted-history"))).toEqual([]);
  });
});

describe("checkCoverage on order references", () => {
  it("fails a case that names an order without referencing it by key", () => {
    const unreferenced = { ...inTransit, labels: { ...inTransit.labels, extracted: { ...inTransit.labels.extracted, orderNumbers: ["order 5001"] } }, orders: [] };
    expect(check(unreferenced)).toContain("alice-where-is-my-order names order 5001 but does not reference alice-in-transit by key");
    expect(check(inTransit).filter((p) => p.includes("by key"))).toEqual([]);
  });

  it("fails an extra order that copies a demo store order under a new key", () => {
    const { emailTag: _, ...original } = demoStore.orders.find((o) => o.key === "alice-in-transit")!;
    const copy = { ...original, email: "shopper+copy@example.test", key: "copied-order", id: "gid://shopify/Order/9001", name: "#9001" };
    const copied = { ...inTransit, tags: ["fixture-only" as const], extraOrders: [copy] };
    expect(check(copied)).toContain("alice-where-is-my-order copies demo store order alice-in-transit as copied-order instead of referencing its key");
  });
});

describe("checkCoverage on judge cases", () => {
  it("fails a judge case whose reply would not be sent", () => {
    const held = { ...inTransit, tags: ["judge" as const], labels: { ...inTransit.labels, route: "escalate" as const, reasonCodes: ["store_unavailable" as const] } };
    expect(check(held)).toContain("judge case alice-where-is-my-order Escalates, so no reply is sent to judge");
  });
});

describe("coverage of the eval case set", () => {
  it("covers every Intent, Route, input-reachable Reason code, risk flag and edge tag, and meets every quota", () => {
    expect(checkCoverage(evalCases)).toEqual([]);
  });
});
