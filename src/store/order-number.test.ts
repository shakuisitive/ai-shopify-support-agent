import { describe, expect, it } from "vitest";
import { normaliseOrderNumber, splitOrderNumbers } from "./order-number";

describe("normaliseOrderNumber", () => {
  it.each([
    ["#5001", "#5001"],
    ["5001", "#5001"],
    ["order 5001", "#5001"],
    ["Order #5001", "#5001"],
    ["  ORDER   #5001  ", "#5001"],
    ["where is order #5001?", "#5001"],
  ])("%j gives %j", (raw, expected) => {
    expect(normaliseOrderNumber(raw)).toBe(expected);
  });

  it.each(["", "hello", "#", "order", "12", "#50a1", "5001 5002"])("%j gives none", (raw) => {
    expect(normaliseOrderNumber(raw)).toBeNull();
  });
});

describe("splitOrderNumbers", () => {
  it.each([
    ["#5001", ["#5001"]],
    ["order 5001", ["#5001"]],
    ["5001 and 5002", ["#5001", "#5002"]],
    ["#5001, #5002 & 5003", ["#5001", "#5002", "#5003"]],
    ["5001 5001", ["#5001", "#5001"]],
    ["", []],
    ["hello", []],
    ["12", []],
    ["#50a1", []],
  ])("%j gives %j", (raw, expected) => {
    expect(splitOrderNumbers(raw)).toEqual(expected);
  });
});
