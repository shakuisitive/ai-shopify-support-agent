import { cn } from "cn";
import { reasonText } from "../../../src/inbox/reason-text";

/** Reason codes in plain words only; the raw code stays in the tooltip for support and debugging. */
export function ReasonChips({ codes, tone = "light" }: { codes: string[]; tone?: "light" | "onDark" }) {
  if (codes.length === 0) return null;
  return (
    <span className="inline-flex min-w-0 flex-wrap gap-1">
      {codes.map((code) => (
        <span
          key={code}
          title={code}
          className={cn(
            "rounded px-1.5 py-0.5 text-[11px] leading-tight",
            tone === "onDark" ? "bg-white/15 text-white" : "bg-slate-100 text-slate-700",
          )}
        >
          {reasonText(code) ?? "Needs a look"}
        </span>
      ))}
    </span>
  );
}
