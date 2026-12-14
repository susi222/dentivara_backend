import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("never writes a reset code to the production logs when email isn't set up", async () => {
  vi.resetModules();
  vi.doMock("../src/env.js", () => ({ env: { NODE_ENV: "production" } }));
  const logged: unknown[] = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => {
      logged.push(...args);
    });
  }
  const { sendEmail } = await import("../src/email/send.js");
  const { resetEmail } = await import("../src/auth/password-reset.js");

  await sendEmail(resetEmail("priya@example.com", "Priya", "607854"));

  expect(logged.join(" ")).toContain("EMAIL_PROVIDER is not set");
  expect(logged.join(" ")).not.toContain("607854");
  expect(logged.join(" ")).not.toContain("priya@example.com");
});
