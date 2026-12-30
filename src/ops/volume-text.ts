import type { Volume } from "./figures";

/** The block's title, and each figure's label, singular for exactly one, in the order the block shows them. */
export const VOLUME_LABELS: { title: string; figures: readonly { key: keyof Volume; one: string; many: string }[] } = {
  title: "Volume",
  figures: [
    { key: "tickets", one: "Ticket in", many: "Tickets in" },
    { key: "inboundMessages", one: "customer Message", many: "customer Messages" },
    { key: "runs", one: "agent Run", many: "agent Runs" },
  ],
};
