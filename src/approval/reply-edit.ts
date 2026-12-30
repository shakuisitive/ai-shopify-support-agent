/** The longest reply an Operator may approve in place of the draft. */
export const EDITED_REPLY_MAX_CHARS = 10_000;

/**
 * The Operator's reply to send in place of the draft, trimmed, or null when it may not replace it:
 * blank, the same as the draft (whitespace around either aside) or too long. The decision bar
 * enables Approve with edits by it, and decideRun refuses by it, so the two always agree.
 */
export function editedReplyText(text: string, draft: string): string | null {
  const edited = text.trim();
  if (edited === "" || edited === draft.trim() || edited.length > EDITED_REPLY_MAX_CHARS) return null;
  return edited;
}
