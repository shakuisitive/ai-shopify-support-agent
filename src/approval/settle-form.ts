import type { SettleUnknownResult } from "./settle-unknown";

/**
 * What an It happened / It didn't happen form carries, or null when it holds anything those
 * buttons couldn't have sent: no Action id, or an answer other than `yes` / `no`.
 */
export function readSettleForm(form: FormData): { actionId: string; happened: boolean } | null {
  const actionId = form.get("actionId");
  const happened = form.get("happened");
  if (typeof actionId !== "string" || !actionId) return null;
  if (happened !== "yes" && happened !== "no") return null;
  return { actionId, happened: happened === "yes" };
}

/** Null once the answer is recorded; otherwise why it wasn't, in plain words. */
export function settleNotice(result: SettleUnknownResult | { settled: false; why: "unreadable_form" }): string | null {
  if (result.settled) return null;
  switch (result.why) {
    case "not_unknown":
      return "This was already settled, by a colleague or by a check that confirmed it. Your answer wasn't recorded.";
    case "unreadable_form":
      return "Something went wrong. Reload the page and try again. Your answer wasn't recorded.";
  }
}
