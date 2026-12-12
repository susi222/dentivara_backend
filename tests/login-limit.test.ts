import { describe, expect, it } from "vitest";
import { emailLock } from "../src/auth/login-limit";

const now = new Date("2026-12-12T12:00:00Z");
const MIN = 60_000;
/** n failures, the newest one `minutesAgo` minutes before `now`, newest first. */
const failures = (n: number, minutesAgo = 0) =>
  Array.from(
    { length: n },
    (_, i) => new Date(now.getTime() - (minutesAgo + i) * MIN),
  );

describe("emailLock", () => {
  it.each([0, 1, 2])("doesn't lock after %i failures", (n) => {
    expect(emailLock(failures(n), now)).toBeNull();
  });

  it.each([
    [3, 5],
    [5, 10],
  ])("locks for a while after %i failures (%i minutes)", (n, minutes) => {
    expect(emailLock(failures(n), now)).toEqual({
      kind: "wait",
      minutesLeft: minutes,
    });
  });

  it.each([4, 6, 7, 8])(
    "gives another try after the lock at %i failures",
    (n) => {
      expect(emailLock(failures(n), now)).toBeNull();
    },
  );

  it.each([9, 12])("locks the account after %i failures, for good", (n) => {
    // However long ago: only a password reset or an admin unlocks it.
    expect(emailLock(failures(n, 600), now)).toEqual({ kind: "account" });
  });

  it("counts a timed lock from the newest failure", () => {
    expect(emailLock(failures(5, 4), now)).toEqual({
      kind: "wait",
      minutesLeft: 6,
    });
    expect(emailLock(failures(3, 5), now)).toBeNull();
  });
});
