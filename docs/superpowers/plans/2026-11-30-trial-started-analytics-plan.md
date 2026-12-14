# Plan: send `trial_started` when an owner creates a restaurant

Design: `docs/superpowers/specs/2026-11-30-trial-started-analytics-design.md`

1. Write failing tests for `isAnalyticsHostAllowed` in
   `tests/unit/analytics.test.ts`. Add the helper to `src/lib/analytics.ts`.
2. Write failing tests for `recordTrialStarted` (properties, dedup, no
   rethrow). Add the helper.
3. Change the `recordAuthEvents` tests: no `trial_started`, and
   `account_created` carries `via`. Change the function.
4. Write failing tests in `tests/unit/useRestaurants.test.tsx` for the
   `trial_started` event after `createRestaurant`. Call `recordTrialStarted`
   in `src/hooks/useRestaurants.tsx`.
5. Gate `PostHogProvider` in `src/main.tsx` with `isAnalyticsHostAllowed`.
   Add `VITE_PUBLIC_POSTHOG_FORCE_ENABLE` to `src/vite-env.d.ts` if the file
   types env vars.
6. Run `npm run typecheck`, `npm run lint`, `npm run test`, `npm run build`.
