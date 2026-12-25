import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findLeak } from "../evals/fixture-record";

const dir = join(__dirname, "shopify", "fixtures");
const domain = process.env.SHOPIFY_STORE_DOMAIN;
const read = (f: string) => readFileSync(join(dir, f), "utf8");

describe.skipIf(!domain)("committed fixtures", () => {
  it("never contain the real shop domain", () => {
    const shop = (domain ?? "").toLowerCase();
    const offenders = readdirSync(dir).filter((f) => read(f).toLowerCase().includes(shop));
    expect(offenders).toEqual([]);
  });
});

describe("committed fixtures", () => {
  it("hold no email address outside the example domains", () => {
    const offenders = readdirSync(dir).filter((f) => findLeak(read(f)) !== null);
    expect(offenders).toEqual([]);
  });

  it("would be caught holding a real address", () => {
    expect(findLeak(`{"email": "someone+dan@gmail.com"}`)).not.toBeNull();
    expect(findLeak(`{"email": "shopper+dan@example.test", "other": "Ana.Example@Example.com"}`)).toBeNull();
  });
});
