import { describe, expect, it } from "vitest";
import { readSettleForm, settleNotice } from "./settle-form";

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
const ID = "0193f1c2-7a4b-7c3d-9e8f-0000000000a1";

describe("readSettleForm", () => {
  it("reads It happened and It didn't happen with the Action they are about", () => {
    expect(readSettleForm(form({ actionId: ID, happened: "yes" }))).toEqual({ actionId: ID, happened: true });
    expect(readSettleForm(form({ actionId: ID, happened: "no" }))).toEqual({ actionId: ID, happened: false });
  });

  it("refuses a form the buttons couldn't have sent", () => {
    expect(readSettleForm(form({ happened: "yes" }))).toBeNull();
    expect(readSettleForm(form({ actionId: "", happened: "yes" }))).toBeNull();
    expect(readSettleForm(form({ actionId: ID }))).toBeNull();
    expect(readSettleForm(form({ actionId: ID, happened: "true" }))).toBeNull();
  });
});

describe("settleNotice", () => {
  it("says nothing once the answer is recorded, and why it wasn't otherwise", () => {
    expect(settleNotice({ settled: true, state: "failed" })).toBeNull();
    expect(settleNotice({ settled: false, why: "not_unknown" })).toMatch(/already settled.*wasn't recorded/);
    expect(settleNotice({ settled: false, why: "unreadable_form" })).toMatch(/Reload the page.*wasn't recorded/);
  });
});
