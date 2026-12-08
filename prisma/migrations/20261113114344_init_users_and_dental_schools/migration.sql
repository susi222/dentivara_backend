-- CreateEnum
CREATE TYPE "Role" AS ENUM ('super_admin', 'admin', 'user', 'doctor_instructor', 'general_instructor');

-- CreateEnum
CREATE TYPE "ProgramType" AS ENUM ('DDS', 'DMD');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "role" "Role" NOT NULL DEFAULT 'user',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DentalSchool" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "university" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "programType" "ProgramType" NOT NULL,
    "programDuration" TEXT NOT NULL,
    "tuitionFees" TEXT NOT NULL,
    "applicationDeadline" TEXT NOT NULL,
    "admissionRequirements" TEXT NOT NULL,
    "officialWebsite" TEXT NOT NULL,
    "internationalDentistProgram" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DentalSchool_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "DentalSchool_slug_key" ON "DentalSchool"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "DentalSchool_name_key" ON "DentalSchool"("name");

-- CreateIndex
CREATE INDEX "DentalSchool_state_idx" ON "DentalSchool"("state");
