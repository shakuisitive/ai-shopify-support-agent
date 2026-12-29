/** Text made safe to match literally inside a pattern. */
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The reply without bracketed tags that name a Policy section, which the model sometimes adds as a
 * citation. Cited sections are reported apart from the reply, so the customer never needs the tag.
 * A tag is a bracket holding exactly a section's title or id, in any case, optionally followed by
 * "policy" or "section", and optionally written as a link: [Refunds], [Cancellation policy],
 * [Cancellation policy](cancellation), where the link target is itself a section's title or id. A
 * link to anything else, such as a web page, is customer-facing and kept.
 * Tags are removed only where they read as a citation: at the start of a line (with the space after
 * them), or as a run just before or just after the end of a sentence or line (with the space before
 * them). A section name
 * in brackets inside a sentence, as in "see the [Returns] section", is left alone, as is every other
 * bracket. A reply with no such tag is returned unchanged.
 */
export function stripSectionTags(reply: string, names: readonly string[]): string {
  if (names.length === 0) return reply;
  const name = `(?:${names.map(escape).join("|")})`;
  const tag = `\\[${name}(?:[ \\t]+(?:policy|section))?\\](?:\\(${name}\\))?(?!\\()`;
  const run = `${tag}(?:[ \\t]*${tag})*`;
  const atLineStart = `^[ \\t]*${run}[ \\t]*`;
  const atSentenceEnd = `[ \\t]*${run}(?=[ \\t]*(?:[.!?]|$))|(?<=[.!?])[ \\t]*${run}`;
  return reply.replace(new RegExp(`${atLineStart}|${atSentenceEnd}`, "gim"), "");
}
