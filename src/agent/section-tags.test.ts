import { describe, expect, it } from "vitest";
import { stripSectionTags } from "./section-tags";

const TITLES = ["Returns", "Refunds", "Shipping", "Cancellation", "Address changes", "address-changes"];

describe("stripSectionTags", () => {
  it.each([
    ["a tag after the last sentence", "It is outside the 30-day refund window. [Refunds]", "It is outside the 30-day refund window."],
    ["a tag before a full stop", "It is outside the refund window [Refunds].", "It is outside the refund window."],
    ["a tag in another case", "It ships in 2 business days [shipping].", "It ships in 2 business days."],
    ["a title of two words", "We can change it before it ships. [Address changes]", "We can change it before it ships."],
    ["two tags", "See below. [Returns] [Refunds]", "See below."],
    ["a tag at the start of a line", "Hi Dan,\n[Refunds] The window has passed.", "Hi Dan,\nThe window has passed."],
    ["a title followed by 'policy'", "It can no longer be cancelled. [Cancellation policy]", "It can no longer be cancelled."],
    ["a title followed by 'section'", "It is outside the window [Refunds section].", "It is outside the window."],
    ["a tag written as a link", "Even the item that hasn't shipped yet. [Cancellation policy](cancellation)", "Even the item that hasn't shipped yet."],
    ["a tag between two sentences", "It is outside the window. [Refunds] We can offer store credit.", "It is outside the window. We can offer store credit."],
    ["a tag naming a section id", "It cannot be changed now. [address-changes]", "It cannot be changed now."],
  ])("removes %s", (_name, reply, expected) => {
    expect(stripSectionTags(reply, TITLES)).toBe(expected);
  });

  it.each([
    ["a bracket that names no section", "Your code is [GIFT10]. [sic]"],
    ["a title outside brackets", "Refunds are made to the original payment method."],
    ["a bracket holding more than a title", "See [Refunds for damaged items] for details."],
    ["a link whose text names no section", "Track it [here](https://example.com/track)."],
    ["trailing whitespace on a reply with no tag", "Hi Carol, it will ship soon.  \n"],
    ["a link to a web page whose text names a section", "Read our [Returns](https://shop.example/returns) first."],
    ["a link to a web page whose text names a section policy", "Read our [Refunds policy](https://shop.example/refunds) first."],
    ["a web page link at the end of a sentence", "Read more at [Returns](https://shop.example/returns)."],
    ["a section name inside a sentence", "Please see the [Returns] section for the steps."],
    ["a section name and a web address without brackets", "Read our Refunds policy (https://shop.example/refunds) first"],
  ])("leaves %s untouched", (_name, reply) => {
    expect(stripSectionTags(reply, TITLES)).toBe(reply);
  });

  it("treats a title as text, not a pattern", () => {
    expect(stripSectionTags("Done [A.B]", ["A+B"])).toBe("Done [A.B]");
    expect(stripSectionTags("Done [A+B]", ["A+B"])).toBe("Done");
  });
});
