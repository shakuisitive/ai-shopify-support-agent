import { cn } from "cn";
import type { Route } from "../../../src/agent/result";
import { ROUTE_LABEL } from "./queues";

export const ROUTE_STYLE: Record<Route, { label: string; pill: string; dot: string }> = {
  auto: { label: ROUTE_LABEL.auto, pill: "border-sky-200 bg-sky-50 text-sky-700", dot: "bg-sky-500" },
  approval: { label: ROUTE_LABEL.approval, pill: "border-amber-200 bg-amber-50 text-amber-800", dot: "bg-amber-500" },
  escalate: { label: ROUTE_LABEL.escalate, pill: "border-rose-200 bg-rose-50 text-rose-700", dot: "bg-rose-500" },
};

/** The Route of the Ticket's latest Run as a dot and a label. */
export function RoutePill({ route }: { route: Route }) {
  const style = ROUTE_STYLE[route];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-px text-[11px] font-medium",
        style.pill,
      )}
    >
      <span className={cn("size-1.5 rounded-full", style.dot)} />
      {style.label}
    </span>
  );
}
