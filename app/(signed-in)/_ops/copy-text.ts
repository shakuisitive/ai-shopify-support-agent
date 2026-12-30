/** The part of `navigator.clipboard` copying uses. */
export type ClipboardWriter = Pick<Clipboard, "writeText">;

/**
 * Writes `text` to the clipboard. "refused" when the page has no clipboard (browsers leave it out
 * on plain HTTP away from localhost) or the browser turns the write down, so the caller can offer
 * the text to copy by hand instead of failing silently.
 */
export async function copyText(clipboard: ClipboardWriter | undefined, text: string): Promise<"copied" | "refused"> {
  if (!clipboard) return "refused";
  try {
    await clipboard.writeText(text);
    return "copied";
  } catch {
    return "refused";
  }
}
