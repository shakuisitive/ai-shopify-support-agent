/** Message builders for eval cases: no attachment and the body in full unless a customer's Message says otherwise. */

/** A Message from the customer, with an attachment or a body cut at the body cap when given. */
export const inbound = (newContent: string, { hasAttachment = false, bodyTruncated = false } = {}) => ({
  direction: "inbound" as const,
  newContent,
  hasAttachment,
  bodyTruncated,
});

/** A reply the store sent earlier in the Ticket. */
export const outbound = (newContent: string) => ({ direction: "outbound" as const, newContent, hasAttachment: false, bodyTruncated: false });
