/**
 * Cancelling a plan (by the user on My plan, or a super admin for them). The rules for what
 * comes back are in src/plans/refunds.ts. In order:
 * 1. Automatic renewal stops, so nothing more is charged.
 * 2. In one step, the plan is marked cancelled (once only), its end moves to the end of the
 *    month it's in (or now, for a full refund), and the refund is saved as "pending".
 * 3. Stripe sends the money back to the card that paid; the refund's status follows. A refund
 *    Stripe refuses stays "failed" for a super admin to follow up; the plan stays cancelled.
 */
import type Stripe from "stripe";
import { getPrisma } from "../db.js";
import type { PaidPlan } from "../plans/catalog.js";
import { asPlanPurchase, runningPlan, syncPlan } from "../plans/queries.js";
import { cancelQuote } from "../plans/refunds.js";
import { CheckoutError } from "./common.js";
import { stopRenewals } from "./renewals.js";
import { getStripe } from "./stripe.js";

export type CancelResult = {
  plan: PaidPlan;
  refundCents: number;
  /** pending, succeeded or failed; null when nothing is refunded. */
  refundStatus: string | null;
  endsAt: Date;
  fullRefund: boolean;
};

/** The Stripe payment an order was paid with (for a refund), or null. */
async function paymentIntentOf(
  stripe: Stripe,
  order: {
    stripePaymentIntentId: string | null;
    stripeInvoiceId: string | null;
  },
): Promise<string | null> {
  if (order.stripePaymentIntentId) return order.stripePaymentIntentId;
  if (!order.stripeInvoiceId) return null;
  // A renewing plan is paid through an invoice.
  const payments = await stripe.invoicePayments.list({
    invoice: order.stripeInvoiceId,
    status: "paid",
    limit: 1,
  });
  const intent = payments.data[0]?.payment.payment_intent;
  return typeof intent === "string" ? intent : (intent?.id ?? null);
}

/**
 * Cancels the user's plan in use. `expectedRefundCents` is the refund the user was shown:
 * if it no longer matches (a new month started meanwhile), nothing is done and the error says
 * so, with the new amount.
 */
export async function cancelPlan(
  userId: string,
  options: { expectedRefundCents?: number; byAdmin?: boolean } = {},
  now = new Date(),
): Promise<CancelResult> {
  const prisma = getPrisma();
  const row = await runningPlan(userId, now);
  if (!row) {
    throw new CheckoutError(
      "You don't have a paid plan to cancel.",
      409,
      "no_plan",
    );
  }
  if (row.cancelledAt) {
    throw new CheckoutError(
      "This plan is already cancelled.",
      409,
      "already_cancelled",
    );
  }
  const purchase = asPlanPurchase(row);
  const quote = cancelQuote(purchase, now);
  if (
    options.expectedRefundCents !== undefined &&
    options.expectedRefundCents !== quote.refundCents
  ) {
    throw new CheckoutError(
      "The refund amount has changed since the page loaded. Please check it again.",
      409,
      "refund_changed",
    );
  }
  const stripe = getStripe();
  if (quote.refundCents > 0 && !stripe) {
    throw new CheckoutError(
      "Online payments are off, so the refund can't be sent. Please email us.",
      503,
      "payments_off",
    );
  }

  // 1. No more charges. Monthly runs to its end; the others stop now (their refund is worked
  // out up to the end of the month they're in).
  await stopRenewals(userId, {
    plan: purchase.item,
    atPeriodEnd: purchase.item === "monthly",
  });

  // 2. Cancel it once, and save the refund before asking Stripe.
  const refund = await prisma.$transaction(async (tx) => {
    const claimed = await tx.purchase.updateMany({
      where: { id: row.id, cancelledAt: null },
      data: {
        cancelledAt: now,
        ...(quote.fullRefund ? { endedAt: now } : { expiresAt: quote.endsAt }),
      },
    });
    if (claimed.count === 0) {
      throw new CheckoutError(
        "This plan is already cancelled.",
        409,
        "already_cancelled",
      );
    }
    const saved =
      quote.refundCents > 0 && row.orderId
        ? await tx.refund.create({
            data: {
              orderId: row.orderId,
              purchaseId: row.id,
              amountCents: quote.refundCents,
              byAdmin: options.byAdmin ?? false,
            },
            select: { id: true, orderId: true },
          })
        : null;
    await syncPlan(userId, now, tx);
    return saved;
  });

  // 3. Send the money back.
  let refundStatus: string | null = null;
  if (refund && stripe) {
    try {
      const order = await prisma.order.findUniqueOrThrow({
        where: { id: refund.orderId },
        select: { stripePaymentIntentId: true, stripeInvoiceId: true },
      });
      const paymentIntent = await paymentIntentOf(stripe, order);
      if (!paymentIntent) throw new Error("No Stripe payment for this order.");
      const sent = await stripe.refunds.create(
        {
          payment_intent: paymentIntent,
          amount: quote.refundCents,
          reason: "requested_by_customer",
          metadata: { refundId: refund.id, purchaseId: row.id },
        },
        { idempotencyKey: `refund-${refund.id}` },
      );
      refundStatus = sent.status === "succeeded" ? "succeeded" : "pending";
      if (sent.status === "failed" || sent.status === "canceled") {
        refundStatus = "failed";
      }
      await prisma.refund.update({
        where: { id: refund.id },
        data: { stripeRefundId: sent.id, status: refundStatus },
      });
    } catch (error) {
      refundStatus = "failed";
      await prisma.refund.update({
        where: { id: refund.id },
        data: {
          status: "failed",
          failureMessage: (error instanceof Error
            ? error.message
            : String(error)
          ).slice(0, 300),
        },
      });
      console.error("Stripe refused a refund", error);
    }
  }

  return {
    plan: purchase.item,
    refundCents: quote.refundCents,
    refundStatus,
    endsAt: quote.endsAt,
    fullRefund: quote.fullRefund,
  };
}

/** Stripe says a refund changed (it went through, or failed later): keeps our copy in step. */
export async function syncRefund(refund: Stripe.Refund) {
  const status =
    refund.status === "succeeded"
      ? "succeeded"
      : refund.status === "failed" || refund.status === "canceled"
        ? "failed"
        : "pending";
  await getPrisma().refund.updateMany({
    where: { stripeRefundId: refund.id },
    data: {
      status,
      ...(status === "failed" && {
        failureMessage: refund.failure_reason ?? "Stripe could not send it.",
      }),
    },
  });
}
