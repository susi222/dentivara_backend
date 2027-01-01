import { z } from "zod";
import { phoneNumber } from "./phone.js";

/** Longest email address allowed (the standard's limit), and longest part before the @. */
export const EMAIL_MAX = 254;
const EMAIL_LOCAL_MAX = 64;

/**
 * An email address: trimmed, at most 254 characters with at most 64 before the @, and stored
 * in lower case. Plain ASCII addresses only: every major email provider uses them, and they
 * are what the reset-code emails can be delivered to reliably.
 */
export const email = z
  .string()
  .trim()
  .min(1, { error: "Email is required." })
  .max(EMAIL_MAX, { error: `Email must be ${EMAIL_MAX} characters or fewer.` })
  .refine((value) => value.split("@")[0].length <= EMAIL_LOCAL_MAX, {
    error: `The part before the @ must be ${EMAIL_LOCAL_MAX} characters or fewer.`,
  })
  .pipe(
    z.email({ error: "Enter a valid email address, like name@example.com." }),
  )
  .transform((value) => value.toLowerCase());

/**
 * Password rules. The frontend keeps the same rules (frontend/src/lib/auth/validation.ts) for
 * instant feedback; this backend copy is the one that decides.
 */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 64;

/** The rules shown as a live checklist. Letters and digits from any alphabet count. */
export const PASSWORD_RULES = [
  {
    label: `At least ${PASSWORD_MIN} characters`,
    message: `Password must be at least ${PASSWORD_MIN} characters.`,
    test: (value: string) => [...value].length >= PASSWORD_MIN,
  },
  {
    label: "Contains a letter",
    message: "Password must contain a letter.",
    test: (value: string) => /\p{L}/u.test(value),
  },
  {
    label: "Contains a number",
    message: "Password must contain a number.",
    test: (value: string) => /\p{Nd}/u.test(value),
  },
] as const;

/**
 * Passwords that meet the rules but are among the first an attacker tries. Compared in lower
 * case, so "Password1" is caught too.
 */
const COMMON_PASSWORDS = new Set([
  "password1",
  "password12",
  "password123",
  "passw0rd",
  "p@ssw0rd",
  "abc12345",
  "abcd1234",
  "qwerty123",
  "qwerty12",
  "1q2w3e4r",
  "1qaz2wsx",
  "a1b2c3d4",
  "iloveyou1",
  "admin123",
  "welcome1",
  "welcome123",
  "letmein1",
  "12345678a",
  "123456789a",
  "a12345678",
  "dentist1",
  "dentist123",
  "dentivara1",
  "dentivara123",
]);

/** UTF-8 size: bcrypt only uses the first 72 bytes, and letters like é or अ take 2-3 each. */
const byteLength = (value: string) => new TextEncoder().encode(value).length;

/** The other password rules, shown under the field (not in the checklist). */
export const newPassword = PASSWORD_RULES.reduce<z.ZodType<string>>(
  (schema, rule) => schema.refine(rule.test, { error: rule.message }),
  z
    .string()
    .refine((value) => [...value].length <= PASSWORD_MAX, {
      error: `Password must be ${PASSWORD_MAX} characters or fewer.`,
    })
    .refine((value) => byteLength(value) <= 72, {
      error:
        "Password is too long. Use fewer accented or non-Latin letters, or a shorter password.",
    })
    .refine((value) => value === value.trim(), {
      error: "Can't start or end with a space.",
    })
    .refine((value) => !/\p{Cc}/u.test(value), {
      error:
        "Password contains a character that can't be typed. Please retype it.",
    })
    .refine((value) => !COMMON_PASSWORDS.has(value.toLowerCase()), {
      error: "Too common. Pick a harder password.",
    }),
);

/** A password must not contain the part of the email before the @ (when 4+ characters). */
function passwordHasEmail(password: string, emailValue: string) {
  const local = emailValue.trim().toLowerCase().split("@")[0] ?? "";
  return local.length >= 4 && password.toLowerCase().includes(local);
}
const PASSWORD_HAS_EMAIL = "Can't include your email address.";

export const NAME_MAX = 50;

/**
 * One letter of a name: a Latin-alphabet letter, with or without accents ("José", "Núñez",
 * "Müller", "Nguyễn"), plus at most one leftover accent mark. Other scripts (Cyrillic, Greek,
 * Devanagari, ...) are refused, including look-alikes such as a Cyrillic "А" in "Аnna".
 */
const NAME_LETTER = String.raw`(?:(?=\p{L})\p{Script=Latin}\p{M}?)`;

/**
 * Names in Latin letters (A-Z, accents allowed), as applicants write them on CAAPID and their exam
 * registrations. Single spaces, hyphens, apostrophes and full stops are allowed between the
 * letters ("Mary-Jane", "O'Brien", "D’Souza", "J. R."). No digits, symbols, emoji or HTML. Must
 * start with a letter, which also keeps spreadsheet formulas (=, +, -, @) out of the CSV export.
 * Names are normalised first (NFKC), so accents typed as separate marks and full-width letters
 * count the same as ordinary ones.
 */
const NAME_PATTERN = new RegExp(
  String.raw`^${NAME_LETTER}+(?:(?:\. ?|[ '’-])${NAME_LETTER}+)*\.?$`,
  "u",
);

/**
 * A first or last name: required, at most 50 characters, Latin letters (accents allowed) and
 * name punctuation only. Spaces are tidied (trimmed, runs collapsed).
 */
export const personName = (label: string) =>
  z
    .string()
    .transform((value) => value.normalize("NFKC").replace(/\s+/g, " ").trim())
    .pipe(
      z
        .string()
        .min(1, { error: `${label} is required.` })
        .max(NAME_MAX, {
          error: `${label} must be ${NAME_MAX} characters or fewer.`,
        })
        .regex(NAME_PATTERN, {
          error: "Use letters only (accents and - ' . allowed).",
        }),
    );

/** The sign-up consent box. The browser form sends "true"; JSON clients may send true. */
export const TERMS_ERROR =
  "Please agree to the Terms of Service and Privacy Policy to create an account.";
const acceptTerms = z.unknown().refine((v) => v === true || v === "true", {
  error: TERMS_ERROR,
});

export const registerSchema = z
  .object({
    firstName: personName("First name"),
    lastName: personName("Last name"),
    email,
    phone: phoneNumber,
    password: newPassword,
    confirmPassword: z
      .string()
      .min(1, { error: "Please confirm your password." }),
    acceptTerms,
    // The optional emails box (tips and updates): unticked on the form to start with; an unticked
    // box sends nothing, which means off.
    marketingEmails: z
      .unknown()
      .optional()
      .transform((v) => v === true || v === "true"),
  })
  // Shown under "Confirm password". `when` makes it run even if other fields are still
  // invalid, so the mismatch appears in real time while the user types.
  .refine((data) => data.password === data.confirmPassword, {
    error: "Passwords do not match.",
    path: ["confirmPassword"],
    when: ({ value }) => {
      const data = value as { password?: unknown; confirmPassword?: unknown };
      return (
        typeof data?.password === "string" &&
        typeof data?.confirmPassword === "string" &&
        data.confirmPassword.length > 0
      );
    },
  })
  .refine((data) => !passwordHasEmail(data.password, data.email), {
    error: PASSWORD_HAS_EMAIL,
    path: ["password"],
    when: ({ value }) => {
      const data = value as { password?: unknown; email?: unknown };
      return (
        typeof data?.password === "string" && typeof data?.email === "string"
      );
    },
  });

/**
 * Logging in checks only that a password was given, plus a generous cap: anything longer than
 * any password we ever allowed is refused with a message before it reaches the hashing.
 */
export const loginSchema = z.object({
  email,
  password: z
    .string()
    .min(1, { error: "Password is required." })
    .max(128, { error: "That password is too long." }),
});

/** Super admins adding an admin account (POST /api/admin/staff). */
export const createAdminSchema = z
  .object({
    firstName: personName("First name"),
    lastName: personName("Last name"),
    email,
    password: newPassword,
  })
  .strict();

/** Any signed-in user changing their password (POST /api/auth/password). */
export const changePasswordSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, { error: "Enter your current password." }),
    newPassword,
    confirmPassword: z
      .string()
      .min(1, { error: "Please confirm your new password." }),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    error: "Passwords do not match.",
    path: ["confirmPassword"],
  });

/** "Forgot password" (POST /api/auth/forgot-password). */
export const forgotPasswordSchema = z.object({ email });

/** The emailed 6-digit code; spaces typed between the digits are ignored. */
export const resetCode = z
  .string()
  .transform((value) => value.replace(/\s+/g, ""))
  .pipe(
    z
      .string()
      .min(1, { error: "Enter the code from the email." })
      .regex(/^\d{6}$/, { error: "The code is 6 digits." }),
  );

/** Choosing a new password with the emailed code (POST /api/auth/reset-password). */
export const resetPasswordSchema = z
  .object({
    email,
    code: resetCode,
    password: newPassword,
    confirmPassword: z
      .string()
      .min(1, { error: "Please confirm your new password." }),
  })
  .refine((data) => data.password === data.confirmPassword, {
    error: "Passwords do not match.",
    path: ["confirmPassword"],
  });
