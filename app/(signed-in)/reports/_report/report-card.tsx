import type { ReactNode } from "react";

/** One block of a report: a titled card that is never split across printed pages. */
export function ReportCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="break-inside-avoid rounded-lg border border-slate-200 p-4">
      <h2 className="text-sm font-semibold text-slate-700">{title}</h2>
      {children}
    </section>
  );
}

/** A count with its label underneath. */
export function Stat({ value, label }: { value: number; label: string }) {
  return (
    <div>
      <div className="text-2xl font-semibold tracking-tight tabular-nums">{value.toLocaleString("en-US")}</div>
      <div className="text-xs text-slate-500">{label}</div>
    </div>
  );
}
