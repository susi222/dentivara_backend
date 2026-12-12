-- Lock password sign-in after repeated failures (cleared by a password reset or an admin).
ALTER TABLE "User" ADD COLUMN "signInLockedAt" TIMESTAMP(3);
