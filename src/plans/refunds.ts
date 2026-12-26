/**
 * What a cancelled plan gives back, and what an upgrade takes off the new plan's price.
 * Charging is by the month: a month that has started is charged in full, however few of its
 * days were used. A month runs from the start date to the day before the same date next month.
 *
 * The rules (the recommendations in "Plans and payments: open questions", Dec 2026; change
 * them here if the decisions differ):
 * - Monthly: no refund. Cancelling stops the next renewal; the plan stays open to its last day.
 * - Yearly, Pro and Premium: the months started so far are kept, the rest is refunded, and the
 *   plan stays open to the end of the month it is in. A used month of Yearly is worth the
 *   Monthly price ($20, so Yearly cancelled early never costs less than Monthly); one of Pro or
 *   Premium is worth a twelfth of its price.
 * - Cancelled within FULL_REFUND_DAYS of the start, with nothing used: a full refund, and the
 *   plan ends at once.
 * - Sessions used come off the refund at their single price. (Session booking isn't built yet,
 *   so nothing is counted as used for now: see usedCents.)
 * - Upgrades: the new plan starts that day, and the current plan's refund value comes off its
 *   price. For Monthly, the whole month's price comes off.
 */
import type { Plan } from "../generated/prisma/client.js";
import {
  addMonths,
  dayStart,
  PLANS,
  planEnd,
  type PaidPlan,
} from "./catalog.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A plan cancelled within this many days of starting, with nothing used, is refunded in full. */
export const FULL_REFUND_DAYS = 7;

/**
 * One Premium call, when calls used come off a refund. Not decided yet (question 3): a
 * placeholder until it is.
 */
export const PREMIUM_CALL_CENTS = 100_00;

/** Stripe charges at least 50 cents: an upgrade never costs less. */
const MIN_CHARGE_CENTS = 50;

/** Which plans each plan can be upgraded to. There are no downgrades: cancel first. */
export const UPGRADES: Record<Plan, PaidPlan[]> = {
  free: ["monthly", "yearly", "pro", "premium"],
  monthly: ["yearly", "pro", "premium"],
  yearly: ["pro", "premium"],
  pro: ["premium"],
  premium: [],
};

/** What one used month of a plan is worth, in US cents. */
export function monthValueCents(plan: PaidPlan): number {
  if (plan === "yearly") return PLANS.monthly.priceCents;
  return Math.round(PLANS[plan].priceCents / PLANS[plan].months);
}

/** How many months of a plan that started at `startsAt` have started by `now` (at least 1). */
export function monthsStarted(startsAt: Date, now: Date): number {
  let months = 1;
  while (dayStart(addMonths(startsAt, months)).getTime() <= now.getTime()) {
    months += 1;
  }
  return months;
}

export type PlanPurchase = {
  item: PaidPlan;
  /** What was paid for it (an upgrade's price after credit). */
  priceCents: number;
  startsAt: Date;
  expiresAt: Date;
  /** Paid online, so a refund can go back to the card (else it was given by an admin). */
  paidOnline: boolean;
};

export type CancelQuote = {
  /** Money given back to the card, in US cents (0 for Monthly, or a plan given by an admin). */
  refundCents: number;
  /** Months kept (charged). */
  monthsCharged: number;
  /** Cancelled soon enough for a full refund. */
  fullRefund: boolean;
  /** The plan's last moment after cancelling: now for a full refund, else its month's end. */
  endsAt: Date;
  /** It was given by an admin (paid offline): any refund is settled with the team. */
  offline: boolean;
};

/**
 * The value of services used from a plan, taken off its refund. Session booking isn't built
 * yet, so nothing is counted as used; once it is, sessions used count at their single price
 * (and Premium calls at PREMIUM_CALL_CENTS).
 */
export function usedCents(): number {
  return 0;
}

/** What cancelling `purchase` at `now` gives back, and when the plan then ends. */
export function cancelQuote(purchase: PlanPurchase, now: Date): CancelQuote {
  const used = usedCents();
  const offline = !purchase.paidOnline;
  if (purchase.item === "monthly") {
    return {
      refundCents: 0,
      monthsCharged: 1,
      fullRefund: false,
      endsAt: purchase.expiresAt,
      offline,
    };
  }
  if (
    now.getTime() - purchase.startsAt.getTime() < FULL_REFUND_DAYS * DAY_MS &&
    used === 0
  ) {
    return {
      refundCents: offline ? 0 : purchase.priceCents,
      monthsCharged: 0,
      fullRefund: true,
      endsAt: now,
      offline,
    };
  }
  const months = Math.min(
    monthsStarted(purchase.startsAt, now),
    PLANS[purchase.item].months,
  );
  const kept = months * monthValueCents(purchase.item) + used;
  const monthEnd = planEnd(purchase.startsAt, months);
  return {
    refundCents: offline ? 0 : Math.max(0, purchase.priceCents - kept),
    monthsCharged: months,
    fullRefund: false,
    endsAt:
      monthEnd.getTime() < purchase.expiresAt.getTime()
        ? monthEnd
        : purchase.expiresAt,
    offline,
  };
}

/**
 * The credit an upgrade at `now` gets for the plan in use: the whole price for Monthly, else
 * what cancelling would give back (counted the same way whether it was paid online or not).
 */
export function upgradeCreditCents(purchase: PlanPurchase, now: Date): number {
  if (purchase.item === "monthly") return purchase.priceCents;
  return cancelQuote({ ...purchase, paidOnline: true }, now).refundCents;
}

/** The price of upgrading to `plan` with `creditCents` of credit. */
export function upgradePriceCents(plan: PaidPlan, creditCents: number): number {
  return Math.max(MIN_CHARGE_CENTS, PLANS[plan].priceCents - creditCents);
}
