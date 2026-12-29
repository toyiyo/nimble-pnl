# Stripe balance in dollars: plan

Design: `docs/superpowers/specs/2026-12-26-stripe-balance-dollars-design.md`

1. Write `tests/unit/stripeBalanceDollars.test.ts`. Add the helper
   `supabase/functions/_shared/stripeBalanceDollars.ts`.
2. Write `tests/unit/stripeBalanceWriters.test.ts`. It runs the three handlers.
   Check that the verify cases and the webhook zero cases fail.
3. Use the helper in the verify function, the refresh function, and the two
   webhook branches. Check that all cases pass.
4. Run the tests, the typecheck, the lint, and the build.
