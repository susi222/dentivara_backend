-- Unsubscribe links in the optional emails (tips and updates), and why people unsubscribe.

-- AlterTable
ALTER TABLE "User" ADD COLUMN "emailToken" TEXT;

-- CreateTable
CREATE TABLE "EmailUnsubscribe" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "source" TEXT NOT NULL,
    "reason" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailUnsubscribe_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EmailUnsubscribe_source_check" CHECK ("source" IN ('email_link', 'one_click', 'profile')),
    CONSTRAINT "EmailUnsubscribe_reason_check" CHECK ("reason" IS NULL OR "reason" IN ('too_many', 'not_relevant', 'not_asked', 'done_applying', 'other')),
    CONSTRAINT "EmailUnsubscribe_note_check" CHECK ("note" IS NULL OR char_length("note") <= 500)
);

-- CreateIndex
CREATE UNIQUE INDEX "User_emailToken_key" ON "User"("emailToken");

-- CreateIndex
CREATE INDEX "EmailUnsubscribe_createdAt_idx" ON "EmailUnsubscribe"("createdAt");

-- CreateIndex
CREATE INDEX "EmailUnsubscribe_userId_idx" ON "EmailUnsubscribe"("userId");

-- AddForeignKey
ALTER TABLE "EmailUnsubscribe" ADD CONSTRAINT "EmailUnsubscribe_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
