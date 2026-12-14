# Design: send `trial_started` when an owner creates a restaurant

Status: approved by the owner in chat (2026-11-30). STE-aligned.

## Problem

PostHog project 233023 counts new trials with the events `account_created`
and `trial_started`. Since 2026-11-02 the counts are wrong:

- Two `trial_started` events came from Vercel preview builds. These are
  internal tests.
- Three `account_created` events came from staff who accepted an invitation.
- One real restaurant was created on production on 2026-11-13. PostHog has no
  `trial_started` event for it.

## Cause (cited)

1. `trial_started` is a user signup event, not a restaurant event.
   `recordAuthEvents` sends it only when the auth user is less than 5 minutes
   old (`src/lib/analytics.ts:183-186`, `NEW_SIGNUP_WINDOW_MS` at
   `src/lib/analytics.ts:162`). `useAuth` calls it when `user.id` changes
   (`src/hooks/useAuth.tsx:113-121`). The restaurant row is created later, by
   `create_restaurant_with_owner` in `createRestaurant`
   (`src/hooks/useRestaurants.tsx:185-201`). That function sends no event.
   Thus a user who creates a restaurant more than 5 minutes after signup, or
   an existing user who adds a restaurant, never sends `trial_started`.
2. Each new restaurant starts a 14-day `growth` trial in the database
   (`supabase/migrations/20260129000000_add_subscription_system.sql:400-411`).
   The trial belongs to the restaurant, so the event must come from the
   restaurant insert.
3. PostHog starts on every host where `VITE_PUBLIC_POSTHOG_KEY` and
   `VITE_PUBLIC_POSTHOG_HOST` are set (`src/main.tsx:17-34`, `:48-55`).
   Preview, Netlify and localhost builds send to the production project.

## Design

1. Add `recordTrialStarted` to `src/lib/analytics.ts`. It captures
   `trial_started` with `restaurant_id`, `source: 'signup'`, `plan`,
   `trial_ends_at` and `is_first_restaurant`. A localStorage flag per
   restaurant id stops a second event. The RPC returns the same id for a
   double submit within 5 seconds
   (`supabase/migrations/20260129000000_add_subscription_system.sql:386-398`),
   so the flag covers that case.
2. Call it in `createRestaurant` after the RPC succeeds and the list refetch
   completes. Read `plan` and `trial_ends_at` from the refetched row.
   Invitation accept does not call `create_restaurant_with_owner`, so it
   never sends the event.
3. Delete the `trial_started` capture from `recordAuthEvents`.
4. Add `via: 'signup' | 'invitation'` to `account_created`. Derive it from
   the existing `signup_path` classification (`src/lib/analytics.ts:121-142`).
5. Add `isAnalyticsHostAllowed({ hostname, isNativeApp, forceEnable })`.
   Allow `app.easyshifthq.com`, `easyshifthq.com` and the Capacitor native
   app. The native WebView host is `localhost`, so the check uses
   `Capacitor.isNativePlatform()` (`src/utils/capacitorAuth.ts:13`). The env flag
   `VITE_PUBLIC_POSTHOG_FORCE_ENABLE=true` allows other hosts for a test.
   `src/main.tsx` renders `PostHogProvider` only when the host is allowed.
   Without the provider, posthog-js does not start, so `posthog.capture`
   sends nothing.

## Decided trade-offs

- The event is client-side. A server-side capture needs a PostHog key in the
  database or an edge function. That is a larger change. The client call runs
  right after a successful insert, in the same session, so it is reliable
  enough for now.
- `account_created` keeps the 5-minute window. This change does not fix
  signups that confirm email after more than 5 minutes.
- No backfill of old events. Use a PostHog filter for old data.

## Tests

- Unit: `recordTrialStarted`, `isAnalyticsHostAllowed`, `recordAuthEvents`
  (no `trial_started`, new `via` property), `useRestaurants.createRestaurant`
  (sends one event on success, none on error).
- E2E: justified exception. The change is analytics only. CI has no PostHog
  network endpoint to assert against, and the host gate disables PostHog on
  `localhost`.
