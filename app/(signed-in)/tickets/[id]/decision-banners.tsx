import { cn } from "cn";
import type { ApprovedBanner, RejectedBanner } from "../../../../src/approval/decision-words";
import type { LiveText } from "../../../../src/approval/execution-stage";
import type { RetryQueuedBanner } from "../../../../src/approval/retry-words";

/**
 * Text that moves on with the Run. Every version sits in the same grid cell and only the current
 * one is visible, so the slot always has the tallest version's height and nothing below it jumps.
 */
function LiveTextView({ live, className }: { live: LiveText; className?: string }) {
  return (
    <div className={cn("grid", className)}>
      {live.versions.map((version, i) => (
        <p key={i} aria-hidden={version !== live.text} className={cn("[grid-area:1/1]", version !== live.text && "invisible")}>
          {version}
        </p>
      ))}
    </div>
  );
}

/** Green, after approve: who and when, the stage (queued, running, waiting for the Inbox), the steps in order and what happens next. */
export function ApprovedBannerView({ banner }: { banner: ApprovedBanner }) {
  return (
    <div role="status" data-banner="approved" className="mb-5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
      <div className="flex gap-1 font-semibold">
        <span aria-hidden>✓</span>
        <LiveTextView live={banner.title} className="min-w-0 flex-1" />
      </div>
      <ol className="mt-1.5 list-decimal space-y-0.5 pl-5">
        {banner.steps.map((step, i) => (
          <li key={i}>{step}</li>
        ))}
      </ol>
      <LiveTextView live={banner.note} className="mt-1.5 text-emerald-800" />
    </div>
  );
}

/** Grey, after reject: who and when with the reason, the note in quotes, and that nothing was sent or changed. */
export function RejectedBannerView({ banner }: { banner: RejectedBanner }) {
  return (
    <div role="status" className="mb-5 rounded-xl border border-slate-300 bg-slate-100 p-4 text-sm text-slate-800">
      <p className="font-semibold">
        <span aria-hidden>✕ </span>
        {banner.title}
      </p>
      {banner.note ? <p className="mt-1 break-words text-slate-700">“{banner.note}”</p> : null}
      <p className="mt-1.5 text-slate-600">{banner.outcome}</p>
    </div>
  );
}

/** Green, while a retried reply goes out: who retried it, when, the stage it is at and what happens next. */
export function RetryQueuedBannerView({ banner }: { banner: RetryQueuedBanner }) {
  return (
    <div role="status" data-banner="retry" className="mb-5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
      <div className="flex gap-1 font-semibold">
        <span aria-hidden>✓</span>
        <LiveTextView live={banner.title} className="min-w-0 flex-1" />
      </div>
      <LiveTextView live={banner.note} className="mt-1 text-emerald-800" />
      {banner.lines.map((line) => (
        <p key={line} className="mt-1 text-emerald-800">
          {line}
        </p>
      ))}
    </div>
  );
}
