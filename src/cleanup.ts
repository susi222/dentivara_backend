import { deleteClosedAccounts } from "./account/deletion.js";
import { deleteExpiredRecords } from "./audit/privacy.js";
import {
  deleteExpiredVerificationCodes,
  deleteUnverifiedAccounts,
} from "./auth/email-verification.js";
import { deleteExpiredResetTokens } from "./auth/password-reset.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * One clean-up pass: old activity, expired sessions, password reset and email verification
 * codes, closed accounts past their grace period, and sign-ups never verified.
 */
export async function runCleanup(now = new Date()) {
  const { activity, sessions } = await deleteExpiredRecords(now);
  const resetTokens = await deleteExpiredResetTokens(now);
  const verifyCodes = await deleteExpiredVerificationCodes(now);
  const accounts = await deleteClosedAccounts(now);
  const unverified = await deleteUnverifiedAccounts(now);
  return { activity, sessions, resetTokens, verifyCodes, accounts, unverified };
}

/** Runs runCleanup now and then once a day, for as long as the server runs. */
export function startDailyCleanup() {
  const run = () =>
    runCleanup().then(
      ({
        activity,
        sessions,
        resetTokens,
        verifyCodes,
        accounts,
        unverified,
      }) => {
        if (
          activity ||
          sessions ||
          resetTokens ||
          verifyCodes ||
          accounts ||
          unverified
        )
          console.log(
            `Clean-up: deleted ${activity} old activity entries, ${sessions} expired sessions, ${resetTokens + verifyCodes} expired codes, ${accounts} closed accounts and ${unverified} never-verified sign-ups`,
          );
      },
      (error) => console.error("Clean-up failed", error),
    );
  void run();
  // unref: the timer alone never keeps the process running.
  return setInterval(run, DAY_MS).unref();
}
