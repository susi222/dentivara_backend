-- First steps of every application: an ADA DENTPIN and an ADEA CAAPID account. Yes/no only;
-- the numbers themselves are not stored.
ALTER TABLE "User" ADD COLUMN     "dentpinObtained" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "caapidAccountCreated" BOOLEAN NOT NULL DEFAULT false;
