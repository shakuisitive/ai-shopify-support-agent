/** Text made safe to match literally inside a pattern. */
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The reply without bracketed tags that name a Policy section, which the model sometimes adds as a
 * citation. Cited sections are reported apart from the reply, so the customer never needs the tag.
 * Only a bracket holding exactly a section title, in any case, is removed, with the space before it
 * (or after it at the start of a line); every other bracket is left alone. A reply with no such tag
 * is returned unchanged.
 */
export function stripSectionTags(reply: string, titles: readonly string[]): string {
  if (titles.length === 0) return reply;
  const tag = `\\[(?:${titles.map(escape).join("|")})\\]`;
  return reply.replace(new RegExp(`^[ \\t]*${tag}[ \\t]*|[ \\t]*${tag}`, "gim"), "");
}
