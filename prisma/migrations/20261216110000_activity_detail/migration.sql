-- What exactly an activity entry was about (e.g. the school added, the profile fields changed).
ALTER TABLE "AuditLog" ADD COLUMN "detail" TEXT;
