import { describe, expect, it } from "vitest";
import { ACTION_STATES, WITHDRAWAL_REASONS } from "../db/schema";
import { REJECT_REASONS } from "../ledger/audit-entries";
import { ACTION_KINDS } from "../store/actions";
import { ACTION_KIND_TEXT, ACTION_STATE_TEXT, CHANGED_FIELD_TEXT, changedFieldText, REJECT_REASON_TEXT, WITHDRAWAL_REASON_TEXT } from "./words";

describe("plain words for Operators", () => {
  it("names every Action state, and nothing else", () => {
    expect(Object.keys(ACTION_STATE_TEXT).sort()).toEqual([...ACTION_STATES].sort());
    expect(ACTION_STATE_TEXT.unknown).toBe("Not sure it happened");
  });

  it("names every reason an Action is withdrawn, and nothing else", () => {
    expect(Object.keys(WITHDRAWAL_REASON_TEXT).sort()).toEqual([...WITHDRAWAL_REASONS].sort());
    expect(WITHDRAWAL_REASON_TEXT.operator_reply).toBe("Someone replied from Gmail");
    expect(WITHDRAWAL_REASON_TEXT.change_did_not_succeed).toBe("The change before it didn't go through, or may not have");
  });

  it("names every Action kind, and nothing else", () => {
    expect(Object.keys(ACTION_KIND_TEXT).sort()).toEqual([...ACTION_KINDS].sort());
    expect(ACTION_KIND_TEXT.update_shipping_address).toBe("Address change");
  });

  it("names every reason an Operator may reject a plan for, and nothing else", () => {
    expect(Object.keys(REJECT_REASON_TEXT).sort()).toEqual([...REJECT_REASONS].sort());
    expect(REJECT_REASON_TEXT.policy_disallows).toBe("The Store policy doesn't allow this");
  });

  it("names what changed on an order in plain words, keeping a field it has no words for as it is", () => {
    expect(changedFieldText("refundWindow")).toBe("The refund window closed");
    expect(changedFieldText("latestTrackingEvent")).toBe("The carrier posted a new tracking update");
    expect(changedFieldText("fulfillmentDisplayStatus")).toBe("A shipment's delivery status changed");
    expect(changedFieldText("shippingAddress")).toBe("The shipping address changed");
    expect(changedFieldText("giftMessage")).toBe("giftMessage");
    expect(changedFieldText("toString")).toBe("toString");
  });

  it("gives no two values the same words", () => {
    for (const words of [ACTION_STATE_TEXT, WITHDRAWAL_REASON_TEXT, ACTION_KIND_TEXT, REJECT_REASON_TEXT, CHANGED_FIELD_TEXT]) {
      const texts = Object.values(words);
      expect(new Set(texts).size).toBe(texts.length);
    }
  });
});
