-- CreateEnum
CREATE TYPE "Gender" AS ENUM ('female', 'male', 'non_binary', 'prefer_not_to_say');

-- CreateEnum
CREATE TYPE "ExamStatus" AS ENUM ('not_started', 'preparing', 'scheduled', 'done');

-- CreateEnum
CREATE TYPE "EvaluationStatus" AS ENUM ('not_started', 'in_progress', 'completed');

-- CreateEnum
CREATE TYPE "Evaluator" AS ENUM ('ECE', 'WES', 'other');

-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('not_started', 'drafting', 'reviewed');

-- CreateEnum
CREATE TYPE "Decision" AS ENUM ('accepted', 'rejected', 'waitlisted');

-- AlterTable: split "name" into "firstName" / "lastName" so existing users keep their name
-- (first word / the rest; they can correct it on the Profile page), then drop "name".
ALTER TABLE "User" ADD COLUMN "firstName" TEXT NOT NULL DEFAULT '',
ADD COLUMN "lastName" TEXT NOT NULL DEFAULT '';

UPDATE "User"
SET "firstName" = regexp_replace(btrim("name"), '\s.*$', ''),
    "lastName" = CASE
      WHEN btrim("name") ~ '\s' THEN btrim(regexp_replace(btrim("name"), '^\S+\s+', ''))
      ELSE ''
    END;

ALTER TABLE "User" ALTER COLUMN "firstName" DROP DEFAULT,
ALTER COLUMN "lastName" DROP DEFAULT,
DROP COLUMN "name";

-- AlterTable: profile fields
ALTER TABLE "User" ADD COLUMN     "caapidReviewed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "credentialEvaluator" "Evaluator",
ADD COLUMN     "credentialGpa" DOUBLE PRECISION,
ADD COLUMN     "credentialStatus" "EvaluationStatus" NOT NULL DEFAULT 'not_started',
ADD COLUMN     "datPassed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "gender" "Gender",
ADD COLUMN     "inbdeStatus" "ExamStatus" NOT NULL DEFAULT 'not_started',
ADD COLUMN     "lettersCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "nbdePassed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "resumeStatus" "DocumentStatus" NOT NULL DEFAULT 'not_started',
ADD COLUMN     "sopStatus" "DocumentStatus" NOT NULL DEFAULT 'not_started',
ADD COLUMN     "state" TEXT,
ADD COLUMN     "toeflBandScore" DOUBLE PRECISION,
ADD COLUMN     "toeflIbtScore" INTEGER,
ADD COLUMN     "toeflStatus" "ExamStatus" NOT NULL DEFAULT 'not_started';

-- CreateTable
CREATE TABLE "AppliedSchool" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "schoolId" TEXT NOT NULL,
    "submitted" BOOLEAN NOT NULL DEFAULT false,
    "invited" BOOLEAN NOT NULL DEFAULT false,
    "interviewPrep" BOOLEAN NOT NULL DEFAULT false,
    "mockInterview" BOOLEAN NOT NULL DEFAULT false,
    "benchPrep" BOOLEAN NOT NULL DEFAULT false,
    "benchMock" BOOLEAN NOT NULL DEFAULT false,
    "interviewAttended" BOOLEAN NOT NULL DEFAULT false,
    "decision" "Decision",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppliedSchool_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AppliedSchool_userId_idx" ON "AppliedSchool"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "AppliedSchool_userId_schoolId_key" ON "AppliedSchool"("userId", "schoolId");

-- AddForeignKey
ALTER TABLE "AppliedSchool" ADD CONSTRAINT "AppliedSchool_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppliedSchool" ADD CONSTRAINT "AppliedSchool_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "DentalSchool"("id") ON DELETE CASCADE ON UPDATE CASCADE;

