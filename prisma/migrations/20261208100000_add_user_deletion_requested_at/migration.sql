-- When the applicant asked to delete their account (null: not asked); deleted for good 30 days later.
ALTER TABLE "User" ADD COLUMN "deletionRequestedAt" TIMESTAMP(3);
