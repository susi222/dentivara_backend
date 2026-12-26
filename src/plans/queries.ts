import { getPrisma } from "../db.js";
import type { Plan, Prisma } from "../generated/prisma/client.js";
import { effectivePlan } from "./access.js";
import {
  catalogItem,
  endOfDay,
  isPaidPlan,
  planEnd,
  PLANS,
  RENEWAL_GRACE_DAYS,
  type CatalogItem,
  type PaidPlan,
} from "./catalog.js";
import {
  cancelQuote,
  UPGRADES,
  upgradeCreditCents,
  upgradePriceCents,
  type PlanPurchase,
} from "./refunds.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Stripe statuses of a renewing plan that still renews (a failed payment is being retried). */
export const RENEWING_STATUSES = ["active", "trialing", "past_due"];

/** The plans the user has set to renew (switched on, and Stripe hasn't given up). */
async function renewingPlans(
  userId: string,
  prisma: Prisma.TransactionClient,
): Promise<Set<string>> {
  const subscriptions = await prisma.subscription.findMany({
    where: { userId, renews: true, status: { in: RENEWING_STATUSES } },
    select: { plan: true },
  });
  return new Set(subscriptions.map((s) => s.plan));
}

const purchaseSelect = {
  id: true,
  item: true,
  priceCents: true,
  startsAt: true,
  expiresAt: true,
  endedAt: true,
  cancelledAt: true,
  source: true,
  orderId: true,
  createdAt: true,
} as const;

type PurchaseRow = {
  id: string;
  item: string;
  priceCents: number;
  startsAt: Date;
  expiresAt: Date | null;
  endedAt: Date | null;
  cancelledAt: Date | null;
  source: string;
  orderId: string | null;
  createdAt: Date;
};

/** A running plan's purchase, for working out a refund or an upgrade credit. */
export function asPlanPurchase(row: PurchaseRow): PlanPurchase {
  return {
    item: row.item as PaidPlan,
    priceCents: row.priceCents,
    startsAt: row.startsAt,
    expiresAt: row.expiresAt!,
    paidOnline: row.source === "stripe" && row.orderId !== null,
  };
}

/**
 * A purchase as the API shows it: with its name and whether it is running now. A plan set to
 * renew (`renewing`) keeps running for a few days after its end, while Stripe takes the payment.
 */
function toPurchase(row: PurchaseRow, now: Date, renewing = new Set<string>()) {
  const grace = renewing.has(row.item) ? RENEWAL_GRACE_DAYS * DAY_MS : 0;
  const running =
    isPaidPlan(row.item) &&
    !row.endedAt &&
    row.startsAt.getTime() <= now.getTime() &&
    (row.expiresAt?.getTime() ?? 0) + grace > now.getTime();
  return {
    ...row,
    name: catalogItem(row.item)?.name ?? row.item,
    kind: isPaidPlan(row.item) ? ("plan" as const) : ("service" as const),
    status: !isPaidPlan(row.item)
      ? ("bought" as const)
      : row.endedAt
        ? ("ended" as const)
        : running
          ? ("active" as const)
          : ("expired" as const),
  };
}

/**
 * The best plan running now among the purchases (highest rank, then the one that lasts longest),
 * or Free.
 */
function bestPlan(
  rows: PurchaseRow[],
  now: Date,
  renewing = new Set<string>(),
): {
  plan: Plan;
  expiresAt: Date | null;
  startedAt: Date | null;
  row: PurchaseRow | null;
} {
  let best: PurchaseRow | null = null;
  for (const row of rows) {
    if (
      toPurchase(row, now, renewing).status !== "active" ||
      !isPaidPlan(row.item)
    )
      continue;
    if (
      !best ||
      PLANS[row.item].rank > PLANS[best.item as keyof typeof PLANS].rank ||
      (PLANS[row.item].rank === PLANS[best.item as keyof typeof PLANS].rank &&
        row.expiresAt!.getTime() > best.expiresAt!.getTime())
    ) {
      best = row;
    }
  }
  return best
    ? {
        plan: best.item as Plan,
        expiresAt: best.expiresAt,
        startedAt: best.startsAt,
        row: best,
      }
    : { plan: "free", expiresAt: null, startedAt: null, row: null };
}

/**
 * The purchase of the plan the user has now (the best one running), or null on Free. Pass
 * the transaction when it is part of one.
 */
export async function runningPlan(
  userId: string,
  now: Date,
  prisma: Prisma.TransactionClient = getPrisma(),
): Promise<PurchaseRow | null> {
  const [rows, renewing] = await Promise.all([
    prisma.purchase.findMany({ where: { userId }, select: purchaseSelect }),
    renewingPlans(userId, prisma),
  ]);
  return bestPlan(rows, now, renewing).row;
}

/**
 * Sets the user's plan from their purchases (after one is added or ended). Pass the
 * transaction when it is part of one (an online payment).
 */
export async function syncPlan(
  userId: string,
  now: Date,
  prisma: Prisma.TransactionClient = getPrisma(),
) {
  const [rows, renewing] = await Promise.all([
    prisma.purchase.findMany({ where: { userId }, select: purchaseSelect }),
    renewingPlans(userId, prisma),
  ]);
  const { plan, expiresAt } = bestPlan(rows, now, renewing);
  // A renewing plan stays open a few days past its end, so the renewal payment can come in.
  const grace = renewing.has(plan) ? RENEWAL_GRACE_DAYS * DAY_MS : 0;
  await prisma.user.update({
    where: { id: userId },
    data: {
      plan,
      planExpiresAt: expiresAt && new Date(expiresAt.getTime() + grace),
    },
  });
}

/**
 * The user's plan (Free once it has ended), when it started and ends, and everything they got,
 * newest first. Null if there is no such user.
 */
export async function getPlanSummary(userId: string, now = new Date()) {
  const prisma = getPrisma();
  const [user, rows, renewing, subscription] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { plan: true, planExpiresAt: true },
    }),
    prisma.purchase.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      select: purchaseSelect,
    }),
    renewingPlans(userId, prisma),
    prisma.subscription.findFirst({
      where: { userId, status: { in: RENEWING_STATUSES } },
      orderBy: { createdAt: "desc" },
      select: { plan: true, renews: true, status: true },
    }),
  ]);
  if (!user) return null;
  const plan = effectivePlan(user.plan, user.planExpiresAt, now);
  const current = bestPlan(rows, now, renewing);
  const paid = plan !== "free" && isPaidPlan(plan);
  const row = paid ? current.row : null;
  const cancelled = row?.cancelledAt != null;
  const quote =
    row && !cancelled ? cancelQuote(asPlanPurchase(row), now) : null;
  // Upgrades from the plan in use, with the credit for its unused months (none once cancelled).
  const credit =
    row && !cancelled ? upgradeCreditCents(asPlanPurchase(row), now) : 0;
  const upgrades = UPGRADES[plan].map((to) => ({
    plan: to,
    creditCents: paid ? Math.min(credit, PLANS[to].priceCents) : 0,
    priceCents: paid ? upgradePriceCents(to, credit) : PLANS[to].priceCents,
  }));
  const renews =
    paid && subscription?.plan === plan && subscription.renews === true;
  return {
    plan,
    startedAt: paid ? current.startedAt : null,
    // The plan's own last day (a renewing plan's few extra days aren't shown).
    expiresAt: paid ? current.expiresAt : null,
    // Automatic renewal of the plan in use: on or off, when the next period starts and what it
    // costs. Null on Free.
    renewal: paid
      ? {
          renews,
          // A renewal payment failed and Stripe is trying the card again.
          paymentFailed: renews && subscription?.status === "past_due",
          nextStartsOn: current.expiresAt
            ? new Date(current.expiresAt.getTime() + 1)
            : null,
          priceCents: PLANS[plan as PaidPlan].priceCents,
        }
      : null,
    // Cancelling the plan in use: what comes back and when it ends. Null on Free or once
    // cancelled (then `cancelled` is true).
    cancel: quote,
    cancelled,
    // The plans it can be upgraded to and what each costs now. Free lists every plan.
    upgrades,
    purchases: rows.map((purchase) => toPurchase(purchase, now, renewing)),
  };
}

/**
 * Records that the user got a plan or a service (a super admin, for an offline payment or
 * testing). A plan starts now and lasts its length; the user's plan becomes the best one running.
 */
export async function addPurchase(
  userId: string,
  item: CatalogItem,
  now = new Date(),
) {
  const info = catalogItem(item);
  if (!info) throw new Error(`Unknown catalog item ${item}`);
  const purchase = await getPrisma().purchase.create({
    data: {
      userId,
      item,
      priceCents: info.priceCents,
      startsAt: now,
      expiresAt: isPaidPlan(item) ? planEnd(now, PLANS[item].months) : null,
      source: "admin",
    },
    select: purchaseSelect,
  });
  await syncPlan(userId, now);
  return toPurchase(purchase, now);
}

/**
 * Ends a running plan now (a refund or a mistake). Returns the purchase, or null when the user
 * has no such purchase or it is not a running plan.
 */
export async function endPurchase(
  userId: string,
  purchaseId: string,
  now = new Date(),
) {
  const prisma = getPrisma();
  const row = await prisma.purchase.findFirst({
    where: { id: purchaseId, userId },
    select: purchaseSelect,
  });
  if (!row || toPurchase(row, now).status !== "active") return null;
  const ended = await prisma.purchase.update({
    where: { id: purchaseId },
    data: { endedAt: now },
    select: purchaseSelect,
  });
  await syncPlan(userId, now);
  return toPurchase(ended, now);
}

/**
 * Moves a plan's end to another date (more time, a shorter plan, or bringing back one that
 * ended): it runs to the end of that day (UTC), like every plan. Returns the purchase,
 * or null when the user has no such plan (services have no end date).
 */
export async function setPlanEnd(
  userId: string,
  purchaseId: string,
  endsOn: string,
  now = new Date(),
) {
  const prisma = getPrisma();
  const row = await prisma.purchase.findFirst({
    where: { id: purchaseId, userId },
    select: purchaseSelect,
  });
  if (!row || !isPaidPlan(row.item)) return null;
  const changed = await prisma.purchase.update({
    where: { id: purchaseId },
    data: { expiresAt: endOfDay(endsOn), endedAt: null },
    select: purchaseSelect,
  });
  await syncPlan(userId, now);
  return toPurchase(changed, now);
}

export type PlanSummary = NonNullable<
  Awaited<ReturnType<typeof getPlanSummary>>
>;
