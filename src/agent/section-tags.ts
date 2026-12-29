/** Text made safe to match literally inside a pattern. */
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The reply without bracketed tags that name a Policy section, which the model sometimes adds as a
 * citation. Cited sections are reported apart from the reply, so the customer never needs the tag.
 * A tag is a bracket holding exactly a section's title or id, in any case, optionally followed by
 * "policy" or "section", and optionally written as a link: [Refunds], [Cancellation policy],
 * [Cancellation policy](cancellation). It is removed with the space before it (or after it at the
 * start of a line); every other bracket is left alone. A reply with no such tag is returned unchanged.
 */
export function stripSectionTags(reply: string, names: readonly string[]): string {
  if (names.length === 0) return reply;
  const tag = `\\[(?:${names.map(escape).join("|")})(?:[ \\t]+(?:policy|section))?\\](?:\\([^()\\s]*\\))?`;
  return reply.replace(new RegExp(`^[ \\t]*${tag}[ \\t]*|[ \\t]*${tag}`, "gim"), "");
}
