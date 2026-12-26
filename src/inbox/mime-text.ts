/** Decodes bytes in a MIME charset, reading a charset Node doesn't know as UTF-8. */
export function decodeCharset(bytes: Uint8Array, charset: string | null): string {
  try {
    return new TextDecoder(charset ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

const ENCODED_WORD = /=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g;
/** Whitespace between two encoded words is not part of the text. */
const BETWEEN_ENCODED_WORDS = /(=\?[^?\s]+\?[BbQq]\?[^?\s]*\?=)\s+(?==\?[^?\s]+\?[BbQq]\?[^?\s]*\?=)/g;

/**
 * Decodes RFC 2047 encoded words (`=?UTF-8?B?…?=`, `=?ISO-8859-1?Q?…?=`) in a header value,
 * as mail clients send non-ASCII display names and subjects. Text without them is returned as is.
 */
export function decodeEncodedWords(value: string): string {
  return value.replace(BETWEEN_ENCODED_WORDS, "$1").replace(ENCODED_WORD, (_word, charset: string, encoding: string, text: string) => {
    // A language tag may follow the charset: `UTF-8*en`.
    const name = charset.split("*")[0]!;
    const bytes =
      encoding.toUpperCase() === "B"
        ? Buffer.from(text, "base64")
        : Buffer.from(
            text.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16))),
            "latin1",
          );
    return decodeCharset(bytes, name);
  });
}
