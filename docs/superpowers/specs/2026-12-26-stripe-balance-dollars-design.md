# Stripe balance in dollars: design

## Problem

`bank_account_balances` holds dollars: the bank card shows the value with no
division (`src/components/BankConnectionCard.tsx:303`). Stripe sends minor units (cents).
`stripe-verify-connection-session` saves the Stripe value with no division
(`supabase/functions/stripe-verify-connection-session/index.ts:162-163`).
The Banking total is then 100 times too high after a connect or a reconnect.

The function starts `stripe-sync-transactions` first
(`supabase/functions/stripe-verify-connection-session/index.ts:176-177`).
It starts `stripe-refresh-balance` after that (lines 193-194).
The refresh saves the correct value if Stripe returns a `usd` balance.
If the refresh fails, the function only logs the failure (lines 201-206).

## Current writers of a Stripe balance

The line numbers in this document are for the code before this change.

| Writer | Division by 100 | Available balance of 0 |
|---|---|---|
| `stripe-verify-connection-session/index.ts:162-163` | No | Stays 0 |
| `stripe-refresh-balance/index.ts:132-133` | Yes | Stays 0 |
| `stripe-financial-connections-webhook/index.ts:207-208` (create) | Yes | Becomes null |
| `stripe-financial-connections-webhook/index.ts:391-392` (balance refresh) | Yes | Becomes null |

The first three call the `upsert_stripe_bank_balance` RPC.
The fourth writes the table directly.
The RPC saves the amounts with no conversion
(`supabase/migrations/20260724180300_upsert_stripe_bank_balance.sql:48-55`).

## Design

Add `supabase/functions/_shared/stripeBalanceDollars.ts` with one pure function:

```ts
stripeBalanceToDollars(current, available, currency = 'usd')
  // => { current: number; available: number | null }
```

- It reads the two amounts for **one** currency key and divides each by 100.
- A missing current balance gives 0. A missing available balance gives null.
- A real 0 stays 0. A negative balance stays negative.
- It never reads a different currency key.

All four writers use this function.

### Currency

- The refresh function and the webhook create branch read `usd` and save `USD`.
  No change.
- The webhook balance refresh branch reads `usd` and does not change the saved
  currency. No change.
- The verify function uses the first key of `balance.current`, or `usd` if there
  is no key. It saves that key as the currency. No change.
- The verify function took the available amount from the first key of
  `cash.available` (line 163). That key can differ from the saved currency.
  It now uses the same key as the current balance.

### Behavior changes

1. The verify function saves dollars.
2. The webhook keeps an available balance of 0. It saved null before.
3. The verify function saves a null available balance if the amount has a
   different currency.

## Tests

- Unit tests for the helper.
- A test that runs the real handlers with fakes for Stripe and Supabase. It
  checks the amounts in each `upsert_stripe_bank_balance` call. A caller that
  sends cents fails the test.
- A check that each RPC call in the edge functions has a case in that test.

## Decided trade-offs

- **No SQL guard.** The database cannot know if a number is in cents.
- **No data correction.** An old wrong row stays until the next balance write.
  That write saves dollars, or 0 if Stripe returns no `usd` balance.
- **Balance path.** The refresh function and the webhook read
  `balance.available`. The verify function reads `balance.cash.available`.
  The types in `stripe@18.5.0` have only `balance.cash.available`. The refresh
  function and the webhook thus save null for data of that shape, and behavior
  change 2 has no effect on it. This change keeps each path. A change of path is
  a separate decision.
- **Refresh with no balance.** The refresh function saves 0 when Stripe gives no
  `usd` balance (`stripe-refresh-balance/index.ts:132`). This change keeps that
  rule.
- **Zero-decimal currencies.** The verify function now also divides these by 100.
  This is a new limit. The session accepts only US accounts
  (`supabase/functions/stripe-financial-connections-session/index.ts:221`).
- **TLA+:** not applicable. This is a unit conversion. The write order stays
  the same.
- **E2E:** not applicable. A browser test cannot drive a live Stripe session.
  The handler test covers the path from the Stripe response to the RPC call.
