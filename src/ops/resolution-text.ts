import { RESOLUTION_TEXT } from "../approval/resolution-words";
import { countText } from "./count-text";
import { HANDED_OFF, type ResolutionRow } from "./figures";
import { percentText } from "./percent";

/** A count with its share of every Ticket in the cohort. */
export interface Share {
  count: number;
  percent: string;
}

export interface ResolutionBlockRow extends Share {
  row: ResolutionRow;
  label: string;
}

export interface ResolutionBlock {
  /** The four Resolutions, Still open, then No Resolution only when it isn't zero: they add up to the Tickets in. */
  rows: ResolutionBlockRow[];
  /** The headline. */
  autoResolved: Share;
  /** Printed beside the headline, since an open Ticket may still end up auto-resolved. */
  stillOpen: number;
  /** Approved, Edited or Operator-handled: a person was needed. */
  handedOff: Share;
  /** What follows the headline share: its count and the Tickets still open, "(1,200) · 3 still open". */
  autoResolvedNote: string;
  /** What follows the handed-off share: its count, "(5)". */
  handedOffNote: string;
}

/** The words around the block's headline figures, shared by the page and the copied Markdown. */
export const RESOLUTION_LABELS = {
  title: "Resolution",
  autoResolved: "auto-resolved",
  stillOpen: "still open",
  handedOff: "handed off to a person",
  rowHeader: "Resolution",
  countHeader: "Tickets",
  shareHeader: "Share",
} as const;

/** Each row's name, as the report and the dashboard's bar legend print it. */
export const ROW_LABELS: Record<ResolutionRow, string> = {
  ...RESOLUTION_TEXT,
  still_open: "Still open",
  no_resolution: "No Resolution",
};

/** The rows in the order the report lists them and the bar stacks them, bottom first. */
export const ROW_ORDER: readonly ResolutionRow[] = ["auto_resolved", "approved", "edited", "operator_handled", "still_open", "no_resolution"];

/**
 * How the cohort's Tickets were handled, for the report: every share is over all Tickets in, so the
 * rows' counts add up to the Tickets in (their rounded shares can miss 100% by a point or so) and the
 * headline sits on the same base as the handed-off share.
 */
export function resolutionBlock(counts: Record<ResolutionRow, number>): ResolutionBlock {
  const total = ROW_ORDER.reduce((sum, row) => sum + counts[row], 0);
  const share = (count: number): Share => ({ count, percent: percentText(count, total) });
  const handedOff = HANDED_OFF.reduce((sum, resolution) => sum + counts[resolution], 0);
  return {
    rows: ROW_ORDER.filter((row) => row !== "no_resolution" || counts.no_resolution > 0).map((row) => ({
      row,
      label: ROW_LABELS[row],
      ...share(counts[row]),
    })),
    autoResolved: share(counts.auto_resolved),
    stillOpen: counts.still_open,
    handedOff: share(handedOff),
    autoResolvedNote: `(${countText(counts.auto_resolved)}) · ${countText(counts.still_open)} ${RESOLUTION_LABELS.stillOpen}`,
    handedOffNote: `(${countText(handedOff)})`,
  };
}
