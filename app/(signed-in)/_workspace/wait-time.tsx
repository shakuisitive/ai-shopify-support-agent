import { cn } from "cn";

/** Waits this long or longer are shown in bold rose. */
export const LONG_WAIT_MINUTES = 120;

export function waitedMinutes(since: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - since.getTime()) / 60_000));
}

/** How long something has waited, as "42m", "3h 40m" or "2d 3h". */
export function waitText(since: Date, now: Date): string {
  const minutes = waitedMinutes(since, now);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** The waiting time, in bold rose once it reaches two hours. */
export function WaitTime({ since, now, className }: { since: Date; now: Date; className?: string }) {
  const long = waitedMinutes(since, now) >= LONG_WAIT_MINUTES;
  return (
    <span className={cn("tabular-nums", long ? "font-semibold text-rose-600" : "text-slate-500", className)}>
      {waitText(since, now)}
    </span>
  );
}
