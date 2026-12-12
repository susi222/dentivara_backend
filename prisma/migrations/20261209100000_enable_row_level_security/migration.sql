-- Supabase exposes the public schema through its Data API (PostgREST). With RLS enabled and
-- no policies, the anon and authenticated roles can read and write nothing. The backend
-- connects as the table owner, which bypasses RLS, so the API is unaffected.
ALTER TABLE "User" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Session" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DentalSchool" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SavedSchool" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AppliedSchool" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InterviewPrepProgress" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SourceCheck" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditLog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "_prisma_migrations" ENABLE ROW LEVEL SECURITY;
