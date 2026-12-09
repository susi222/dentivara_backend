import { deleteClosedAccounts } from "./account/deletion.js";
import { deleteExpiredRecords } from "./audit/privacy.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** One clean-up pass: old activity, expired sessions, and closed accounts past their grace period. */
export async function runCleanup(now = new Date()) {
  const { activity, sessions } = await deleteExpiredRecords(now);
  const accounts = await deleteClosedAccounts(now);
  return { activity, sessions, accounts };
}

/** Runs runCleanup now and then once a day, for as long as the server runs. */
export function startDailyCleanup() {
  const run = () =>
    runCleanup().then(
      ({ activity, sessions, accounts }) => {
        if (activity || sessions || accounts)
          console.log(
            `Clean-up: deleted ${activity} old activity entries, ${sessions} expired sessions and ${accounts} closed accounts`,
          );
      },
      (error) => console.error("Clean-up failed", error),
    );
  void run();
  // unref: the timer alone never keeps the process running.
  return setInterval(run, DAY_MS).unref();
}
