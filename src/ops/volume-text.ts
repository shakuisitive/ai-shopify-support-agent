import type { Volume } from "./figures";

/** Each Volume figure's label, singular for exactly one, in the order the block shows them. */
export const VOLUME_LABELS: readonly { key: keyof Volume; one: string; many: string }[] = [
  { key: "tickets", one: "Ticket in", many: "Tickets in" },
  { key: "inboundMessages", one: "customer Message", many: "customer Messages" },
  { key: "runs", one: "agent Run", many: "agent Runs" },
];
