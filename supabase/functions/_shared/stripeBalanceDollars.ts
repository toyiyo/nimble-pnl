// Pure helper for each function that saves a Stripe balance. Stripe sends
// cents. `bank_account_balances` holds dollars. Keep the conversion here only.
//
// See docs/superpowers/specs/2026-12-26-stripe-balance-dollars-design.md.

/** Stripe amounts in cents. The key is a lowercase currency code. */
type StripeAmounts = Record<string, number> | null | undefined;

export interface StripeBalanceDollars {
  /** 0 when Stripe gives no current balance in the currency. */
  current: number;
  /** null when Stripe gives no available balance in the currency. */
  available: number | null;
}

/**
 * Converts the current and available amounts of one currency to dollars.
 * It never uses an amount from a different currency.
 */
export function stripeBalanceToDollars(
  current: StripeAmounts,
  available: StripeAmounts,
  currency = 'usd',
): StripeBalanceDollars {
  const currentCents = current?.[currency];
  const availableCents = available?.[currency];
  return {
    current: currentCents == null ? 0 : currentCents / 100,
    available: availableCents == null ? null : availableCents / 100,
  };
}
