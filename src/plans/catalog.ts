/**
 * What DentiVara sells: the membership plans and the single services. Prices are in US cents.
 * The frontend shows the same list (src/content/plans.ts there); keep the two in step.
 */
import type { Plan } from "../generated/prisma/client.js";

export type PaidPlan = Exclude<Plan, "free">;

export type PlanInfo = {
  name: string;
  priceCents: number;
  /** How long it lasts from the day it starts. */
  months: number;
  /** Higher includes everything below (Monthly and Yearly give the same access). */
  rank: number;
};

export const PLANS: Record<PaidPlan, PlanInfo> = {
  monthly: { name: "Monthly", priceCents: 20_00, months: 1, rank: 1 },
  yearly: { name: "Yearly", priceCents: 200_00, months: 12, rank: 1 },
  pro: { name: "Pro", priceCents: 1499_00, months: 12, rank: 2 },
  premium: { name: "Premium", priceCents: 2799_00, months: 12, rank: 3 },
};

export const PAID_PLANS = Object.keys(PLANS) as PaidPlan[];

/** Single services anyone can buy on their own (no expiry). */
export const SERVICES = {
  interview_prep: { name: "Interview prep (90 min)", priceCents: 100_00 },
  mock_interview: {
    name: "Mock interview and review (90 min)",
    priceCents: 200_00,
  },
  bench_prep: {
    name: "Bench test prep and review (90 min)",
    priceCents: 300_00,
  },
  documents: { name: "Documents prep and review", priceCents: 200_00 },
  caapid_filing: {
    name: "CAAPID application filing help and review",
    priceCents: 200_00,
  },
} as const;

export type ServiceId = keyof typeof SERVICES;
export type CatalogItem = PaidPlan | ServiceId;

export const CATALOG_ITEMS = [
  ...PAID_PLANS,
  ...(Object.keys(SERVICES) as ServiceId[]),
] as [CatalogItem, ...CatalogItem[]];

export function isPaidPlan(item: string): item is PaidPlan {
  return item in PLANS;
}

/** The name and price of a catalog item, or null for an unknown id. */
export function catalogItem(
  item: string,
): { name: string; priceCents: number } | null {
  if (isPaidPlan(item)) return PLANS[item];
  if (item in SERVICES) return SERVICES[item as ServiceId];
  return null;
}

/** "Free", "Pro"… */
export function planName(plan: Plan): string {
  return plan === "free" ? "Free" : PLANS[plan].name;
}

/** The date `months` calendar months after `from` (Jan 31 + 1 month = the last day of February). */
export function addMonths(from: Date, months: number): Date {
  const end = new Date(from);
  const day = end.getUTCDate();
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0),
  ).getUTCDate();
  end.setUTCDate(Math.min(day, lastDay));
  return end;
}

/** Midnight UTC at the start of the day `date` falls on. */
export function dayStart(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

/**
 * The last moment of a plan that starts on `from` and lasts `months` months: a month runs from
 * the start date to the day before the same date next month, to the end of that day (UTC).
 * Dec 25 + 1 month ends Jan 24 at 23:59:59.999; Dec 25 + 12 months ends Dec 24 next year.
 */
export function planEnd(from: Date, months: number): Date {
  return new Date(dayStart(addMonths(from, months)).getTime() - 1);
}

/** The end of the day `day` ("2027-03-14"), UTC: the last moment of a plan that ends that day. */
export function endOfDay(day: string): Date {
  return new Date(`${day}T23:59:59.999Z`);
}

/**
 * A plan set to renew stays open this long after its end, while Stripe takes the renewal
 * payment (and tries again if a card is declined). Not renewed by then, it becomes Free.
 */
export const RENEWAL_GRACE_DAYS = 3;
