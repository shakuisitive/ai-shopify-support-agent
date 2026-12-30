import { formatCost, type Cost } from "../shared/cost";
import { ACTIONS_LABELS, actionsBlock } from "./actions-text";
import { countText } from "./count-text";
import { COST_LABELS, costBlock } from "./cost-text";
import type { OpsFigures } from "./figures";
import { EMPTY_DAY_TEXT, spendIncurredText } from "./report-text";
import { RESOLUTION_LABELS, resolutionBlock } from "./resolution-text";
import { SAAS_FEE_LABEL, SAAS_LABELS, SAAS_OUR_LABEL, saasBlock, type SaasBlock } from "./saas-text";
import { SPEED_LABELS, speedBlock } from "./speed-text";
import { VOLUME_LABELS } from "./volume-text";
import { WHY_HANDED_OFF_LABELS, whyHandedOffRows } from "./why-handed-off-text";

/** What the page prints above the blocks: the cohort sentence and when the figures were read. */
export interface ReportLabels {
  heading: string;
  asOf: string;
}

/** A label that opens a line or a table column, with its first letter raised. */
const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** An amount as a table cell, with the note the page prints under it. */
const amountCell = (cost: Cost | null, note?: string) => [cost?.text ?? "—", ...(note ? [`(${note})`] : [])].join(" ");

/** A Markdown table: a header row, an alignment row (`right` columns hold figures) and the rows. */
function table(header: readonly string[], rows: readonly (readonly string[])[], align: readonly ("left" | "right")[]): string {
  const line = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
  return [line(header), line(align.map((a) => (a === "right" ? "---:" : "---"))), ...rows.map(line)].join("\n");
}

const section = (title: string, ...parts: string[]) => [`## ${title}`, ...parts].join("\n\n");

function volume(figures: OpsFigures): string {
  const v = figures.volume;
  return section(
    VOLUME_LABELS.title,
    table(
      VOLUME_LABELS.figures.map((l) => capitalized(v[l.key] === 1 ? l.one : l.many)),
      [VOLUME_LABELS.figures.map((l) => countText(v[l.key]))],
      VOLUME_LABELS.figures.map(() => "right"),
    ),
  );
}

function resolution(figures: OpsFigures): string {
  const block = resolutionBlock(figures.resolution);
  const l = RESOLUTION_LABELS;
  return section(
    l.title,
    [
      `**${block.autoResolved.percent} ${l.autoResolved}** ${block.autoResolvedNote}`,
      `**${block.handedOff.percent} ${l.handedOff}** ${block.handedOffNote}`,
    ].join("\n"),
    table(
      [l.rowHeader, l.countHeader, l.shareHeader],
      block.rows.map((r) => [r.label, countText(r.count), r.percent]),
      ["left", "right", "right"],
    ),
  );
}

function whyHandedOff(figures: OpsFigures): string {
  const rows = whyHandedOffRows(figures.whyHandedOff);
  const l = WHY_HANDED_OFF_LABELS;
  if (rows.length === 0) return section(l.title, l.none);
  return section(
    l.title,
    table(
      [l.rowHeader, l.countHeader],
      rows.map((r) => [r.label, countText(r.tickets)]),
      ["left", "right"],
    ),
  );
}

function speed(figures: OpsFigures): string {
  const block = speedBlock(figures.speed);
  return section(
    SPEED_LABELS.title,
    table([SPEED_LABELS.median, SPEED_LABELS.p90], [[block.median, block.p90]], ["right", "right"]),
    `${capitalized(block.repliedLine)} · ${block.awaitingLine} · ${block.closedLine}`,
  );
}

function actions(figures: OpsFigures): string {
  const block = actionsBlock(figures.actions);
  const l = ACTIONS_LABELS;
  return section(
    l.title,
    table(
      [l.rowHeader, l.countHeader],
      [...block.rows.map((r) => [r.label, r.count]), [l.total, block.total]],
      ["left", "right"],
    ),
    `${l.editRate}: ${block.editRate}`,
  );
}

function cost(figures: OpsFigures): string {
  const block = costBlock(figures.cost);
  const l = COST_LABELS;
  return section(
    l.title,
    table(
      [l.total, l.perTicket, l.perRun].map(capitalized),
      [[amountCell(block.total), amountCell(block.perTicket), amountCell(block.perRun, block.perRunBase)]],
      ["right", "right", "right"],
    ),
    [
      `- ${block.withdrawnLabel}: ${block.withdrawn.text}`,
      `- ${l.cachedShare}: ${block.cachedShare} ${block.cachedBase}`,
    ].join("\n"),
  );
}

function saas(block: SaasBlock): string {
  const l = SAAS_LABELS;
  if (block.kind === "nothing_to_compare") {
    return section(l.title, block.message, `${block.fee.text} ${l.perTicket} · ${SAAS_FEE_LABEL}`);
  }
  return section(
    l.title,
    table(
      [l.saas, l.ours].map(capitalized),
      [[amountCell(block.saas, `${block.saasBase} · ${SAAS_FEE_LABEL}`), amountCell(block.ours, SAAS_OUR_LABEL)]],
      ["right", "right"],
    ),
    block.difference,
  );
}

/**
 * The daily report as Markdown, to paste into Slack, an email or a doc: the heading, the "as of"
 * time, the six blocks as headings and short tables, the comparison when a fee is set and the spend
 * incurred that day. Built from the same figures and the same text helpers as the page, so the
 * pasted figures match the screen. The figures hold only counts, amounts and codes, so no customer
 * detail can reach it.
 */
export function reportMarkdown(figures: OpsFigures, labels: ReportLabels): string {
  const incurred = spendIncurredText("this day");
  const parts = [`# ${labels.heading}`, labels.asOf];
  if (figures.volume.tickets === 0) parts.push(EMPTY_DAY_TEXT);
  else {
    parts.push(volume(figures), resolution(figures), whyHandedOff(figures), speed(figures), actions(figures), cost(figures));
    if (figures.saas) parts.push(saas(saasBlock(figures.saas)));
  }
  parts.push(`${incurred.label}: ${formatCost(figures.spendIncurredMicros)} (${incurred.note})`);
  return `${parts.join("\n\n")}\n`;
}
