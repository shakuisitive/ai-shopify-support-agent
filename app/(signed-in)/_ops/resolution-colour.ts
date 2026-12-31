import type { ResolutionRow } from "../../../src/ops/figures";

/**
 * Each Resolution row's colour, in the app's palette: the Resolution card's row dots, the
 * dashboard's bar segments and its legend all read it from here.
 */
export const RESOLUTION_COLOUR: Record<ResolutionRow, string> = {
  auto_resolved: "bg-sky-500",
  approved: "bg-emerald-500",
  edited: "bg-indigo-500",
  operator_handled: "bg-rose-500",
  still_open: "bg-slate-400",
  no_resolution: "bg-slate-300",
};
