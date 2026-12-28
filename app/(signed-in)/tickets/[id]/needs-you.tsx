import type { NeedsYouView, OutcomeItem } from "../../../../src/approval/needs-you";
import type { ReasonCode } from "../../../../src/agent/result";
import { ReasonChips } from "../../_workspace/reason-chips";
import { WaitTime } from "../../_workspace/wait-time";
import { SettleButtons } from "./settle-buttons";
import { SuggestedReply } from "./suggested-reply";

/**
 * The Needs-you detail at the top of a Ticket that came back to the Operator: what a change or
 * reply came to (with It happened / It didn't happen while unclear), what changed on the order, or
 * the rose hand-over banner with guidance and the suggestion. Escalated Tickets get no Action buttons.
 */
export function NeedsYouDetail({ view, reasonCodes, now }: { view: NeedsYouView; reasonCodes: readonly ReasonCode[]; now: Date }) {
  switch (view.kind) {
    case "outcome":
      return (
        <section aria-label="Needs you" className="mb-6 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-950">
          <h2 className="font-semibold">{view.title}</h2>
          <ul className="mt-3 space-y-3">
            {view.items.map((item) => (
              <li key={item.actionId}>
                <OutcomeItemView item={item} />
              </li>
            ))}
          </ul>
          <p className="mt-3 text-rose-900">{view.next}</p>
        </section>
      );
    case "order_changed":
      return (
        <section aria-label="Needs you" className="mb-6 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-950">
          <h2 className="font-semibold">{view.title}</h2>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
            {view.changes.map((change) => (
              <li key={change}>{change}</li>
            ))}
          </ul>
          <p className="mt-3 text-rose-900">{view.next}</p>
        </section>
      );
    case "escalated":
      return (
        <div className="mb-6 space-y-4">
          <section aria-label="Needs you" className="rounded-xl bg-rose-600 p-4 text-sm text-white">
            <h2 className="text-base font-semibold">
              Handed to you · waiting <WaitTime since={view.waitingSince} now={now} className="font-semibold text-white" />
            </h2>
            {reasonCodes.length > 0 ? (
              <div className="mt-2">
                <ReasonChips codes={[...reasonCodes]} />
              </div>
            ) : null}
          </section>
          <div className="grid items-start gap-4 xl:grid-cols-2">
            <section aria-label="What you can do" className="min-w-0 rounded-xl border border-slate-200 p-4 text-sm text-slate-800">
              <h3 className="mb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">What you can do</h3>
              <p>{view.guidance}</p>
              <p className="mt-2 text-slate-600">{view.next}</p>
            </section>
            <section aria-label="Suggested reply" className="min-w-0 rounded-xl border border-slate-200 p-4">
              <h3 className="mb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">Suggested reply</h3>
              {view.suggestion !== null ? (
                <SuggestedReply text={view.suggestion} />
              ) : (
                <p className="text-sm text-slate-600">{view.noSuggestion}</p>
              )}
            </section>
          </div>
        </div>
      );
  }
}

/** One Action's outcome: its heading, what was said, the last check, the order link and the settle buttons while unclear. */
export function OutcomeItemView({ item }: { item: OutcomeItem }) {
  return (
    <div>
      <p className="font-medium">{item.heading}</p>
      {item.said ? (
        <p className="break-words text-rose-800">
          {item.said.label}: “{item.said.text}”
        </p>
      ) : null}
      {item.lines.map((line) => (
        <p key={line} className="break-words text-rose-800">
          {line}
        </p>
      ))}
      {item.orderUrl ? (
        <a href={item.orderUrl} target="_blank" rel="noreferrer" className="text-indigo-700 underline underline-offset-2">
          Open the order in Shopify admin
        </a>
      ) : null}
      {item.canSettle ? <SettleButtons actionId={item.actionId} /> : null}
    </div>
  );
}
