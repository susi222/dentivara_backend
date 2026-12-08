-- Data clean-up: TOEFL scores are only kept once the TOEFL is taken, and a GPA once its
-- evaluation is completed (the app now clears them when the status changes).
UPDATE "User" SET "toeflIbtScore" = NULL, "toeflBandScore" = NULL
WHERE "toeflStatus" <> 'done' AND ("toeflIbtScore" IS NOT NULL OR "toeflBandScore" IS NOT NULL);

UPDATE "User" SET "eceGpa" = NULL WHERE "eceStatus" <> 'completed' AND "eceGpa" IS NOT NULL;

UPDATE "User" SET "wesGpa" = NULL WHERE "wesStatus" <> 'completed' AND "wesGpa" IS NOT NULL;
