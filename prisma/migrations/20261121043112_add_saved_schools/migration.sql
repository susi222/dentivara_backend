-- CreateTable
CREATE TABLE "SavedSchool" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "schoolId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SavedSchool_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SavedSchool_userId_idx" ON "SavedSchool"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "SavedSchool_userId_schoolId_key" ON "SavedSchool"("userId", "schoolId");

-- AddForeignKey
ALTER TABLE "SavedSchool" ADD CONSTRAINT "SavedSchool_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedSchool" ADD CONSTRAINT "SavedSchool_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "DentalSchool"("id") ON DELETE CASCADE ON UPDATE CASCADE;
