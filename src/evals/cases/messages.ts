/** Message builders for eval cases: no attachment and the body in full. */

/** A Message from the customer. */
export const inbound = (newContent: string) => ({ direction: "inbound" as const, newContent, hasAttachment: false, bodyTruncated: false });

/** A reply the store sent earlier in the Ticket. */
export const outbound = (newContent: string) => ({ direction: "outbound" as const, newContent, hasAttachment: false, bodyTruncated: false });
