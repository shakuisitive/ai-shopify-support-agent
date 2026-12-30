import { describe, expect, it } from "vitest";
import type { ParsedMessage } from "./adapter";
import { routeMessage } from "./filters";
import { parsedMessage } from "./testing/parsed-message";

const inbox = { address: "support@demo-store.test" };
const from = (address: string) => ({ address, name: null });

describe("routeMessage: list mail and no-reply senders", () => {
  it.each<[string, Partial<ParsedMessage>]>([
    ["a List-Unsubscribe header", { listUnsubscribe: "<https://news.example.com/unsubscribe>" }],
    ["a List-Id header", { listId: "Weekly deals <deals.news.example.com>" }],
    ["both list headers", { listId: "<deals.news.example.com>", listUnsubscribe: "<mailto:leave@news.example.com>" }],
  ])("skips mail with %s as list_mail", (_case, overrides) => {
    expect(routeMessage(parsedMessage(overrides), inbox)).toEqual({ route: "skip", reason: "list_mail" });
  });

  it("lets through mail whose list headers are blank", () => {
    expect(routeMessage(parsedMessage({ listId: " ", listUnsubscribe: "" }), inbox)).toMatchObject({ route: "inbound" });
  });

  it.each([
    "noreply@example.com",
    "no-reply@example.com",
    "no_reply@example.com",
    "donotreply@example.com",
    "do-not-reply@example.com",
    "do_not_reply@example.com",
    "NoReply@Example.com",
    "DO-NOT-REPLY@example.com",
    "noreply+alerts@example.com",
    "no-reply+12345@example.com",
  ])("skips a sender of %s as no_reply_sender", (address) => {
    expect(routeMessage(parsedMessage({ from: from(address) }), inbox)).toEqual({ route: "skip", reason: "no_reply_sender" });
  });

  it.each([
    "notifications@demo-store.test",
    "mailer@example.com",
    "noreplyjane@example.com",
    "jane.noreply@example.com",
    "reply@example.com",
    "alerts@example.com",
  ])("lets a customer writing from %s through", (address) => {
    expect(routeMessage(parsedMessage({ from: from(address) }), inbox)).toEqual({ route: "inbound", from: from(address) });
  });

  it("still takes our own sent mail on the outbound path, whatever its list headers", () => {
    const sent = parsedMessage({ labels: ["SENT"], from: from(inbox.address), listUnsubscribe: "<mailto:x@example.com>" });
    expect(routeMessage(sent, inbox)).toMatchObject({ route: "outbound" });
  });
});

describe("routeMessage: the support-address filter", () => {
  const onlyTo = { ...inbox, onlyTo: "Owner+Store@Example.com" };

  it("asks for a known thread when mail isn't addressed to the support address", () => {
    const message = parsedMessage({ recipients: ["owner@example.com"] });
    expect(routeMessage(message, onlyTo)).toEqual({ route: "inbound", from: message.from, knownThreadOnly: true });
  });

  it.each<[string, string[]]>([
    ["in To", ["owner+store@example.com"]],
    ["among several recipients", ["someone@example.com", "owner+store@example.com"]],
    ["with other case and spacing", [" OWNER+STORE@EXAMPLE.COM "]],
  ])("lets mail addressed to the support address %s through", (_case, recipients) => {
    const message = parsedMessage({ recipients });
    expect(routeMessage(message, onlyTo)).toEqual({ route: "inbound", from: message.from });
  });

  it("keeps the +tag: the plain address is not the support address", () => {
    expect(routeMessage(parsedMessage({ recipients: ["owner@example.com"] }), onlyTo)).toMatchObject({ knownThreadOnly: true });
  });

  it("is off when no support address is set", () => {
    const message = parsedMessage({ recipients: [] });
    expect(routeMessage(message, { ...inbox, onlyTo: null })).toEqual({ route: "inbound", from: message.from });
    expect(routeMessage(message, inbox)).toEqual({ route: "inbound", from: message.from });
  });

  it("skips list mail for its own reason first", () => {
    const message = parsedMessage({ recipients: ["owner@example.com"], listId: "<deals.example.com>" });
    expect(routeMessage(message, onlyTo)).toEqual({ route: "skip", reason: "list_mail" });
  });

  it("leaves the outbound path alone", () => {
    const sent = parsedMessage({ labels: ["SENT"], from: from(inbox.address), recipients: ["carol@demo-store.test"] });
    expect(routeMessage(sent, onlyTo)).toEqual({ route: "outbound", from: from(inbox.address) });
  });
});
