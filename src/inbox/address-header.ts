import { normaliseAddress, type ParsedAddress } from "./adapter";
import { decodeEncodedWords } from "./mime-text";

const ADDRESS = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+$/;

/**
 * Parses a `From:` header: `Name <address>`, `"Name" <address>`, `address (Name)` or a bare
 * address. Returns null when there is no usable address. Every address compare in ingestion
 * goes through this, never through the raw header.
 */
export function parseAddressHeader(header: string): ParsedAddress | null {
  const value = header.trim();
  let address: string;
  let name: string | null = null;
  const angled = /^(.*)<([^<>]*)>$/s.exec(value);
  const commented = /^(\S+)\s*\((.*)\)$/s.exec(value);
  if (angled) {
    address = angled[2]!;
    name = displayName(angled[1]!);
  } else if (commented) {
    address = commented[1]!;
    name = displayName(commented[2]!);
  } else {
    address = value;
  }
  address = normaliseAddress(address);
  return ADDRESS.test(address) ? { address, name } : null;
}

/** The display name unquoted, with RFC 2047 encoded words decoded (as mail clients also do inside quotes). */
function displayName(raw: string): string | null {
  let name = raw.trim();
  if (name.length >= 2 && name.startsWith('"') && name.endsWith('"')) {
    name = name.slice(1, -1).replace(/\\(.)/g, "$1").trim();
  }
  name = decodeEncodedWords(name).trim();
  return name === "" ? null : name;
}

/** Writes a `From:` header the way a mail client would: `"Name" <address>`, or the bare address. */
export function formatAddressHeader(address: string, name: string | null): string {
  if (name === null || name.trim() === "") return address;
  return `"${name.trim().replace(/["\\]/g, "\\$&")}" <${address}>`;
}

/**
 * The addresses in recipient headers like `To:`, `Cc:` and `Delivered-To:`, each header a
 * comma-separated list. Commas inside quotes or angle brackets don't split. Entries without a
 * usable address are left out, and each address is listed once, in the order first seen.
 */
export function parseAddressList(headers: readonly string[]): string[] {
  const addresses = new Set<string>();
  for (const header of headers) {
    for (const entry of splitAddressList(header)) {
      const parsed = parseAddressHeader(entry);
      if (parsed) addresses.add(parsed.address);
    }
  }
  return [...addresses];
}

function splitAddressList(header: string): string[] {
  const entries: string[] = [];
  let current = "";
  let quoted = false;
  let angled = false;
  for (let i = 0; i < header.length; i++) {
    const char = header[i]!;
    if (quoted && char === "\\") {
      current += char + (header[++i] ?? "");
      continue;
    }
    if (char === '"' && !angled) quoted = !quoted;
    else if (char === "<" && !quoted) angled = true;
    else if (char === ">" && !quoted) angled = false;
    if (char === "," && !quoted && !angled) {
      entries.push(current);
      current = "";
    } else current += char;
  }
  entries.push(current);
  return entries.filter((e) => e.trim() !== "");
}
