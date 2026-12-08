-- When each user last signed in, for the admin "Signed in today" figure.
ALTER TABLE "User" ADD COLUMN "lastLoginAt" TIMESTAMP(3);
