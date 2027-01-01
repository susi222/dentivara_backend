import { describe, expect, it } from "vitest";
import { refundSummary } from "../src/plans/queries";

const at = (day: number) => new Date(Date.UTC(2026, 11, day));

describe("a purchase's refund in Purchase history", () => {
  it("is null when nothing was refunded", () => {
    expect(refundSummary(undefined)).toBeNull();
    expect(refundSummary([])).toBeNull();
  });

  it("adds up an upgrade's refunds and keeps the latest date", () => {
    expect(
      refundSummary([
        { amountCents: 130000, status: "succeeded", createdAt: at(30) },
        { amountCents: 149900, status: "succeeded", createdAt: at(31) },
      ]),
    ).toEqual({ amountCents: 279900, status: "succeeded", createdAt: at(31) });
  });

  it("is on its way until every part arrives, and failed if any failed", () => {
    const done = { amountCents: 100, status: "succeeded", createdAt: at(30) };
    expect(refundSummary([done, { ...done, status: "pending" }])?.status).toBe(
      "pending",
    );
    expect(
      refundSummary([
        done,
        { ...done, status: "pending" },
        { ...done, status: "failed" },
      ])?.status,
    ).toBe("failed");
  });
});
