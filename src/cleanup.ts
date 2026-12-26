import { deleteClosedAccounts } from "./account/deletion.js";
import { deleteExpiredRecords } from "./audit/privacy.js";
import {
  deleteExpiredVerificationCodes,
  deleteUnverifiedAccounts,
} from "./auth/email-verification.js";
import { deleteExpiredResetTokens } from "./auth/password-reset.js";
import { deleteExpiredPendingSignups } from "./auth/pending-signup.js";
import {
  sendPlanEndingEmails,
  sendRenewalReminders,
} from "./payments/reminders.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * One clean-up pass: old activity, expired sessions, password reset and email verification
 * codes, closed accounts past their grace period, sign-ups never verified, and pending sign-ups
 * older than 24 hours (counted with the never-verified ones).
 */
export async function runCleanup(now = new Date()) {
  const { activity, sessions } = await deleteExpiredRecords(now);
  const resetTokens = await deleteExpiredResetTokens(now);
  const verifyCodes = await deleteExpiredVerificationCodes(now);
  const accounts = await deleteClosedAccounts(now);
  const unverified =
    (await deleteUnverifiedAccounts(now)) +
    (await deleteExpiredPendingSignups(now));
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
  const remind = () =>
    sendRenewalReminders()
      .then(async (sent) => {
        if (sent) console.log(`Sent ${sent} renewal reminder emails`);
        const ending = await sendPlanEndingEmails();
        if (ending) console.log(`Sent ${ending} "plan ends soon" emails`);
      })
      .catch((error) => console.error("Plan reminder emails failed", error));
  void run();
  void remind();
  // unref: the timer alone never keeps the process running.
  return setInterval(() => {
    void run();
    void remind();
  }, DAY_MS).unref();
}
