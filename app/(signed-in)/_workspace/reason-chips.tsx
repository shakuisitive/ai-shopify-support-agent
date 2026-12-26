import { REASON_TEXT } from "../../../src/inbox/reason-text";
import type { StatusReasonCode } from "../../../src/inbox/status";

/** Reason codes in plain words only; the raw code stays in the tooltip for support and debugging. */
export function ReasonChips({ codes }: { codes: StatusReasonCode[] }) {
  if (codes.length === 0) return null;
  return (
    <span className="inline-flex min-w-0 flex-wrap gap-1">
      {codes.map((code) => (
        <span key={code} title={code} className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] leading-tight text-slate-700">
          {REASON_TEXT[code]}
        </span>
      ))}
    </span>
  );
}
