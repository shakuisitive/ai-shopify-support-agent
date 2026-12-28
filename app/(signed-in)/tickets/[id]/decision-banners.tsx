import type { ApprovedBanner } from "../../../../src/approval/decision-words";

/** Green, after approve: who and when, queued, the steps in order and that the order is re-checked first. */
export function ApprovedBannerView({ banner }: { banner: ApprovedBanner }) {
  return (
    <div role="status" className="mb-5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
      <p className="font-semibold">
        <span aria-hidden>✓ </span>
        {banner.title}
      </p>
      <ol className="mt-1.5 list-decimal space-y-0.5 pl-5">
        {banner.steps.map((step, i) => (
          <li key={i}>{step}</li>
        ))}
      </ol>
      {banner.recheck ? <p className="mt-1.5 text-emerald-800">{banner.recheck}</p> : null}
    </div>
  );
}

/** Grey, after reject: who and when with the reason, the note in quotes, and that nothing was sent or changed. */
export function RejectedBannerView({ banner }: { banner: { title: string; note: string | null; outcome: string } }) {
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
