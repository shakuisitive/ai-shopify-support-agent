import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = join(__dirname, "shopify", "fixtures");
const domain = process.env.SHOPIFY_STORE_DOMAIN;

describe.skipIf(!domain)("committed fixtures", () => {
  it("never contain the real shop domain", () => {
    const shop = (domain ?? "").toLowerCase();
    const offenders = readdirSync(dir).filter((f) => readFileSync(join(dir, f), "utf8").toLowerCase().includes(shop));
    expect(offenders).toEqual([]);
  });
});
