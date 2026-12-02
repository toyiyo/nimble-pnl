# Design: First month free (30-day trial)

Date: 2026-12-01
Branch: `feature/first-month-free-trial`
Status: approved by the user in chat ("I approve this plan; run it through to an open PR").

## Goal

Change the free trial for new restaurants from 14 days to 30 days. Show the
offer as "first month free". Keep the trial emails in step with the new length.

## Out of scope

- The marketing site (easyshifthq.com). It lives in a different repo:
  `jdelgado2002/shiftlease` (Next.js, `components/trial-cta.tsx`). The user
  asked to stop that part and report the location.
- A guarantee or a done-for-you setup offer.
- Existing restaurants. Their `trial_ends_at` does not change.
- Stripe. The trial is local to the database. Checkout does not set
  `trial_end` (`supabase/functions/stripe-subscription-checkout/index.ts:252`).
  The webhook copies `trial_end` only when Stripe itself reports a Stripe trial
  (`supabase/functions/stripe-subscription-webhook/subscription-handler.ts:355`).
  Neither file has a 14-day value.

## Current behavior (cited)

1. `create_restaurant_with_owner` sets `trial_ends_at = NOW() + INTERVAL '14 days'`
   (`supabase/migrations/20260129000000_add_subscription_system.sql:410`).
   No later migration redefines it. Production has one overload, and its body
   has `14 days` (checked read-only on 2026-12-01).
2. `users_in_trial_email_window()` computes `trial_day` from `created_at`
   (`supabase/migrations/20260507120200_users_in_trial_email_window_rpc.sql:48`)
   and maps days 7, 11, 13, 15 to `halfway`, `3_days`, `tomorrow`, `expired`
   (same file, lines 35-40). These days assume a 14-day trial.
3. The email copy has hard-coded numbers: "7 days ago" and "7 days into"
   (`supabase/functions/_shared/trialEmailTemplates.ts:56`, `:67`) and
   "Your 14-day trial ended yesterday." (`:122`, `:133`).
4. The welcome modal says "You're starting with Growth features FREE for 14 days"
   (`src/components/subscription/WelcomeModal.tsx:33`).
5. The trial badge and banner already compute days left from `trial_ends_at`
   (`src/hooks/useSubscription.ts:111-115`). They need no change.
6. Help articles say "14-day" / "14 days"
   (`src/content/help/getting-started/subscription-plans.md:21`, `:77`, `:90`,
   `:110`, `:112`; `src/content/help/getting-started/sign-in-create-account.md:4`,
   `:54`, `:77`, `:100`, `:106`; `docs/helpdesk/README.md:13`;
   `docs/INTEGRATIONS.md:1259`).

## Production facts (read-only, 2026-12-01)

- 33 restaurants have `subscription_status = 'trialing'`.
- 0 of them have a NULL `trial_ends_at`.
- 22 of them have a trial length other than 14 days (manual extensions).
- 1 trial is still active.

Fact 3 shows that `created_at` is not a reliable base for the email schedule.

## Decision

### A. New migration `20261201120000_first_month_free_trial.sql`

1. `CREATE OR REPLACE FUNCTION public.create_restaurant_with_owner(...)` with the
   same signature and body as the current version, except
   `NOW() + INTERVAL '30 days'`. Update the `COMMENT`.
2. `CREATE OR REPLACE FUNCTION public.users_in_trial_email_window()` with the
   same signature, filters, and grants. Change only the schedule key: use days
   left until `trial_ends_at` (UTC dates), not days since `created_at`.

   | email_type | days left | day for a 30-day trial |
   |---|---|---|
   | `halfway`  | 15 | 15 |
   | `3_days`   | 3  | 27 |
   | `tomorrow` | 1  | 29 |
   | `expired`  | -1 | 31 (the day after the trial ends) |

   The output column `trial_day` stays "days since signup". The edge function
   records it as `trial_day_at_send` and sends it to PostHog
   (`supabase/functions/_shared/trialExpiryEmailsHandler.ts:142`, `:154`).
   Rows with a NULL `trial_ends_at` are excluded (0 such rows in production).

   Why days left and not new fixed days (for example 23, 28, 30): the copy says
   "3 days left" and "ends tomorrow". A days-left key keeps the copy true for
   30-day trials, for the in-flight trial, and for manual extensions.

### B. Email copy

Delete the fixed numbers from the copy:
- halfway (not activated): "You're halfway through your free trial."
- halfway (activated): "You're halfway through your free trial and your POS is connected — nice."
- expired (both): "Your free trial ended yesterday."

### C. Welcome modal

Headline: "Your first month is free". Sub-line keeps the Growth tier and the
"No credit card required to start." text.

### D. Help articles and docs

Change every trial-length mention to "30-day" or "first month free". Change the
quoted modal text so that it matches the new modal.

## Tests

- pgTAP `supabase/tests/20260129000000_subscription_system.sql`: the new
  restaurant trial ends in about 30 days.
- pgTAP `supabase/tests/17_users_in_trial_email_window.sql`: set
  `trial_ends_at` on fixtures. Days left 15, 3, 1, -1 return the right
  `email_type`. Days left 16, 14, 4, 2, 0, -2 are excluded. A restaurant
  with `created_at` 7 days ago and `trial_ends_at` 23 days out gets no email
  (proof that the old key is gone).
- Vitest `tests/unit/trialEmailTemplates.test.ts`: no rendered email contains
  "14-day" or "7 days".
- Vitest new `tests/unit/WelcomeModal.test.tsx`: the modal shows "first month
  is free" and does not show "14 days".

## Risks

- The one active trial switches to the days-left schedule mid-trial. It can miss
  the `halfway` email if it already passed 15 days left. It still gets the
  later emails at the right time. Dedupe in `trial_emails_sent` prevents a
  second send of a type that it already received.
