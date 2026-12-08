-- Separate ECE and WES evaluations, per-section CAAPID checks, and a time zone.
-- Existing data is carried over before the old columns are dropped:
--   * an evaluation from ECE or WES moves to that service's status and GPA
--     (evaluations from "other" services, or with no service, cannot be placed and start over);
--   * "CAAPID application reviewed" becomes every section checked in CAAPID.

-- AlterTable: new columns
ALTER TABLE "User" ADD COLUMN "timeZone" TEXT,
ADD COLUMN "eceStatus" "EvaluationStatus" NOT NULL DEFAULT 'not_started',
ADD COLUMN "eceGpa" DOUBLE PRECISION,
ADD COLUMN "wesStatus" "EvaluationStatus" NOT NULL DEFAULT 'not_started',
ADD COLUMN "wesGpa" DOUBLE PRECISION,
ADD COLUMN "caapidBoard" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "caapidToefl" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "caapidCredential" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "caapidDocuments" BOOLEAN NOT NULL DEFAULT false;

-- Carry over existing data
UPDATE "User" SET "eceStatus" = "credentialStatus", "eceGpa" = "credentialGpa"
WHERE "credentialEvaluator" = 'ECE';

UPDATE "User" SET "wesStatus" = "credentialStatus", "wesGpa" = "credentialGpa"
WHERE "credentialEvaluator" = 'WES';

UPDATE "User" SET "caapidBoard" = true, "caapidToefl" = true,
  "caapidCredential" = true, "caapidDocuments" = true
WHERE "caapidReviewed" = true;

-- AlterTable: drop the old columns
ALTER TABLE "User" DROP COLUMN "caapidReviewed",
DROP COLUMN "credentialEvaluator",
DROP COLUMN "credentialGpa",
DROP COLUMN "credentialStatus";

-- DropEnum
DROP TYPE "Evaluator";
