-- Membership plans: each user's current plan and the history of what they got.
CREATE TYPE "Plan" AS ENUM ('free', 'monthly', 'yearly', 'pro', 'premium');

ALTER TABLE "User" ADD COLUMN "plan" "Plan" NOT NULL DEFAULT 'free',
ADD COLUMN "planExpiresAt" TIMESTAMP(3);

CREATE TABLE "Purchase" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "item" TEXT NOT NULL,
    "priceCents" INTEGER NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "source" TEXT NOT NULL DEFAULT 'admin',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Purchase_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Purchase_userId_createdAt_idx" ON "Purchase"("userId", "createdAt");

ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
