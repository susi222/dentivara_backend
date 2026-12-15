import { z } from "zod";

/** Shown when a phone number is missing its country code or has too few or too many digits. */
export const PHONE_FORMAT =
  "Enter your phone number with its country code, e.g. +1 555 123 4567 or +91 98765 43210.";
export const PHONE_REQUIRED = "Enter your phone number.";
export const DUPLICATE_PHONE =
  "An account with this phone number already exists. Log in instead, or use a different number.";

const digits = (value: string) => value.replace(/\D/g, "");

/**
 * A phone number in international form: a "+", the country code and the number (8 to 15
 * digits in all, the international standard), with optional spaces, dots, dashes or brackets.
 * Kept as typed, so it reads the way the applicant wrote it.
 */
export const phoneNumber = z
  .string({ error: PHONE_REQUIRED })
  .trim()
  // One message at a time, as one check: a stopping check here (abort) would also skip the
  // form's other checks, such as "Passwords do not match".
  .superRefine((value, ctx) => {
    const problem = phoneProblem(value);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

function phoneProblem(value: string): string | null {
  if (!value) return PHONE_REQUIRED;
  if (value.length > 30) return "Phone number is too long.";
  if (!/^\+[\d\s().-]+$/.test(value)) return PHONE_FORMAT;
  const count = digits(value).length;
  return count >= 8 && count <= 15 ? null : PHONE_FORMAT;
}

/**
 * The form used to tell numbers apart: "+" and the digits only, so "+1 (555) 010-2030" and
 * "+1 555 010 2030" are the same number. Stored in User.phoneKey, which is unique.
 */
export function phoneKey(phone: string): string {
  return `+${digits(phone)}`;
}
