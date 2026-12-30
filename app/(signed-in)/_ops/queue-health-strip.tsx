import { cn } from "cn";
import Link from "next/link";
import type { ReactNode } from "react";
import { ACTION_STATE_TEXT } from "../../../src/approval/words";
import type { QueueHealth } from "../../../src/ops/queue-health";
import { needsYouRows, QUEUE_HEALTH_LABELS, spendLine, type SpendLevel } from "../../../src/ops/queue-health-text";
import { INBOX_STATE_LOOK, InboxStateDot } from "../_workspace/inbox-status-link";
import { QUEUE_LABEL, queueHref } from "../_workspace/queues";
import { WaitTime } from "../_workspace/wait-time";

/** Amber from 80% of the cap, rose once past it, when the worker stops calling the model. */
const SPEND_TONE: Record<SpendLevel, string> = {
  no_cap: "text-slate-500",
  under: "text-slate-900",
  near: "text-amber-700",
  past: "font-semibold text-rose-700",
};

const tileClass = "rounded-lg border border-slate-200 p-3";
const valueClass = "text-2xl font-semibold tracking-tight tabular-nums";
const captionClass = "text-xs text-slate-500";

/** A tile that opens where its figure comes from. */
function LinkTile({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className={cn(tileClass, "block hover:border-indigo-300 hover:bg-indigo-50/40")}>
      {children}
    </Link>
  );
}

/**
 * The live queue health: what is waiting right now, whatever day or range the rest of the page
 * shows. Each figure links to where the Operator deals with it.
 */
export function QueueHealthStrip({ health, now }: { health: QueueHealth; now: Date }) {
  const spend = spendLine(health.spend);
  const reasons = needsYouRows(health.needsYouByReason);
  // An unclear change is never overlooked: it stands out whenever there is one.
  const unclear = health.unknownActions > 0;

  return (
    <section aria-label={QUEUE_HEALTH_LABELS.title} className="space-y-3">
      <h2 className="text-sm font-semibold text-slate-700">{QUEUE_HEALTH_LABELS.title}</h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <LinkTile href={queueHref("awaiting_approval")}>
          <div className={cn(valueClass, health.awaitingApproval > 0 && "text-amber-700")}>{health.awaitingApproval.toLocaleString("en-US")}</div>
          <div className={captionClass}>{QUEUE_LABEL.awaiting_approval}</div>
        </LinkTile>
        <LinkTile href={queueHref("needs_operator")}>
          <div className={cn(valueClass, health.needsYou > 0 && "text-rose-700")}>{health.needsYou.toLocaleString("en-US")}</div>
          <div className={captionClass}>{QUEUE_LABEL.needs_operator}</div>
          {reasons.length > 0 ? (
            <ul aria-label={QUEUE_HEALTH_LABELS.needsYouByReason} className="mt-2 space-y-0.5 text-xs text-slate-700">
              {reasons.map((r) => (
                <li key={r.code} title={r.code} className="flex justify-between gap-2">
                  <span>{r.label}</span>
                  <span className="tabular-nums">{r.count}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </LinkTile>
        <div className={tileClass}>
          <div className={cn(valueClass, unclear && "text-rose-700")}>{health.unknownActions.toLocaleString("en-US")}</div>
          <div className={cn(captionClass, unclear && "font-semibold text-rose-700")}>
            {QUEUE_HEALTH_LABELS.unknownActions}: {ACTION_STATE_TEXT.unknown.toLowerCase()}
          </div>
        </div>
        <div className={tileClass}>
          {health.oldestWaitingSince === null ? (
            <div className="text-sm text-slate-500">{QUEUE_HEALTH_LABELS.noPlanWaiting}</div>
          ) : (
            <WaitTime since={health.oldestWaitingSince} now={now} className="text-2xl tracking-tight" />
          )}
          <div className={captionClass}>{QUEUE_HEALTH_LABELS.oldestWaiting}</div>
        </div>
        <LinkTile href="/settings/inbox">
          <div className="flex items-center gap-2 text-sm font-medium">
            <InboxStateDot status={{ kind: health.inbox }} />
            {INBOX_STATE_LOOK[health.inbox].word}
          </div>
          <div className={captionClass}>{QUEUE_HEALTH_LABELS.inbox}</div>
        </LinkTile>
        <div className={tileClass}>
          <div title={spend.title} className={cn("text-sm font-medium tabular-nums", SPEND_TONE[spend.level])}>
            {spend.text}
          </div>
          <div className={captionClass}>{QUEUE_HEALTH_LABELS.spend}</div>
        </div>
      </div>
    </section>
  );
}
