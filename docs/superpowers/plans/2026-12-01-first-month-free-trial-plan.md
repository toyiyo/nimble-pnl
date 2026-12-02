# Plan: first month free (30-day trial)

Design: `docs/superpowers/specs/2026-12-01-first-month-free-trial-design.md`

Warning: do not edit old migrations. Do not change `trial_ends_at` on existing
restaurants. Do not commit `package-lock.json` (it changes from the bootstrap
`npm install`).

1. Change `supabase/tests/20260129000000_subscription_system.sql`: the new
   restaurant trial ends in 29 to 31 days. Run it and see it fail.
2. Rewrite the fixtures in `supabase/tests/17_users_in_trial_email_window.sql`
   so that each restaurant has a `trial_ends_at`. Assert the cases in the
   design "Tests" section. Run it and see it fail.
3. Write `supabase/migrations/20261201120000_first_month_free_trial.sql`
   (design section A). Copy each function body from its source migration.
   Change only the interval, the schedule key and the comments. Keep the
   grants. Run `npm run db:reset` and `npm run test:db`. Both pgTAP files pass.
4. Add the failing assertions to `tests/unit/trialEmailTemplates.test.ts`.
   Change `supabase/functions/_shared/trialEmailTemplates.ts` (design
   section B). Run the Vitest file.
5. Write `tests/unit/WelcomeModal.test.tsx` (design "Tests"). See it fail.
   Change `src/components/subscription/WelcomeModal.tsx` (design section C).
6. Write `tests/unit/trialHelpCopy.test.ts`. See it fail. Change the help
   articles and docs (design section D).
7. Run `npm run typecheck`, `npm run lint`, `npm run test`, `npm run build`,
   and `npm run test:db`.
