import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  auditLog: { deleteMany: vi.fn() },
  session: { deleteMany: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("../src/db", () => ({ getPrisma: () => db }));

import {
  ACTIVITY_RETENTION_MONTHS,
  deleteExpiredRecords,
  retentionCutoff,
} from "../src/audit/privacy";

beforeEach(() => {
  vi.clearAllMocks();
  db.auditLog.deleteMany.mockReturnValue("activity");
  db.session.deleteMany.mockReturnValue("sessions");
  db.$transaction.mockResolvedValue([{ count: 3 }, { count: 2 }]);
});

describe("retention", () => {
  it("keeps activity for 12 months", () => {
    expect(ACTIVITY_RETENTION_MONTHS).toBe(12);
    expect(retentionCutoff(new Date("2026-12-06T10:00:00Z"))).toEqual(
      new Date("2025-12-06T10:00:00Z"),
    );
  });

  it("deletes older activity and expired sessions together", async () => {
    const now = new Date("2026-12-06T10:00:00Z");
    expect(await deleteExpiredRecords(now)).toEqual({
      activity: 3,
      sessions: 2,
    });
    expect(db.auditLog.deleteMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: new Date("2025-12-06T10:00:00Z") } },
    });
    expect(db.session.deleteMany).toHaveBeenCalledWith({
      where: { expiresAt: { lt: now } },
    });
    expect(db.$transaction).toHaveBeenCalledWith(["activity", "sessions"]);
  });
});
