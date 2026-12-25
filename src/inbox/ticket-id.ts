const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether a string can be a Ticket id, so a malformed id never reaches a uuid column. */
export const looksLikeTicketId = (id: string): boolean => UUID.test(id);
