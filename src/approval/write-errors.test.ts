import { describe, expect, it } from "vitest";
import { StoreError } from "../store/errors";
import { outcomeOfWriteError, type WriteError, type WriteOutcome } from "./write-errors";

const thrown = (error: unknown): WriteError => ({ from: "thrown", error });

describe("outcomeOfWriteError", () => {
  const cases: [string, WriteError, WriteOutcome][] = [
    [
      "a Shopify user error fails with Shopify's messages",
      thrown(new StoreError({ kind: "user_error", errors: [{ message: "Address is invalid", field: ["address1"] }, { message: "Zip is wrong" }] })),
      { state: "failed", failureText: "Address is invalid; Zip is wrong" },
    ],
    ["refused access fails with Shopify's message", thrown(new StoreError({ kind: "auth", message: "Access denied" })), { state: "failed", failureText: "Access denied" }],
    ["an unknown order fails", thrown(new StoreError({ kind: "not_found", what: "order" })), { state: "failed", failureText: "Shopify has no such order" }],
    [
      "a request that never left fails as the store unavailable",
      thrown(new StoreError({ kind: "unreachable", message: "getaddrinfo ENOTFOUND" })),
      { state: "failed", failureReasonCode: "store_unavailable", failureText: "getaddrinfo ENOTFOUND" },
    ],
    [
      "a throttled request fails as the store unavailable",
      thrown(new StoreError({ kind: "throttled", retryAfterMs: 2000 })),
      { state: "failed", failureReasonCode: "store_unavailable", failureText: "Shopify throttled the request" },
    ],
    [
      "an unclear write is unknown with Shopify's message",
      thrown(new StoreError({ kind: "unclear", message: "socket hang up" })),
      { state: "unknown", failureText: "socket hang up" },
    ],
    ["any other throw is unknown", thrown(new TypeError("fetch failed")), { state: "unknown", failureText: "fetch failed" }],
    ["a thrown non-error is unknown", thrown("boom"), { state: "unknown", failureText: "boom" }],
    ["Gmail refusing the reply fails", { from: "send", kind: "clear" }, { state: "failed", failureText: "Gmail refused the reply" }],
    [
      "a disconnected Inbox at send time fails as inbox disconnected",
      { from: "send", kind: "disconnected" },
      { state: "failed", failureReasonCode: "inbox_disconnected", failureText: "The Inbox was disconnected when the reply was sent" },
    ],
    ["an unclear send is unknown", { from: "send", kind: "unclear" }, { state: "unknown", failureText: "Gmail may or may not have sent the reply" }],
  ];

  it.each(cases)("%s", (_name, error, outcome) => {
    expect(outcomeOfWriteError(error)).toEqual(outcome);
  });
});
