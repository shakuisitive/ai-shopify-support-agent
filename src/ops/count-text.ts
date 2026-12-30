/** A count as the report prints it, with thousands separators: "1,200". */
export const countText = (n: number): string => n.toLocaleString("en-US");

/** A count with its noun, singular only for exactly one: "1 Ticket", "0 Tickets", "1,200 Tickets". */
export const plural = (n: number, one: string, many: string): string => `${countText(n)} ${n === 1 ? one : many}`;
