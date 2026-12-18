import { beforeEach, describe, expect, it, vi } from "vitest";

// Live test with 20 simultaneous users: saving the same school twice at the same instant gave a
// 500, because an upsert reads before it writes. Each "add" must be one insert that skips a row
// that is already there.
const db = vi.hoisted(() => ({
  dentalSchool: { findUnique: vi.fn() },
  savedSchool: { createMany: vi.fn() },
  appliedSchool: { createMany: vi.fn() },
  interviewPrepProgress: { createMany: vi.fn(), findMany: vi.fn() },
  user: { findUnique: vi.fn(), create: vi.fn() },
}));
vi.mock("../src/db.js", () => ({ getPrisma: () => db }));

const { saveSchool } = await import("../src/saved/queries.js");
const { addApplication } = await import("../src/applications/queries.js");
const { setQuestionTypeReady } = await import("../src/interview/queries.js");
const { createAdmin } = await import("../src/admin/queries.js");
const { Prisma } = await import("../src/generated/prisma/client.js");

beforeEach(() => {
  vi.resetAllMocks();
  db.dentalSchool.findUnique.mockResolvedValue({ id: "s1" });
  db.interviewPrepProgress.findMany.mockResolvedValue([]);
});

describe("adding something that may already be there", () => {
  it("saves a school", async () => {
    expect(await saveSchool("u1", "ucla")).toBe(true);
    expect(db.savedSchool.createMany).toHaveBeenCalledWith({
      data: [{ userId: "u1", schoolId: "s1" }],
      skipDuplicates: true,
    });
  });

  it("adds an application", async () => {
    expect(await addApplication("u1", "ucla")).toBe(true);
    expect(db.appliedSchool.createMany).toHaveBeenCalledWith({
      data: [{ userId: "u1", schoolId: "s1" }],
      skipDuplicates: true,
    });
  });

  it("ticks an interview item", async () => {
    await setQuestionTypeReady("u1", "personal", true);
    expect(db.interviewPrepProgress.createMany).toHaveBeenCalledWith({
      data: [{ userId: "u1", questionType: "personal" }],
      skipDuplicates: true,
    });
  });

  it("still reports an unknown school", async () => {
    db.dentalSchool.findUnique.mockResolvedValue(null);
    expect(await saveSchool("u1", "nope")).toBe(false);
    expect(await addApplication("u1", "nope")).toBe(false);
    expect(db.savedSchool.createMany).not.toHaveBeenCalled();
  });
});

describe("two super admins adding the same admin at the same instant", () => {
  it("reports the email as used (409), not a server error", async () => {
    // Both checks find no account; the unique email in the database stops the second insert.
    db.user.findUnique.mockResolvedValue(null);
    db.user.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
      }),
    );
    const admin = {
      firstName: "Asha",
      lastName: "Admin",
      email: "asha@example.com",
      password: "AdminPass2026",
    };
    expect(await createAdmin(admin)).toBeNull();
    // Any other database failure is still an error.
    db.user.create.mockRejectedValue(new Error("connection lost"));
    await expect(createAdmin(admin)).rejects.toThrow("connection lost");
  });
});
