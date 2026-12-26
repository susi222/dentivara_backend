-- When the "your plan ends in 7 days" email was sent (plans without auto-renew), so it's sent once.

-- AlterTable
ALTER TABLE "Purchase" ADD COLUMN "endingRemindedAt" TIMESTAMP(3);
