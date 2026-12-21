import { getPrisma } from "../db.js";
import type { Plan } from "../generated/prisma/client.js";
import { effectivePlan } from "./access.js";
import {
  addMonths,
  catalogItem,
  isPaidPlan,
  PLANS,
  type CatalogItem,
} from "./catalog.js";

const purchaseSelect = {
  id: true,
  item: true,
  priceCents: true,
  startsAt: true,
  expiresAt: true,
  endedAt: true,
  source: true,
  createdAt: true,
} as const;

type PurchaseRow = {
  id: string;
  item: string;
  priceCents: number;
  startsAt: Date;
  expiresAt: Date | null;
  endedAt: Date | null;
  source: string;
  createdAt: Date;
};

/** A purchase as the API shows it: with its name and whether it is running now. */
function toPurchase(row: PurchaseRow, now: Date) {
  const running =
    isPaidPlan(row.item) &&
    !row.endedAt &&
    row.startsAt.getTime() <= now.getTime() &&
    (row.expiresAt?.getTime() ?? 0) > now.getTime();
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
): { plan: Plan; expiresAt: Date | null; startedAt: Date | null } {
  let best: PurchaseRow | null = null;
  for (const row of rows) {
    if (toPurchase(row, now).status !== "active" || !isPaidPlan(row.item))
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
      }
    : { plan: "free", expiresAt: null, startedAt: null };
}

/** Sets the user's plan from their purchases (after one is added or ended). */
async function syncPlan(userId: string, now: Date) {
  const prisma = getPrisma();
  const rows = await prisma.purchase.findMany({
    where: { userId },
    select: purchaseSelect,
  });
  const { plan, expiresAt } = bestPlan(rows, now);
  await prisma.user.update({
    where: { id: userId },
    data: { plan, planExpiresAt: expiresAt },
  });
}

/**
 * The user's plan (Free once it has ended), when it started and ends, and everything they got,
 * newest first. Null if there is no such user.
 */
export async function getPlanSummary(userId: string, now = new Date()) {
  const prisma = getPrisma();
  const [user, rows] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { plan: true, planExpiresAt: true },
    }),
    prisma.purchase.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      select: purchaseSelect,
    }),
  ]);
  if (!user) return null;
  const plan = effectivePlan(user.plan, user.planExpiresAt, now);
  const current = bestPlan(rows, now);
  return {
    plan,
    startedAt: plan === "free" ? null : current.startedAt,
    expiresAt: plan === "free" ? null : user.planExpiresAt,
    purchases: rows.map((row) => toPurchase(row, now)),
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
      expiresAt: isPaidPlan(item) ? addMonths(now, PLANS[item].months) : null,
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
 * ended), at midday UTC so the date reads the same in every time zone. Returns the purchase,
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
    data: { expiresAt: new Date(`${endsOn}T12:00:00.000Z`), endedAt: null },
    select: purchaseSelect,
  });
  await syncPlan(userId, now);
  return toPurchase(changed, now);
}

export type PlanSummary = NonNullable<
  Awaited<ReturnType<typeof getPlanSummary>>
>;
