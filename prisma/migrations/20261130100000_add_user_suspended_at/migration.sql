-- When a super admin suspended the account (null: active).
ALTER TABLE "User" ADD COLUMN "suspendedAt" TIMESTAMP(3);
