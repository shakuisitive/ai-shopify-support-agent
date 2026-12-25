import { describe, expect, it } from "vitest";
import { completeAddress } from "./address";

type NewAddress = NonNullable<Parameters<typeof completeAddress>[0]>;

const gb: NewAddress = { line1: "12 Elm Road", line2: null, city: "Leeds", provinceCode: null, postcode: "LS1 4AB", countryCode: "GB" };
const us: NewAddress = { line1: "500 Main St", line2: "Apt 4", city: "Springfield", provinceCode: "IL", postcode: "62701", countryCode: "US" };

describe("completeAddress", () => {
  it("accepts a complete address outside the US without a state", () => {
    expect(completeAddress(gb)).toEqual({
      kind: "complete",
      address: { address1: "12 Elm Road", address2: null, city: "Leeds", provinceCode: null, zip: "LS1 4AB", countryCode: "GB" },
    });
  });

  it("accepts a complete US address and keeps line 2", () => {
    expect(completeAddress(us)).toEqual({
      kind: "complete",
      address: { address1: "500 Main St", address2: "Apt 4", city: "Springfield", provinceCode: "IL", zip: "62701", countryCode: "US" },
    });
  });

  it.each(["USA", "usa", "U.S.A.", "U.S.", "United States", "United States of America"])("counts %j as the US", (countryCode) => {
    expect(completeAddress({ ...us, countryCode })).toMatchObject({ kind: "complete", address: { countryCode: "US" } });
  });

  it("trims every part and upper-cases the country code", () => {
    expect(completeAddress({ ...gb, line1: "  12 Elm Road ", city: " Leeds", countryCode: " gb " })).toMatchObject({
      kind: "complete",
      address: { address1: "12 Elm Road", city: "Leeds", countryCode: "GB" },
    });
  });

  it.each([
    ["Illinois", "IL"],
    ["illinois", "IL"],
    ["  New   York ", "NY"],
    ["ca", "CA"],
    ["District of Columbia", "DC"],
    ["us-il", "IL"],
  ])("turns the US state %j into its code %s", (provinceCode, code) => {
    expect(completeAddress({ ...us, provinceCode })).toMatchObject({ kind: "complete", address: { provinceCode: code } });
  });

  it.each([
    ["no address at all", null],
    ["a missing line 1", { ...gb, line1: null }],
    ["a blank line 1", { ...gb, line1: "   " }],
    ["a missing city", { ...gb, city: null }],
    ["a missing postcode", { ...gb, postcode: null }],
    ["a missing country", { ...gb, countryCode: null }],
    ["a country that is not a two-letter code", { ...gb, countryCode: "United Kingdom" }],
    ["a three-letter code other than USA", { ...gb, countryCode: "GBR" }],
    ["a US address with no state", { ...us, provinceCode: null }],
    ["a US address with a state that is not one", { ...us, provinceCode: "Narnia" }],
    ["a state code with another country's part", { ...us, provinceCode: "CA-IL" }],
  ])("is incomplete for %s", (_name, newAddress) => {
    expect(completeAddress(newAddress as NewAddress | null)).toEqual({ kind: "incomplete" });
  });

  it("keeps a state-like province outside the US as its code and drops one that is not a code", () => {
    expect(completeAddress({ ...gb, countryCode: "CA", provinceCode: "on" })).toMatchObject({ address: { provinceCode: "ON" } });
    expect(completeAddress({ ...gb, countryCode: "CA", provinceCode: "CA-ON" })).toMatchObject({ address: { provinceCode: "ON" } });
    expect(completeAddress({ ...gb, countryCode: "CA", provinceCode: "Ontario" })).toMatchObject({ address: { provinceCode: null } });
  });
});
