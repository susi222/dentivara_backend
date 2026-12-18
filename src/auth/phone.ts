import { Metadata } from "libphonenumber-js/core";
import {
  getExampleNumber,
  parsePhoneNumberFromString,
  type CountryCode,
} from "libphonenumber-js/max";
import metadata from "libphonenumber-js/metadata.max";
import examples from "libphonenumber-js/mobile/examples";
import { z } from "zod";

/*
 * Phone numbers, checked with Google's phone number rules (libphonenumber) for the number's
 * country: only mobile numbers (India: 10 digits starting 6-9; US: 10 digits with a real area
 * code...). The website sends one international number ("+91 98765 43210") built from its
 * "Country code" list and the number box; it checks the same rules first
 * (frontend/src/lib/auth/phone.ts).
 */

export const PHONE_FORMAT =
  "Enter your phone number with its country code, e.g. +91 98765 43210.";
export const PHONE_REQUIRED = "Enter your phone number.";
export const DUPLICATE_PHONE =
  "An account with this phone number already exists. Log in instead, or use a different number.";
export const NOT_MOBILE =
  "Enter a mobile number. That one looks like a landline or service number.";

const names = new Intl.DisplayNames(["en"], { type: "region" });
const digits = (value: string) => value.replace(/\D/g, "");

type Plan = {
  selectNumberingPlan(country: string): void;
  // In the library but missing from its type definitions.
  type(kind: "MOBILE"): { possibleLengths(): number[] } | undefined;
  countryCallingCodes(): Record<string, string[]>;
};
const plan = () => new Metadata(metadata) as unknown as Plan;

/** How many digits a mobile number has there (without the country code). */
function mobileLengths(country: CountryCode): number[] {
  const p = plan();
  p.selectNumberingPlan(country);
  return p.type("MOBILE")?.possibleLengths() ?? [];
}

const inWords = (lengths: number[]) =>
  lengths.length === 1
    ? String(lengths[0])
    : `${lengths.slice(0, -1).join(", ")} or ${lengths.at(-1)}`;

/** The main country using this dialling code (India for 91, the US for 1). */
function countryForCode(callingCode: string): CountryCode | undefined {
  return plan().countryCallingCodes()[callingCode]?.[0] as
    CountryCode | undefined;
}

/** What's wrong with an international phone number, or null when it's a valid mobile number. */
export function phoneProblem(value: string): string | null {
  if (!value) return PHONE_REQUIRED;
  if (value.length > 30) return "Phone number is too long.";
  if (!/^\+[\d\s().-]+$/.test(value)) return PHONE_FORMAT;
  const parsed = parsePhoneNumberFromString(value);
  const country =
    parsed?.country ??
    (parsed ? countryForCode(parsed.countryCallingCode) : undefined);
  if (!parsed || !country) return PHONE_FORMAT;
  const name = names.of(country) ?? country;
  const example = getExampleNumber(country, examples)
    ?.formatInternational()
    .replace(/^\+\d+\s*/, "");
  if (!parsed.isValid()) {
    const lengths = mobileLengths(country);
    if (lengths.length > 0 && !lengths.includes(parsed.nationalNumber.length)) {
      return `${name} mobile numbers have ${inWords(lengths)} digits${example ? `, e.g. ${example}` : ""}.`;
    }
    return `That isn't a valid ${name} mobile number. Check the number${example ? ` (e.g. ${example})` : ""}.`;
  }
  const type = parsed.getType();
  if (type && type !== "MOBILE" && type !== "FIXED_LINE_OR_MOBILE") {
    return NOT_MOBILE;
  }
  return null;
}

/**
 * A phone number with its country code, a valid mobile number for that country. Stored in the
 * standard international form, "+91 98765 43210", however it was spaced.
 */
export const phoneNumber = z
  .string({ error: PHONE_REQUIRED })
  .trim()
  // One message at a time, as one check: a stopping check here (abort) would also skip the
  // form's other checks, such as "Passwords do not match".
  .superRefine((value, ctx) => {
    const problem = phoneProblem(value);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  })
  .transform(
    (value) =>
      parsePhoneNumberFromString(value)?.formatInternational() ?? value,
  );

/**
 * The form used to tell numbers apart: "+" and the digits only, so "+1 (202) 555-0123" and
 * "+1 202 555 0123" are the same number. Stored in User.phoneKey, which is unique.
 */
export function phoneKey(phone: string): string {
  return `+${digits(phone)}`;
}
