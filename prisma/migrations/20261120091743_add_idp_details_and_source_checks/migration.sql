-- AlterTable
ALTER TABLE "DentalSchool" ADD COLUMN     "address" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "boardExam" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "credentialEvaluation" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "howChecked" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "lastChecked" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "lettersOfRecommendation" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "officialProgramPage" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "otherRequirements" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "programName" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "toeflMinimum" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "whoCanApply" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "zipCode" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "SourceCheck" (
    "id" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "schoolSlug" TEXT NOT NULL,
    "contentHash" TEXT,
    "status" TEXT NOT NULL,
    "needsReview" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT NOT NULL DEFAULT '',
    "lastCheckedAt" TIMESTAMP(3) NOT NULL,
    "lastChangedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SourceCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SourceCheck_url_key" ON "SourceCheck"("url");

-- CreateIndex
CREATE INDEX "SourceCheck_schoolSlug_idx" ON "SourceCheck"("schoolSlug");
