/**
 * The current version of the Terms of Service and Privacy Policy that applicants agree to.
 *
 * Saved on each user at sign-up (User.termsVersion), so we can show which version they agreed
 * to. Change it ONLY for an important change (e.g. paid plans, a new use of data); applicants
 * whose saved version differs are then asked to agree again before using the app. Typo fixes
 * and small wording changes keep the same version.
 *
 * Keep it in step with `legal.lastUpdated` and `legal.termsChanges` in
 * frontend/src/content/legal.ts.
 */
export const TERMS_VERSION = "2026-12-05";

/** Applicants must have agreed to the current version; staff accounts are not asked. */
export function termsUpToDate(user: {
  role: string;
  termsVersion: string | null;
}) {
  return user.role !== "user" || user.termsVersion === TERMS_VERSION;
}
