import { Router, type Request, type Response } from "express";
import type Stripe from "stripe";
import { z } from "zod";
import { recordActivity } from "../audit/log.js";
import { requireAuth, signedInUserId } from "../auth/require-auth.js";
import { getPrisma } from "../db.js";
import { env } from "../env.js";
import { CATALOG_ITEMS } from "../plans/catalog.js";
import {
  CheckoutError,
  expireCheckout,
  fulfilCheckout,
  orderForUser,
  recordFailedPayment,
  startCheckout,
  type FulfilResult,
} from "../payments/orders.js";
import { cancelPlan, syncRefund } from "../payments/cancel.js";
import {
  recordFailedInvoice,
  renewFromInvoice,
  setRenewal,
  startRenewalFromSetup,
  syncSubscription,
} from "../payments/renewals.js";
import { getStripe, paymentsConfig } from "../payments/stripe.js";

export const paymentsRouter = Router();

paymentsRouter.use(requireAuth);

/** GET /api/payments/config - whether online payments are open, and in test mode. */
paymentsRouter.get("/config", (_req, res) => {
  res.json(paymentsConfig());
});

const checkoutBody = z.object({
  items: z.array(z.enum(CATALOG_ITEMS)).min(1).max(CATALOG_ITEMS.length),
  // Renew the plan in the cart automatically. Left out: the plan's default.
  renew: z.boolean().optional(),
});

/**
 * POST /api/payments/checkout { items } - turns the cart into an order and opens Stripe's
 * payment page for it. Returns { orderId, url }: the browser goes to url to pay.
 */
paymentsRouter.post("/checkout", async (req, res) => {
  const parsed = checkoutBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Your cart has something we don't sell." });
    return;
  }
  const user = res.locals.user!;
  if (user.role !== "user") {
    res
      .status(403)
      .json({ error: "Only applicant accounts can buy plans and services." });
    return;
  }
  try {
    res.json(await startCheckout(user, parsed.data.items, parsed.data.renew));
  } catch (error) {
    if (error instanceof CheckoutError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    throw error;
  }
});

const renewalBody = z.object({ renew: z.boolean() });

/**
 * POST /api/payments/renewal { renew } - switches automatic renewal of the user's plan on or
 * off. Answers { renews } when done, or { url } to save a card on Stripe's page first (switching
 * on a plan bought without renewal; nothing is charged until the plan ends).
 */
paymentsRouter.post("/renewal", async (req, res) => {
  const parsed = renewalBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Say whether to renew (true or false)." });
    return;
  }
  try {
    res.json(await setRenewal(signedInUserId(res), parsed.data.renew));
  } catch (error) {
    if (error instanceof CheckoutError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    throw error;
  }
});

const cancelBody = z.object({
  // The refund the user was shown, in cents: nothing is done if it has changed since.
  expectedRefundCents: z.number().int().min(0),
});

/** "$120.00" */
function money(cents: number) {
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
}

/** The activity log line for a cancelled plan ("Yearly: $140.00 refund sent"). */
export function cancelDetail(result: Awaited<ReturnType<typeof cancelPlan>>) {
  const name = result.plan.charAt(0).toUpperCase() + result.plan.slice(1);
  if (!result.refundCents) return `${name}: no refund`;
  return `${name}: ${money(result.refundCents)} refund ${result.refundStatus === "failed" ? "failed" : "sent"}`;
}

/**
 * POST /api/payments/cancel { expectedRefundCents } - cancels the user's plan: renewal stops,
 * the refund (by the month) goes back to their card, and the plan runs to the end of the month
 * it's in. Answers { plan, refundCents, refundStatus, endsAt, fullRefund }; 409 when there's
 * no plan, it's already cancelled, or the refund changed (load the page again).
 */
paymentsRouter.post("/cancel", async (req, res) => {
  const parsed = cancelBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res
      .status(400)
      .json({ error: "Confirm the refund amount you were shown." });
    return;
  }
  const userId = signedInUserId(res);
  try {
    const result = await cancelPlan(userId, parsed.data);
    const person = await personFor(userId);
    await recordActivity({
      action:
        result.refundStatus === "failed" ? "refund_failed" : "plan_cancelled",
      req,
      actor: person,
      target: person,
      detail: cancelDetail(result),
    });
    res.json(result);
  } catch (error) {
    if (error instanceof CheckoutError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    throw error;
  }
});

/**
 * GET /api/payments/orders/:id - one of the user's orders (the page they come back to after
 * paying waits for "paid"). Checks with Stripe if the payment's message hasn't arrived yet.
 */
paymentsRouter.get("/orders/:id", async (req, res) => {
  const found = await orderForUser(signedInUserId(res), req.params.id);
  if (!found) {
    res.status(404).json({ error: "Order not found." });
    return;
  }
  await logResult(found.given, req);
  res.json(found.order);
});

/** The user as the activity log names them. */
async function personFor(userId: string | null) {
  const user = userId
    ? await getPrisma().user.findUnique({
        where: { id: userId },
        select: { id: true, firstName: true, lastName: true, email: true },
      })
    : null;
  return (
    user && {
      id: user.id,
      name: `${user.firstName} ${user.lastName}`,
      email: user.email,
      role: "user",
    }
  );
}

/** Records a payment in the activity log (or a payment that needs a look, in the server log). */
async function logResult(given: FulfilResult | null, req?: Request) {
  if (given?.result === "review") {
    console.error("Payment needs a look:", given.detail);
    return;
  }
  if (given?.result !== "given") return;
  const person = await personFor(given.userId);
  await recordActivity({
    action: "payment_succeeded",
    req,
    actor: person,
    target: person,
    detail: given.detail,
  });
}

/**
 * POST /api/payments/webhook - Stripe tells us what happened to a payment. Mounted in app.ts
 * before the JSON parser: the signature is checked on the exact bytes Stripe sent. Each message
 * is handled once (Stripe may send one again); an error answers 500 so Stripe tries again later.
 */
export async function stripeWebhook(req: Request, res: Response) {
  const stripe = getStripe();
  if (!stripe || !env.STRIPE_WEBHOOK_SECRET) {
    res.status(503).json({ error: "Payments are off." });
    return;
  }
  const raw = Buffer.isBuffer(req.body)
    ? req.body
    : typeof req.body === "string"
      ? Buffer.from(req.body)
      : null;
  const signature = req.get("stripe-signature");
  let event: Stripe.Event;
  try {
    if (!raw || !signature) throw new Error("Missing body or signature");
    event = stripe.webhooks.constructEvent(
      raw,
      signature,
      env.STRIPE_WEBHOOK_SECRET,
    );
  } catch {
    res.status(400).json({ error: "Invalid signature." });
    return;
  }

  const prisma = getPrisma();
  const seen = await prisma.stripeEvent.findUnique({
    where: { id: event.id },
    select: { processedAt: true },
  });
  if (seen?.processedAt) {
    res.json({ received: true, duplicate: true });
    return;
  }
  if (!seen) {
    await prisma.stripeEvent.createMany({
      data: [{ id: event.id, type: event.type }],
      skipDuplicates: true,
    });
  }

  try {
    await handleEvent(event);
    await prisma.stripeEvent.update({
      where: { id: event.id },
      data: { processedAt: new Date(), error: null },
    });
    res.json({ received: true });
  } catch (error) {
    console.error(`Stripe event ${event.id} (${event.type}) failed`, error);
    await prisma.stripeEvent
      .update({
        where: { id: event.id },
        data: { error: String((error as Error).message).slice(0, 500) },
      })
      .catch(() => {});
    res.status(500).json({ error: "Could not handle the event." });
  }
}

async function handleEvent(event: Stripe.Event) {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      const session = event.data.object;
      // A card saved to switch renewal on (no payment).
      if (session.mode === "setup") {
        if (session.metadata?.kind === "renewal_setup") {
          await startRenewalFromSetup(session);
        }
        return;
      }
      await logResult(await fulfilCheckout(session));
      return;
    }
    // A renewing plan was charged for its next period.
    case "invoice.paid": {
      const renewed = await renewFromInvoice(event.data.object);
      if (renewed) {
        const person = await personFor(renewed.userId);
        await recordActivity({
          action: "payment_succeeded",
          actor: person,
          target: person,
          detail: renewed.detail,
        });
      }
      return;
    }
    case "invoice.payment_failed": {
      const failed = await recordFailedInvoice(event.data.object, event.id);
      if (failed?.userId) {
        const person = await personFor(failed.userId);
        await recordActivity({
          action: "payment_failed",
          actor: person,
          target: person,
          detail: failed.reason,
        });
      }
      return;
    }
    // Renewal switched on or off, a payment being retried, given up, or ended.
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      await syncSubscription(event.data.object);
      return;
    // A refund went through, or failed after it was sent.
    case "refund.updated":
    case "refund.failed":
      await syncRefund(event.data.object);
      return;
    // The page timed out, or a bank payment that was started didn't go through.
    case "checkout.session.expired":
    case "checkout.session.async_payment_failed":
      await expireCheckout(event.data.object, event.id);
      return;
    case "payment_intent.payment_failed": {
      const failed = await recordFailedPayment(event.data.object, event.id);
      if (failed?.userId) {
        const person = await personFor(failed.userId);
        await recordActivity({
          action: "payment_failed",
          actor: person,
          target: person,
          detail: failed.reason.replaceAll("_", " "),
        });
      }
      return;
    }
    default:
      // Other messages are kept (StripeEvent) but need nothing.
      return;
  }
}
