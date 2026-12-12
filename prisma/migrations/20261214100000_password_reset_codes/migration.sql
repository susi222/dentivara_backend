-- Reset links become 6-digit codes. Links already sent can't be used with codes: remove them.
DELETE FROM "PasswordResetToken";

-- DropIndex
DROP INDEX "PasswordResetToken_tokenHash_key";

-- AlterTable
ALTER TABLE "PasswordResetToken" DROP COLUMN "tokenHash",
ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "codeHash" TEXT NOT NULL;
