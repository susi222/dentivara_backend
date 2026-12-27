/**
 * Every cancel, refund and upgrade case, worked out by hand from the rules (src/plans/refunds.ts)
 * and checked against the code. Prices: Monthly $20, Yearly $200, Pro $1,499 ($124.92 a month),
 * Premium $2,799 ($233.25 a month). A used month of Yearly is worth $20.
 */
import { describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ refund: { updateMany: vi.fn() } }));
vi.mock("../src/db", () => ({ getPrisma: () => db }));

import { syncRefund } from "../src/payments/cancel.js";
import { planEnd, type PaidPlan } from "../src/plans/catalog.js";
import {
  cancelQuote,
  UPGRADES,
  upgradeCreditCents,
  upgradePriceCents,
  type PlanPurchase,
} from "../src/plans/refunds.js";

// Every plan below starts on Jan 10, 2027 at 09:00 UTC (unless a case says otherwise).
const START = "2027-01-10T09:00:00Z";
const LIST: Record<PaidPlan, number> = {
  monthly: 20_00,
  yearly: 200_00,
  pro: 1499_00,
  premium: 2799_00,
};
const MONTHS: Record<PaidPlan, number> = {
  monthly: 1,
  yearly: 12,
  pro: 12,
  premium: 12,
};

function bought(
  item: PaidPlan,
  extra: Partial<PlanPurchase> & { start?: string } = {},
): PlanPurchase {
  const startsAt = new Date(extra.start ?? START);
  return {
    item,
    priceCents: LIST[item],
    startsAt,
    expiresAt: planEnd(startsAt, MONTHS[item]),
    paidOnline: true,
    ...extra,
  };
}
const at = (iso: string) => new Date(iso);
/** The last moment of a plan's nth month (started Jan 10): the day before the 10th, 23:59:59. */
const endOfMonth = (n: number) => planEnd(new Date(START), n);

describe("cancelling: every plan, at every point", () => {
  // [case, plan, cancelled at, refund (cents), months kept, full refund, plan ends]
  const cases: [string, PlanPurchase, string, number, number, boolean, Date][] =
    [
      // Monthly: never a refund; it runs to its last day.
      [
        "Monthly, first day",
        bought("monthly"),
        "2027-01-10T10:00:00Z",
        0,
        1,
        false,
        endOfMonth(1),
      ],
      [
        "Monthly, last day",
        bought("monthly"),
        "2027-02-09T20:00:00Z",
        0,
        1,
        false,
        endOfMonth(1),
      ],
      [
        "Monthly, given by an admin",
        bought("monthly", { paidOnline: false }),
        "2027-01-20T10:00:00Z",
        0,
        1,
        false,
        endOfMonth(1),
      ],

      // Yearly: full refund inside 7 days, then $20 kept per month started.
      [
        "Yearly, an hour after buying",
        bought("yearly"),
        "2027-01-10T10:00:00Z",
        200_00,
        0,
        true,
        at("2027-01-10T10:00:00Z"),
      ],
      [
        "Yearly, 6 days 23 hours after",
        bought("yearly"),
        "2027-01-17T08:00:00Z",
        200_00,
        0,
        true,
        at("2027-01-17T08:00:00Z"),
      ],
      [
        "Yearly, exactly 7 days after (no longer full)",
        bought("yearly"),
        "2027-01-17T09:00:00Z",
        180_00,
        1,
        false,
        endOfMonth(1),
      ],
      [
        "Yearly, last second of month 1",
        bought("yearly"),
        "2027-02-09T23:59:59Z",
        180_00,
        1,
        false,
        endOfMonth(1),
      ],
      [
        "Yearly, first moment of month 2",
        bought("yearly"),
        "2027-02-10T00:00:00Z",
        160_00,
        2,
        false,
        endOfMonth(2),
      ],
      [
        "Yearly, month 3",
        bought("yearly"),
        "2027-03-15T12:00:00Z",
        140_00,
        3,
        false,
        endOfMonth(3),
      ],
      [
        "Yearly, month 9",
        bought("yearly"),
        "2027-09-15T12:00:00Z",
        20_00,
        9,
        false,
        endOfMonth(9),
      ],
      [
        "Yearly, month 10 (nothing left to refund)",
        bought("yearly"),
        "2027-10-15T12:00:00Z",
        0,
        10,
        false,
        endOfMonth(10),
      ],
      [
        "Yearly, month 12 (runs to its end)",
        bought("yearly"),
        "2027-12-20T12:00:00Z",
        0,
        12,
        false,
        endOfMonth(12),
      ],
      [
        "Yearly, given by an admin, month 3",
        bought("yearly", { paidOnline: false }),
        "2027-03-15T12:00:00Z",
        0,
        3,
        false,
        endOfMonth(3),
      ],
      [
        "Yearly, given by an admin, day 2",
        bought("yearly", { paidOnline: false }),
        "2027-01-12T12:00:00Z",
        0,
        0,
        true,
        at("2027-01-12T12:00:00Z"),
      ],

      // Pro: $124.92 kept per month started.
      [
        "Pro, day 3",
        bought("pro"),
        "2027-01-13T12:00:00Z",
        1499_00,
        0,
        true,
        at("2027-01-13T12:00:00Z"),
      ],
      [
        "Pro, month 2",
        bought("pro"),
        "2027-02-15T12:00:00Z",
        1249_16,
        2,
        false,
        endOfMonth(2),
      ],
      [
        "Pro, month 6",
        bought("pro"),
        "2027-06-15T12:00:00Z",
        749_48,
        6,
        false,
        endOfMonth(6),
      ],
      [
        "Pro, month 12",
        bought("pro"),
        "2027-12-20T12:00:00Z",
        0,
        12,
        false,
        endOfMonth(12),
      ],

      // Premium: $233.25 kept per month started.
      [
        "Premium, day 1",
        bought("premium"),
        "2027-01-11T08:00:00Z",
        2799_00,
        0,
        true,
        at("2027-01-11T08:00:00Z"),
      ],
      [
        "Premium, day 15 (month 1)",
        bought("premium"),
        "2027-01-25T12:00:00Z",
        2565_75,
        1,
        false,
        endOfMonth(1),
      ],
      [
        "Premium, month 7",
        bought("premium"),
        "2027-07-15T12:00:00Z",
        1166_25,
        7,
        false,
        endOfMonth(7),
      ],

      // A plan bought as an upgrade: what was actually paid is the most that comes back.
      [
        "Pro after upgrade ($1,299 paid), day 2",
        bought("pro", { priceCents: 1299_00 }),
        "2027-01-12T12:00:00Z",
        1299_00,
        0,
        true,
        at("2027-01-12T12:00:00Z"),
      ],
      [
        "Pro after upgrade ($1,299 paid), month 3",
        bought("pro", { priceCents: 1299_00 }),
        "2027-03-15T12:00:00Z",
        924_24,
        3,
        false,
        endOfMonth(3),
      ],
      [
        "Pro after upgrade ($1,299 paid), month 11",
        bought("pro", { priceCents: 1299_00 }),
        "2027-11-15T12:00:00Z",
        0,
        11,
        false,
        endOfMonth(11),
      ],
    ];

  it.each(cases)("%s", (_name, purchase, now, refund, months, full, ends) => {
    const quote = cancelQuote(purchase, at(now));
    expect(quote.refundCents).toBe(refund);
    expect(quote.monthsCharged).toBe(months);
    expect(quote.fullRefund).toBe(full);
    expect(quote.endsAt).toEqual(ends);
    expect(quote.offline).toBe(!purchase.paidOnline);
  });

  it("never refunds more than was paid, or less than nothing", () => {
    for (const item of ["yearly", "pro", "premium"] as const) {
      for (let day = 0; day < 366; day += 1) {
        const now = new Date(Date.parse(START) + day * 86_400_000);
        const { refundCents } = cancelQuote(bought(item), now);
        expect(refundCents).toBeGreaterThanOrEqual(0);
        expect(refundCents).toBeLessThanOrEqual(LIST[item]);
      }
    }
  });

  it("counts months in short months by the calendar (bought Jan 31)", () => {
    const jan31 = bought("yearly", { start: "2027-01-31T10:00:00Z" });
    // Month 2 starts Feb 28 (there's no Feb 31), not Mar 3.
    expect(cancelQuote(jan31, at("2027-02-27T23:59:00Z")).refundCents).toBe(
      180_00,
    );
    expect(cancelQuote(jan31, at("2027-02-28T00:00:00Z")).refundCents).toBe(
      160_00,
    );
  });

  it("a renewed year starts its own 7 days (a renewal is a new purchase)", () => {
    const renewal = bought("yearly", { start: "2028-01-10T09:00:00Z" });
    expect(cancelQuote(renewal, at("2028-01-12T12:00:00Z"))).toMatchObject({
      refundCents: 200_00,
      fullRefund: true,
    });
  });
});

describe("upgrading: the credit and the price", () => {
  // [case, current plan, upgraded at, to, credit, price]
  const cases: [string, PlanPurchase, string, PaidPlan, number, number][] = [
    [
      "Monthly → Yearly",
      bought("monthly"),
      "2027-01-20T12:00:00Z",
      "yearly",
      20_00,
      180_00,
    ],
    [
      "Monthly → Pro",
      bought("monthly"),
      "2027-01-20T12:00:00Z",
      "pro",
      20_00,
      1479_00,
    ],
    [
      "Monthly → Premium, on its last day",
      bought("monthly"),
      "2027-02-09T20:00:00Z",
      "premium",
      20_00,
      2779_00,
    ],
    [
      "Yearly day 2 → Pro",
      bought("yearly"),
      "2027-01-12T12:00:00Z",
      "pro",
      200_00,
      1299_00,
    ],
    [
      "Yearly day 2 → Premium",
      bought("yearly"),
      "2027-01-12T12:00:00Z",
      "premium",
      200_00,
      2599_00,
    ],
    [
      "Yearly month 4 → Pro",
      bought("yearly"),
      "2027-04-15T12:00:00Z",
      "pro",
      120_00,
      1379_00,
    ],
    [
      "Yearly month 12 → Pro (no credit left)",
      bought("yearly"),
      "2027-12-20T12:00:00Z",
      "pro",
      0,
      1499_00,
    ],
    [
      "Yearly given by an admin, month 4 → Pro (credit as if paid)",
      bought("yearly", { paidOnline: false }),
      "2027-04-15T12:00:00Z",
      "pro",
      120_00,
      1379_00,
    ],
    [
      "Pro day 3 → Premium",
      bought("pro"),
      "2027-01-13T12:00:00Z",
      "premium",
      1499_00,
      1300_00,
    ],
    [
      "Pro month 6 → Premium",
      bought("pro"),
      "2027-06-15T12:00:00Z",
      "premium",
      749_48,
      2049_52,
    ],
  ];

  it.each(cases)("%s", (_name, purchase, now, to, credit, price) => {
    expect(upgradeCreditCents(purchase, at(now))).toBe(credit);
    expect(upgradePriceCents(to, credit)).toBe(price);
  });

  it("never charges less than Stripe's 50 cents", () => {
    expect(upgradePriceCents("yearly", 300_00)).toBe(50);
  });

  it("goes only up: no downgrades, and nothing above Premium", () => {
    expect(UPGRADES).toEqual({
      free: ["monthly", "yearly", "pro", "premium"],
      monthly: ["yearly", "pro", "premium"],
      yearly: ["pro", "premium"],
      pro: ["premium"],
      premium: [],
    });
  });
});

describe("a refund Stripe updates later", () => {
  const cases: [string, string, string | null, object][] = [
    ["went through", "succeeded", null, { status: "succeeded" }],
    ["still on its way", "pending", null, { status: "pending" }],
    [
      "failed, with Stripe's reason",
      "failed",
      "lost_or_stolen_card",
      { status: "failed", failureMessage: "lost_or_stolen_card" },
    ],
    [
      "was cancelled by Stripe",
      "canceled",
      null,
      { status: "failed", failureMessage: "Stripe could not send it." },
    ],
  ];

  it.each(cases)("%s", async (_name, status, reason, data) => {
    db.refund.updateMany.mockClear();
    await syncRefund({
      id: "re_1",
      status,
      failure_reason: reason,
    } as never);
    expect(db.refund.updateMany).toHaveBeenCalledWith({
      where: { stripeRefundId: "re_1" },
      data,
    });
  });
});
