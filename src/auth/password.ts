import bcrypt from "bcryptjs";

/** bcrypt work factor: high enough to slow down guessing, fast enough for sign-in (~250 ms). */
const COST = 12;

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, COST);
}

export function verifyPassword(
  password: string,
  hash: string,
): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

let dummyHash: Promise<string> | undefined;

/**
 * Runs a comparison against a throwaway hash when the email is unknown, so a failed login
 * takes the same time whether or not the account exists (prevents email enumeration by timing).
 */
export async function verifyAgainstDummyHash(password: string): Promise<false> {
  dummyHash ??= bcrypt.hash("dentivara-timing-equalizer", COST);
  await bcrypt.compare(password, await dummyHash);
  return false;
}
