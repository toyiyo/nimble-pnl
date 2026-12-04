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

   Rules for the migration:
   - Use `CREATE OR REPLACE` only. Do not `DROP` a function. A `DROP` resets
     the ACL, and `users_in_trial_email_window()` reads `auth.users` emails.
   - Repeat the `REVOKE`/`GRANT` lines of
     `20260507120200_users_in_trial_email_window_rpc.sql:105-107`.
   - Copy the `create_restaurant_with_owner` body from
     `20260129000000_add_subscription_system.sql:367-419` exactly. Keep
     `SECURITY DEFINER`, `SET search_path = public` and the advisory lock.
   - Rewrite the header and `COMMENT` text that says "7, 11, 13, 15" for the
     days-left key.
   - Add no index. The scan covers about 33 trial rows.

   Known limit (not new): the schedule matches one exact day. If the daily cron
   does not run on that day, the email for that day does not go out.

   Why days left and not new fixed days (for example 23, 28, 30): the copy says
   "3 days left" and "ends tomorrow". A days-left key keeps the copy true for
   30-day trials, for the in-flight trial, and for manual extensions.

### B. Email copy

Delete the fixed numbers from the copy:
- halfway (not activated): "You have about two weeks left in your free trial."
- halfway (activated): "You have about two weeks left in your free trial, and your POS is connected — nice."

The `halfway` email fires at 15 days left. For an extended trial, 15 days left
is not the halfway point. The new text is true for every trial length. The
`email_type` name `halfway` stays, because a `CHECK` constraint and the
`trial_emails_sent` rows use it.
- expired (both): "Your free trial has ended. (No relative day: the job counts UTC days.)"

### C. Welcome modal

Exact strings in `src/components/subscription/WelcomeModal.tsx`:
- Badge (lines 28-34): "Your first month is free" (24 characters). The
  short text stays on one line at 375 px. Add `shrink-0` to the `Clock` icon.
- `DialogTitle` (line 38): no change ("Welcome to EasyShiftHQ").
- `DialogDescription` (lines 41-43): "Growth features are included. After your
  first month, choose the plan that fits your restaurant. No credit card
  required to start."
- The badge colors (`bg-emerald-100 ...`) are a known token-rule gap. This
  change does not fix them.

### D. Help articles and docs

Change these lines. Use "first month free (30 days)" at the first mention in
each article, and "30-day" or "free month" after that.
- `src/content/help/getting-started/subscription-plans.md:21`, `:77`, `:82`,
  `:90`, `:110`, `:112` (heading becomes "What happens when my free month
  ends?").
- `src/content/help/getting-started/sign-in-create-account.md:4` (front-matter
  `summary:`), `:54`, `:77`, `:100`, `:106`.
- `docs/helpdesk/README.md:13`. It copies the `summary:` of
  `sign-in-create-account.md`. The two must stay identical.
- `docs/INTEGRATIONS.md:1259`.

Every quote of the modal must match the new strings in section C exactly. The
articles say "Pro" for the trial tier. The code uses
`TRIAL_TIER = 'growth'` (`src/lib/subscriptionPlans.ts:20`). Change "Pro" to
"Growth" in each trial sentence.

No change: the "1-week extension" offer in the email templates
(`trialEmailTemplates.ts:99`, `:106`), the badge thresholds in
`switch-restaurants-add-location.md:79`, and unrelated "14 days" text such as
`purchase-orders.md:56` and `budget-break-even.md:136`.

## Tests

- pgTAP `supabase/tests/20260129000000_subscription_system.sql`: the new
  restaurant trial ends in about 30 days.
- pgTAP `supabase/tests/20260129000000_subscription_system.sql`: change the
  range at lines 28-29 to `> now() + interval '29 days' AND < now() + interval '31 days'`.
  Change the labels at lines 3 and 29.
- pgTAP `supabase/tests/17_users_in_trial_email_window.sql`:
  - Set `trial_ends_at` on every fixture. Rows that test another exclusion
    (`active`, `canceled`, `grandfathered`, `past_due`, internal email,
    `already_sent`, `unsub_*`, `manager`) get `now() + interval '15 days'`.
    Positive rows (POS `activated`, `unsub_marketing`, `full_name`) get the
    same window. Each exclusion then fails for its own reason only.
  - Whole-day offsets: days left 15, 3, 1, -1 return `halfway`, `3_days`,
    `tomorrow`, `expired`. Days left 16, 14, 4, 2, 0, -2 are excluded.
  - UTC boundaries with absolute timestamps: (UTC today + 15 days) at
    00:00:01 and 23:59:59 return `halfway`. (UTC today - 1 day) at 00:00:01
    and 23:59:59 return `expired`. (UTC today) at 23:59:59 and
    (UTC today - 2 days) are excluded.
  - `created_at` 7 days ago with `trial_ends_at` 23 days out returns nothing.
  - A `trialing` row with NULL `trial_ends_at` returns nothing.
  - `trial_day` equals the days since `created_at`.
  - ACL and settings: `anon` and `authenticated` have no `EXECUTE`.
    `service_role` has `EXECUTE`. `prosecdef` is true. `proconfig` contains
    `search_path=public`.
- Vitest `tests/unit/trialEmailTemplates.test.ts`: no rendered email contains
  "14-day" or "7 days".
- Vitest new `tests/unit/WelcomeModal.test.tsx`: use
  `render(<WelcomeModal open onClose={vi.fn()} />)` (pattern:
  `tests/unit/TrialBanner.test.tsx`). Inside `screen.getByRole('dialog')`,
  `getByText(/first month is free/i)` exists and no text matches `/14/`.
  `open={false}` shows no dialog. The "Get Started" button calls `onClose`.
- Vitest new `tests/unit/trialHelpCopy.test.ts`: read
  `subscription-plans.md` and `sign-in-create-account.md`. Neither file
  contains "14-day" or "14 days". Each file contains "30". Also check that the
  `summary:` of `sign-in-create-account.md` appears in `docs/helpdesk/README.md`.

## Risks

- The one active trial is a 14-day trial. It never has 15 days left, so it
  always misses the `halfway` email. It still gets the later emails at the
  right time.
- The 22 extended trials follow the new key. The `halfway` email reaches them
  at 15 days left. The new copy (section B) stays true for them. Dedupe in `trial_emails_sent` prevents a
  second send of a type that it already received.

## TLA+ check

Spec: `specs/tla/trial-email-schedule/TrialEmailSchedule.tla`. The model has
one owner, a daily UTC clock, the edge function steps (fetch, send, record),
and an admin extension. Run `.claude/skills/run-tla/tlc.sh all specs/tla/trial-email-schedule`.

| Config | Expect | Result |
|---|---|---|
| `TrialEmailSchedule.cfg` (this design: 30 days, days-left key, one 7-day extension) | pass | pass, 361 states. Each email goes out one time, on its day, with true copy. |
| `_CreatedAtKey.cfg` (old `created_at` key, 30-day trial) | violation | `CopyTrue` fails. "3 days left" goes out with 19 days left. |
| `_OldTrial.cfg` (the 14-day trial in flight) | violation | `AllSentIfNoExtension` fails. No `halfway` email (see Risks). |
| `_ExtendAfterWarn.cfg` (extension after the `tomorrow` email) | violation | `WarnedBeforeEnd` fails. Dedupe blocks a second `tomorrow` email for the new end date. |
| `_Overlap.cfg` (two edge function runs on one day, send failures) | pass | The handler claims the row before the send. See `docs/superpowers/specs/2026-12-03-trial-email-claim-before-send-design.md`. |
| `_SendFirst.cfg` (old order: send, then record, two runs) | violation | `NoDuplicate` fails. |
| `_RecordFail.cfg` (old order: the insert fails after a send) | violation | `LedgerCoversSends` fails. |

`_ExtendAfterWarn.cfg` is a known limit. This change does not cause it and
does not fix it. The overlap limit existed before this change. The
claim-before-send change fixes it.
