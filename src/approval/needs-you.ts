import { REASON_CODES, type ReasonCode, type Route } from "../agent/result";
import type { ActionFailureReason, ActionState, WithdrawalReason } from "../db/schema";
import type { ActionKind } from "../store/actions";
import { REASON_TEXT } from "../inbox/reason-text";
import { escalationGuidance, noSuggestionText } from "./guidance";
import { latestTries } from "./latest-tries";
import { readReconcileResult } from "./reconcile";
import { ACTION_KIND_TEXT, changedFieldText } from "./words";

type FormatTime = (date: Date) => string;

/** One of the Run's Actions as the Needs-you view reads it. */
export interface NeedsYouAction {
  id: string;
  kind: ActionKind;
  state: ActionState;
  failureText: string | null;
  failureReasonCode: ActionFailureReason | null;
  reconcileResult: unknown;
  withdrawnBecause: WithdrawalReason | null;
  changedFields: string[] | null;
  /** For a retried reply: the failed reply it retries. */
  retryOfActionId: string | null;
  /** The stored payload text, for the order it acts on. */
  payload: string;
  /** For an approved reply: when it was first held back for a disconnected Inbox; else null. */
  deferredSince: Date | null;
}

/** An Operator's "It happened" / "It didn't happen" on an Action, from the audit trail. */
export interface Settlement {
  by: string;
  at: Date;
  happened: boolean;
}

/** One Action whose outcome the Operator should know about. */
export interface OutcomeItem {
  actionId: string;
  heading: string;
  /** What Shopify said, or why the outcome was unclear; null when there's nothing to quote. */
  said: { label: string; text: string } | null;
  lines: string[];
  /** The order in Shopify admin, for a change. */
  orderUrl: string | null;
  /** Whether It happened / It didn't happen apply: only while the Action is `unknown`. */
  canSettle: boolean;
  /** Retry send, for a failed reply after any change succeeded; `disabledNote` says why it can't be pressed now. Null when not offered. */
  retry: { disabledNote: string | null } | null;
}

export type NeedsYouView =
  /** A change or reply didn't go through, or may not have (`action_failed`). */
  | { kind: "outcome"; title: string; items: OutcomeItem[]; next: string }
  /** The order changed before the plan ran (`order_changed`). */
  | { kind: "order_changed"; title: string; changes: string[]; next: string }
  /** The agent handed the Ticket over for a Reason code; the banner reads "Handed to you · waiting" since `waitingSince`. */
  | { kind: "escalated"; waitingSince: Date; why: string; guidance: string; next: string; suggestion: string | null; noSuggestion: string | null };

export interface NeedsYouInput {
  ticket: { status: string; statusReasonCode: string | null; waitingSince: Date | null };
  /** The Ticket's latest Run; null before any. */
  run: { route: Route | null; reasonCodes: readonly ReasonCode[]; reply: string | null } | null;
  /** The latest Run's Actions in `seq` order. */
  actions: readonly NeedsYouAction[];
  settlements: ReadonlyMap<string, Settlement>;
  storeDomain: string | null;
  inboxAddress: string;
  /** Whether the Inbox can send now: Retry send waits for it. */
  inboxConnected: boolean;
  now: Date;
  formatTime: FormatTime;
}

/** The order's page in Shopify admin, or null without a store or a readable order id. */
export function shopifyOrderUrl(storeDomain: string | null, orderId: string | null | undefined): string | null {
  const id = orderId?.match(/^gid:\/\/shopify\/Order\/(\d+)$/)?.[1];
  return storeDomain && id ? `https://${storeDomain}/admin/orders/${id}` : null;
}

function orderIdOf(payload: string): string | null {
  try {
    const parsed = JSON.parse(payload) as { orderId?: unknown };
    return typeof parsed.orderId === "string" ? parsed.orderId : null;
  } catch {
    return null;
  }
}

const isReply = (action: Pick<NeedsYouAction, "kind">) => action.kind === "send_reply";

/**
 * One Action whose outcome the Operator should know about, as the Needs-you view and the held
 * Auto Run's box show it: what Shopify said for a failed change, what reconcile last found and when
 * for an unknown one (with It happened / It didn't happen), and who settled it or the check that
 * confirmed it otherwise. Why the outcome was unclear shows only while it is `unknown` or `failed`.
 */
export function outcomeItem(
  action: NeedsYouAction,
  view: { settlements: ReadonlyMap<string, Settlement>; storeDomain: string | null; formatTime: FormatTime },
): OutcomeItem {
  const kindText = ACTION_KIND_TEXT[action.kind];
  const settled = view.settlements.get(action.id);
  const check = readReconcileResult(action.reconcileResult);
  const base = {
    actionId: action.id,
    orderUrl: isReply(action) ? null : shopifyOrderUrl(view.storeDomain, orderIdOf(action.payload)),
    canSettle: false,
    retry: null,
  };
  const quote = (label: string) => (action.failureText ? { label, text: action.failureText } : null);

  switch (action.state) {
    case "unknown": {
      const lines = check
        ? [
            `Last check: ${check.read}`,
            `Last checked ${view.formatTime(new Date(check.checkedAt))}.${check.outcome === "couldnt_check" ? " It's checked again every few minutes." : ""}`,
          ]
        : ["Not checked yet."];
      return {
        ...base,
        heading: `${kindText}: ${isReply(action) ? "not sure it was sent" : "not sure it happened"}`,
        said: quote("Why it's unclear"),
        lines,
        canSettle: true,
      };
    }
    case "failed":
      if (settled) {
        return {
          ...base,
          heading: `${kindText}: didn't happen`,
          said: quote("Why it was unclear"),
          lines: [`${settled.by} said it didn't happen, ${view.formatTime(settled.at)}.`],
        };
      }
      return {
        ...base,
        heading: `${kindText}: didn't go through`,
        said: quote(isReply(action) || action.failureReasonCode !== null ? "Why" : "Shopify said"),
        lines: [],
      };
    default: {
      const lines = settled
        ? [`${settled.by} said it happened, ${view.formatTime(settled.at)}.`]
        : check?.outcome === "confirmed"
          ? [`A later check confirmed it, ${view.formatTime(new Date(check.checkedAt))}: ${check.read}`]
          : [];
      return { ...base, heading: `${kindText}: done`, said: null, lines };
    }
  }
}

export const INBOX_DISCONNECTED_NOTE = "The Inbox is disconnected, so nothing can send it. Reconnect it in Settings, then retry.";

const answeredWhenSent = "the Ticket is answered when your reply is sent.";

/** The `action_failed` view: what each Action came to, and what to do next. */
function outcomeView(input: NeedsYouInput): NeedsYouView | null {
  const latest = latestTries(input.actions);
  const change = latest.find((a) => !isReply(a));
  const reply = latest.find(isReply);
  const replyFrom = `Reply from ${input.inboxAddress}`;
  const changeText = change ? ACTION_KIND_TEXT[change.kind].toLowerCase() : "";
  const shown = latest.filter((a) => a.state === "succeeded" || a.state === "failed" || a.state === "unknown");
  const items = shown.map((a) => outcomeItem(a, input));

  if (change?.state === "failed") {
    const verb = input.settlements.has(change.id) ? "didn't happen" : "didn't go through";
    return {
      kind: "outcome",
      title: `The ${changeText} ${verb}. The reply was not sent.`,
      items,
      next: `Nothing changed on the order and nothing reached the customer. ${replyFrom} if they need an answer; ${answeredWhenSent}`,
    };
  }
  if (change?.state === "unknown") {
    return {
      kind: "outcome",
      title: `Not sure the ${changeText} happened. The reply was not sent.`,
      items,
      next: "Check the order in Shopify, then say whether it happened.",
    };
  }
  if (reply?.state === "unknown") {
    return {
      kind: "outcome",
      title: "Not sure the reply was sent.",
      items,
      next: "Check the thread in Gmail, then say whether it was sent.",
    };
  }
  if (reply?.state === "failed") {
    // Any change came first and succeeded (the branches above), so the reply can go again as a new Action.
    const retry = { disabledNote: input.inboxConnected ? null : INBOX_DISCONNECTED_NOTE };
    return {
      kind: "outcome",
      title: "The reply didn't go through.",
      items: items.map((item) => (item.actionId === reply.id ? { ...item, retry } : item)),
      next: `Nothing reached the customer. Retry send to send it again, or reply from ${input.inboxAddress}; ${answeredWhenSent}`,
    };
  }
  // Withdrawals made before this case stored a reason have none.
  const replyHeldBack = reply?.state === "superseded" && (reply.withdrawnBecause === "change_did_not_succeed" || reply.withdrawnBecause === null);
  if (change?.state === "succeeded" && replyHeldBack) {
    // The change was confirmed (or settled) after its reply was withdrawn; the reply never goes out by itself.
    return {
      kind: "outcome",
      title: `The ${changeText} happened, but the reply was not sent.`,
      items,
      next: `The customer hasn't been told. ${replyFrom}; ${answeredWhenSent}`,
    };
  }
  return null;
}

/**
 * What the Needs-you detail shows for a Ticket waiting for the Operator, by why it came back: a
 * change or reply that didn't go through or may not have, an order that changed before the plan
 * ran, or a Ticket the agent handed over (Escalate, or a Run that couldn't finish). Null when the
 * Ticket isn't waiting for the Operator, or for a reason shown another way: a rejected plan has
 * its banner, a reopened Ticket shows as it is.
 */
export function needsYouView(input: NeedsYouInput): NeedsYouView | null {
  const { ticket } = input;
  if (ticket.status !== "needs_operator") return null;
  const code = ticket.statusReasonCode;
  if (code === "action_failed") return outcomeView(input);
  if (code === "order_changed") {
    const fields = [...new Set(input.actions.flatMap((a) => a.changedFields ?? []))];
    return {
      kind: "order_changed",
      title: "The order changed after the agent looked, so nothing ran.",
      changes: fields.map(changedFieldText),
      next: `Nothing was sent or changed. Check the order in Shopify and reply from ${input.inboxAddress}.`,
    };
  }
  if (!isRunReasonCode(code)) return null;
  const suggestion = input.run?.reply ?? null;
  return {
    kind: "escalated",
    waitingSince: ticket.waitingSince ?? input.now,
    why: `The agent handed it to a person because: ${whyCodes(input.run?.reasonCodes, code)}.`,
    guidance: escalationGuidance(code, input.run?.reasonCodes ?? []),
    next: `No Actions were planned, so there is nothing to approve. Reply from ${input.inboxAddress}; ${answeredWhenSent}`,
    suggestion,
    noSuggestion: suggestion === null ? noSuggestionText(input.run?.reasonCodes.length ? input.run.reasonCodes : [code]) : null,
  };
}

const isRunReasonCode = (code: string | null): code is ReasonCode => (REASON_CODES as readonly (string | null)[]).includes(code);

/** The Run's Reason codes in plain words, lower-cased to read as one sentence; the Ticket's own code when the Run has none. */
function whyCodes(runCodes: readonly ReasonCode[] | undefined, code: ReasonCode): string {
  const codes = runCodes?.length ? runCodes : [code];
  return codes.map((c) => REASON_TEXT[c].charAt(0).toLowerCase() + REASON_TEXT[c].slice(1)).join("; ");
}

/** The address replies go out from, for "Reply from …": the local Inbox's, Gmail's, or the store's Gmail when none is connected. */
export function inboxAddressOf(status: { kind: "local" } | { kind: string; address: string | null }, localAddress: string): string {
  if (!("address" in status)) return localAddress;
  return status.address ?? "the store's Gmail";
}
