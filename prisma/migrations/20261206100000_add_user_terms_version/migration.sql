-- Which version of the Terms of Service and Privacy Policy the user agreed to (see
-- src/legal/terms.ts). Existing accounts start empty, so they are asked to agree to the
-- published version the next time they open the app.
ALTER TABLE "User" ADD COLUMN "termsVersion" TEXT;
