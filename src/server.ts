import { createApp } from "./app";
import { startDailyCleanup } from "./cleanup";
import { env } from "./env";

const server = createApp().listen(env.PORT, () => {
  console.log(`DentiVara API listening on http://localhost:${env.PORT}`);
});

// Deletes old activity log entries, expired sessions and closed accounts past their grace
// period, now and then daily (GDPR).
startDailyCleanup();

// The frontend forwards requests over reused (keep-alive) connections. Node closes idle ones
// after 5 s by default; if the frontend reuses one just as it closes, the request fails with
// ECONNRESET. Keeping them open longer than the frontend's idle timeout avoids that race.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
