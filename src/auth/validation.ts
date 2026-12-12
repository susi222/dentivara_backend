import { z } from "zod";

export const email = z
  .string()
  .trim()
  .min(1, { error: "Email is required." })
  .max(254, { error: "Email is too long." })
  .pipe(z.email({ error: "Enter a valid email address." }))
  .transform((value) => value.toLowerCase());

/**
 * Password rules. The frontend keeps the same rules (frontend/src/lib/auth/validation.ts) for
 * instant feedback; this backend copy is the one that decides.
 */
export const PASSWORD_RULES = [
  {
    label: "At least 8 characters",
    message: "Password must be at least 8 characters.",
    test: (value: string) => value.length >= 8,
  },
  {
    label: "Contains a letter",
    message: "Password must contain a letter.",
    test: (value: string) => /[a-zA-Z]/.test(value),
  },
  {
    label: "Contains a number",
    message: "Password must contain a number.",
    test: (value: string) => /[0-9]/.test(value),
  },
] as const;

export const newPassword = PASSWORD_RULES.reduce<z.ZodType<string>>(
  (schema, rule) => schema.refine(rule.test, { error: rule.message }),
  // bcrypt only uses the first 72 bytes of a password.
  z.string().max(72, { error: "Password must be 72 characters or fewer." }),
);

/** A first or last name: required, trimmed, at most 50 characters. */
export const personName = (label: string) =>
  z
    .string()
    .trim()
    .min(1, { error: `${label} is required.` })
    .max(50, { error: `${label} must be 50 characters or fewer.` });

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
    password: newPassword,
    confirmPassword: z
      .string()
      .min(1, { error: "Please confirm your password." }),
    acceptTerms,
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
  });

export const loginSchema = z.object({
  email,
  password: z.string().min(1, { error: "Password is required." }),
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
