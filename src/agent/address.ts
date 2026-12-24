import type { ShippingAddressInput } from "../store/actions";
import type { Extracted } from "./result";

/** The location fields of a new shipping address. The recipient stays as it is on the order. */
export type PlannedAddress = Pick<ShippingAddressInput, "address1" | "address2" | "city" | "provinceCode" | "zip" | "countryCode">;

export type AddressCompleteness = { kind: "complete"; address: PlannedAddress } | { kind: "incomplete" };

const US_STATES: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO", connecticut: "CT",
  delaware: "DE", "district of columbia": "DC", florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL",
  indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA",
  michigan: "MI", minnesota: "MN", mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV",
  "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY", "north carolina": "NC", "north dakota": "ND",
  ohio: "OH", oklahoma: "OK", oregon: "OR", pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC", "south dakota": "SD",
  tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT", virginia: "VA", washington: "WA", "west virginia": "WV",
  wisconsin: "WI", wyoming: "WY",
};
const US_STATE_CODES = new Set(Object.values(US_STATES));

const clean = (value: string | null): string | null => {
  const trimmed = value?.trim().replace(/\s+/g, " ") ?? "";
  return trimmed === "" ? null : trimmed;
};

/** Ways of writing the United States that are not its two-letter code, upper-cased without dots. */
const US_NAMES = new Set(["USA", "UNITED STATES", "UNITED STATES OF AMERICA"]);

/** The upper-case two-letter country code, or null when the text is anything else. "USA" and the like count as US. */
export function normaliseCountryCode(value: string | null): string | null {
  const code = clean(value)?.toUpperCase().replaceAll(".", "") ?? null;
  if (code !== null && US_NAMES.has(code)) return "US";
  return code !== null && /^[A-Z]{2}$/.test(code) ? code : null;
}

/** A US state as its code, from the code or the full name. */
export function usStateCode(province: string | null): string | null {
  const text = clean(province);
  if (text === null) return null;
  const upper = text.toUpperCase();
  return US_STATE_CODES.has(upper) ? upper : (US_STATES[text.toLowerCase()] ?? null);
}

/**
 * The province code as Shopify takes it: the ISO 3166-2 subdivision code without its country part.
 * A US state may also be given by name. Elsewhere anything but a short code is dropped, since Shopify
 * cannot place a free-text name as a code.
 */
function provinceCodeIn(countryCode: string, value: string | null): string | null {
  const text = clean(value)?.toUpperCase() ?? null;
  if (text === null) return null;
  const code = text.startsWith(`${countryCode}-`) ? text.slice(countryCode.length + 1) : text;
  if (countryCode === "US") return usStateCode(code);
  return /^[A-Z0-9]{1,3}$/.test(code) ? code : null;
}

/**
 * Whether the customer gave a full new address: line 1, city, postcode and a two-letter country code,
 * plus the state for a US address. The recipient name is not needed.
 */
export function completeAddress(newAddress: Extracted["newAddress"]): AddressCompleteness {
  if (newAddress === null) return { kind: "incomplete" };
  const address1 = clean(newAddress.line1);
  const city = clean(newAddress.city);
  const zip = clean(newAddress.postcode);
  const countryCode = normaliseCountryCode(newAddress.countryCode);
  if (address1 === null || city === null || zip === null || countryCode === null) return { kind: "incomplete" };

  const provinceCode = provinceCodeIn(countryCode, newAddress.provinceCode);
  if (countryCode === "US" && provinceCode === null) return { kind: "incomplete" };
  return { kind: "complete", address: { address1, address2: clean(newAddress.line2), city, provinceCode, zip, countryCode } };
}
