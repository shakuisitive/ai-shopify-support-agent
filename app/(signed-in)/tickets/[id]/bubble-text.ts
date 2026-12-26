/**
 * A Message's text as its bubble shows it: leading and trailing whitespace and blank lines removed,
 * so the full email and the new content start at the same spot. Inner indentation and line breaks are
 * kept. For display only; the stored text is unchanged.
 */
export function bubbleText(text: string): string {
  return text.trim();
}
