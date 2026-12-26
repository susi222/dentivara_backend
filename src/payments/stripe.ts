/**
 * The connection to Stripe, which takes the card payments. People pay on Stripe's own page
 * (Stripe Checkout), so card numbers never reach DentiVara.
 *
 * Off until STRIPE_SECRET_KEY is set. A test key ("sk_test_…") moves no real money; a live key
 * is refused unless STRIPE_ALLOW_LIVE is "true".
 */
import Stripe from "stripe";
import { env } from "../env.js";

export type PaymentsConfig = {
  /** Online payments can be used (a usable key is set). */
  enabled: boolean;
  /** Stripe's test mode: test cards only, no real money. */
  testMode: boolean;
};

export function paymentsConfig(): PaymentsConfig {
  const key = env.STRIPE_SECRET_KEY;
  if (!key) return { enabled: false, testMode: true };
  const live = /^(sk|rk)_live_/.test(key);
  if (live && !env.STRIPE_ALLOW_LIVE)
    return { enabled: false, testMode: false };
  return { enabled: true, testMode: !live };
}

const globalForStripe = globalThis as unknown as { stripe?: Stripe };

/** The Stripe client, or null when payments are off. */
export function getStripe(): Stripe | null {
  if (!paymentsConfig().enabled) return null;
  if (globalForStripe.stripe) return globalForStripe.stripe;
  // End-to-end tests talk to a stand-in server instead of Stripe.
  const testApi =
    env.NODE_ENV === "test" && env.STRIPE_TEST_API_URL
      ? new URL(env.STRIPE_TEST_API_URL)
      : null;
  globalForStripe.stripe = new Stripe(env.STRIPE_SECRET_KEY!, {
    maxNetworkRetries: 2,
    timeout: 20_000,
    ...(testApi && {
      host: testApi.hostname,
      port: Number(testApi.port) || 80,
      protocol: testApi.protocol.replace(":", "") as "http" | "https",
    }),
  });
  return globalForStripe.stripe;
}
