import { cn } from "cn";
import type { PlanStep } from "../../../../src/approval/plan-steps";
import type { RunCard } from "../../../../src/approval/run-card";
import { ACTION_KIND_TEXT, ACTION_STATE_TEXT } from "../../../../src/approval/words";
import { formatStoreTime } from "../../format-time";
import { REPLY_TEXT, ReplyBox } from "./reply-box";

/**
 * What the agent wants to do and why, while a decision on the Run's plan is waiting: "If you
 * approve, we will" with numbered steps beside the full reply, side by side from `xl` and stacked
 * below it. Any earlier Action nobody has settled sits above the plan, as it is why an Auto Run
 * waits for a person.
 *
 * While the plan waits, the reply can be edited in place from the decision bar. Once decided, the
 * plan and reply fade under the result banner and stay readable, an edited reply marked as such.
 */
export function ApprovalCard({ card, decided = false, replyMark = null }: { card: RunCard; decided?: boolean; replyMark?: string | null }) {
  return (
    <div className="space-y-5">
      {card.unsettled.length > 0 ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">
          <p className="font-semibold">An earlier change or reply on this Ticket isn&apos;t settled, so this plan waits for you.</p>
          <ul className="mt-1.5 space-y-0.5">
            {card.unsettled.map((action) => (
              <li key={action.id}>
                {ACTION_KIND_TEXT[action.kind]}: {ACTION_STATE_TEXT[action.state].toLowerCase()}, {formatStoreTime(action.stateChangedAt)}
                {action.failureText ? <span className="text-rose-700"> · “{action.failureText}”</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className={cn("grid items-start gap-5 xl:grid-cols-2", decided && "opacity-60")}>
        <section aria-label="Plan" className="min-w-0 rounded-xl border-2 border-indigo-100 bg-indigo-50/40 p-5">
          <h2 className="mb-3 text-xs font-semibold tracking-wide text-indigo-700 uppercase">If you approve, we will</h2>
          <ol className="space-y-2">
            {card.planSteps.map((step) => (
              <Step key={step.actionId} step={step} />
            ))}
          </ol>
        </section>
        <section aria-label={`Reply to ${card.firstName}`} className="min-w-0 rounded-xl border border-slate-200 p-5">
          {!decided && card.reply !== null ? (
            <ReplyBox firstName={card.firstName} draft={card.reply} />
          ) : (
            <>
              <div className="mb-2 flex items-baseline justify-between gap-3">
                <h2 className="text-xs font-semibold tracking-wide text-slate-500 uppercase">Reply to {card.firstName}</h2>
                {replyMark ? <span className="text-xs font-medium text-indigo-700">{replyMark}</span> : null}
              </div>
              <p className={REPLY_TEXT}>{card.reply}</p>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

function Step({ step }: { step: PlanStep }) {
  return (
    <li className="flex gap-3">
      <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-semibold text-white">
        {step.number}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-semibold break-words text-slate-900">{step.title}</div>
        {step.address ? (
          <address className="text-[13px] text-slate-700 not-italic">
            {step.address.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </address>
        ) : null}
        {step.details.length > 0 ? (
          <ul className="text-[13px] text-slate-600">
            {step.details.map((detail) => (
              <li key={detail}>· {detail}</li>
            ))}
          </ul>
        ) : null}
        {step.exactCall ? (
          // Folded by default. The stored payload is shown byte for byte; long lines wrap.
          <details className="mt-0.5">
            <summary className="cursor-pointer text-xs text-slate-500 underline-offset-2 hover:underline">Show exact call</summary>
            <pre className="mt-1 rounded-md bg-slate-900 p-2 font-mono text-[11px] break-all whitespace-pre-wrap text-slate-200">
              {step.exactCall}
            </pre>
          </details>
        ) : null}
      </div>
    </li>
  );
}
