/** Small pieces shared by checkout, renewals and cancelling. */
import { PLANS, type PaidPlan } from "../plans/catalog.js";

/**
 * Whether a plan renews automatically unless the user changes it: none do. Renewal is always
 * the user's own choice, never a box ticked for them (QA bug 36).
 */
export const RENEWS_BY_DEFAULT: Record<PaidPlan, boolean> = {
  monthly: false,
  yearly: false,
  pro: false,
  premium: false,
};

/** How often a renewing plan is charged. */
export function renewalInterval(plan: PaidPlan): "month" | "year" {
  return PLANS[plan].months === 1 ? "month" : "year";
}

export class CheckoutError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}
