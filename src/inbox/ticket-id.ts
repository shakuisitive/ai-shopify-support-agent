const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether a string is shaped like a uuid, so a malformed value never reaches a uuid column. */
export const looksLikeUuid = (value: string): boolean => UUID.test(value);

/** Whether a string can be a Ticket id, so a malformed id never reaches a uuid column. */
export const looksLikeTicketId = looksLikeUuid;
