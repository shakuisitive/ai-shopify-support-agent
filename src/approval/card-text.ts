/** Small formatters shared by the approval card's code-written text. */

/** A decimal money string from Shopify ("36.00") in its currency, as "$36.00". */
export function formatMoney(amount: string, currencyCode: string): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currencyCode }).format(Number(amount));
}

/** Decimal money strings added in hundredths, so 40.00 + 8.50 is exactly 48.50. */
export function sumMoney(amounts: readonly string[]): string {
  const hundredths = amounts.reduce((sum, amount) => sum + Math.round(Number(amount) * 100), 0);
  return (hundredths / 100).toFixed(2);
}

/** A country's English name from its two-letter code, or the code when it has none. */
export function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** The parts of an address shown as lines on an envelope. */
export interface AddressParts {
  name: string | null;
  company?: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  provinceCode: string | null;
  zip: string | null;
  country: string | null;
}

/** An address as envelope lines, empty parts left out. */
export function addressLines(parts: AddressParts): string[] {
  const place = [parts.city, parts.provinceCode, parts.zip].filter(Boolean).join(" ");
  return [parts.name, parts.company, parts.address1, parts.address2, place, parts.country].filter(
    (line): line is string => typeof line === "string" && line.trim() !== "",
  );
}

/** A Shopify status as written words: "PARTIALLY_FULFILLED" → "Partially fulfilled". */
export function statusWords(status: string): string {
  const words = status.toLowerCase().replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A Run's cost in whole micro-dollars, in dollars to four places: "$0.0012". */
export const formatCostMicros = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`;

/** First and last name joined, either left out when missing. */
export const fullName = (first: string | null | undefined, last: string | null | undefined) =>
  [first, last].filter(Boolean).join(" ");

/** The heading over a Run's plan: a question while it waits for a decision, a plain record once approving is no longer possible. */
export const planHeading = ({ approvable }: { approvable: boolean }): string => (approvable ? "If you approve, we will" : "The agent planned");
