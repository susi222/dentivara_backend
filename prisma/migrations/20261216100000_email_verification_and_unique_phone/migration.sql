-- Email verification at sign-up, and one account per phone number.

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "emailVerifiedAt" TIMESTAMP(3),
ADD COLUMN     "phoneKey" TEXT;

-- Accounts made before verification existed count as verified, so nobody is locked out.
UPDATE "User" SET "emailVerifiedAt" = "createdAt";

-- phoneKey: the phone number as "+" and its digits only, so "+1 (555) 010-2030" and
-- "+1 555 010 2030" are the same number. If existing accounts share a number, the oldest one
-- keeps it (the others can still sign in; they just can't claim that number for a new account).
UPDATE "User" AS u
SET "phoneKey" = k.key
FROM (
    SELECT
        id,
        '+' || regexp_replace(phone, '\D', '', 'g') AS key,
        row_number() OVER (
            PARTITION BY regexp_replace(phone, '\D', '', 'g')
            ORDER BY "createdAt", id
        ) AS n
    FROM "User"
    WHERE phone IS NOT NULL AND regexp_replace(phone, '\D', '', 'g') <> ''
) AS k
WHERE u.id = k.id AND k.n = 1;

-- CreateIndex
CREATE UNIQUE INDEX "User_phoneKey_key" ON "User"("phoneKey");

-- CreateTable
CREATE TABLE "EmailVerificationCode" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailVerificationCode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EmailVerificationCode_userId_idx" ON "EmailVerificationCode"("userId");

-- AddForeignKey
ALTER TABLE "EmailVerificationCode" ADD CONSTRAINT "EmailVerificationCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Like every other table: closed to Supabase's Data API (the backend connects as the owner).
ALTER TABLE "EmailVerificationCode" ENABLE ROW LEVEL SECURITY;
