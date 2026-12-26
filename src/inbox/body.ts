import { convert } from "html-to-text";

/** The hard ceiling on a Message's stored full text. */
export const FULL_TEXT_MAX_CHARS = 100_000;

export interface MessageBody {
  /** Every word of the email, up to {@link FULL_TEXT_MAX_CHARS}. */
  fullText: string;
  /** The new words only: quoted history removed, then capped. */
  newContent: string;
  /** Whether `newContent` was cut at the cap. */
  bodyTruncated: boolean;
}

/**
 * Turns an email's parts into what a Message stores. The `text/plain` part is preferred; mail
 * with only HTML is converted to text.
 */
export function messageBody(input: { text: string | null; html: string | null; maxChars: number }): MessageBody {
  const text = normaliseNewlines(
    input.text !== null && input.text.trim() !== "" ? input.text : input.html !== null ? htmlToText(input.html) : "",
  );
  const fresh = stripQuotedHistory(text);
  return {
    fullText: text.slice(0, FULL_TEXT_MAX_CHARS),
    newContent: fresh.slice(0, input.maxChars),
    bodyTruncated: fresh.length > input.maxChars,
  };
}

function htmlToText(html: string): string {
  return convert(html, {
    wordwrap: false,
    selectors: [
      { selector: "a", options: { ignoreHref: true } },
      { selector: "img", format: "skip" },
    ],
  });
}

function normaliseNewlines(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

const ATTRIBUTION = /^\s*On\s.*\swrote:\s*$/;
/**
 * A wrapped attribution only counts when the joined line names the quoted sender's address. Gmail may
 * break the line right after the `<`, which leaves a space inside the brackets once joined.
 */
const WRAPPED_ATTRIBUTION = /^\s*On\s.*<\s*[^<>\s]+@[^<>\s]+>\s*wrote:\s*$/;

/**
 * Removes `>`-quoted lines and `On … wrote:` attribution lines, including one a mail client
 * wrapped over two lines, then trims the blank lines left behind.
 */
export function stripQuotedHistory(text: string): string {
  const lines = text.split("\n");
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trimStart().startsWith(">")) continue;
    if (ATTRIBUTION.test(line)) continue;
    const next = lines[i + 1];
    if (next !== undefined && WRAPPED_ATTRIBUTION.test(`${line} ${next.trim()}`)) {
      i++;
      continue;
    }
    kept.push(line.trimEnd());
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
