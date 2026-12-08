-- Interview readiness: one row per question type a user has marked as ready.
-- A new table only; no existing data changes.

-- CreateTable
CREATE TABLE "InterviewPrepProgress" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "questionType" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InterviewPrepProgress_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InterviewPrepProgress_userId_questionType_key" ON "InterviewPrepProgress"("userId", "questionType");

-- AddForeignKey
ALTER TABLE "InterviewPrepProgress" ADD CONSTRAINT "InterviewPrepProgress_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
