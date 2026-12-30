import type { ActionFailureReason } from "../db/schema";
import type { SendResult } from "../inbox/adapter";
import { StoreError } from "../store/errors";

/** A write that went wrong after its Action was claimed: a Store call or send that threw, or a reply Gmail answered as unsent. */
export type WriteError =
  | { from: "thrown"; error: unknown }
  | { from: "send"; kind: Extract<SendResult, { ok: false }>["kind"] };

/**
 * Where the claimed Action ends: `failed` when the write provably didn't happen, `unknown` when it
 * may have. The failure text is what the outside side said, kept for the Operator and never logged.
 */
export type WriteOutcome = {
  state: "failed" | "unknown";
  failureReasonCode?: ActionFailureReason;
  failureText: string;
};

/**
 * Maps a write error to its outcome. Shopify's clear refusals (a user error, refused access, an
 * unknown order, a request that never left, a throttle) fail; an unclear write or any other throw is
 * unknown. Gmail refusing the reply or a disconnected Inbox fails; an unclear send is unknown.
 */
export function outcomeOfWriteError(error: WriteError): WriteOutcome {
  if (error.from === "send") {
    switch (error.kind) {
      case "clear":
        return { state: "failed", failureText: "Gmail refused the reply" };
      case "disconnected":
        return { state: "failed", failureReasonCode: "inbox_disconnected", failureText: "The Inbox was disconnected when the reply was sent" };
      case "unclear":
        return { state: "unknown", failureText: "Gmail may or may not have sent the reply" };
    }
  }
  const thrown = error.error;
  if (!(thrown instanceof StoreError)) {
    return { state: "unknown", failureText: thrown instanceof Error ? thrown.message : String(thrown) };
  }
  const detail = thrown.detail;
  switch (detail.kind) {
    case "user_error":
      return { state: "failed", failureText: detail.errors.map((e) => e.message).join("; ") };
    case "auth":
      return { state: "failed", failureText: detail.message };
    case "not_found":
      return { state: "failed", failureText: `Shopify has no such ${detail.what}` };
    case "unreachable":
      return { state: "failed", failureReasonCode: "store_unavailable", failureText: detail.message };
    case "throttled":
      return { state: "failed", failureReasonCode: "store_unavailable", failureText: "Shopify throttled the request" };
    case "unclear":
      return { state: "unknown", failureText: detail.message };
  }
}
